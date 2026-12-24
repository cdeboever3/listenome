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
import tarfile
import urllib.request
from pathlib import Path
from typing import Any

import duckdb
import pyarrow.parquet as pq
import pytest

from catalog import cli
from catalog.artwork_hints import export_artwork_hints
from catalog.download import (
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
from catalog.storage import REPO_ROOT, LocalCatalogStore, S3CatalogStore, atomic_write_json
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

    # 1. Plain title MUST NOT match "(Live)" recording even when track title is plain!
    assert rec["r-live"]["status"] == "unresolved"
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

    # 1. Exact vs Canonical separation: wrong exact (...0001 vs ...0099) MUST be counted as exact_wrong!
    id_free = ev["masked_identifier_benchmark"]["identifier_free_recovery"]
    rec_exact = id_free["recordings"]["exact_identity"]
    rec_canon = id_free["recordings"]["canonical_family"]
    assert rec_exact["wrong"] >= 1
    assert rec_exact["precision_pct"] < 100.0
    assert rec_canon["correct"] == 1
    assert rec_canon["denominator_canonical_gold_count"] == 1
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
