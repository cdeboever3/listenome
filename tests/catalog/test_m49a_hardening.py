"""M4.9A regression tests for P0 integrity/privacy defects, snapshot validation, S3 safety, and download recovery."""

from __future__ import annotations

import bz2
import gzip
import hashlib
import io
import json
import os
import stat
import tarfile
import urllib.request
from pathlib import Path
from typing import Any

import pyarrow as pa
import pyarrow.parquet as pq
import pytest
import zstandard as zstd

from catalog.artwork_hints import export_artwork_hints
from catalog.config import CatalogPaths
from catalog.download import (
    build_snapshot_id,
    download_file_resumable,
    verify_snapshot_checksums,
)
from catalog.duckdb_catalog import build_duckdb_catalog
from catalog.duckdb_runtime import DuckDBLimits, cleanup_stale_temp_dirs
from catalog.evaluate import evaluate_enrichment
from catalog.extract import extract_snapshot, stream_csv_to_parquet
from catalog.generations import load_verified_generation
from catalog.resolve import resolve_listening_history
from catalog.storage import LocalCatalogStore, S3CatalogStore, atomic_write_json, sha256_file
from tests.catalog.test_entity_resolution import _build_fixture_catalog, _write_mb_table


def _tar_bz2(dest: Path, members: dict[str, bytes]) -> str:
    dest.parent.mkdir(parents=True, exist_ok=True)
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as tf:
        for name, data in members.items():
            info = tarfile.TarInfo(name=name)
            info.size = len(data)
            tf.addfile(info, io.BytesIO(data))
    comp = bz2.compress(buf.getvalue())
    dest.write_bytes(comp)
    return hashlib.sha256(comp).hexdigest()


def _tar_zst(dest: Path, members: dict[str, bytes]) -> str:
    dest.parent.mkdir(parents=True, exist_ok=True)
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as tf:
        for name, data in members.items():
            info = tarfile.TarInfo(name=name)
            info.size = len(data)
            tf.addfile(info, io.BytesIO(data))
    comp = zstd.ZstdCompressor().compress(buf.getvalue())
    dest.write_bytes(comp)
    return hashlib.sha256(comp).hexdigest()


