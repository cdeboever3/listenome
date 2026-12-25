"""Permanent adversarial regression tests reproducing every finding from Astra's second independent audit.

Covers:
- P0-A..P0-D: symlink escapes in resolution generations, repo/outside-root writes, symlinked output
  overwriting source history, symlinked download `.part` overwriting victim, and disabled S3 sync.
- P1-F & P1-G: profile archive completeness, mandatory SCHEMA_SEQUENCE, blocking incomplete/interrupted/
  selective extraction promotion, `latest.json` lifecycle & legacy reconciliation, and catalog-fingerprint
  invalidation on manifest or Parquet mutation.
- P1-A..P1-D, P1-H, P2-A, P2-B: conflicting strong identifiers, homonym artist MBID vs child MBIDs,
  duplicate `l_recording_url` pairs, live recording vs plain track name, partial canonical-family collapse,
  duration >=3 mode + strict majority + full-play requirement, SQL/Python version-qualifier parity,
  multi-artist collaboration credits, artist-confidence ceiling, placeholder album artwork exclusion,
  and CSV fallback NULL parity.
- P1-E & P2-C: separated identifier-free vs provider-assisted masked benchmarks, strict exact-identity vs
  canonical-family scoring, non-circular duration concordance, independent per-namespace raw baselines,
  and stratified artist/album/recording manual audit protocol.
"""

from __future__ import annotations

import bz2
import gzip
import hashlib
import io
import json
import os
import tarfile
import urllib.request
from pathlib import Path
from typing import Any

import duckdb
import pyarrow.parquet as pq
import pytest

from catalog import cli
from catalog import download as download_mod
from catalog.artwork_hints import export_artwork_hints
from catalog.config import CatalogPaths
from catalog.download import (
    UnsafeDownloadPathError,
    _open_part_nofollow,
    download_file_resumable,
    reconcile_legacy_snapshot_manifest,
    verify_snapshot_checksums,
)
from catalog.duckdb_catalog import build_duckdb_catalog
from catalog.evaluate import evaluate_enrichment
from catalog.extract import extract_snapshot, stream_csv_to_parquet
from catalog.generations import load_verified_generation
from catalog.normalize import version_qualifiers
from catalog.resolve import _sql_version_qualifiers, resolve_listening_history
from catalog.storage import (
    REPO_ROOT,
    LocalCatalogStore,
    S3CatalogStore,
    atomic_write_json,
    compute_catalog_fingerprint,
    ensure_not_inside_repo,
    ensure_safe_private_output_file,
    validate_disjoint_roots,
)
from tests.catalog.test_entity_resolution import _build_fixture_catalog, _write_canonical_table, _write_mb_table


