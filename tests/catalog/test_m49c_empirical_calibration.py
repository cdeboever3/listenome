"""Targeted unit and regression tests for M4.9C empirical entity-resolution calibration."""

from __future__ import annotations

import gzip
import json
from pathlib import Path
from typing import Any

import pyarrow as pa
import pyarrow.parquet as pq

from catalog.duckdb_catalog import build_duckdb_catalog
from catalog.generations import load_verified_generation
from catalog.resolve import resolve_listening_history
from catalog.schema import MB_TABLES
from catalog.storage import LocalCatalogStore, atomic_write_json, sha256_file


def _write_mb_table(
    store: LocalCatalogStore,
    sid: str,
    name: str,
    rows: list[dict[str, Any]],
    inventory: dict[str, Any],
) -> None:
    spec = MB_TABLES[name]
    schema = spec.arrow_schema()
    cols = {f.name: [r.get(f.name) for r in rows] for f in schema}
    tbl = pa.Table.from_pydict(cols, schema=schema)
    dest = store.parquet_path(sid, spec.license_tier, spec.parquet_group, spec.parquet_name)
    dest.parent.mkdir(parents=True, exist_ok=True)
    pq.write_table(tbl, dest, compression="zstd")
    inventory[name] = {
        "parquet_name": spec.parquet_name,
        "parquet_group": spec.parquet_group,
        "license_tier": spec.license_tier,
        "domain": spec.domain,
        "rows": len(rows),
        "parquet_bytes": dest.stat().st_size,
        "parquet_sha256": sha256_file(dest),
        "relative_parquet_path": str(dest.relative_to(store.root)),
    }


def _write_canonical_table(
    store: LocalCatalogStore,
    sid: str,
    name: str,
    cols: dict[str, list[Any]],
    inventory: dict[str, Any],
) -> None:
    tbl = pa.Table.from_pydict(cols)
    dest = store.parquet_path(sid, "cc0", "canonical", name)
    dest.parent.mkdir(parents=True, exist_ok=True)
    pq.write_table(tbl, dest, compression="zstd")
    inventory[f"canonical.{name}"] = {
        "parquet_name": name,
        "parquet_group": "canonical",
        "license_tier": "cc0",
        "domain": "canonical",
        "rows": tbl.num_rows,
        "parquet_bytes": dest.stat().st_size,
        "parquet_sha256": sha256_file(dest),
        "relative_parquet_path": str(dest.relative_to(store.root)),
    }