# =============================================================================
# P0-1: Ambiguous recording in both RG and artist/title sets must produce ONE row
# and conserve all qualifying plays, observed/estimated ms, and unknown plays.
# =============================================================================
def test_p0_1_ambiguous_recording_uniqueness_and_conservation(tmp_path: Path) -> None:
    store = LocalCatalogStore(tmp_path / "catalog")
    sid = "mb-p01__canon-p01"
    inv: dict[str, Any] = {}

    _write_mb_table(store, sid, "artist", [{"id": 1, "gid": "a0000001-0000-0000-0000-000000000001", "name": "Twin Band", "sort_name": "Twin Band", "ended": False}], inv)
    _write_mb_table(store, sid, "artist_gid_redirect", [], inv)
    _write_mb_table(store, sid, "artist_credit", [{"id": 1, "name": "Twin Band", "artist_count": 1}], inv)
    _write_mb_table(store, sid, "artist_credit_name", [{"artist_credit": 1, "position": 0, "artist": 1, "name": "Twin Band"}], inv)
    _write_mb_table(store, sid, "release_status", [{"id": 1, "name": "Official"}], inv)
    _write_mb_table(store, sid, "release_group_primary_type", [{"id": 1, "name": "Album"}], inv)
    _write_mb_table(store, sid, "release_group", [{"id": 10, "gid": "b0000001-0000-0000-0000-000000000010", "name": "Twin Album", "artist_credit": 1, "type": 1}], inv)
    _write_mb_table(store, sid, "release", [{"id": 100, "gid": "c0000001-0000-0000-0000-000000000100", "name": "Twin Album", "artist_credit": 1, "release_group": 10, "status": 1}], inv)
    _write_mb_table(store, sid, "release_gid_redirect", [], inv)
    _write_mb_table(store, sid, "medium", [{"id": 200, "release": 100, "position": 1}], inv)
    # Two distinct recordings with identical artist and title inside the SAME release group!
    _write_mb_table(
        store, sid, "recording",
        [
            {"id": 1000, "gid": "d0000001-0000-0000-0000-000000001000", "name": "Echo", "artist_credit": 1, "length": 200000, "video": False},
            {"id": 1001, "gid": "d0000001-0000-0000-0000-000000001001", "name": "Echo", "artist_credit": 1, "length": 200000, "video": False},
        ],
        inv,
    )
    _write_mb_table(store, sid, "recording_gid_redirect", [], inv)
    _write_mb_table(
        store, sid, "track",
        [
            {"id": 300, "gid": "e0000001-0000-0000-0000-000000000300", "recording": 1000, "medium": 200, "position": 1, "name": "Echo", "artist_credit": 1, "length": 200000},
            {"id": 301, "gid": "e0000001-0000-0000-0000-000000000301", "recording": 1001, "medium": 200, "position": 2, "name": "Echo", "artist_credit": 1, "length": 200000},
        ],
        inv,
    )
    atomic_write_json(store.manifest_path(sid, "table_inventory.json"), {"snapshot_id": sid, "tables": inv})
    build_duckdb_catalog(store, sid, materialize_indexes=False)

    private_dir = tmp_path / "private"
    private_dir.mkdir()
    hist_path = private_dir / "history.listenome.gz"
    history = {
        "version": 2,
        "listeners": [{"id": "l1", "name": "L1", "timeZone": "America/Los_Angeles"}],
        "accounts": [{"id": "acc1", "listenerId": "l1", "provider": "spotify"}],
        "imports": [{"id": "import-1", "accountId": "acc1", "format": "spotify-extended", "version": "1", "synthetic": True}],
        "artists": [{"id": "a1", "name": "Twin Band", "ownerId": "l1"}],
        "albums": [{"id": "alb1", "artistId": "a1", "name": "Twin Album"}],
        "recordings": [{"id": "r1", "artistId": "a1", "name": "Echo"}],
        "tracks": [{"id": "t1", "artistId": "a1", "albumId": "alb1", "recordingId": "r1", "name": "Echo"}],
        "rows": [
            [1700000000000, 0, 185000, "", True, "likely", ["0:1"], []],
        ],
    }
    with gzip.open(hist_path, "wt", encoding="utf-8") as fh:
        json.dump(history, fh)

    res_dir = private_dir / "catalog-resolution"
    res = resolve_listening_history(store, sid, hist_path, res_dir, private_root=private_dir)
    assert res["output_counts"]["resolved_recordings"] == 1
    assert res["output_counts"]["resolved_tracks"] == 1
    assert res["conservation"]["identified_qualifying_plays"] == 1
    assert res["conservation"]["identified_observed_ms_total"] == 185000

    gen_dir, _ = load_verified_generation(res_dir, expected_snapshot_id=sid, expected_history_path=hist_path)
    recs = pq.read_table(gen_dir / "resolved_recordings.parquet").to_pylist()
    trks = pq.read_table(gen_dir / "resolved_tracks.parquet").to_pylist()
    assert len(recs) == 1
    assert len(trks) == 1
    assert recs[0]["status"] == "ambiguous"
    assert "multiple_recordings_in_rg" in recs[0]["match_method"]
    assert "multiple_artist_recordings" in recs[0]["match_method"]

    ev = evaluate_enrichment(store, sid, hist_path, res_dir, private_root=private_dir)
    assert ev["overall"]["recordings"]["play_weighted_total"] == 1
    assert ev["overall"]["artists"]["play_weighted_total"] == 1