def _save_hist(path: Path, history: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if str(path).endswith(".gz"):
        with gzip.open(path, "wt", encoding="utf-8") as fh:
            json.dump(history, fh)
    else:
        path.write_text(json.dumps(history), encoding="utf-8")


def _base_history(
    *,
    artists: list[dict[str, Any]],
    albums: list[dict[str, Any]],
    recordings: list[dict[str, Any]],
    tracks: list[dict[str, Any]],
    rows: list[list[Any]],
    provider: str = "spotify",
) -> dict[str, Any]:
    return {
        "version": 2,
        "listeners": [{"id": "l1", "name": "Listener One", "timeZone": "UTC"}],
        "accounts": [{"id": "acc1", "listenerId": "l1", "provider": provider}],
        "imports": [{"id": "imp1", "accountId": "acc1", "format": "test", "version": "1", "synthetic": True}],
        "artists": artists,
        "albums": albums,
        "recordings": recordings,
        "tracks": tracks,
        "rows": rows,
    }


def _make_tar_bz2(dest: Path, members: dict[str, bytes]) -> str:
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


# =============================================================================
# P0-A..P0-D: Filesystem, Symlink, Overwrite & S3 Safety
# =============================================================================
def test_p0_a_symlink_inside_out_dir_generations_cannot_write_into_public_catalog(tmp_path: Path) -> None:
    store, sid = _build_fixture_catalog(tmp_path)
    priv = tmp_path / "private"
    priv.mkdir()
    hist_path = priv / "history.listenome.gz"
    _save_hist(
        hist_path,
        _base_history(
            artists=[{"id": "a1", "name": "Radiohead", "ownerId": "l1"}],
            albums=[{"id": "alb1", "artistId": "a1", "name": "In Rainbows"}],
            recordings=[{"id": "r1", "artistId": "a1", "name": "15 Step"}],
            tracks=[{"id": "t1", "artistId": "a1", "albumId": "alb1", "recordingId": "r1", "name": "15 Step"}],
            rows=[[1700000000000, 0, 237000, "", True, "likely", ["0:1"], []]],
        ),
    )

    out_dir = priv / "linked"
    out_dir.mkdir()
    public_target = store.root / "generations"
    public_target.mkdir()
    (out_dir / "generations").symlink_to(public_target)

    with pytest.raises(ValueError, match="symlink"):
        resolve_listening_history(store, sid, hist_path, out_dir, private_root=priv)
    # Zero files leaked into public catalog!
    assert list(public_target.iterdir()) == []


def test_p0_b_and_c_artwork_hints_rejects_repo_writes_symlinks_and_protected_overwrites(tmp_path: Path) -> None:
    store, sid = _build_fixture_catalog(tmp_path)
    priv = tmp_path / "private"
    priv.mkdir()
    hist_path = priv / "history.listenome.gz"
    _save_hist(
        hist_path,
        _base_history(
            artists=[{"id": "a1", "name": "Radiohead", "ownerId": "l1"}],
            albums=[{"id": "alb1", "artistId": "a1", "name": "In Rainbows", "identifiers": {"musicbrainz": "e95dfc91-ed85-47b3-a870-6844dbdc39fa"}}],
            recordings=[{"id": "r1", "artistId": "a1", "name": "15 Step"}],
            tracks=[{"id": "t1", "artistId": "a1", "albumId": "alb1", "recordingId": "r1", "name": "15 Step"}],
            rows=[[1700000000000, 0, 237000, "", True, "likely", ["0:1"], []]],
        ),
    )
    res_dir = priv / "catalog-resolution"
    resolve_listening_history(store, sid, hist_path, res_dir, private_root=priv)
    orig_hist_bytes = hist_path.read_bytes()

    # 1. Writing inside the Git repository MUST fail!
    repo_target = REPO_ROOT / "public" / "unsafe-test-hints.json"
    with pytest.raises(ValueError, match="physically contained|Git repository"):
        export_artwork_hints(store, sid, res_dir, repo_target, history_path=hist_path, private_root=priv)
    assert not repo_target.exists()

    # 2. Writing outside private_root MUST fail!
    outside_target = tmp_path / "outside" / "hints.json"
    with pytest.raises(ValueError, match="physically contained"):
        export_artwork_hints(store, sid, res_dir, outside_target, history_path=hist_path, private_root=priv)
    assert not outside_target.exists()

    # 3. Symlinked output_path pointing to source history MUST fail without touching source history!
    sym_dest = priv / "hint-link.json"
    sym_dest.symlink_to(hist_path)
    with pytest.raises(ValueError, match="symlink"):
        export_artwork_hints(store, sid, res_dir, sym_dest, history_path=hist_path, private_root=priv)
    assert hist_path.read_bytes() == orig_hist_bytes

    # 4. Direct overwrite of source history, current-generation.json, or generations/ file MUST fail!
    with pytest.raises(ValueError, match="protected"):
        export_artwork_hints(store, sid, res_dir, hist_path, history_path=hist_path, private_root=priv)
    with pytest.raises(ValueError, match="protected"):
        export_artwork_hints(store, sid, res_dir, res_dir / "current-generation.json", history_path=hist_path, private_root=priv)
    with pytest.raises(ValueError, match="generations"):
        export_artwork_hints(store, sid, res_dir, res_dir / "generations" / "evil.json", history_path=hist_path, private_root=priv)
    assert hist_path.read_bytes() == orig_hist_bytes


def test_p0_d_download_rejects_symlinked_part_dest_and_parent(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    priv = tmp_path / "private"
    priv.mkdir()
    victim = priv / "victim.dat"
    victim.write_bytes(b"original-secret")

    cat = tmp_path / "catalog"
    cat.mkdir()
    dest = cat / "archive.tar.bz2"
    part = cat / "archive.tar.bz2.part"
    part.symlink_to(victim)

    def fail_if_called(*args, **kwargs):
        raise AssertionError("Network should never be called when .part is a symlink!")

    monkeypatch.setattr(urllib.request, "urlopen", fail_if_called)

    with pytest.raises(ValueError, match="symlink"):
        download_file_resumable("https://example.test/archive.tar.bz2", dest, retry_backoff_seconds=0.0)
    assert victim.read_bytes() == b"original-secret"
    assert not dest.exists()


def test_p0_d_s3_sync_and_remote_catalog_explicitly_disabled(tmp_path: Path) -> None:
    store = LocalCatalogStore(tmp_path / "catalog")
    s3 = S3CatalogStore("test-bucket", "prefix")
    with pytest.raises(RuntimeError, match="disabled and deferred"):
        s3.plan_sync(store, "mb-x__canon-x")
    with pytest.raises(RuntimeError, match="disabled and deferred"):
        s3.execute_sync([], dry_run=True)
    with pytest.raises(SystemExit, match="disabled and deferred"):
        cli.main(["--catalog-dir", str(tmp_path / "catalog"), "--private-dir", str(tmp_path / "private"), "sync-s3", "--bucket", "test-bucket"])
    with pytest.raises(SystemExit, match="disabled and deferred"):
        cli.main(["--catalog-dir", str(tmp_path / "catalog"), "--private-dir", str(tmp_path / "private"), "build-db", "--s3-bucket", "test-bucket"])


# =============================================================================
# P1-F & P1-G: Catalog Validation, Schema Sequence, Completeness, Lifecycle, Fingerprint
# =============================================================================
def test_p1_f_incomplete_profile_missing_schema_seq_interrupted_extraction_and_lifecycle(tmp_path: Path) -> None:
    store = LocalCatalogStore(tmp_path / "catalog")
    sid = "mb-val2__canon-val2"
    arch = store.snapshot_path("musicbrainz-fullexport", "20261216-002810", "mbdump.tar.bz2")

    # 1. Missing SCHEMA_SEQUENCE MUST fail extraction
    no_seq_sha = _make_tar_bz2(arch, {"mbdump/artist": b""})
    atomic_write_json(
        store.manifest_path(sid, "snapshot_manifest.json"),
        {
            "snapshot_id": sid,
            "state": "acquired",
            "inclusion_profile": {"core": True, "derived": False, "caa": False, "canonical": False},
            "sources": {
                "musicbrainz_fullexport": {
                    "files": [
                        {
                            "filename": "mbdump.tar.bz2",
                            "relative_path": arch.relative_to(store.root).as_posix(),
                            "sha256": no_seq_sha,
                            "license_tier": "cc0",
                        }
                    ]
                }
            },
        },
    )
    with pytest.raises(ValueError, match="Missing required SCHEMA_SEQUENCE"):
        extract_snapshot(store, sid, only_tables={"artist"}, min_free_disk_gib=0.0, require_all_targets=False)

    # 2. Inclusion profile declares derived+caa+canonical but manifest only lists mbdump.tar.bz2 -> FAILS verify!
    ok_sha = _make_tar_bz2(arch, {"SCHEMA_SEQUENCE": b"31\n", "REPLICATION_SEQUENCE": b"191282\n", "mbdump/artist": b""})
    atomic_write_json(
        store.manifest_path(sid, "snapshot_manifest.json"),
        {
            "snapshot_id": sid,
            "state": "acquired",
            "inclusion_profile": {"core": True, "derived": True, "caa": True, "canonical": True},
            "sources": {
                "musicbrainz_fullexport": {
                    "files": [
                        {
                            "filename": "mbdump.tar.bz2",
                            "relative_path": arch.relative_to(store.root).as_posix(),
                            "sha256": ok_sha,
                            "license_tier": "cc0",
                        }
                    ]
                }
            },
        },
    )
    ver = verify_snapshot_checksums(store, sid)
    assert ver["all_verified"] is False
    assert any(f.get("reason") == "missing_required_archive_for_inclusion_profile" for f in ver["files"])

    # 3. Interrupted extraction (writes 1 table `artist`, then fails on missing required core tables)
    #    MUST NOT be promoted to validated or latest.json by build_duckdb_catalog!
    atomic_write_json(
        store.manifest_path(sid, "snapshot_manifest.json"),
        {
            "snapshot_id": sid,
            "state": "acquired",
            "inclusion_profile": {"core": True, "derived": False, "caa": False, "canonical": False},
            "sources": {
                "musicbrainz_fullexport": {
                    "files": [
                        {
                            "filename": "mbdump.tar.bz2",
                            "relative_path": arch.relative_to(store.root).as_posix(),
                            "sha256": ok_sha,
                            "license_tier": "cc0",
                        }
                    ]
                }
            },
        },
    )
    with pytest.raises(ValueError, match="missing .* required table"):
        extract_snapshot(store, sid, min_free_disk_gib=0.0, require_all_targets=True)
    with pytest.raises(ValueError, match="incomplete|partial"):
        build_duckdb_catalog(store, sid)
    assert not store.latest_manifest_path().exists()

    # 4. Selective extraction requesting a missing table (`recording`) MUST fail!
    with pytest.raises(ValueError, match="missing|not found"):
        extract_snapshot(store, sid, only_tables={"recording"}, min_free_disk_gib=0.0, require_all_targets=False)

    # 5. Selective extraction of present table (`artist`) marks state='extracted_partial', extraction_complete=False
    ext_part = extract_snapshot(store, sid, only_tables={"artist"}, min_free_disk_gib=0.0, require_all_targets=False)
    assert ext_part["state"] == "extracted_partial"
    assert ext_part["extraction_complete"] is False
    with pytest.raises(ValueError, match="incomplete|partial"):
        build_duckdb_catalog(store, sid)
    assert not store.latest_manifest_path().exists()

    # 6. Lifecycle pointer selection & legacy manifest reconciliation
    store.write_latest_snapshot_id("old-validated")
    store.write_latest_acquired_snapshot_id("new-acquired")
    assert store.read_latest_snapshot_id() == "old-validated"
    assert store.read_latest_snapshot_id(allow_acquired_fallback=True) == "new-acquired"

    # Legacy manifest without state / inclusion_profile + unvalidated latest.json
    legacy_store = LocalCatalogStore(tmp_path / "legacy_catalog")
    l_sid = "mb-20261216-002810__canon-none"
    l_arch = legacy_store.snapshot_path("musicbrainz-fullexport", "20261216-002810", "mbdump.tar.bz2")
    l_sha = _make_tar_bz2(l_arch, {"SCHEMA_SEQUENCE": b"31\n", "REPLICATION_SEQUENCE": b"191282\n", "mbdump/artist": b""})
    atomic_write_json(
        legacy_store.manifest_path(l_sid, "snapshot_manifest.json"),
        {
            "pipeline_schema_version": 1,
            "snapshot_id": l_sid,
            "sources": {
                "musicbrainz_fullexport": {
                    "files": [
                        {
                            "filename": "mbdump.tar.bz2",
                            "relative_path": l_arch.relative_to(legacy_store.root).as_posix(),
                            "sha256": l_sha,
                            "license_tier": "cc0",
                        }
                    ]
                }
            },
        },
    )
    # Pre-M4.9A latest.json lacked state='validated'
    atomic_write_json(legacy_store.latest_manifest_path(), {"snapshot_id": l_sid, "updated_at_utc": "2026-12-24T00:00:00Z"})
    assert legacy_store.read_latest_snapshot_id() is None  # Unvalidated legacy pointer NOT trusted!
    rec = reconcile_legacy_snapshot_manifest(legacy_store, l_sid)
    assert rec["state"] == "acquired"
    assert rec["removed_unvalidated_latest_pointer"] is True
    assert not legacy_store.latest_manifest_path().exists()
    assert legacy_store.read_latest_snapshot_id(allow_acquired_fallback=True) == l_sid


def test_p1_g_catalog_fingerprint_invalidates_stale_evaluation_and_hints(tmp_path: Path) -> None:
    store, sid = _build_fixture_catalog(tmp_path)
    atomic_write_json(
        store.manifest_path(sid, "snapshot_manifest.json"),
        {"snapshot_id": sid, "state": "validated_partial", "sources": {}},
    )
    priv = tmp_path / "private"
    hist_path = priv / "history.listenome.gz"
    _save_hist(
        hist_path,
        _base_history(
            artists=[{"id": "a1", "name": "Radiohead", "ownerId": "l1"}],
            albums=[{"id": "alb1", "artistId": "a1", "name": "In Rainbows", "identifiers": {"musicbrainz": "e95dfc91-ed85-47b3-a870-6844dbdc39fa"}}],
            recordings=[{"id": "r1", "artistId": "a1", "name": "15 Step"}],
            tracks=[{"id": "t1", "artistId": "a1", "albumId": "alb1", "recordingId": "r1", "name": "15 Step"}],
            rows=[[1700000000000, 0, 237000, "", True, "likely", ["0:1"], []]],
        ),
    )
    res_dir = priv / "catalog-resolution"
    resolve_listening_history(store, sid, hist_path, res_dir, private_root=priv)

    # Mutate snapshot_manifest.json -> catalog_fingerprint changes -> evaluate & export_artwork_hints MUST fail!
    sm_path = store.manifest_path(sid, "snapshot_manifest.json")
    sm = json.loads(sm_path.read_text(encoding="utf-8"))
    sm["mutated"] = True
    atomic_write_json(sm_path, sm)

    with pytest.raises(ValueError, match="Catalog fingerprint mismatch"):
        evaluate_enrichment(store, sid, hist_path, res_dir, private_root=priv)
    with pytest.raises(ValueError, match="Catalog fingerprint mismatch"):
        export_artwork_hints(store, sid, res_dir, res_dir / "artwork-hints.json", history_path=hist_path, private_root=priv)


# =============================================================================
# P1-A..P1-D, P1-H, P2-A, P2-B: Entity-Resolution Semantics
# =============================================================================
def test_p1_a_conflicting_strong_identifiers_abstain(tmp_path: Path) -> None:
    store, sid = _build_fixture_catalog(tmp_path)
    priv = tmp_path / "private"
    hist_path = priv / "history.listenome.gz"
    _save_hist(
        hist_path,
        _base_history(
            artists=[{"id": "a1", "name": "Radiohead", "ownerId": "l1"}],
            albums=[{"id": "alb1", "artistId": "a1", "name": "Unknown album"}],
            recordings=[
                {
                    "id": "r1",
                    "artistId": "a1",
                    "name": "15 Step",
                    "identifiers": {
                        "musicbrainz": "c0000001-0000-0000-0000-000000000001",  # 15 Step
                        "spotify": "spotify:track:2fuCquhmrzHpu5xcA1ci9x",      # Spotify Track (DIFFERENT!)
                        "isrc": "USRC17607839",                                 # ISRC Song (DIFFERENT!)
                    },
                }
            ],
            tracks=[{"id": "t1", "artistId": "a1", "albumId": "alb1", "recordingId": "r1", "name": "15 Step"}],
            rows=[[1700000000000, 0, 237000, "", True, "likely", ["0:1"], []]],
        ),
    )
    res_dir = priv / "catalog-resolution"
    resolve_listening_history(store, sid, hist_path, res_dir, private_root=priv)
    gen_dir, _ = load_verified_generation(res_dir, expected_snapshot_id=sid, expected_history_path=hist_path)

    art = pq.read_table(gen_dir / "resolved_artists.parquet").to_pylist()[0]
    rec = pq.read_table(gen_dir / "resolved_recordings.parquet").to_pylist()[0]
    assert art["match_method"] != "spotify_track_artist_crosswalk"
    assert rec["status"] == "conflicting"
    assert rec["match_method"] == "strong_identifier_conflict"
    assert rec["resolved_recording_mbid"] is None
    assert rec["canonical_recording_mbid"] is None


def test_p1_b_homonym_name_cannot_override_contradictory_artist_mbid(tmp_path: Path) -> None:
    store, sid = _build_fixture_catalog(tmp_path)
    priv = tmp_path / "private"
    hist_path = priv / "history.listenome.gz"
    # Artist "Aurora" carries UK trance duo MBID (...1113), while album & recording belong to Norwegian singer (...1112)!
    _save_hist(
        hist_path,
        _base_history(
            artists=[{"id": "a1", "name": "Aurora", "ownerId": "l1", "identifiers": {"musicbrainz": "11111111-1111-1111-1111-111111111113"}}],
            albums=[{"id": "alb1", "artistId": "a1", "name": "All My Demons", "identifiers": {"musicbrainz": "e9b0f69e-ee3d-36ed-8c12-f8ee65f87e47"}}],
            recordings=[{"id": "r1", "artistId": "a1", "name": "Runaway", "identifiers": {"musicbrainz": "c0000001-0000-0000-0000-000000000003"}}],
            tracks=[{"id": "t1", "artistId": "a1", "albumId": "alb1", "recordingId": "r1", "name": "Runaway"}],
            rows=[[1700000000000, 0, 248000, "", True, "likely", ["0:1"], []]],
        ),
    )
    res_dir = priv / "catalog-resolution"
    resolve_listening_history(store, sid, hist_path, res_dir, private_root=priv)
    gen_dir, _ = load_verified_generation(res_dir, expected_snapshot_id=sid, expected_history_path=hist_path)

    art = pq.read_table(gen_dir / "resolved_artists.parquet").to_pylist()[0]
    alb = pq.read_table(gen_dir / "resolved_albums.parquet").to_pylist()[0]
    rec = pq.read_table(gen_dir / "resolved_recordings.parquet").to_pylist()[0]
    assert art["status"] == "conflicting"
    assert alb["status"] == "conflicting"
    assert rec["status"] == "conflicting"


def test_p1_c_duplicate_url_links_deduplicated_without_cardinality_crash(tmp_path: Path) -> None:
    store, sid = _build_fixture_catalog(tmp_path)
    inv_path = store.manifest_path(sid, "table_inventory.json")
    inv = json.loads(inv_path.read_text(encoding="utf-8"))
    # Insert TWO l_recording_url rows linking recording 1003 to the same Spotify URL 50!
    _write_mb_table(
        store, sid, "l_recording_url",
        [
            {"id": 1, "link": 1, "entity0": 1003, "entity1": 50},
            {"id": 2, "link": 2, "entity0": 1003, "entity1": 50},
        ],
        inv["tables"],
    )
    atomic_write_json(inv_path, inv)
    build_duckdb_catalog(store, sid, materialize_indexes=True, allow_incomplete=True)

    priv = tmp_path / "private"
    hist_path = priv / "history.listenome.gz"
    _save_hist(
        hist_path,
        _base_history(
            artists=[{"id": "a1", "name": "Radiohead", "ownerId": "l1"}],
            albums=[{"id": "alb1", "artistId": "a1", "name": "Unknown album"}],
            recordings=[{"id": "r1", "artistId": "a1", "name": "Spotify Track", "identifiers": {"spotify": "spotify:track:2fuCquhmrzHpu5xcA1ci9x"}}],
            tracks=[{"id": "t1", "artistId": "a1", "albumId": "alb1", "recordingId": "r1", "name": "Spotify Track"}],
            rows=[[1700000000000, 0, 200000, "", True, "likely", ["0:1"], []]],
        ),
    )
    res_dir = priv / "catalog-resolution"
    res = resolve_listening_history(store, sid, hist_path, res_dir, private_root=priv)
    assert res["output_counts"]["resolved_recordings"] == 1


def test_p1_d_live_rec_vs_plain_track_partial_canonical_and_duration_thresholds(tmp_path: Path) -> None:
    store = LocalCatalogStore(tmp_path / "catalog")
    sid = "mb-p1d__canon-p1d"
    inv: dict[str, Any] = {}

    _write_mb_table(store, sid, "artist", [{"id": 1, "gid": "a0000001-0000-0000-0000-000000000001", "name": "Radiohead", "sort_name": "Radiohead", "ended": False}], inv)
    _write_mb_table(store, sid, "artist_gid_redirect", [], inv)
    _write_mb_table(store, sid, "artist_credit", [{"id": 1, "name": "Radiohead", "artist_count": 1}], inv)
    _write_mb_table(store, sid, "artist_credit_name", [{"artist_credit": 1, "position": 0, "artist": 1, "name": "Radiohead"}], inv)
    _write_mb_table(store, sid, "release_status", [{"id": 1, "name": "Official"}], inv)
    _write_mb_table(store, sid, "release_group_primary_type", [{"id": 1, "name": "Album"}], inv)
    _write_mb_table(store, sid, "release_group", [{"id": 10, "gid": "b0000001-0000-0000-0000-000000000010", "name": "In Rainbows", "artist_credit": 1, "type": 1}], inv)
    _write_mb_table(store, sid, "release", [{"id": 100, "gid": "c0000001-0000-0000-0000-000000000100", "name": "In Rainbows", "artist_credit": 1, "release_group": 10, "status": 1}], inv)
    _write_mb_table(store, sid, "release_gid_redirect", [], inv)
    _write_mb_table(store, sid, "medium", [{"id": 200, "release": 100, "position": 1}], inv)
    _write_mb_table(
        store, sid, "recording",
        [
            # 1. Recording is "(Live)" while track title is plain "Studio Track"!
            {"id": 1000, "gid": "d0000001-0000-0000-0000-000000001000", "name": "Studio Track (Live)", "artist_credit": 1, "length": 237000, "video": False},
            # 2. Two competing recordings where ONLY 1001 has a canonical redirect and 1002 has NULL!
            {"id": 1001, "gid": "d0000001-0000-0000-0000-000000001001", "name": "Partial Canon", "artist_credit": 1, "length": 65000, "video": False},
            {"id": 1002, "gid": "d0000001-0000-0000-0000-000000001002", "name": "Partial Canon", "artist_credit": 1, "length": 237000, "video": False},
            # 3. Two competing recordings for ambiguous-completion duration test (3x 237s with completion='unknown')
            {"id": 1003, "gid": "d0000001-0000-0000-0000-000000001003", "name": "Unknown Comp", "artist_credit": 1, "length": 180000, "video": False},
            {"id": 1004, "gid": "d0000001-0000-0000-0000-000000001004", "name": "Unknown Comp", "artist_credit": 1, "length": 237000, "video": False},
        ],
        inv,
    )
    _write_mb_table(store, sid, "recording_gid_redirect", [], inv)
    _write_mb_table(
        store, sid, "track",
        [
            {"id": 300, "gid": "e0000001-0000-0000-0000-000000000300", "recording": 1000, "medium": 200, "position": 1, "name": "Studio Track", "artist_credit": 1, "length": 237000},
            {"id": 301, "gid": "e0000001-0000-0000-0000-000000000301", "recording": 1001, "medium": 200, "position": 2, "name": "Partial Canon", "artist_credit": 1, "length": 65000},
            {"id": 302, "gid": "e0000001-0000-0000-0000-000000000302", "recording": 1002, "medium": 200, "position": 3, "name": "Partial Canon", "artist_credit": 1, "length": 237000},
            {"id": 303, "gid": "e0000001-0000-0000-0000-000000000303", "recording": 1003, "medium": 200, "position": 4, "name": "Unknown Comp", "artist_credit": 1, "length": 180000},
            {"id": 304, "gid": "e0000001-0000-0000-0000-000000000304", "recording": 1004, "medium": 200, "position": 5, "name": "Unknown Comp", "artist_credit": 1, "length": 237000},
        ],
        inv,
    )
    _write_canonical_table(
        store, sid, "canonical_recording_redirect",
        {
            "recording_mbid": ["d0000001-0000-0000-0000-000000001001"],
            "canonical_recording_mbid": ["d0000001-0000-0000-0000-000000001001"],
            "canonical_release_mbid": ["c0000001-0000-0000-0000-000000000100"],
        },
        inv,
    )
    # Include canonical_musicbrainz_data with a clean CSV recording_name ("Studio Track") pointing to
    # the live mb_core.recording 1000 ("Studio Track (Live)") so canonical fallback is exercised too!
    _write_canonical_table(
        store, sid, "canonical_musicbrainz_data",
        {
            "id": [1],
            "artist_credit_id": [1],
            "artist_mbids": ["{a0000001-0000-0000-0000-000000000001}"],
            "artist_credit_name": ["Radiohead"],
            "release_mbid": ["c0000001-0000-0000-0000-000000000100"],
            "release_name": ["In Rainbows"],
            "recording_mbid": ["d0000001-0000-0000-0000-000000001000"],
            "recording_name": ["Studio Track"],
            "combined_lookup": ["radioheadstudiotrack"],
            "score": [100],
            "year": [2007],
        },
        inv,
    )
    atomic_write_json(store.manifest_path(sid, "table_inventory.json"), {"snapshot_id": sid, "tables": inv})
    build_duckdb_catalog(store, sid, materialize_indexes=False, allow_incomplete=True)

    priv = tmp_path / "private"
    hist_path = priv / "history.listenome.gz"
    _save_hist(
        hist_path,
        _base_history(
            artists=[{"id": "a1", "name": "Radiohead", "ownerId": "l1"}],
            albums=[{"id": "alb1", "artistId": "a1", "name": "In Rainbows", "identifiers": {"musicbrainz": "c0000001-0000-0000-0000-000000000100"}}],
            recordings=[
                {"id": "r-live", "artistId": "a1", "name": "Studio Track"},
                {"id": "r-partial", "artistId": "a1", "name": "Partial Canon"},
                {"id": "r-unkcomp", "artistId": "a1", "name": "Unknown Comp"},
            ],
            tracks=[
                {"id": "t1", "artistId": "a1", "albumId": "alb1", "recordingId": "r-live", "name": "Studio Track"},
                {"id": "t2", "artistId": "a1", "albumId": "alb1", "recordingId": "r-partial", "name": "Partial Canon"},
                {"id": "t3", "artistId": "a1", "albumId": "alb1", "recordingId": "r-unkcomp", "name": "Unknown Comp"},
            ],
            rows=[
                [1700000000000, 0, 237000, "", True, "likely", ["0:1"], []],
                # 2 plays of 65s + 1 play of 237s -> NOT >=3 of mode AND contradicted by 237s max!
                [1700000001000, 1, 65000, "", True, "likely", ["0:2"], []],
                [1700000002000, 1, 65000, "", True, "likely", ["0:3"], []],
                [1700000003000, 1, 237000, "", True, "likely", ["0:4"], []],
                # 3 plays of 237s but completion='unknown' (no reliable full-play evidence!)
                [1700000004000, 2, 237000, "", True, "unknown", ["0:5"], []],
                [1700000005000, 2, 237000, "", True, "unknown", ["0:6"], []],
                [1700000006000, 2, 237000, "", True, "unknown", ["0:7"], []],
            ],
        ),
    )

    res_dir = priv / "catalog-resolution"
    resolve_listening_history(store, sid, hist_path, res_dir, private_root=priv)
    gen_dir, _ = load_verified_generation(res_dir, expected_snapshot_id=sid, expected_history_path=hist_path)
    rec = {r["local_recording_id"]: r for r in pq.read_table(gen_dir / "resolved_recordings.parquet").to_pylist()}

    # 1. Plain title MUST NOT match "(Live)" recording even when track title & canonical CSV name are plain!
    assert rec["r-live"]["status"] == "unresolved"
    assert rec["r-live"]["canonical_recording_mbid"] is None
    # 2. 65s/65s/237s + partial canonical mapping MUST stay ambiguous!
    assert rec["r-partial"]["status"] == "ambiguous"
    assert rec["r-partial"]["supported_observed_length_ms"] is None
    assert rec["r-partial"]["resolved_recording_mbid"] is None
    assert rec["r-partial"]["canonical_recording_mbid"] is None
    # 3. 3x 237s with completion='unknown' (no full-play evidence) MUST stay ambiguous!
    assert rec["r-unkcomp"]["status"] == "ambiguous"
    assert rec["r-unkcomp"]["has_full_play_evidence"] is False


def test_p2_b_python_and_sql_version_qualifier_parity_and_radio_edit(tmp_path: Path) -> None:
    samples = [
        "15 Step",
        "15 Step (Radio Edit)",
        "15 Step (Radio  Edit)",
        "15 Step (A Cappella)",
        "15 Step (Acapella)",
        "15 Step (Extended Mix)",
        "15 Step (Club Mix)",
        "15 Step (Live Radio Edit)",
        "15 Step (Acoustic Demo Remix)",
    ]
    con = duckdb.connect(":memory:")
    try:
        for title in samples:
            py_val = "|".join(sorted(version_qualifiers(title)))
            sql_val = con.execute(f"SELECT {_sql_version_qualifiers('?')}", [title]).fetchone()[0]
            assert sql_val == py_val, f"Mismatch for {title!r}: py={py_val!r}, sql={sql_val!r}"
    finally:
        con.close()

    # End-to-end Radio Edit MBID verification (previously failed as recording_mbid_version_conflict!)
    store, sid = _build_fixture_catalog(tmp_path)
    inv_path = store.manifest_path(sid, "table_inventory.json")
    inv = json.loads(inv_path.read_text(encoding="utf-8"))
    _write_mb_table(
        store, sid, "recording",
        [{"id": 1000, "gid": "c0000001-0000-0000-0000-000000000001", "name": "15 Step (Radio Edit)", "artist_credit": 1, "length": 200000, "video": False}],
        inv["tables"],
    )
    atomic_write_json(inv_path, inv)
    build_duckdb_catalog(store, sid, materialize_indexes=True, allow_incomplete=True)

    priv = tmp_path / "private"
    hist_path = priv / "history.listenome.gz"
    _save_hist(
        hist_path,
        _base_history(
            artists=[{"id": "a1", "name": "Radiohead", "ownerId": "l1"}],
            albums=[{"id": "alb1", "artistId": "a1", "name": "Unknown album"}],
            recordings=[{"id": "r1", "artistId": "a1", "name": "15 Step (Radio Edit)", "identifiers": {"musicbrainz": "c0000001-0000-0000-0000-000000000001"}}],
            tracks=[{"id": "t1", "artistId": "a1", "albumId": "alb1", "recordingId": "r1", "name": "15 Step (Radio Edit)"}],
            rows=[[1700000000000, 0, 200000, "", True, "likely", ["0:1"], []]],
        ),
    )
    res_dir = priv / "catalog-resolution"
    resolve_listening_history(store, sid, hist_path, res_dir, private_root=priv)
    gen_dir, _ = load_verified_generation(res_dir, expected_snapshot_id=sid, expected_history_path=hist_path)
    rec = pq.read_table(gen_dir / "resolved_recordings.parquet").to_pylist()[0]
    assert rec["status"] == "verified"
    assert rec["match_method"] == "mbid_recording_exact"


def test_p1_h_collaboration_credit_alias_ceiling_and_placeholder_artwork_exclusion(tmp_path: Path) -> None:
    store, sid = _build_fixture_catalog(tmp_path)
    inv_path = store.manifest_path(sid, "table_inventory.json")
    inv = json.loads(inv_path.read_text(encoding="utf-8"))
    # Give "Best Of Radiohead" multi-artist collaboration credit 7 ("Radiohead & Miro Lane", artist_count=2)
    _write_mb_table(
        store, sid, "release_group",
        [
            {"id": 10, "gid": "6e335887-60ba-38f0-95af-fae7774336bf", "name": "In Rainbows", "artist_credit": 1, "type": 1},
            {"id": 13, "gid": "6e335887-60ba-38f0-95af-fae7774336b4", "name": "Best Of Radiohead", "artist_credit": 7, "type": 1},
        ],
        inv["tables"],
    )
    _write_mb_table(
        store, sid, "release",
        [
            {"id": 100, "gid": "e95dfc91-ed85-47b3-a870-6844dbdc39fa", "name": "In Rainbows", "artist_credit": 1, "release_group": 10, "status": 2},
            {"id": 101, "gid": "e9b0f69e-ee3d-36ed-8c12-f8ee65f87e45", "name": "In Rainbows", "artist_credit": 1, "release_group": 10, "status": 1},
            {"id": 104, "gid": "e9b0f69e-ee3d-36ed-8c12-f8ee65f87e48", "name": "Best Of Radiohead", "artist_credit": 7, "release_group": 13, "status": 1},
        ],
        inv["tables"],
    )
    atomic_write_json(inv_path, inv)
    build_duckdb_catalog(store, sid, materialize_indexes=True, allow_incomplete=True)

    priv = tmp_path / "private"
    hist_path = priv / "history.listenome.gz"
    _save_hist(
        hist_path,
        _base_history(
            artists=[
                {"id": "a-rh", "name": "Radiohead", "ownerId": "l1"},
                {"id": "a-alias", "name": "The Alias", "ownerId": "l1"},
            ],
            albums=[
                # Solo artist "Radiohead" with collaboration RG "Best Of Radiohead" -> NOT verified!
                {"id": "alb-collab", "artistId": "a-rh", "name": "Best Of Radiohead"},
                # Placeholder album WITH valid release MBID -> NEVER exported to artwork-hints.json!
                {"id": "alb-ph", "artistId": "a-rh", "name": "Unknown album", "identifiers": {"musicbrainz": "e9b0f69e-ee3d-36ed-8c12-f8ee65f87e45"}},
                {"id": "alb-alias-unk", "artistId": "a-alias", "name": "Unknown album"},
            ],
            recordings=[
                {"id": "r1", "artistId": "a-rh", "name": "15 Step"},
                # Title-only recording under probable alias artist -> capped at probable!
                {"id": "r-alias", "artistId": "a-alias", "name": "ISRC Song"},
            ],
            tracks=[
                {"id": "t1", "artistId": "a-rh", "albumId": "alb-collab", "recordingId": "r1", "name": "15 Step"},
                {"id": "t2", "artistId": "a-rh", "albumId": "alb-ph", "recordingId": "r1", "name": "15 Step"},
                {"id": "t3", "artistId": "a-alias", "albumId": "alb-alias-unk", "recordingId": "r-alias", "name": "ISRC Song"},
            ],
            rows=[
                [1700000000000, 0, 237000, "", True, "likely", ["0:1"], []],
                [1700000001000, 1, 237000, "", True, "likely", ["0:2"], []],
                [1700000002000, 2, 215000, "", True, "likely", ["0:3"], []],
            ],
        ),
    )

    res_dir = priv / "catalog-resolution"
    resolve_listening_history(store, sid, hist_path, res_dir, private_root=priv)
    gen_dir, _ = load_verified_generation(res_dir, expected_snapshot_id=sid, expected_history_path=hist_path)

    albs = {r["local_album_id"]: r for r in pq.read_table(gen_dir / "resolved_albums.parquet").to_pylist()}
    recs = {r["local_recording_id"]: r for r in pq.read_table(gen_dir / "resolved_recordings.parquet").to_pylist()}

    assert albs["alb-collab"]["status"] != "verified"
    assert recs["r-alias"]["status"] == "probable"

    hints_path = res_dir / "artwork-hints.json"
    export_artwork_hints(store, sid, res_dir, hints_path, history_path=hist_path, private_root=priv)
    hints = json.loads(hints_path.read_text(encoding="utf-8"))
    assert "alb-collab" not in hints["albums"]
    assert "alb-ph" not in hints["albums"]


def test_p2_a_csv_fallback_matches_arrow_null_semantics_identically(tmp_path: Path) -> None:
    csv_data = (
        "recording_mbid,canonical_recording_mbid,canonical_release_mbid\n"
        "11111111-1111-1111-1111-111111111111,22222222-2222-2222-2222-222222222222,\n"
        '11111111-1111-1111-1111-111111111112,22222222-2222-2222-2222-222222222222,""\n'
        '11111111-1111-1111-1111-111111111113,"NULL","\\N"\n'
    ).encode("utf-8")

    pq_small = tmp_path / "small.parquet"
    pq_large = tmp_path / "large.parquet"
    stream_csv_to_parquet(io.BytesIO(csv_data), "canonical_recording_redirect", "test.tar.zst", pq_small, block_size=12)
    stream_csv_to_parquet(io.BytesIO(csv_data), "canonical_recording_redirect", "test.tar.zst", pq_large, block_size=33_554_432)

    d_small = pq.read_table(pq_small).to_pydict()
    d_large = pq.read_table(pq_large).to_pydict()
    assert d_small == d_large
    assert d_small["canonical_release_mbid"] == [None, "", r"\N"]
    assert d_small["canonical_recording_mbid"][2] == "NULL"


# =============================================================================
# P1-E & P2-C: Trustworthy Evaluation, Exact vs Canonical Separation, Non-Circular Duration, Raw Namespaces
# =============================================================================
def test_p1_e_and_p2_c_evaluation_benchmarks_duration_concordance_and_raw_namespaces(tmp_path: Path) -> None:
    store, sid = _build_fixture_catalog(tmp_path)
    inv_path = store.manifest_path(sid, "table_inventory.json")
    inv = json.loads(inv_path.read_text(encoding="utf-8"))
    # Add second recording "15 Step" (...0099) on release 104 so masked exact recovery can pick wrong exact ...0001
    # while sharing canonical family ...0001!
    _write_mb_table(
        store, sid, "recording",
        [
            {"id": 1000, "gid": "c0000001-0000-0000-0000-000000000001", "name": "15 Step", "artist_credit": 1, "length": 237000, "video": False},
            {"id": 1003, "gid": "c0000001-0000-0000-0000-000000000004", "name": "Spotify Track", "artist_credit": 1, "length": 200000, "video": False},
            {"id": 1099, "gid": "c0000001-0000-0000-0000-000000000099", "name": "15 Step", "artist_credit": 1, "length": 237000, "video": False},
        ],
        inv["tables"],
    )
    _write_canonical_table(
        store, sid, "canonical_recording_redirect",
        {
            "recording_mbid": ["c0000001-0000-0000-0000-000000000001", "c0000001-0000-0000-0000-000000000099"],
            "canonical_recording_mbid": ["c0000001-0000-0000-0000-000000000001", "c0000001-0000-0000-0000-000000000001"],
            "canonical_release_mbid": ["e9b0f69e-ee3d-36ed-8c12-f8ee65f87e45", "e9b0f69e-ee3d-36ed-8c12-f8ee65f87e45"],
        },
        inv["tables"],
    )
    atomic_write_json(inv_path, inv)
    build_duckdb_catalog(store, sid, materialize_indexes=True, allow_incomplete=True)

    priv = tmp_path / "private"
    hist_path = priv / "history.listenome.gz"
    history = {
        "version": 2,
        "listeners": [
            {"id": "l1", "name": "L1", "timeZone": "UTC"},
            {"id": "l2", "name": "L2", "timeZone": "UTC"},
        ],
        "accounts": [
            {"id": "acc1", "listenerId": "l1", "provider": "lastfm"},
            {"id": "acc2", "listenerId": "l2", "provider": "spotify"},
        ],
        "imports": [
            {"id": "imp1", "accountId": "acc1", "format": "lastfm", "version": "1", "synthetic": True},
            {"id": "imp2", "accountId": "acc2", "format": "spotify", "version": "1", "synthetic": True},
        ],
        "artists": [
            {"id": "a1", "name": "Radiohead", "ownerId": "l1", "identifiers": {"musicbrainz": "a74b1b7f-71a5-4011-9441-d0b5e4122711"}},
            {"id": "a2", "name": "Radiohead", "ownerId": "l2"},
        ],
        "albums": [
            # Points to In Rainbows release 101 (which has recording ...0001), while recording r1 has MBID ...0099!
            {"id": "alb1", "artistId": "a1", "name": "In Rainbows", "identifiers": {"musicbrainz": "e9b0f69e-ee3d-36ed-8c12-f8ee65f87e45"}},
            {"id": "alb2", "artistId": "a2", "name": "Unknown album"},
        ],
        "recordings": [
            # Gold exact is ...0099; under identifier-free masking, album In Rainbows has ...0001 -> WRONG EXACT, RIGHT CANONICAL!
            {"id": "r1", "artistId": "a1", "name": "15 Step", "identifiers": {"musicbrainz": "c0000001-0000-0000-0000-000000000099"}},
            # Listener 1 has BOTH musicbrainz + spotify; Listener 2 has spotify only -> MUST share 1 raw spotify URI!
            {"id": "r1-sp", "artistId": "a1", "name": "Spotify Track", "identifiers": {"musicbrainz": "c0000001-0000-0000-0000-000000000004", "spotify": "spotify:track:2fuCquhmrzHpu5xcA1ci9x"}},
            {"id": "r2-sp", "artistId": "a2", "name": "Spotify Track", "identifiers": {"spotify": "spotify:track:2fuCquhmrzHpu5xcA1ci9x"}},
        ],
        "tracks": [
            {"id": "t1", "artistId": "a1", "albumId": "alb1", "recordingId": "r1", "name": "15 Step"},
            {"id": "t2", "artistId": "a1", "albumId": "alb1", "recordingId": "r1-sp", "name": "Spotify Track"},
            {"id": "t3", "artistId": "a2", "albumId": "alb2", "recordingId": "r2-sp", "name": "Spotify Track"},
        ],
        "rows": [
            # 3 likely full plays on r1 (MBID duration gate runs -> MUST NOT enter ungated duration concordance!)
            [1700000000000, 0, 237000, "", True, "likely", ["0:1"], []],
            [1700000001000, 0, 237000, "", True, "likely", ["0:2"], []],
            [1700000002000, 0, 237000, "", True, "likely", ["0:3"], []],
            [1700000003000, 1, 200000, "", True, "likely", ["0:4"], []],
            # 3 likely full plays on r2-sp (matched via Spotify URL without duration gate -> enters ungated concordance!)
            [1700000004000, 2, 200000, "", True, "likely", ["1:1"], []],
            [1700000005000, 2, 200000, "", True, "likely", ["1:2"], []],
            [1700000006000, 2, 200000, "", True, "likely", ["1:3"], []],
        ],
    }
    _save_hist(hist_path, history)

    res_dir = priv / "catalog-resolution"
    resolve_listening_history(store, sid, hist_path, res_dir, private_root=priv)
    ev = evaluate_enrichment(store, sid, hist_path, res_dir, private_root=priv)

    # 1. Exact vs Canonical separation: release-group evidence (...0001 on In Rainbows) MUST NOT be
    #    over-promoted to exact_recording; it abstains on exact identity while recovering the canonical family!
    id_free = ev["masked_identifier_benchmark"]["identifier_free_recovery"]
    rec_exact = id_free["recordings"]["exact_identity"]
    rec_canon = id_free["recordings"]["canonical_family"]
    assert rec_exact["wrong"] == 0
    assert rec_exact["abstained"] >= 1
    assert rec_canon["correct"] == 1
    assert rec_canon["denominator_canonical_gold_count"] == 1
    # Also directly verify that _score_recordings_strict counts a wrong exact MBID as exact_wrong
    # even when canonical_recording_mbid matches the gold canonical family!
    from catalog.evaluate import _score_recordings_strict
    strict_check = _score_recordings_strict(
        {"r1": ("c0000001-0000-0000-0000-000000000099", "c0000001-0000-0000-0000-000000000001")},
        {"r1"},
        [
            {
                "local_recording_id": "r1",
                "status": "verified",
                "resolved_recording_mbid": "c0000001-0000-0000-0000-000000000001",
                "canonical_recording_mbid": "c0000001-0000-0000-0000-000000000001",
            }
        ],
    )
    assert strict_check["exact_identity"]["wrong"] == 1
    assert strict_check["exact_identity"]["precision_pct"] == 0.0
    assert strict_check["canonical_family"]["correct"] == 1
    # Provider-assisted recovery is cleanly separated!
    prov_rec = ev["masked_identifier_benchmark"]["provider_assisted_recovery"]
    assert prov_rec["executed"] is True
    assert prov_rec["recordings"]["exact_identity"]["correct"] == 1

    # 2. Non-circular duration concordance: r1 (MBID duration-gated) is separated from r2-sp (ungated)!
    dur = ev["duration_enrichment"]
    assert dur["ungated_concordance_against_supported_observed_lengths"]["sample_recordings"] == 1
    assert dur["duration_gated_conditional_concordance"]["sample_recordings"] == 1

    # 3. Independent per-namespace raw cross-listener baseline catches shared Spotify URI!
    raw_ns = ev["cross_listener_harmonization"]["baseline_raw_source_identifiers_by_namespace"]
    assert raw_ns["recordings_spotify_uri_shared_2plus"] == 1

    # 4. Stratified manual audit sample includes protocol + artists + albums + recordings!
    sample = json.loads((res_dir / "manual-validation-sample.json").read_text(encoding="utf-8"))
    assert "audit_protocol" in sample
    assert set(("artists", "albums", "recordings")) <= set(sample.keys())


def test_p1_e_masked_artist_cannot_leak_via_unmasked_recording_spotify_uri(tmp_path: Path) -> None:
    store, sid = _build_fixture_catalog(tmp_path)
    inv_path = store.manifest_path(sid, "table_inventory.json")
    inv = json.loads(inv_path.read_text(encoding="utf-8"))
    # Link Aurora's recording 1002 ("Runaway") to a Spotify URL, and make source title non-corroborating
    # for homonym "Ghost" (id=4 vs id=5) so ONLY a leaked Spotify URI could disambiguate it!
    _write_mb_table(
        store, sid, "artist_credit",
        [
            {"id": 1, "name": "Radiohead", "artist_count": 1},
            {"id": 4, "name": "Ghost", "artist_count": 1},
        ],
        inv["tables"],
    )
    _write_mb_table(
        store, sid, "artist_credit_name",
        [
            {"artist_credit": 1, "position": 0, "artist": 1, "name": "Radiohead"},
            {"artist_credit": 4, "position": 0, "artist": 4, "name": "Ghost"},
        ],
        inv["tables"],
    )
    _write_mb_table(
        store, sid, "recording",
        [{"id": 1050, "gid": "c0000001-0000-0000-0000-000000001050", "name": "Unique Ghost Track", "artist_credit": 4, "length": 200000, "video": False}],
        inv["tables"],
    )
    _write_mb_table(
        store, sid, "url",
        [{"id": 51, "gid": "url00001-0000-0000-0000-000000000051", "url": "https://open.spotify.com/track/9999999999999999999999"}],
        inv["tables"],
    )
    _write_mb_table(store, sid, "l_recording_url", [{"id": 10, "link": 1, "entity0": 1050, "entity1": 51}], inv["tables"])
    atomic_write_json(inv_path, inv)
    build_duckdb_catalog(store, sid, materialize_indexes=True, allow_incomplete=True)

    priv = tmp_path / "private"
    hist_path = priv / "history.listenome.gz"
    _save_hist(
        hist_path,
        _base_history(
            artists=[{"id": "a-gh", "name": "Ghost", "ownerId": "l1", "identifiers": {"musicbrainz": "11111111-1111-1111-1111-111111111114"}}],
            albums=[{"id": "alb-gh", "artistId": "a-gh", "name": "Unknown album"}],
            # Title does NOT match "Unique Ghost Track" so name corroboration cannot resolve Ghost,
            # while Spotify track URI points to Ghost (id=4)!
            recordings=[{"id": "r-gh", "artistId": "a-gh", "name": "Other Unlisted Song", "identifiers": {"spotify": "spotify:track:9999999999999999999999"}}],
            tracks=[{"id": "t-gh", "artistId": "a-gh", "albumId": "alb-gh", "recordingId": "r-gh", "name": "Other Unlisted Song"}],
            rows=[[1700000000000, 0, 200000, "", True, "likely", ["0:1"], []]],
        ),
    )

    res_dir = priv / "catalog-resolution"
    resolve_listening_history(store, sid, hist_path, res_dir, private_root=priv)
    ev = evaluate_enrichment(store, sid, hist_path, res_dir, private_root=priv)

    id_free_art = ev["masked_identifier_benchmark"]["identifier_free_recovery"]["artists"]
    # In identifier-free benchmark, ALL provider IDs (including recording.spotify) are stripped -> Ghost stays ambiguous (abstained=1)!
    assert id_free_art["denominator_gold_count"] == 1
    assert id_free_art["abstained"] == 1
    assert id_free_art["correct"] == 0


# =============================================================================
# M4.9C Targeted Blockers: Filesystem Identity (macOS case-insensitivity & hardlinks),
# Canonical Core-Metadata Validation, and First-Build Fingerprint Consistency
# =============================================================================
def _is_case_insensitive_fs(base: Path) -> bool:
    probe = base / "_CaseProbe_Dir"
    probe.mkdir(exist_ok=True)
    alt = base / "_caseprobe_dir"
    try:
        return alt.exists() and os.path.samefile(probe, alt)
    finally:
        probe.rmdir()


def test_m49c_filesystem_identity_case_insensitive_roots_repo_protected_and_dir_aliases(tmp_path: Path) -> None:
    is_ci = _is_case_insensitive_fs(tmp_path)

    # 1. Overlapping roots via case alias (both existing and not-yet-created subdirectories)
    cat = tmp_path / "catalog"
    cat.mkdir()
    if is_ci:
        cat_upper = tmp_path / "CATALOG"
        with pytest.raises(ValueError, match="disjoint"):
            validate_disjoint_roots(cat, cat_upper)
        with pytest.raises(ValueError, match="disjoint"):
            validate_disjoint_roots(cat, cat_upper / "nested-private")
        with pytest.raises(ValueError, match="disjoint"):
            CatalogPaths.from_args(cat, cat_upper)
        # Non-existent case-overlapping roots on a case-insensitive filesystem
        with pytest.raises(ValueError, match="disjoint"):
            validate_disjoint_roots(tmp_path / "newroot", tmp_path / "NEWROOT" / "sub")

    # 2. Repository alias (case-variant of REPO_ROOT on case-insensitive FS)
    repo_real = REPO_ROOT.resolve()
    repo_upper = repo_real.parent / repo_real.name.upper()
    if repo_upper.exists() and os.path.samefile(repo_real, repo_upper):
        with pytest.raises(ValueError, match="Git repository"):
            ensure_not_inside_repo(repo_upper)
        with pytest.raises(ValueError, match="Git repository"):
            ensure_not_inside_repo(repo_upper / "public" / "unsafe-hints.json")
        with pytest.raises(ValueError, match="Git repository"):
            CatalogPaths.from_args(repo_upper / "cat", tmp_path / "priv-ok")

    # 3. Protected files (case variants & hard-link aliases) and existing directory aliases
    priv = tmp_path / "private"
    priv.mkdir()
    hist = priv / "history.listenome.gz"
    hist.write_bytes(b"source-history-bytes")
    custom_hist = priv / "chris-only.listenome.gz"
    custom_hist.write_bytes(b"chris-history-bytes")
    gens_dir = priv / "catalog-resolution" / "generations"
    gens_dir.mkdir(parents=True)
    existing_dir = priv / "existing_dir"
    existing_dir.mkdir()

    # Case-variant protected filenames (blocked on ALL filesystems via casefold!)
    with pytest.raises(ValueError, match="protected"):
        ensure_safe_private_output_file(priv, priv / "HISTORY.LISTENOME.GZ")
    with pytest.raises(ValueError, match="protected"):
        ensure_safe_private_output_file(priv, priv / "LEDGER-1.NDJSON.GZ")
    with pytest.raises(ValueError, match="protected"):
        ensure_safe_private_output_file(priv, priv / "catalog-resolution" / "Current-Generation.JSON")

    # Case-variant generations directory alias
    with pytest.raises(ValueError, match="generations"):
        ensure_safe_private_output_file(priv, priv / "catalog-resolution" / "GENERATIONS" / "evil.json")
    if is_ci:
        with pytest.raises(ValueError, match="generations"):
            ensure_safe_private_output_file(priv, priv / "CATALOG-RESOLUTION" / "GENERATIONS" / "evil.json")
        # Case-variant of custom forbidden source history
        with pytest.raises(ValueError, match="protected"):
            ensure_safe_private_output_file(
                priv, priv / "CHRIS-ONLY.LISTENOME.GZ", forbidden_paths=[custom_hist]
            )
        # Case-variant of existing directory
        with pytest.raises(ValueError, match="directory"):
            ensure_safe_private_output_file(priv, priv / "EXISTING_DIR")
        # Case-variant of private_root itself containing protected file
        with pytest.raises(ValueError, match="protected"):
            ensure_safe_private_output_file(priv, tmp_path / "PRIVATE" / "HISTORY.LISTENOME.GZ")

    # Hard-link alias to a protected file (works on both case-sensitive and case-insensitive POSIX)
    hl_hist = priv / "disguised-hints.json"
    os.link(hist, hl_hist)
    with pytest.raises(ValueError, match="protected"):
        ensure_safe_private_output_file(priv, hl_hist)
    hl_custom = priv / "disguised-custom.json"
    os.link(custom_hist, hl_custom)
    with pytest.raises(ValueError, match="protected"):
        ensure_safe_private_output_file(priv, hl_custom, forbidden_paths=[custom_hist])
    assert hist.read_bytes() == b"source-history-bytes"
    assert custom_hist.read_bytes() == b"chris-history-bytes"


def test_m49c_reject_multiply_linked_download_partial_precheck_and_descriptor_level(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    priv = tmp_path / "private"
    priv.mkdir()
    victim = priv / "victim.dat"
    original_bytes = b"precious-private-data-must-not-be-truncated-or-overwritten"
    victim.write_bytes(original_bytes)

    cat = tmp_path / "catalog"
    cat.mkdir()
    dest = cat / "archive.tar.bz2"
    part = cat / "archive.tar.bz2.part"
    os.link(victim, part)

    def fail_if_network(*args, **kwargs):
        raise AssertionError("Network must NEVER be called for multiply linked .part!")

    monkeypatch.setattr(urllib.request, "urlopen", fail_if_network)

    # 1. Pre-check rejects multiply linked .part before any network call or destructive write
    with pytest.raises(UnsafeDownloadPathError, match="multiply linked"):
        download_file_resumable(
            "https://example.test/archive.tar.bz2",
            dest,
            retry_backoff_seconds=0.0,
            boundary=cat,
        )
    assert victim.read_bytes() == original_bytes
    assert not dest.exists()

    # 2. Descriptor-level validation inside _open_part_nofollow rejects BOTH "wb" (truncate)
    #    and "ab" (append) even if the pre-open stat check is bypassed (simulating TOCTOU race)!
    monkeypatch.setattr(download_mod, "_assert_safe_part_stat", lambda _p: None)
    with pytest.raises(UnsafeDownloadPathError, match="multiply linked"):
        _open_part_nofollow(part, "wb")
    assert victim.read_bytes() == original_bytes  # NOT truncated to 0 bytes!

    with pytest.raises(UnsafeDownloadPathError, match="multiply linked"):
        _open_part_nofollow(part, "ab")
    assert victim.read_bytes() == original_bytes


def test_m49c_canonical_fallback_validates_mb_core_metadata_independently_of_csv(tmp_path: Path) -> None:
    store = LocalCatalogStore(tmp_path / "catalog")
    sid = "mb-canoncore__canon-canoncore"
    inv: dict[str, Any] = {}

    _write_mb_table(
        store, sid, "artist",
        [
            {"id": 1, "gid": "a0000001-0000-0000-0000-000000000001", "name": "Radiohead", "sort_name": "Radiohead", "ended": False},
            {"id": 2, "gid": "a0000001-0000-0000-0000-000000000002", "name": "Other Artist", "sort_name": "Other Artist", "ended": False},
        ],
        inv,
    )
    _write_mb_table(store, sid, "artist_gid_redirect", [], inv)
    _write_mb_table(
        store, sid, "artist_credit",
        [
            {"id": 1, "name": "Radiohead", "artist_count": 1},
            {"id": 2, "name": "Other Artist", "artist_count": 1},
        ],
        inv,
    )
    _write_mb_table(
        store, sid, "artist_credit_name",
        [
            {"artist_credit": 1, "position": 0, "artist": 1, "name": "Radiohead"},
            {"artist_credit": 2, "position": 0, "artist": 2, "name": "Other Artist"},
        ],
        inv,
    )
    _write_mb_table(store, sid, "release_status", [{"id": 1, "name": "Official"}], inv)
    _write_mb_table(store, sid, "release_group_primary_type", [{"id": 1, "name": "Album"}], inv)
    _write_mb_table(store, sid, "release_group", [], inv)
    _write_mb_table(store, sid, "release", [], inv)
    _write_mb_table(store, sid, "release_gid_redirect", [], inv)
    _write_mb_table(store, sid, "medium", [], inv)
    _write_mb_table(store, sid, "track", [], inv)
    _write_mb_table(
        store, sid, "recording",
        [
            # 1. Core recording is "(Live)", while canonical CSV claims plain "Plain Song"
            {"id": 1000, "gid": "d0000001-0000-0000-0000-000000001000", "name": "Plain Song (Live)", "artist_credit": 1, "length": 230000, "video": False},
            # 2. Core recording belongs to Other Artist (ac=2), while canonical CSV claims Radiohead
            {"id": 1001, "gid": "d0000001-0000-0000-0000-000000001001", "name": "Wrong Credit Song", "artist_credit": 2, "length": 210000, "video": False},
            # 3. Core recording has a completely different title, while canonical CSV claims "Target Title"
            {"id": 1002, "gid": "d0000001-0000-0000-0000-000000001002", "name": "Unrelated Core Title", "artist_credit": 1, "length": 220000, "video": False},
            # 4. Legitimate control: both core recording and canonical CSV agree (unremastered lookup)
            {"id": 1003, "gid": "d0000001-0000-0000-0000-000000001003", "name": "Valid Song", "artist_credit": 1, "length": 240000, "video": False},
        ],
        inv,
    )
    _write_mb_table(store, sid, "recording_gid_redirect", [], inv)
    _write_canonical_table(
        store, sid, "canonical_musicbrainz_data",
        {
            "id": [1, 2, 3, 4],
            "artist_credit_id": [1, 1, 1, 1],
            "artist_mbids": ["{a0000001-0000-0000-0000-000000000001}"] * 4,
            "artist_credit_name": ["Radiohead"] * 4,
            "release_mbid": ["c0000001-0000-0000-0000-000000000100"] * 4,
            "release_name": ["In Rainbows"] * 4,
            "recording_mbid": [
                "d0000001-0000-0000-0000-000000001000",
                "d0000001-0000-0000-0000-000000001001",
                "d0000001-0000-0000-0000-000000001002",
                "d0000001-0000-0000-0000-000000001003",
            ],
            "recording_name": ["Plain Song", "Wrong Credit Song", "Target Title", "Valid Song"],
            "combined_lookup": [
                "radioheadplainsong",
                "radioheadwrongcreditsong",
                "radioheadtargettitle",
                "radioheadvalidsong",
            ],
            "score": [100, 100, 100, 100],
            "year": [2007, 2007, 2007, 2007],
        },
        inv,
    )
    atomic_write_json(store.manifest_path(sid, "table_inventory.json"), {"snapshot_id": sid, "tables": inv})
    build_duckdb_catalog(store, sid, materialize_indexes=False, allow_incomplete=True)

    priv = tmp_path / "private"
    hist_path = priv / "history.listenome.gz"
    _save_hist(
        hist_path,
        _base_history(
            artists=[{"id": "a1", "name": "Radiohead", "ownerId": "l1"}],
            albums=[{"id": "alb1", "artistId": "a1", "name": "Unknown album"}],
            recordings=[
                {"id": "r-ver", "artistId": "a1", "name": "Plain Song"},
                {"id": "r-cred", "artistId": "a1", "name": "Wrong Credit Song"},
                {"id": "r-title", "artistId": "a1", "name": "Target Title"},
                {"id": "r-ok", "artistId": "a1", "name": "Valid Song - 2017 Remaster"},
            ],
            tracks=[
                {"id": "t1", "artistId": "a1", "albumId": "alb1", "recordingId": "r-ver", "name": "Plain Song"},
                {"id": "t2", "artistId": "a1", "albumId": "alb1", "recordingId": "r-cred", "name": "Wrong Credit Song"},
                {"id": "t3", "artistId": "a1", "albumId": "alb1", "recordingId": "r-title", "name": "Target Title"},
                {"id": "t4", "artistId": "a1", "albumId": "alb1", "recordingId": "r-ok", "name": "Valid Song - 2017 Remaster"},
            ],
            rows=[
                [1700000000000, 0, 230000, "", True, "likely", ["0:1"], []],
                [1700000001000, 1, 210000, "", True, "likely", ["0:2"], []],
                [1700000002000, 2, 220000, "", True, "likely", ["0:3"], []],
                [1700000003000, 3, 240000, "", True, "likely", ["0:4"], []],
            ],
        ),
    )

    res_dir = priv / "catalog-resolution"
    resolve_listening_history(store, sid, hist_path, res_dir, private_root=priv)
    gen_dir, _ = load_verified_generation(res_dir, expected_snapshot_id=sid, expected_history_path=hist_path)
    rec = {r["local_recording_id"]: r for r in pq.read_table(gen_dir / "resolved_recordings.parquet").to_pylist()}

    assert rec["r-ver"]["status"] == "unresolved"
    assert rec["r-ver"]["canonical_recording_mbid"] is None
    assert rec["r-cred"]["status"] == "unresolved"
    assert rec["r-cred"]["canonical_recording_mbid"] is None
    assert rec["r-title"]["status"] == "unresolved"
    assert rec["r-title"]["canonical_recording_mbid"] is None
    assert rec["r-ok"]["status"] == "probable"
    assert rec["r-ok"]["match_method"] == "canonical_data_unremastered"
    assert rec["r-ok"]["canonical_recording_mbid"] == "d0000001-0000-0000-0000-000000001003"


def test_m49c_catalog_fingerprint_consistent_on_first_completed_build_and_repeat_build(tmp_path: Path) -> None:
    store = LocalCatalogStore(tmp_path / "catalog")
    sid = "mb-fp__canon-none"
    inv: dict[str, Any] = {}

    # Write ALL expected core tables for inclusion_profile={core: True, derived: False, caa: False, canonical: False}
    from catalog.extract import expected_tables_for_profile

    profile = {"core": True, "derived": False, "caa": False, "canonical": False}
    for tname in sorted(expected_tables_for_profile(profile)):
        _write_mb_table(store, sid, tname, [], inv)

    atomic_write_json(
        store.manifest_path(sid, "table_inventory.json"),
        {
            "snapshot_id": sid,
            "extraction_schema_version": 2,
            "extraction_complete": True,
            "inclusion_profile": profile,
            "tables": inv,
        },
    )
    # Manifest starts in state="extracted" (exact pre-first-build state!)
    atomic_write_json(
        store.manifest_path(sid, "snapshot_manifest.json"),
        {
            "snapshot_id": sid,
            "state": "extracted",
            "extraction_complete": True,
            "inclusion_profile": profile,
            "sources": {},
        },
    )

    # First completed DuckDB build
    res1 = build_duckdb_catalog(store, sid, materialize_indexes=False, allow_incomplete=False)
    assert res1["state"] == "validated"
    assert res1["extraction_complete"] is True

    fp1 = res1["catalog_fingerprint"]
    sm1 = json.loads(store.manifest_path(sid, "snapshot_manifest.json").read_text(encoding="utf-8"))
    latest1 = json.loads(store.latest_manifest_path().read_text(encoding="utf-8"))
    con1 = duckdb.connect(res1["duckdb_path"], read_only=True)
    try:
        db_fp1 = con1.execute("SELECT catalog_fingerprint FROM ref.catalog_info").fetchone()[0]
    finally:
        con1.close()
    recomputed1 = compute_catalog_fingerprint(store, sid, verify_parquet_digests=True)

    assert db_fp1 == fp1
    assert sm1["catalog_fingerprint"] == fp1
    assert latest1["catalog_fingerprint"] == fp1
    assert recomputed1 == fp1

    # Repeat build must produce the exact same stable fingerprint everywhere!
    res2 = build_duckdb_catalog(store, sid, materialize_indexes=False, allow_incomplete=False)
    fp2 = res2["catalog_fingerprint"]
    sm2 = json.loads(store.manifest_path(sid, "snapshot_manifest.json").read_text(encoding="utf-8"))
    latest2 = json.loads(store.latest_manifest_path().read_text(encoding="utf-8"))
    con2 = duckdb.connect(res2["duckdb_path"], read_only=True)
    try:
        db_fp2 = con2.execute("SELECT catalog_fingerprint FROM ref.catalog_info").fetchone()[0]
    finally:
        con2.close()

    assert fp2 == fp1
    assert db_fp2 == fp1
    assert sm2["catalog_fingerprint"] == fp1
    assert latest2["catalog_fingerprint"] == fp1


def test_m49c_owner_only_history_subset_and_multi_listener_cli_guard(tmp_path: Path) -> None:
    from catalog.history_subset import prepare_listener_history

    store, sid = _build_fixture_catalog(tmp_path)
    priv = tmp_path / "private"
    priv.mkdir()
    src_hist_path = priv / "history.listenome.gz"
    history = {
        "version": 2,
        "listeners": [
            {"id": "owner", "name": "Owner", "timeZone": "America/Los_Angeles"},
            {"id": "other", "name": "Other Listener", "timeZone": "UTC"},
        ],
        "accounts": [
            {"id": "acc-owner-sp", "listenerId": "owner", "provider": "spotify"},
            {"id": "acc-owner-lf", "listenerId": "owner", "provider": "lastfm"},
            {"id": "acc-other-sp", "listenerId": "other", "provider": "spotify"},
        ],
        "imports": [
            {"id": "import-0", "accountId": "acc-other-sp", "format": "spotify-standard", "version": "1", "synthetic": True},
            {"id": "import-1", "accountId": "acc-owner-sp", "format": "spotify-extended", "version": "1", "synthetic": True},
            {"id": "import-2", "accountId": "acc-owner-lf", "format": "lastfm-pages", "version": "1", "synthetic": True},
        ],
        "coverage": [
            {"accountId": "acc-other-sp", "startMs": 1600000000000, "endMs": 1610000000000, "status": "observed"},
            {"accountId": "acc-owner-sp", "startMs": 1500000000000, "endMs": 1700000000000, "status": "observed"},
        ],
        "rules": [
            {"id": "rule-other", "priority": 1, "listenerId": "other", "category": "shared"},
            {"id": "rule-owner", "priority": 1, "listenerId": "owner", "artistId": "a-owner", "category": "personal"},
        ],
        "artists": [
            {"id": "a-other", "name": "Ghost", "ownerId": "other"},
            {"id": "a-owner", "name": "Radiohead", "ownerId": "owner", "identifiers": {"musicbrainz": "a74b1b7f-71a5-4011-9441-d0b5e4122711"}},
        ],
        "albums": [
            {"id": "alb-other", "artistId": "a-other", "name": "Unknown album"},
            {"id": "alb-owner", "artistId": "a-owner", "name": "In Rainbows", "identifiers": {"musicbrainz": "e9b0f69e-ee3d-36ed-8c12-f8ee65f87e45"}},
        ],
        "recordings": [
            {"id": "r-other", "artistId": "a-other", "name": "Other Song"},
            {"id": "r-owner", "artistId": "a-owner", "name": "15 Step", "identifiers": {"musicbrainz": "c0000001-0000-0000-0000-000000000001"}},
        ],
        "tracks": [
            {"id": "t-other", "artistId": "a-other", "albumId": "alb-other", "recordingId": "r-other", "name": "Other Song"},
            {"id": "t-owner", "artistId": "a-owner", "albumId": "alb-owner", "recordingId": "r-owner", "name": "15 Step"},
        ],
        "rows": [
            [1700000000000, 0, 180000, "", True, "likely", ["0:1"], [], []],
            [1700000001000, 1, 237000, "", True, "likely", ["1:1", "2:1"], ["cross-start"], []],
            [1700000002000, -1, None, "", True, "assumed", ["2:2"], [], []],
        ],
        "diagnostics": {
            "owner": {"raw": 2, "repeats": 0, "spotifyOverlap": 0, "cross": 1, "ambiguous": 0, "canonical": 2, "sources": []},
            "other": {"raw": 1, "repeats": 0, "spotifyOverlap": 0, "cross": 0, "ambiguous": 0, "canonical": 1, "sources": []},
        },
    }
    _save_hist(src_hist_path, history)
    orig_src_bytes = src_hist_path.read_bytes()

    # 1. Default CLI `resolve` on multi-listener history MUST refuse unless --all-listeners is explicitly set!
    with pytest.raises(ValueError, match="multi-listener history"):
        cli.main([
            "--catalog-dir", str(store.root),
            "--private-dir", str(priv),
            "resolve",
            "--snapshot-id", sid,
            "--history", str(src_hist_path),
            "--out-dir", str(priv / "all-res"),
        ])

    # 2. Prepare owner-only subset; verify canonical source is untouched and all fields/indices preserved
    owner_out = priv / "owner-evaluation" / "owner-history.listenome.gz"
    owner_manifest = priv / "owner-evaluation" / "owner-history-manifest.json"
    prep = prepare_listener_history(
        src_hist_path,
        owner_out,
        listener_ids=["owner"],
        private_root=priv,
        catalog_root=store.root,
        manifest_path=owner_manifest,
    )
    assert src_hist_path.read_bytes() == orig_src_bytes
    assert prep["selected_listener_ids"] == ["owner"]
    assert prep["subset_listener_count"] == 1
    assert prep["qualifying_plays"] == 2
    assert prep["identified_qualifying_plays"] == 1
    assert prep["unidentified_qualifying_plays"] == 1
    assert prep["observed_ms_total"] == 237000
    assert prep["unknown_duration_plays"] == 1
    assert prep["coverage_intervals"] == 1
    assert prep["attribution_rules"] == 1
    assert prep["conservation_verified"] is True

    with gzip.open(owner_out, "rt", encoding="utf-8") as fh:
        sub = json.load(fh)
    assert [l["id"] for l in sub["listeners"]] == ["owner"]
    assert [a["id"] for a in sub["accounts"]] == ["acc-owner-sp", "acc-owner-lf"]
    assert [i["id"] for i in sub["imports"]] == ["import-1", "import-2"]
    assert sub["tracks"][0]["id"] == "t-owner"
    # Remapped trackIdx=0 (was 1) and refs=["0:1", "1:1"] (were ["1:1", "2:1"])
    assert sub["rows"][0][1] == 0
    assert sub["rows"][0][6] == ["0:1", "1:1"]
    assert sub["rows"][1][1] == -1
    assert sub["rows"][1][6] == ["1:2"]
    assert list(sub["diagnostics"].keys()) == ["owner"]

    # 3. CLI `resolve` with `--listener-id owner` succeeds on owner-only history and rejects mismatched listener ID!
    with pytest.raises(ValueError, match="listener scope mismatch"):
        cli.main([
            "--catalog-dir", str(store.root),
            "--private-dir", str(priv),
            "resolve",
            "--snapshot-id", sid,
            "--history", str(owner_out),
            "--out-dir", str(priv / "owner-evaluation" / "catalog-resolution"),
            "--listener-id", "other",
        ])

    rc = cli.main([
        "--catalog-dir", str(store.root),
        "--private-dir", str(priv),
        "resolve",
        "--snapshot-id", sid,
        "--history", str(owner_out),
        "--out-dir", str(priv / "owner-evaluation" / "catalog-resolution"),
        "--listener-id", "owner",
    ])
    assert rc == 0
    gen_dir, _ = load_verified_generation(
        priv / "owner-evaluation" / "catalog-resolution",
        expected_snapshot_id=sid,
        expected_history_path=owner_out,
    )
    assert pq.read_table(gen_dir / "resolved_artists.parquet").num_rows == 1