def _save_hist(path: Path, history: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(path, "wt", encoding="utf-8") as fh:
        json.dump(history, fh)


def _base_history(**kwargs: Any) -> dict[str, Any]:
    h: dict[str, Any] = {
        "version": 2,
        "listeners": [{"id": "l1", "name": "L1", "timeZone": "UTC"}],
        "accounts": [{"id": "acc1", "listenerId": "l1", "provider": "lastfm"}],
        "imports": [{"id": "imp1", "accountId": "acc1", "format": "lastfm-pages", "version": "1", "synthetic": True}],
        "artists": [],
        "albums": [],
        "recordings": [],
        "tracks": [],
        "rows": [],
    }
    h.update(kwargs)
    return h


def test_release_track_namespace_resolution_tiering_and_conflicts(tmp_path: Path) -> None:
    """Verify release-track MBIDs are distinguished from recording MBIDs, resolved through
    track -> recording/release relationships, tiered by release context, and abstained on conflicts.
    """
    store = LocalCatalogStore(tmp_path / "catalog")
    sid = "mb-trk-ns__canon-trk-ns"
    inv: dict[str, Any] = {}

    _write_mb_table(
        store, sid, "artist",
        [
            {"id": 1, "gid": "a0000001-0000-0000-0000-000000000001", "name": "Band Alpha", "sort_name": "Band Alpha", "ended": False},
            {"id": 2, "gid": "a0000001-0000-0000-0000-000000000002", "name": "Band Beta", "sort_name": "Band Beta", "ended": False},
        ],
        inv,
    )
    _write_mb_table(store, sid, "artist_gid_redirect", [], inv)
    _write_mb_table(
        store, sid, "artist_credit",
        [
            {"id": 1, "name": "Band Alpha", "artist_count": 1},
            {"id": 2, "name": "Band Beta", "artist_count": 1},
        ],
        inv,
    )
    _write_mb_table(
        store, sid, "artist_credit_name",
        [
            {"artist_credit": 1, "position": 0, "artist": 1, "name": "Band Alpha"},
            {"artist_credit": 2, "position": 0, "artist": 2, "name": "Band Beta"},
        ],
        inv,
    )
    _write_mb_table(store, sid, "release_status", [{"id": 1, "name": "Official"}], inv)
    _write_mb_table(store, sid, "release_group_primary_type", [{"id": 1, "name": "Album"}], inv)
    _write_mb_table(
        store, sid, "release_group",
        [
            {"id": 10, "gid": "b0000001-0000-0000-0000-000000000010", "name": "First Album", "artist_credit": 1, "type": 1},
            {"id": 11, "gid": "b0000001-0000-0000-0000-000000000011", "name": "Greatest Hits", "artist_credit": 1, "type": 1},
            {"id": 12, "gid": "b0000001-0000-0000-0000-000000000012", "name": "Beta Album", "artist_credit": 2, "type": 1},
        ],
        inv,
    )
    _write_mb_table(
        store, sid, "release",
        [
            {"id": 100, "gid": "c0000001-0000-0000-0000-000000000100", "name": "First Album", "artist_credit": 1, "release_group": 10, "status": 1},
            {"id": 101, "gid": "c0000001-0000-0000-0000-000000000101", "name": "First Album (Deluxe)", "artist_credit": 1, "release_group": 10, "status": 1},
            {"id": 102, "gid": "c0000001-0000-0000-0000-000000000102", "name": "Greatest Hits", "artist_credit": 1, "release_group": 11, "status": 1},
            {"id": 103, "gid": "c0000001-0000-0000-0000-000000000103", "name": "Beta Album", "artist_credit": 2, "release_group": 12, "status": 1},
        ],
        inv,
    )
    _write_mb_table(store, sid, "release_gid_redirect", [], inv)
    _write_mb_table(
        store, sid, "medium",
        [
            {"id": 200, "release": 100, "position": 1},
            {"id": 201, "release": 101, "position": 1},
            {"id": 202, "release": 102, "position": 1},
            {"id": 203, "release": 103, "position": 1},
        ],
        inv,
    )
    _write_mb_table(
        store, sid, "recording",
        [
            {"id": 1000, "gid": "d0000001-0000-0000-0000-000000001000", "name": "Opening Song", "artist_credit": 1, "length": 210000, "video": False},
            {"id": 1001, "gid": "d0000001-0000-0000-0000-000000001001", "name": "Opening Song", "artist_credit": 1, "length": 211000, "video": False},
            {"id": 1002, "gid": "d0000001-0000-0000-0000-000000001002", "name": "Other Song", "artist_credit": 1, "length": 180000, "video": False},
            {"id": 1003, "gid": "d0000001-0000-0000-0000-000000001003", "name": "Opening Song", "artist_credit": 2, "length": 210000, "video": False},
            {"id": 1004, "gid": "d0000001-0000-0000-0000-000000001004", "name": "Long Cut", "artist_credit": 1, "length": 360000, "video": False},
        ],
        inv,
    )
    _write_mb_table(store, sid, "recording_gid_redirect", [], inv)
    _write_mb_table(
        store, sid, "track",
        [
            {"id": 300, "gid": "e0000001-0000-0000-0000-000000000300", "recording": 1000, "medium": 200, "position": 1, "name": "Opening Song", "artist_credit": 1, "length": 210000},
            {"id": 301, "gid": "e0000001-0000-0000-0000-000000000301", "recording": 1001, "medium": 201, "position": 1, "name": "Opening Song", "artist_credit": 1, "length": 211000},
            {"id": 302, "gid": "e0000001-0000-0000-0000-000000000302", "recording": 1001, "medium": 202, "position": 1, "name": "Opening Song", "artist_credit": 1, "length": 211000},
            {"id": 303, "gid": "e0000001-0000-0000-0000-000000000303", "recording": 1002, "medium": 202, "position": 2, "name": "Other Song", "artist_credit": 1, "length": 180000},
            {"id": 304, "gid": "e0000001-0000-0000-0000-000000000304", "recording": 1003, "medium": 203, "position": 1, "name": "Opening Song", "artist_credit": 2, "length": 210000},
            {"id": 305, "gid": "e0000001-0000-0000-0000-000000000305", "recording": 1004, "medium": 200, "position": 2, "name": "Long Cut", "artist_credit": 1, "length": 360000},
        ],
        inv,
    )
    _write_mb_table(
        store, sid, "track_gid_redirect",
        [{"gid": "e9999999-0000-0000-0000-000000000300", "new_id": 300}],
        inv,
    )
    # 1000 is the canonical representative in canonical_musicbrainz_data (NO self-row in redirect!)
    # 1001 redirects to 1000 in canonical_recording_redirect.
    _write_canonical_table(
        store, sid, "canonical_recording_redirect",
        {
            "recording_mbid": ["d0000001-0000-0000-0000-000000001001"],
            "canonical_recording_mbid": ["d0000001-0000-0000-0000-000000001000"],
            "canonical_release_mbid": ["c0000001-0000-0000-0000-000000000100"],
        },
        inv,
    )
    _write_canonical_table(
        store, sid, "canonical_musicbrainz_data",
        {
            "id": [1, 2],
            "artist_credit_id": [1, 1],
            "artist_mbids": ["{a0000001-0000-0000-0000-000000000001}", "{a0000001-0000-0000-0000-000000000001}"],
            "artist_credit_name": ["Band Alpha", "Band Alpha"],
            "release_mbid": ["c0000001-0000-0000-0000-000000000100", "c0000001-0000-0000-0000-000000000102"],
            "release_name": ["First Album", "Greatest Hits"],
            "recording_mbid": ["d0000001-0000-0000-0000-000000001000", "d0000001-0000-0000-0000-000000001002"],
            "recording_name": ["Opening Song", "Other Song"],
            "combined_lookup": ["bandalphaopeningsong", "bandalphaothersong"],
            "score": [100, 100],
            "year": [2020, 2021],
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
            artists=[{"id": "a1", "name": "Band Alpha", "ownerId": "l1", "identifiers": {"musicbrainz": "a0000001-0000-0000-0000-000000000001"}}],
            albums=[
                {"id": "alb-exact", "artistId": "a1", "name": "First Album", "identifiers": {"musicbrainz": "c0000001-0000-0000-0000-000000000100"}},
                {"id": "alb-unres", "artistId": "a1", "name": "Unlisted Bootleg"},
                {"id": "alb-unk", "artistId": "a1", "name": "Unknown album"},
            ],
            recordings=[
                # 1. Exact release + direct track MBID -> verified exact_recording
                {"id": "r-exact-trk", "artistId": "a1", "name": "Opening Song", "identifiers": {"musicbrainz": "e0000001-0000-0000-0000-000000000300"}},
                # 2. Exact release + redirected track MBID -> verified exact_recording + redirect provenance
                {"id": "r-redir-trk", "artistId": "a1", "name": "Opening Song", "identifiers": {"musicbrainz": "e9999999-0000-0000-0000-000000000300"}},
                # 3. Exact release 100 vs Deluxe track 301 (same RG, different edition, same family) -> probable canonical_recording!
                {"id": "r-rg-edition-diff", "artistId": "a1", "name": "Opening Song", "identifiers": {"musicbrainz": "e0000001-0000-0000-0000-000000000301"}},
                # 4. Unresolved named album + compilation track MBID 302 -> probable canonical_recording (NOT exact!)
                {"id": "r-diff-alb-trk", "artistId": "a1", "name": "Opening Song", "identifiers": {"musicbrainz": "e0000001-0000-0000-0000-000000000302"}},
                # 5. Placeholder album + track MBID 303 -> probable canonical_recording (NOT exact!)
                {"id": "r-ph-trk", "artistId": "a1", "name": "Other Song", "identifiers": {"musicbrainz": "e0000001-0000-0000-0000-000000000303"}},
                # 6. Contradictory artist on track MBID 304 -> conflicting!
                {"id": "r-bad-artist-trk", "artistId": "a1", "name": "Opening Song", "identifiers": {"musicbrainz": "e0000001-0000-0000-0000-000000000304"}},
                # 7. Contradictory duration on track MBID 305 (360s catalog vs 3x 180s observed!) -> conflicting!
                {"id": "r-bad-dur-trk", "artistId": "a1", "name": "Long Cut", "identifiers": {"musicbrainz": "e0000001-0000-0000-0000-000000000305"}},
            ],
            tracks=[
                {"id": "t1", "artistId": "a1", "albumId": "alb-exact", "recordingId": "r-exact-trk", "name": "Opening Song"},
                {"id": "t2", "artistId": "a1", "albumId": "alb-exact", "recordingId": "r-redir-trk", "name": "Opening Song"},
                {"id": "t3", "artistId": "a1", "albumId": "alb-exact", "recordingId": "r-rg-edition-diff", "name": "Opening Song"},
                {"id": "t4", "artistId": "a1", "albumId": "alb-unres", "recordingId": "r-diff-alb-trk", "name": "Opening Song"},
                {"id": "t5", "artistId": "a1", "albumId": "alb-unk", "recordingId": "r-ph-trk", "name": "Other Song"},
                {"id": "t6", "artistId": "a1", "albumId": "alb-unk", "recordingId": "r-bad-artist-trk", "name": "Opening Song"},
                {"id": "t7", "artistId": "a1", "albumId": "alb-exact", "recordingId": "r-bad-dur-trk", "name": "Long Cut"},
            ],
            rows=[
                [1700000000000, 0, 210000, "", True, "likely", ["0:1"], []],
                [1700000001000, 1, 210000, "", True, "likely", ["0:2"], []],
                [1700000002000, 2, 210000, "", True, "likely", ["0:3"], []],
                [1700000003000, 3, 210000, "", True, "likely", ["0:4"], []],
                [1700000004000, 4, 180000, "", True, "likely", ["0:5"], []],
                [1700000005000, 5, 210000, "", True, "likely", ["0:6"], []],
                [1700000006000, 6, 180000, "", True, "likely", ["0:7"], []],
                [1700000007000, 6, 180000, "", True, "likely", ["0:8"], []],
                [1700000008000, 6, 180000, "", True, "likely", ["0:9"], []],
            ],
        ),
    )

    res_dir = priv / "catalog-resolution"
    resolve_listening_history(store, sid, hist_path, res_dir, private_root=priv)
    gen_dir, _ = load_verified_generation(res_dir, expected_snapshot_id=sid, expected_history_path=hist_path)
    rec = {r["local_recording_id"]: r for r in pq.read_table(gen_dir / "resolved_recordings.parquet").to_pylist()}

    # 1. Verified exact track match + true canonical self-membership + preserved raw ID & provenance
    assert rec["r-exact-trk"]["status"] == "verified"
    assert rec["r-exact-trk"]["match_scope"] == "exact_recording"
    assert rec["r-exact-trk"]["match_method"] == "mbid_track_exact"
    assert rec["r-exact-trk"]["source_recording_mbid"] == "e0000001-0000-0000-0000-000000000300"
    assert rec["r-exact-trk"]["source_recording_mbid_namespace"] == "release_track"
    assert rec["r-exact-trk"]["resolved_track_mbid"] == "e0000001-0000-0000-0000-000000000300"
    assert rec["r-exact-trk"]["resolved_recording_mbid"] == "d0000001-0000-0000-0000-000000001000"
    assert rec["r-exact-trk"]["canonical_recording_mbid"] == "d0000001-0000-0000-0000-000000001000"

    # 2. Redirected track MBID
    assert rec["r-redir-trk"]["status"] == "verified"
    assert rec["r-redir-trk"]["match_method"] == "mbid_track_redirect"
    assert rec["r-redir-trk"]["source_recording_mbid_namespace"] == "release_track_redirect"
    assert rec["r-redir-trk"]["editorial_redirect_from_mbid"] == "e9999999-0000-0000-0000-000000000300"
    assert rec["r-redir-trk"]["resolved_track_mbid"] == "e0000001-0000-0000-0000-000000000300"
    assert rec["r-redir-trk"]["resolved_recording_mbid"] == "d0000001-0000-0000-0000-000000001000"

    # 3. Same-RG different edition disagreement -> downgraded to canonical family!
    assert rec["r-rg-edition-diff"]["status"] == "probable"
    assert rec["r-rg-edition-diff"]["match_scope"] == "canonical_recording"
    assert rec["r-rg-edition-diff"]["resolved_recording_mbid"] is None
    assert rec["r-rg-edition-diff"]["canonical_recording_mbid"] == "d0000001-0000-0000-0000-000000001000"

    # 4. Different named album track MBID -> probable canonical family only
    assert rec["r-diff-alb-trk"]["status"] == "probable"
    assert rec["r-diff-alb-trk"]["match_scope"] == "canonical_recording"
    assert rec["r-diff-alb-trk"]["resolved_recording_mbid"] is None
    assert rec["r-diff-alb-trk"]["canonical_recording_mbid"] == "d0000001-0000-0000-0000-000000001000"

    # 5. Placeholder album track MBID -> probable canonical family only (with canonical self-membership!)
    assert rec["r-ph-trk"]["status"] == "probable"
    assert rec["r-ph-trk"]["match_scope"] == "canonical_recording"
    assert rec["r-ph-trk"]["resolved_recording_mbid"] is None
    assert rec["r-ph-trk"]["canonical_recording_mbid"] == "d0000001-0000-0000-0000-000000001002"

    # 6 & 7. Contradictory artist / duration -> conflicting (abstain!)
    assert rec["r-bad-artist-trk"]["status"] == "conflicting"
    assert rec["r-bad-artist-trk"]["match_method"] == "track_mbid_artist_conflict"
    assert rec["r-bad-dur-trk"]["status"] == "conflicting"
    assert rec["r-bad-dur-trk"]["match_method"] == "track_mbid_duration_conflict"


def test_hierarchical_rg_abstains_from_exact_and_guards_version_comments_and_spread(tmp_path: Path) -> None:
    """Verify release-group matches stay at family level, canonical self-membership collapses
    clean studio duplicates, and video/comment-tagged live/duration-divergent variants stay separated.
    """
    store = LocalCatalogStore(tmp_path / "catalog")
    sid = "mb-hier__canon-hier"
    inv: dict[str, Any] = {}

    _write_mb_table(store, sid, "artist", [{"id": 1, "gid": "a0000001-0000-0000-0000-000000000001", "name": "Studio Band", "sort_name": "Studio Band", "ended": False}], inv)
    _write_mb_table(store, sid, "artist_gid_redirect", [], inv)
    _write_mb_table(store, sid, "artist_credit", [{"id": 1, "name": "Studio Band", "artist_count": 1}], inv)
    _write_mb_table(store, sid, "artist_credit_name", [{"artist_credit": 1, "position": 0, "artist": 1, "name": "Studio Band"}], inv)
    _write_mb_table(store, sid, "release_status", [{"id": 1, "name": "Official"}], inv)
    _write_mb_table(store, sid, "release_group_primary_type", [{"id": 1, "name": "Album"}], inv)
    _write_mb_table(store, sid, "release_group", [{"id": 10, "gid": "b0000001-0000-0000-0000-000000000010", "name": "Main Album", "artist_credit": 1, "type": 1}], inv)
    _write_mb_table(store, sid, "release", [{"id": 100, "gid": "c0000001-0000-0000-0000-000000000100", "name": "Main Album", "artist_credit": 1, "release_group": 10, "status": 1}], inv)
    _write_mb_table(store, sid, "release_gid_redirect", [], inv)
    _write_mb_table(store, sid, "medium", [{"id": 200, "release": 100, "position": 1}], inv)
    _write_mb_table(
        store, sid, "recording",
        [
            # RG song (unique on RG, belongs to canonical family via cmd self-membership)
            {"id": 1000, "gid": "d0000001-0000-0000-0000-000000001000", "name": "Album Cut", "artist_credit": 1, "length": 200000, "comment": "", "video": False},
            # Two studio duplicates (200s & 202s) + a live-commented recording (350s) + a music video (205s):
            # Filtering video & live-comment leaves ONLY the 2 studio duplicates -> clean canonical collapse!
            {"id": 1001, "gid": "d0000001-0000-0000-0000-000000001001", "name": "Clean Family", "artist_credit": 1, "length": 200000, "comment": "", "video": False},
            {"id": 1002, "gid": "d0000001-0000-0000-0000-000000001002", "name": "Clean Family", "artist_credit": 1, "length": 202000, "comment": "2019 remaster", "video": False},
            {"id": 1003, "gid": "d0000001-0000-0000-0000-000000001003", "name": "Clean Family", "artist_credit": 1, "length": 350000, "comment": "live, 2021-07-04: Festival", "video": False},
            {"id": 1004, "gid": "d0000001-0000-0000-0000-000000001004", "name": "Clean Family", "artist_credit": 1, "length": 205000, "comment": "", "video": True},
            # Two unlabelled recordings with 90s duration spread in same canonical family -> MUST stay ambiguous!
            {"id": 1005, "gid": "d0000001-0000-0000-0000-000000001005", "name": "Divergent Cut", "artist_credit": 1, "length": 180000, "comment": "", "video": False},
            {"id": 1006, "gid": "d0000001-0000-0000-0000-000000001006", "name": "Divergent Cut", "artist_credit": 1, "length": 270000, "comment": "", "video": False},
            # Plain-title source with ONLY a comment-tagged live recording -> MUST NOT match!
            {"id": 1007, "gid": "d0000001-0000-0000-0000-000000001007", "name": "Quiet Studio Song", "artist_credit": 1, "length": 240000, "comment": "live in Tokyo", "video": False},
        ],
        inv,
    )
    _write_mb_table(store, sid, "recording_gid_redirect", [], inv)
    _write_mb_table(
        store, sid, "track",
        [{"id": 300, "gid": "e0000001-0000-0000-0000-000000000300", "recording": 1000, "medium": 200, "position": 1, "name": "Album Cut", "artist_credit": 1, "length": 200000}],
        inv,
    )
    _write_canonical_table(
        store, sid, "canonical_recording_redirect",
        {
            "recording_mbid": ["d0000001-0000-0000-0000-000000001002", "d0000001-0000-0000-0000-000000001006"],
            "canonical_recording_mbid": ["d0000001-0000-0000-0000-000000001001", "d0000001-0000-0000-0000-000000001005"],
            "canonical_release_mbid": ["c0000001-0000-0000-0000-000000000100", "c0000001-0000-0000-0000-000000000100"],
        },
        inv,
    )
    _write_canonical_table(
        store, sid, "canonical_musicbrainz_data",
        {
            "id": [1, 2, 3],
            "artist_credit_id": [1, 1, 1],
            "artist_mbids": ["{a0000001-0000-0000-0000-000000000001}"] * 3,
            "artist_credit_name": ["Studio Band"] * 3,
            "release_mbid": ["c0000001-0000-0000-0000-000000000100"] * 3,
            "release_name": ["Main Album"] * 3,
            "recording_mbid": [
                "d0000001-0000-0000-0000-000000001000",
                "d0000001-0000-0000-0000-000000001001",
                "d0000001-0000-0000-0000-000000001005",
            ],
            "recording_name": ["Album Cut", "Clean Family", "Divergent Cut"],
            "combined_lookup": ["studiobandalbumcut", "studiobandcleanfamily", "studiobanddivergentcut"],
            "score": [100, 100, 100],
            "year": [2020, 2020, 2020],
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
            artists=[{"id": "a1", "name": "Studio Band", "ownerId": "l1"}],
            albums=[
                {"id": "alb-rg", "artistId": "a1", "name": "Main Album"},
                {"id": "alb-unk", "artistId": "a1", "name": "Unknown album"},
            ],
            recordings=[
                {"id": "r-rg", "artistId": "a1", "name": "Album Cut"},
                {"id": "r-clean", "artistId": "a1", "name": "Clean Family"},
                {"id": "r-div", "artistId": "a1", "name": "Divergent Cut"},
                {"id": "r-live-c", "artistId": "a1", "name": "Quiet Studio Song"},
            ],
            tracks=[
                {"id": "t1", "artistId": "a1", "albumId": "alb-rg", "recordingId": "r-rg", "name": "Album Cut"},
                {"id": "t2", "artistId": "a1", "albumId": "alb-unk", "recordingId": "r-clean", "name": "Clean Family"},
                {"id": "t3", "artistId": "a1", "albumId": "alb-unk", "recordingId": "r-div", "name": "Divergent Cut"},
                {"id": "t4", "artistId": "a1", "albumId": "alb-unk", "recordingId": "r-live-c", "name": "Quiet Studio Song"},
            ],
            rows=[[1700000000000 + i * 1000, i, 200000, "", True, "likely", [f"0:{i}"], []] for i in range(4)],
        ),
    )

    res_dir = priv / "catalog-resolution"
    resolve_listening_history(store, sid, hist_path, res_dir, private_root=priv)
    gen_dir, _ = load_verified_generation(res_dir, expected_snapshot_id=sid, expected_history_path=hist_path)
    rec = {r["local_recording_id"]: r for r in pq.read_table(gen_dir / "resolved_recordings.parquet").to_pylist()}

    # 1. Release-group track match stays at canonical_recording (verified family, NO exact claim!)
    assert rec["r-rg"]["status"] == "verified"
    assert rec["r-rg"]["match_scope"] == "canonical_recording"
    assert rec["r-rg"]["match_method"] == "artist_rg_track_family"
    assert rec["r-rg"]["resolved_recording_mbid"] is None
    assert rec["r-rg"]["canonical_recording_mbid"] == "d0000001-0000-0000-0000-000000001000"

    # 2. Clean studio duplicates collapse cleanly to canonical family (after filtering video + live comment)
    assert rec["r-clean"]["status"] == "probable"
    assert rec["r-clean"]["match_scope"] == "canonical_recording"
    assert rec["r-clean"]["match_method"] == "artist_recording_canonical_unique"
    assert rec["r-clean"]["resolved_recording_mbid"] is None
    assert rec["r-clean"]["canonical_recording_mbid"] == "d0000001-0000-0000-0000-000000001001"

    # 3. 90s duration spread refuses canonical collapse -> stays ambiguous!
    assert rec["r-div"]["status"] == "ambiguous"
    assert rec["r-div"]["resolved_recording_mbid"] is None
    assert rec["r-div"]["canonical_recording_mbid"] is None

    # 4. Plain title never matches comment-tagged live recording -> unresolved!
    assert rec["r-live-c"]["status"] == "unresolved"
    assert rec["r-live-c"]["resolved_recording_mbid"] is None


def test_artist_conflict_calibration_dominance_spotify_isolation_and_punctuation(tmp_path: Path) -> None:
    """Verify:
    1) Overwhelmingly corroborated artist MBID (>=5 entities, >=10x entities & plays) is NOT
       destroyed by 1 stray homonym child scrobble, while the stray child stays conflicting.
    2) Valid artist MBID is NOT destroyed by 1 stray Spotify track pointing to another artist name,
       while that 1 recording stays conflicting (`spotify_crosswalk_conflict`).
    3) Punctuation/diacritic artist name variant with valid MBID is accepted without false conflict.
    4) Uncorroborated child release-track homonym MBID still flags `artist_mbid_entity_credit_conflict`.
    """
    store = LocalCatalogStore(tmp_path / "catalog")
    sid = "mb-artcal__canon-artcal"
    inv: dict[str, Any] = {}

    _write_mb_table(
        store, sid, "artist",
        [
            {"id": 1, "gid": "a0000001-0000-0000-0000-000000000001", "name": "Star Band", "sort_name": "Star Band", "ended": False},
            {"id": 2, "gid": "a0000001-0000-0000-0000-000000000002", "name": "Star Band", "sort_name": "Star Band", "ended": False},
            {"id": 3, "gid": "a0000001-0000-0000-0000-000000000003", "name": "Other Guest", "sort_name": "Other Guest", "ended": False},
            {"id": 4, "gid": "a0000001-0000-0000-0000-000000000004", "name": "R.E.M.", "sort_name": "R.E.M.", "ended": False},
            {"id": 5, "gid": "a0000001-0000-0000-0000-000000000005", "name": "Twin Name", "sort_name": "Twin Name", "ended": False},
            {"id": 6, "gid": "a0000001-0000-0000-0000-000000000006", "name": "Twin Name", "sort_name": "Twin Name", "ended": False},
        ],
        inv,
    )
    _write_mb_table(store, sid, "artist_gid_redirect", [], inv)
    _write_mb_table(
        store, sid, "artist_credit",
        [
            {"id": 1, "name": "Star Band", "artist_count": 1},
            {"id": 2, "name": "Star Band", "artist_count": 1},
            {"id": 3, "name": "Other Guest", "artist_count": 1},
            {"id": 4, "name": "R.E.M.", "artist_count": 1},
            {"id": 5, "name": "Twin Name", "artist_count": 1},
            {"id": 6, "name": "Twin Name", "artist_count": 1},
        ],
        inv,
    )
    _write_mb_table(
        store, sid, "artist_credit_name",
        [
            {"artist_credit": 1, "position": 0, "artist": 1, "name": "Star Band"},
            {"artist_credit": 2, "position": 0, "artist": 2, "name": "Star Band"},
            {"artist_credit": 3, "position": 0, "artist": 3, "name": "Other Guest"},
            {"artist_credit": 4, "position": 0, "artist": 4, "name": "R.E.M."},
            {"artist_credit": 5, "position": 0, "artist": 5, "name": "Twin Name"},
            {"artist_credit": 6, "position": 0, "artist": 6, "name": "Twin Name"},
        ],
        inv,
    )
    _write_mb_table(store, sid, "release_status", [{"id": 1, "name": "Official"}], inv)
    _write_mb_table(store, sid, "release_group_primary_type", [{"id": 1, "name": "Album"}], inv)
    _write_mb_table(
        store, sid, "release_group",
        [{"id": 60, "gid": "b0000001-0000-0000-0000-000000000060", "name": "Twin Album", "artist_credit": 6, "type": 1}],
        inv,
    )
    _write_mb_table(
        store, sid, "release",
        [{"id": 600, "gid": "c0000001-0000-0000-0000-000000000600", "name": "Twin Album", "artist_credit": 6, "release_group": 60, "status": 1}],
        inv,
    )
    _write_mb_table(store, sid, "release_gid_redirect", [], inv)
    _write_mb_table(store, sid, "medium", [{"id": 700, "release": 600, "position": 1}], inv)
    # 10 recordings for Star Band (id=1), 1 homonym recording for Star Band (id=2), 1 Guest recording (id=3), 1 Twin Name (id=6)
    recs = [
        {"id": 1000 + i, "gid": f"d0000001-0000-0000-0000-00000000100{i}", "name": f"Hit {i}", "artist_credit": 1, "length": 200000, "video": False}
        for i in range(10)
    ] + [
        {"id": 2000, "gid": "d0000001-0000-0000-0000-000000002000", "name": "Stray Homonym", "artist_credit": 2, "length": 200000, "video": False},
        {"id": 3000, "gid": "d0000001-0000-0000-0000-000000003000", "name": "Guest Feature", "artist_credit": 3, "length": 200000, "video": False},
        {"id": 6000, "gid": "d0000001-0000-0000-0000-000000006000", "name": "Twin Song", "artist_credit": 6, "length": 200000, "video": False},
    ]
    _write_mb_table(store, sid, "recording", recs, inv)
    _write_mb_table(store, sid, "recording_gid_redirect", [], inv)
    _write_mb_table(
        store, sid, "track",
        [{"id": 800, "gid": "e0000001-0000-0000-0000-000000000800", "recording": 6000, "medium": 700, "position": 1, "name": "Twin Song", "artist_credit": 6, "length": 200000}],
        inv,
    )
    _write_mb_table(store, sid, "url", [{"id": 50, "gid": "u0000001-0000-0000-0000-000000000050", "url": "https://open.spotify.com/track/1111111111111111111111"}], inv)
    _write_mb_table(store, sid, "l_artist_url", [], inv)
    _write_mb_table(store, sid, "l_release_url", [], inv)
    _write_mb_table(store, sid, "l_release_group_url", [], inv)
    _write_mb_table(store, sid, "l_recording_url", [{"id": 1, "link": 1, "entity0": 3000, "entity1": 50}], inv)

    atomic_write_json(store.manifest_path(sid, "table_inventory.json"), {"snapshot_id": sid, "tables": inv})
    build_duckdb_catalog(store, sid, materialize_indexes=True, allow_incomplete=True)

    priv = tmp_path / "private"
    hist_path = priv / "history.listenome.gz"
    hist_recs = [
        {"id": f"r-hit-{i}", "artistId": "a-star", "name": f"Hit {i}", "identifiers": {"musicbrainz": f"d0000001-0000-0000-0000-00000000100{i}"}}
        for i in range(10)
    ] + [
        {"id": "r-stray-hom", "artistId": "a-star", "name": "Stray Homonym", "identifiers": {"musicbrainz": "d0000001-0000-0000-0000-000000002000"}},
        {"id": "r-stray-sp", "artistId": "a-star", "name": "Guest Feature", "identifiers": {"spotify": "spotify:track:1111111111111111111111"}},
        {"id": "r-rem", "artistId": "a-rem", "name": "Losing My Religion"},
        {"id": "r-twin", "artistId": "a-twin", "name": "Twin Song", "identifiers": {"musicbrainz": "e0000001-0000-0000-0000-000000000800"}},
    ]
    hist_tracks = [
        {"id": f"t-hit-{i}", "artistId": "a-star", "albumId": "alb-star", "recordingId": f"r-hit-{i}", "name": f"Hit {i}"}
        for i in range(10)
    ] + [
        {"id": "t-stray-hom", "artistId": "a-star", "albumId": "alb-star", "recordingId": "r-stray-hom", "name": "Stray Homonym"},
        {"id": "t-stray-sp", "artistId": "a-star", "albumId": "alb-star", "recordingId": "r-stray-sp", "name": "Guest Feature"},
        {"id": "t-rem", "artistId": "a-rem", "albumId": "alb-rem", "recordingId": "r-rem", "name": "Losing My Religion"},
        {"id": "t-twin", "artistId": "a-twin", "albumId": "alb-twin", "recordingId": "r-twin", "name": "Twin Song"},
    ]
    # 5 plays on each of the 10 matching tracks (=50 plays) vs 1 play on stray homonym -> 10x entities & 50x plays!
    rows = []
    ts = 1700000000000
    for i in range(10):
        for p in range(5):
            rows.append([ts, i, 200000, "", True, "likely", [f"0:{len(rows)}"], []])
            ts += 1000
    for tidx in (10, 11, 12, 13):
        rows.append([ts, tidx, 200000, "", True, "likely", [f"0:{len(rows)}"], []])
        ts += 1000

    _save_hist(
        hist_path,
        _base_history(
            artists=[
                {"id": "a-star", "name": "Star Band", "ownerId": "l1", "identifiers": {"musicbrainz": "a0000001-0000-0000-0000-000000000001"}},
                {"id": "a-rem", "name": "REM", "ownerId": "l1", "identifiers": {"musicbrainz": "a0000001-0000-0000-0000-000000000004"}},
                {"id": "a-twin", "name": "Twin Name", "ownerId": "l1", "identifiers": {"musicbrainz": "a0000001-0000-0000-0000-000000000005"}},
            ],
            albums=[
                {"id": "alb-star", "artistId": "a-star", "name": "Unknown album"},
                {"id": "alb-rem", "artistId": "a-rem", "name": "Unknown album"},
                {"id": "alb-twin", "artistId": "a-twin", "name": "Unknown album"},
            ],
            recordings=hist_recs,
            tracks=hist_tracks,
            rows=rows,
        ),
    )

    res_dir = priv / "catalog-resolution"
    resolve_listening_history(store, sid, hist_path, res_dir, private_root=priv)
    gen_dir, _ = load_verified_generation(res_dir, expected_snapshot_id=sid, expected_history_path=hist_path)
    art = {r["local_artist_id"]: r for r in pq.read_table(gen_dir / "resolved_artists.parquet").to_pylist()}
    rec = {r["local_recording_id"]: r for r in pq.read_table(gen_dir / "resolved_recordings.parquet").to_pylist()}

    # 1 & 2. Star Band stays verified while both stray tracks are quarantined as conflicting!
    assert art["a-star"]["status"] == "verified"
    assert art["a-star"]["resolved_artist_mbid"] == "a0000001-0000-0000-0000-000000000001"
    assert rec["r-stray-hom"]["status"] == "conflicting"
    assert rec["r-stray-hom"]["match_method"] == "recording_mbid_artist_conflict"
    assert rec["r-stray-sp"]["status"] == "conflicting"
    assert rec["r-stray-sp"]["match_method"] == "spotify_crosswalk_conflict"

    # 3. REM -> R.E.M. punctuation variant accepted cleanly
    assert art["a-rem"]["status"] == "verified"
    assert art["a-rem"]["resolved_artist_mbid"] == "a0000001-0000-0000-0000-000000000004"

    # 4. Twin Name with 0 matching children and 1 conflicting child release-track MBID stays conflicting!
    assert art["a-twin"]["status"] == "conflicting"
    assert art["a-twin"]["match_method"] == "artist_mbid_entity_credit_conflict"