# =============================================================================
# P0-2: DuckDB spill files must stay inside owner-only private temp dir, NEVER cwd/repo
# =============================================================================
def test_p0_2_private_duckdb_spill_containment_under_memory_pressure(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    store, sid = _build_fixture_catalog(tmp_path)
    private_dir = tmp_path / "private"
    private_dir.mkdir(mode=0o700)
    work_cwd = tmp_path / "fake_repo_cwd"
    work_cwd.mkdir()
    monkeypatch.chdir(work_cwd)

    # 25,000 synthetic recordings under 64 MiB memory cap (mirrors Astra pressure probe)
    n = 25_000
    artists = [{"id": "a1", "name": "Radiohead", "ownerId": "l1"}]
    albums = [{"id": "alb1", "artistId": "a1", "name": "Unknown album"}]
    recordings = [{"id": f"r{i}", "artistId": "a1", "name": f"PRIVATE_SECRET_TITLE_{i:05d}"} for i in range(n)]
    tracks = [{"id": f"t{i}", "artistId": "a1", "albumId": "alb1", "recordingId": f"r{i}", "name": f"PRIVATE_SECRET_TITLE_{i:05d}"} for i in range(n)]
    rows = [[1700000000000 + i * 1000, i, 200000, "", True, "likely", [f"0:{i}"], []] for i in range(n)]
    history = {
        "version": 2,
        "listeners": [{"id": "l1", "name": "Private Listener", "timeZone": "America/Los_Angeles"}],
        "accounts": [{"id": "acc1", "listenerId": "l1", "provider": "spotify"}],
        "imports": [{"id": "import-1", "accountId": "acc1", "format": "spotify-standard", "version": "1", "synthetic": True}],
        "artists": artists,
        "albums": albums,
        "recordings": recordings,
        "tracks": tracks,
        "rows": rows,
    }
    hist_path = private_dir / "history.listenome.gz"
    with gzip.open(hist_path, "wt", encoding="utf-8") as fh:
        json.dump(history, fh)

    res_dir = private_dir / "catalog-resolution"
    res = resolve_listening_history(
        store,
        sid,
        hist_path,
        res_dir,
        private_root=private_dir,
        limits=DuckDBLimits(memory_limit="64MB", max_temp_directory_size="512MB", threads=2),
    )
    assert res["output_counts"]["resolved_recordings"] == n
    # Zero files or .tmp directories created in cwd!
    assert list(work_cwd.iterdir()) == []
    # Private .duckdb-tmp directory is owner-only (0700) and run dir cleaned up
    tmp_base = private_dir / ".duckdb-tmp"
    assert tmp_base.exists()
    assert stat.S_IMODE(tmp_base.stat().st_mode) == 0o700
    assert list(tmp_base.iterdir()) == []

    # Interrupted-run cleanup removes leftover run-* directories
    stale = tmp_base / "run-interrupted123"
    stale.mkdir(mode=0o700)
    (stale / "spill.tmp").write_bytes(b"secret")
    assert cleanup_stale_temp_dirs(private_dir) == 1
    assert not stale.exists()


# =============================================================================
# P0-3 & S3/Licensing: Disjoint roots, symlink rejection, unregistered file rejection, latest-last
# =============================================================================
def test_p0_3_disjoint_roots_and_s3_allowlist_protection(tmp_path: Path) -> None:
    store, sid = _build_fixture_catalog(tmp_path)
    atomic_write_json(
        store.manifest_path(sid, "snapshot_manifest.json"),
        {"snapshot_id": sid, "state": "validated", "sources": {}},
    )

    # 1. Nested private root inside public catalog must be rejected
    nested_private = store.root / "parquet" / sid / "cc0" / "private-out"
    with pytest.raises(ValueError, match="disjoint"):
        CatalogPaths.from_args(store.root, nested_private)

    hist_path = tmp_path / "private" / "history.listenome.gz"
    hist_path.parent.mkdir(parents=True)
    with gzip.open(hist_path, "wt", encoding="utf-8") as fh:
        json.dump({"version": 2, "listeners": [], "accounts": [], "imports": [], "artists": [], "albums": [], "recordings": [], "tracks": [], "rows": []}, fh)

    with pytest.raises(ValueError, match="disjoint"):
        resolve_listening_history(store, sid, hist_path, nested_private, private_root=tmp_path / "private")

    s3 = S3CatalogStore("listenome-public", "catalog")

    # 2. Clean validated snapshot produces CC0-only plan with tier-filtered inventory and latest.json LAST
    cc0_plan = s3.plan_sync(store, sid, include_snapshots=False, include_supplementary=False)
    keys = [o.s3_key for o in cc0_plan]
    assert keys[-1] == "catalog/manifests/latest.json"
    assert any(k.endswith("table_inventory.cc0.json") for k in keys)
    assert not any("supplementary_cc_by_nc_sa" in k for k in keys)
    cc0_inv_obj = next(o for o in cc0_plan if o.s3_key.endswith("table_inventory.cc0.json"))
    cc0_inv_data = json.loads(cc0_inv_obj.local_path.read_text(encoding="utf-8"))
    assert all(t["license_tier"] == "cc0" for t in cc0_inv_data["tables"].values())

    # 3. Symlink to private parquet inside public CC0 tree MUST be rejected!
    secret_pq = tmp_path / "private" / "secret_resolved.parquet"
    pq.write_table(pa.table({"secret": ["private-data"]}), secret_pq)
    sneaky_link = store.root / "parquet" / sid / "cc0" / "core" / "leaked.parquet"
    sneaky_link.symlink_to(secret_pq)
    with pytest.raises(ValueError, match="symlink"):
        s3.plan_sync(store, sid, include_snapshots=False, include_supplementary=False)
    sneaky_link.unlink()

    # 4. Unexpected regular file inside public CC0 tree MUST be rejected!
    rogue_file = store.root / "parquet" / sid / "cc0" / "core" / "rogue.parquet"
    pq.write_table(pa.table({"secret": ["private-data"]}), rogue_file)
    with pytest.raises(ValueError, match="Unexpected unregistered file"):
        s3.plan_sync(store, sid, include_snapshots=False, include_supplementary=False)
    rogue_file.unlink()


# =============================================================================
# P1-7: Resolution generations bound to history digest, snapshot ID, and output digests
# =============================================================================
def test_p1_7_generation_binding_rejects_mismatches_and_tampering(tmp_path: Path) -> None:
    store, sid = _build_fixture_catalog(tmp_path)
    private_dir = tmp_path / "private"
    private_dir.mkdir()
    hist_path = private_dir / "history.listenome.gz"
    history = {
        "version": 2,
        "listeners": [{"id": "l1", "name": "L1", "timeZone": "America/Los_Angeles"}],
        "accounts": [{"id": "acc1", "listenerId": "l1", "provider": "spotify"}],
        "imports": [{"id": "import-1", "accountId": "acc1", "format": "spotify-standard", "version": "1", "synthetic": True}],
        "artists": [{"id": "a1", "name": "Radiohead", "ownerId": "l1"}],
        "albums": [{"id": "alb1", "artistId": "a1", "name": "Unknown album"}],
        "recordings": [{"id": "r1", "artistId": "a1", "name": "15 Step"}],
        "tracks": [{"id": "t1", "artistId": "a1", "albumId": "alb1", "recordingId": "r1", "name": "15 Step"}],
        "rows": [[1700000000000, 0, 237000, "", True, "likely", ["0:1"], []]],
    }
    with gzip.open(hist_path, "wt", encoding="utf-8") as fh:
        json.dump(history, fh)

    res_dir = private_dir / "catalog-resolution"
    resolve_listening_history(store, sid, hist_path, res_dir, private_root=private_dir)

    # Nonexistent history rejected
    with pytest.raises(FileNotFoundError):
        evaluate_enrichment(store, sid, private_dir / "missing.listenome.gz", res_dir, private_root=private_dir)

    # Different snapshot ID rejected
    with pytest.raises(ValueError, match="snapshot mismatch"):
        load_verified_generation(res_dir, expected_snapshot_id="mb-other__canon-other", expected_history_path=hist_path)

    # Modified history file rejected
    other_hist = private_dir / "other.listenome.gz"
    with gzip.open(other_hist, "wt", encoding="utf-8") as fh:
        json.dump({**history, "rows": []}, fh)
    with pytest.raises(ValueError, match="Source history digest mismatch"):
        evaluate_enrichment(store, sid, other_hist, res_dir, private_root=private_dir)

    # Tampered output parquet rejected
    gen_dir, _ = load_verified_generation(res_dir, expected_snapshot_id=sid, expected_history_path=hist_path)
    target_pq = gen_dir / "resolved_artists.parquet"
    original_bytes = target_pq.read_bytes()
    target_pq.write_bytes(original_bytes + b"tamper")
    with pytest.raises(ValueError, match="output digest mismatch"):
        evaluate_enrichment(store, sid, hist_path, res_dir, private_root=private_dir)
    with pytest.raises(ValueError, match="output digest mismatch"):
        export_artwork_hints(store, sid, res_dir, res_dir / "artwork-hints.json", history_path=hist_path, private_root=private_dir)


# =============================================================================
# P1-8 & P2-2: Snapshot verification, schema sequence, missing tables, cache invalidation, PG CSV
# =============================================================================
def test_p1_8_and_p2_2_extraction_validation_and_canonical_csv_dialect(tmp_path: Path) -> None:
    store = LocalCatalogStore(tmp_path / "catalog")
    sid = "mb-val__canon-val"

    # 1. Empty sources manifest must fail verification
    atomic_write_json(store.manifest_path(sid, "snapshot_manifest.json"), {"snapshot_id": sid, "sources": {}})
    ver_empty = verify_snapshot_checksums(store, sid)
    assert ver_empty["all_verified"] is False

    # 2. Archive with wrong checksum must fail extraction
    arch_path = store.snapshot_path("musicbrainz-fullexport", "20261216-002810", "mbdump.tar.bz2")
    real_sha = _tar_bz2(arch_path, {"SCHEMA_SEQUENCE": b"30\n", "mbdump/artist": b""})
    atomic_write_json(
        store.manifest_path(sid, "snapshot_manifest.json"),
        {
            "snapshot_id": sid,
            "sources": {
                "mb": {
                    "files": [
                        {
                            "filename": "mbdump.tar.bz2",
                            "relative_path": arch_path.relative_to(store.root).as_posix(),
                            "sha256": "0" * 64,
                            "license_tier": "cc0",
                        }
                    ]
                }
            },
        },
    )
    with pytest.raises(ValueError, match="checksum verification"):
        extract_snapshot(store, sid, min_free_disk_gib=0.0, require_all_targets=False)

    # 3. Unsupported SCHEMA_SEQUENCE=999 must fail extraction
    bad_seq_sha = _tar_bz2(arch_path, {"SCHEMA_SEQUENCE": b"999\n", "mbdump/artist": b""})
    atomic_write_json(
        store.manifest_path(sid, "snapshot_manifest.json"),
        {
            "snapshot_id": sid,
            "sources": {
                "mb": {
                    "files": [
                        {
                            "filename": "mbdump.tar.bz2",
                            "relative_path": arch_path.relative_to(store.root).as_posix(),
                            "sha256": bad_seq_sha,
                            "license_tier": "cc0",
                        }
                    ]
                }
            },
        },
    )
    with pytest.raises(ValueError, match="Unsupported MusicBrainz SCHEMA_SEQUENCE=999"):
        extract_snapshot(store, sid, min_free_disk_gib=0.0, require_all_targets=False)

    # 4. Missing required table must fail when require_all_targets=True
    atomic_write_json(
        store.manifest_path(sid, "snapshot_manifest.json"),
        {
            "snapshot_id": sid,
            "sources": {
                "mb": {
                    "files": [
                        {
                            "filename": "mbdump.tar.bz2",
                            "relative_path": arch_path.relative_to(store.root).as_posix(),
                            "sha256": real_sha,
                            "license_tier": "cc0",
                        }
                    ]
                }
            },
        },
    )
    # Restore real_sha archive content
    _tar_bz2(arch_path, {"SCHEMA_SEQUENCE": b"30\n", "mbdump/artist": b""})
    with pytest.raises(ValueError, match="missing .* required table"):
        extract_snapshot(store, sid, only_tables={"artist", "recording"}, min_free_disk_gib=0.0, require_all_targets=True)

    # 5. Archive content change invalidates cached Parquet
    row1 = b"1\ta74b1b7f-71a5-4011-9441-d0b5e4122711\tFirst Name\tFirst\t\\N\t\\N\t\\N\t\\N\t\\N\t\\N\t\\N\t\\N\t\\N\t\t0\t2026-01-01 00:00:00+00\tf\t\\N\t\\N\n"
    sha1 = _tar_bz2(arch_path, {"SCHEMA_SEQUENCE": b"30\n", "mbdump/artist": row1})
    atomic_write_json(
        store.manifest_path(sid, "snapshot_manifest.json"),
        {"snapshot_id": sid, "sources": {"mb": {"files": [{"filename": "mbdump.tar.bz2", "relative_path": arch_path.relative_to(store.root).as_posix(), "sha256": sha1, "license_tier": "cc0"}]}}},
    )
    extract_snapshot(store, sid, only_tables={"artist"}, min_free_disk_gib=0.0, require_all_targets=True)
    assert pq.read_table(store.parquet_path(sid, "cc0", "core", "artist")).to_pydict()["name"] == ["First Name"]

    row2 = b"1\ta74b1b7f-71a5-4011-9441-d0b5e4122711\tUpdated Name\tUpdated\t\\N\t\\N\t\\N\t\\N\t\\N\t\\N\t\\N\t\\N\t\\N\t\t0\t2026-01-01 00:00:00+00\tf\t\\N\t\\N\n"
    sha2 = _tar_bz2(arch_path, {"SCHEMA_SEQUENCE": b"30\n", "mbdump/artist": row2})
    atomic_write_json(
        store.manifest_path(sid, "snapshot_manifest.json"),
        {"snapshot_id": sid, "sources": {"mb": {"files": [{"filename": "mbdump.tar.bz2", "relative_path": arch_path.relative_to(store.root).as_posix(), "sha256": sha2, "license_tier": "cc0"}]}}},
    )
    extract_snapshot(store, sid, only_tables={"artist"}, min_free_disk_gib=0.0, require_all_targets=True)
    assert pq.read_table(store.parquet_path(sid, "cc0", "core", "artist")).to_pydict()["name"] == ["Updated Name"]

    # 6. P2-2: Canonical CSV preserves literal "NULL", "\\N", quoted "", and multiline fields across small block boundary
    csv_bytes = (
        'id,artist_credit_id,artist_mbids,artist_credit_name,release_mbid,release_name,'
        'recording_mbid,recording_name,combined_lookup,score\n'
        '1,1,a74b1b7f-71a5-4011-9441-d0b5e4122711,"NULL",22222222-2222-2222-2222-222222222222,"\\N",'
        '33333333-3333-3333-3333-333333333333,"",nullsong,100\n'
        '2,2,a74b1b7f-71a5-4011-9441-d0b5e4122711,"Multi\nLine\nArtist ' + ("x" * 200) + '",'
        '22222222-2222-2222-2222-222222222222,,33333333-3333-3333-3333-333333333334,"Song\nTitle",multiline,90\n'
    ).encode("utf-8")
    out_pq = tmp_path / "canon_test.parquet"
    # Tiny block_size=128 forces multiline quoted field across block boundary!
    stream_csv_to_parquet(io.BytesIO(csv_bytes), "canonical_musicbrainz_data", "test.tar.zst", out_pq, block_size=128)
    tbl = pq.read_table(out_pq).to_pydict()
    assert tbl["artist_credit_name"][0] == "NULL"
    assert tbl["release_name"][0] == r"\N"
    assert tbl["recording_name"][0] == ""
    assert "\n" in tbl["artist_credit_name"][1]
    assert tbl["recording_name"][1] == "Song\nTitle"

    # Unclassified canonical CSV table rejected
    bad_zst = store.snapshot_path("musicbrainz-canonical", "canon-1", "canon-1.tar.zst")
    bad_zst_sha = _tar_zst(bad_zst, {"unknown_table.csv": b"a,b\n1,2\n"})
    sid2 = "mb-badcanon__canon-1"
    atomic_write_json(
        store.manifest_path(sid2, "snapshot_manifest.json"),
        {"snapshot_id": sid2, "sources": {"canon": {"files": [{"filename": "canon-1.tar.zst", "relative_path": bad_zst.relative_to(store.root).as_posix(), "sha256": bad_zst_sha, "license_tier": "cc0"}]}}},
    )
    with pytest.raises(ValueError, match="Unclassified CSV"):
        extract_snapshot(store, sid2, min_free_disk_gib=0.0)


# =============================================================================
# P2-1: Corrupt complete partial quarantine, HTTP Range validation, snapshot ID profiles
# =============================================================================
def test_p2_1_corrupt_complete_partial_recovery_and_range_validation(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    payload = b"0123456789abcdefghijklmnopqrstuvwxyz" * 10
    good_sha = hashlib.sha256(payload).hexdigest()
    dest = tmp_path / "archive.tar.bz2"
    part = tmp_path / "archive.tar.bz2.part"

    # Write a corrupt partial of the EXACT expected total size!
    part.write_bytes(b"X" * len(payload))
    get_requests: list[dict[str, str]] = []

    class FakeResp:
        def __init__(self, status: int, body: bytes, headers: dict[str, str]) -> None:
            self.status = status
            self._buf = io.BytesIO(body)
            self.headers = headers

        def read(self, n: int = -1) -> bytes:
            return self._buf.read(n)

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    def fake_urlopen(req: urllib.request.Request, timeout: int = 30):
        if req.get_method() == "HEAD":
            return FakeResp(200, b"", {"Content-Length": str(len(payload))})
        get_requests.append(dict(req.header_items()))
        return FakeResp(200, payload, {"Content-Length": str(len(payload))})

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)

    rec = download_file_resumable(
        "https://example.test/archive.tar.bz2",
        dest,
        expected_sha256=good_sha,
        retry_backoff_seconds=0.0,
    )
    assert rec["verified"] is True
    assert dest.read_bytes() == payload
    assert len(get_requests) == 1
    assert len(rec["quarantined_partials"]) == 1

    # Re-running preserves already-verified file with zero GET requests
    rec2 = download_file_resumable(
        "https://example.test/archive.tar.bz2",
        dest,
        expected_sha256=good_sha,
        retry_backoff_seconds=0.0,
    )
    assert rec2["reused_existing"] is True
    assert len(get_requests) == 1

    # Inclusion profile distinguishes snapshot IDs
    full_id = build_snapshot_id("20261216-002810", "musicbrainz-canonical-dump-20261217-080002")
    core_only_id = build_snapshot_id(
        "20261216-002810",
        "musicbrainz-canonical-dump-20261217-080002",
        include_derived=False,
        include_caa=False,
        include_canonical=False,
    )
    assert full_id != core_only_id
    assert "profile-core" in core_only_id
