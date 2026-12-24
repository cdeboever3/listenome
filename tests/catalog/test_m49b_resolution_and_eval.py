"""M4.9B regression tests covering all P1/P2 entity-resolution, evaluation, and artwork findings."""

from __future__ import annotations

import gzip
import json
from pathlib import Path
from typing import Any

import pyarrow.parquet as pq

from catalog.artwork_hints import export_artwork_hints
from catalog.duckdb_catalog import build_duckdb_catalog
from catalog.evaluate import evaluate_enrichment
from catalog.generations import load_verified_generation
from catalog.normalize import canonical_token, combined_canonical_lookup, script_bucket
from catalog.resolve import resolve_listening_history
from catalog.storage import LocalCatalogStore, atomic_write_json
from tests.catalog.test_entity_resolution import (
    _build_fixture_catalog,
    _write_canonical_table,
    _write_mb_table,
)


def _save_history(path: Path, history: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(path, "wt", encoding="utf-8") as fh:
        json.dump(history, fh)


# =============================================================================
# P1-1: Conflicting identifiers must NEVER become verified or probable matches
# =============================================================================
def test_p1_1_conflicting_identifiers_block_automatic_promotion(tmp_path: Path) -> None:
    store, sid = _build_fixture_catalog(tmp_path)
    private_dir = tmp_path / "private"
    hist_path = private_dir / "history.listenome.gz"

    history = {
        "version": 2,
        "listeners": [{"id": "l1", "name": "L1", "timeZone": "America/Los_Angeles"}],
        "accounts": [{"id": "acc1", "listenerId": "l1", "provider": "lastfm"}],
        "imports": [{"id": "import-1", "accountId": "acc1", "format": "lastfm-pages", "version": "1", "synthetic": True}],
        "artists": [
            # 1. Artist name "Miro Lane" with Radiohead's redirected MBID -> CONFLICTING!
            {"id": "a-wrong-mbid", "name": "Miro Lane", "ownerId": "l1", "identifiers": {"musicbrainz": "99999999-9999-9999-9999-999999999991"}},
            # 2. Correct Radiohead artist for recording conflict tests
            {"id": "a-rh", "name": "Radiohead", "ownerId": "l1", "identifiers": {"musicbrainz": "a74b1b7f-71a5-4011-9441-d0b5e4122711"}},
            # 3. Unrelated artist with Radiohead's Spotify track URI -> CONFLICTING!
            {"id": "a-sp-wrong", "name": "Totally Unrelated Band", "ownerId": "l1"},
            # 4. Unrelated artist with Miro Lane's ISRC -> CONFLICTING!
            {"id": "a-isrc-wrong", "name": "Another Unrelated Band", "ownerId": "l1"},
        ],
        "albums": [
            {"id": "alb-rh", "artistId": "a-rh", "name": "In Rainbows"},
            # Conflicting album MBID (wrong title/artist for In Rainbows promo release!) -> MUST NOT export artwork hint!
            {"id": "alb-conflict", "artistId": "a-rh", "name": "Wrong Album Title", "identifiers": {"musicbrainz": "e95dfc91-ed85-47b3-a870-6844dbdc39fa"}},
            {"id": "alb-sp", "artistId": "a-sp-wrong", "name": "Unknown album"},
            {"id": "alb-isrc", "artistId": "a-isrc-wrong", "name": "Unknown album"},
            {"id": "alb-ml", "artistId": "a-wrong-mbid", "name": "Unknown album"},
        ],
        "recordings": [
            # Live version carrying studio 15 Step MBID -> CONFLICTING!
            {"id": "r-live-conflict", "artistId": "a-rh", "name": "15 Step (Live)", "identifiers": {"musicbrainz": "c0000001-0000-0000-0000-000000000001"}},
            # Recording carrying another artist's recording MBID (Aurora's Runaway under Radiohead!) -> CONFLICTING (no canonical fallback!)
            {"id": "r-other-artist-mbid", "artistId": "a-rh", "name": "15 Step", "identifiers": {"musicbrainz": "c0000001-0000-0000-0000-000000000003"}},
            # Unrelated artist & title with Radiohead's Spotify track URI -> CONFLICTING!
            {"id": "r-sp-conflict", "artistId": "a-sp-wrong", "name": "Completely Different Song", "identifiers": {"spotify": "spotify:track:2fuCquhmrzHpu5xcA1ci9x"}},
            # Unrelated artist & title with ISRC -> CONFLICTING!
            {"id": "r-isrc-conflict", "artistId": "a-isrc-wrong", "name": "Not The ISRC Song", "identifiers": {"isrc": "USRC17607839"}},
            {"id": "r-ml", "artistId": "a-wrong-mbid", "name": "Some Song"},
        ],
        "tracks": [
            {"id": "t1", "artistId": "a-rh", "albumId": "alb-rh", "recordingId": "r-live-conflict", "name": "15 Step (Live)"},
            {"id": "t2", "artistId": "a-rh", "albumId": "alb-conflict", "recordingId": "r-other-artist-mbid", "name": "15 Step"},
            {"id": "t3", "artistId": "a-sp-wrong", "albumId": "alb-sp", "recordingId": "r-sp-conflict", "name": "Completely Different Song"},
            {"id": "t4", "artistId": "a-isrc-wrong", "albumId": "alb-isrc", "recordingId": "r-isrc-conflict", "name": "Not The ISRC Song"},
            {"id": "t5", "artistId": "a-wrong-mbid", "albumId": "alb-ml", "recordingId": "r-ml", "name": "Some Song"},
        ],
        "rows": [[1700000000000 + i * 1000, i, 200000, "", True, "likely", [f"0:{i}"], []] for i in range(5)],
    }
    _save_history(hist_path, history)

    res_dir = private_dir / "catalog-resolution"
    resolve_listening_history(store, sid, hist_path, res_dir, private_root=private_dir)
    gen_dir, _ = load_verified_generation(res_dir, expected_snapshot_id=sid, expected_history_path=hist_path)

    art = {r["local_artist_id"]: r for r in pq.read_table(gen_dir / "resolved_artists.parquet").to_pylist()}
    assert art["a-wrong-mbid"]["status"] == "conflicting"
    assert art["a-wrong-mbid"]["resolved_artist_mbid"] is None
    assert art["a-wrong-mbid"]["conflict_candidate_mbid"] == "a74b1b7f-71a5-4011-9441-d0b5e4122711"
    assert art["a-sp-wrong"]["status"] == "conflicting"
    assert art["a-sp-wrong"]["resolved_artist_mbid"] is None

    alb = {r["local_album_id"]: r for r in pq.read_table(gen_dir / "resolved_albums.parquet").to_pylist()}
    assert alb["alb-conflict"]["status"] == "conflicting"
    assert alb["alb-conflict"]["resolved_release_group_mbid"] is None

    rec = {r["local_recording_id"]: r for r in pq.read_table(gen_dir / "resolved_recordings.parquet").to_pylist()}
    assert rec["r-live-conflict"]["status"] == "conflicting"
    assert rec["r-live-conflict"]["match_method"] == "recording_mbid_version_conflict"
    assert rec["r-other-artist-mbid"]["status"] == "conflicting"
    assert rec["r-other-artist-mbid"]["match_method"] == "recording_mbid_artist_conflict"
    assert rec["r-other-artist-mbid"]["canonical_recording_mbid"] is None
    assert rec["r-sp-conflict"]["status"] == "conflicting"
    assert rec["r-isrc-conflict"]["status"] == "conflicting"

    # P1-6: Conflicting album MUST NOT appear in artwork-hints.json
    hints_path = res_dir / "artwork-hints.json"
    export_artwork_hints(store, sid, res_dir, hints_path, history_path=hist_path, private_root=private_dir)
    hints = json.loads(hints_path.read_text(encoding="utf-8"))
    assert "alb-conflict" not in hints["albums"]


# =============================================================================
# P1-2: Release-group matching must verify recording/track artist credit & prefer exact release
# =============================================================================
def test_p1_2_compilation_artist_credit_check_and_exact_release_priority(tmp_path: Path) -> None:
    store = LocalCatalogStore(tmp_path / "catalog")
    sid = "mb-p12__canon-p12"
    inv: dict[str, Any] = {}

    _write_mb_table(
        store, sid, "artist",
        [
            {"id": 1, "gid": "a0000001-0000-0000-0000-000000000001", "name": "Artist One", "sort_name": "Artist One", "ended": False},
            {"id": 2, "gid": "a0000001-0000-0000-0000-000000000002", "name": "Guest Artist", "sort_name": "Guest Artist", "ended": False},
        ],
        inv,
    )
    _write_mb_table(store, sid, "artist_gid_redirect", [], inv)
    _write_mb_table(
        store, sid, "artist_credit",
        [{"id": 1, "name": "Artist One", "artist_count": 1}, {"id": 2, "name": "Guest Artist", "artist_count": 1}],
        inv,
    )
    _write_mb_table(
        store, sid, "artist_credit_name",
        [
            {"artist_credit": 1, "position": 0, "artist": 1, "name": "Artist One"},
            {"artist_credit": 2, "position": 0, "artist": 2, "name": "Guest Artist"},
        ],
        inv,
    )
    _write_mb_table(store, sid, "release_status", [{"id": 1, "name": "Official"}], inv)
    _write_mb_table(store, sid, "release_group_primary_type", [{"id": 1, "name": "Album"}], inv)
    _write_mb_table(store, sid, "release_group", [{"id": 10, "gid": "b0000001-0000-0000-0000-000000000010", "name": "Split Album", "artist_credit": 1, "type": 1}], inv)
    _write_mb_table(
        store, sid, "release",
        [
            {"id": 100, "gid": "c0000001-0000-0000-0000-000000000100", "name": "Split Album", "artist_credit": 1, "release_group": 10, "status": 1},
            {"id": 101, "gid": "c0000001-0000-0000-0000-000000000101", "name": "Split Album", "artist_credit": 1, "release_group": 10, "status": 1},
        ],
        inv,
    )
    _write_mb_table(store, sid, "release_gid_redirect", [], inv)
    _write_mb_table(store, sid, "medium", [{"id": 200, "release": 100, "position": 1}, {"id": 201, "release": 101, "position": 1}], inv)
    _write_mb_table(
        store, sid, "recording",
        [
            # Recording 1000 is by GUEST ARTIST (not Artist One!) on Split Album
            {"id": 1000, "gid": "d0000001-0000-0000-0000-000000001000", "name": "Guest Track", "artist_credit": 2, "length": 200000, "video": False},
            # Recording 1003 is ALSO by GUEST ARTIST, but its release-track credit is compatibly set to Artist One!
            {"id": 1003, "gid": "d0000001-0000-0000-0000-000000001003", "name": "Mismatched Credit Track", "artist_credit": 2, "length": 205000, "video": False},
            # Recording 1001 is on release 100 (exact edition), 1002 is another version on release 101
            {"id": 1001, "gid": "d0000001-0000-0000-0000-000000001001", "name": "Shared Title", "artist_credit": 1, "length": 210000, "video": False},
            {"id": 1002, "gid": "d0000001-0000-0000-0000-000000001002", "name": "Shared Title", "artist_credit": 1, "length": 250000, "video": False},
        ],
        inv,
    )
    _write_mb_table(store, sid, "recording_gid_redirect", [], inv)
    _write_mb_table(
        store, sid, "track",
        [
            {"id": 300, "gid": "e0000001-0000-0000-0000-000000000300", "recording": 1000, "medium": 200, "position": 1, "name": "Guest Track", "artist_credit": 2, "length": 200000},
            # Compatible track credit (artist_credit=1, Artist One) pointing to INCOMPATIBLE recording credit (artist_credit=2, Guest Artist)!
            {"id": 303, "gid": "e0000001-0000-0000-0000-000000000303", "recording": 1003, "medium": 200, "position": 3, "name": "Mismatched Credit Track", "artist_credit": 1, "length": 205000},
            {"id": 301, "gid": "e0000001-0000-0000-0000-000000000301", "recording": 1001, "medium": 200, "position": 2, "name": "Shared Title", "artist_credit": 1, "length": 210000},
            {"id": 302, "gid": "e0000001-0000-0000-0000-000000000302", "recording": 1002, "medium": 201, "position": 1, "name": "Shared Title", "artist_credit": 1, "length": 250000},
        ],
        inv,
    )
    # Populate canonical_musicbrainz_data with a stale/divergent row claiming Artist One for Guest Artist's recording 1003!
    _write_canonical_table(
        store, sid, "canonical_musicbrainz_data",
        {
            "id": [1, 2],
            "artist_credit_id": [1, 1],
            "artist_mbids": ["{a0000001-0000-0000-0000-000000000001}", "{a0000001-0000-0000-0000-000000000001}"],
            "artist_credit_name": ["Artist One", "Artist One"],
            "release_mbid": ["c0000001-0000-0000-0000-000000000100", "c0000001-0000-0000-0000-000000000100"],
            "release_name": ["Split Album", "Split Album"],
            "recording_mbid": ["d0000001-0000-0000-0000-000000001000", "d0000001-0000-0000-0000-000000001003"],
            "recording_name": ["Guest Track", "Mismatched Credit Track"],
            "combined_lookup": ["artistoneguesttrack", "artistonemismatchedcredittrack"],
            "score": [100, 100],
            "year": [2020, 2020],
        },
        inv,
    )
    atomic_write_json(store.manifest_path(sid, "table_inventory.json"), {"snapshot_id": sid, "tables": inv})
    build_duckdb_catalog(store, sid, materialize_indexes=False, allow_incomplete=True)

    private_dir = tmp_path / "private"
    hist_path = private_dir / "history.listenome.gz"
    _save_history(
        hist_path,
        {
            "version": 2,
            "listeners": [{"id": "l1", "name": "L1", "timeZone": "America/Los_Angeles"}],
            "accounts": [{"id": "acc1", "listenerId": "l1", "provider": "spotify"}],
            "imports": [{"id": "import-1", "accountId": "acc1", "format": "spotify-extended", "version": "1", "synthetic": True}],
            "artists": [{"id": "a1", "name": "Artist One", "ownerId": "l1"}],
            "albums": [
                {"id": "alb1", "artistId": "a1", "name": "Split Album", "identifiers": {"musicbrainz": "c0000001-0000-0000-0000-000000000100"}},
                # Release-group-only album (no release MBID) to test RG matching path too!
                {"id": "alb1-rg", "artistId": "a1", "name": "Split Album"},
            ],
            "recordings": [
                {"id": "r-guest", "artistId": "a1", "name": "Guest Track"},
                {"id": "r-mismatch-exact", "artistId": "a1", "name": "Mismatched Credit Track"},
                {"id": "r-mismatch-rg", "artistId": "a1", "name": "Mismatched Credit Track"},
                {"id": "r-exact-rel", "artistId": "a1", "name": "Shared Title"},
            ],
            "tracks": [
                {"id": "t1", "artistId": "a1", "albumId": "alb1", "recordingId": "r-guest", "name": "Guest Track"},
                {"id": "t2", "artistId": "a1", "albumId": "alb1", "recordingId": "r-exact-rel", "name": "Shared Title"},
                {"id": "t3", "artistId": "a1", "albumId": "alb1", "recordingId": "r-mismatch-exact", "name": "Mismatched Credit Track"},
                {"id": "t4", "artistId": "a1", "albumId": "alb1-rg", "recordingId": "r-mismatch-rg", "name": "Mismatched Credit Track"},
            ],
            "rows": [
                [1700000000000, 0, 200000, "", True, "likely", ["0:1"], []],
                [1700000001000, 1, 210000, "", True, "likely", ["0:2"], []],
                [1700000002000, 2, 205000, "", True, "likely", ["0:3"], []],
                [1700000003000, 3, 205000, "", True, "likely", ["0:4"], []],
            ],
        },
    )

    res_dir = private_dir / "catalog-resolution"
    resolve_listening_history(store, sid, hist_path, res_dir, private_root=private_dir)
    gen_dir, _ = load_verified_generation(res_dir, expected_snapshot_id=sid, expected_history_path=hist_path)
    rec = {r["local_recording_id"]: r for r in pq.read_table(gen_dir / "resolved_recordings.parquet").to_pylist()}

    # MUST NOT select Guest Artist's recording under Artist One (nor restore via canonical fallback)!
    assert rec["r-guest"]["status"] == "unresolved"
    assert rec["r-guest"]["canonical_recording_mbid"] is None
    # Compatible track credit MUST NOT override incompatible recording credit on exact release OR release group,
    # and canonical fallback MUST NOT restore it!
    assert rec["r-mismatch-exact"]["status"] == "unresolved"
    assert rec["r-mismatch-exact"]["canonical_recording_mbid"] is None
    assert rec["r-mismatch-rg"]["status"] == "unresolved"
    assert rec["r-mismatch-rg"]["canonical_recording_mbid"] is None
    # MUST prioritize exact verified release 100 -> picks recording 1001 cleanly!
    assert rec["r-exact-rel"]["status"] == "verified"
    assert rec["r-exact-rel"]["match_method"] == "artist_exact_release_track"
    assert rec["r-exact-rel"]["resolved_recording_mbid"] == "d0000001-0000-0000-0000-000000001001"


# =============================================================================
# P1-3: Upstream Unidecode normalization & boundary-shift collision rejection
# =============================================================================
def test_p1_3_unicode_canonical_lookup_and_boundary_collision_rejection(tmp_path: Path) -> None:
    # Japanese artist/title produces non-empty upstream-exact combined_lookup
    jp_key = combined_canonical_lookup("宇多田ヒカル", "光")
    assert len(jp_key) > 5
    assert script_bucket("宇多田ヒカル") == "non_latin"
    assert canonical_token("Radio") != canonical_token("Radiohead")

    store, sid = _build_fixture_catalog(tmp_path)
    private_dir = tmp_path / "private"
    hist_path = private_dir / "history.listenome.gz"
    _save_history(
        hist_path,
        {
            "version": 2,
            "listeners": [{"id": "l1", "name": "L1", "timeZone": "America/Los_Angeles"}],
            "accounts": [{"id": "acc1", "listenerId": "l1", "provider": "spotify"}],
            "imports": [{"id": "import-1", "accountId": "acc1", "format": "spotify-standard", "version": "1", "synthetic": True}],
            "artists": [{"id": "a-radio", "name": "Radio", "ownerId": "l1"}],
            "albums": [{"id": "alb-unk", "artistId": "a-radio", "name": "Unknown album"}],
            # Concatenates to "radiohead15step" == Radiohead + 15 Step! MUST NOT MATCH!
            "recordings": [{"id": "r-collide", "artistId": "a-radio", "name": "Head 15 Step"}],
            "tracks": [{"id": "t1", "artistId": "a-radio", "albumId": "alb-unk", "recordingId": "r-collide", "name": "Head 15 Step"}],
            "rows": [[1700000000000, 0, 237000, "", True, "likely", ["0:1"], []]],
        },
    )

    res_dir = private_dir / "catalog-resolution"
    resolve_listening_history(store, sid, hist_path, res_dir, private_root=private_dir)
    gen_dir, _ = load_verified_generation(res_dir, expected_snapshot_id=sid, expected_history_path=hist_path)
    rec = {r["local_recording_id"]: r for r in pq.read_table(gen_dir / "resolved_recordings.parquet").to_pylist()}
    assert rec["r-collide"]["status"] == "unresolved"
    assert rec["r-collide"]["canonical_recording_mbid"] is None


# =============================================================================
# P1-4: Single partial playback must NOT disambiguate; 3+ majority mode can (held out from eval)
# =============================================================================
def test_p1_4_single_partial_playback_cannot_disambiguate_recordings(tmp_path: Path) -> None:
    store = LocalCatalogStore(tmp_path / "catalog")
    sid = "mb-p14__canon-p14"
    inv: dict[str, Any] = {}

    _write_mb_table(store, sid, "artist", [{"id": 1, "gid": "a0000001-0000-0000-0000-000000000001", "name": "Duration Band", "sort_name": "Duration Band", "ended": False}], inv)
    _write_mb_table(store, sid, "artist_gid_redirect", [], inv)
    _write_mb_table(store, sid, "artist_credit", [{"id": 1, "name": "Duration Band", "artist_count": 1}], inv)
    _write_mb_table(store, sid, "artist_credit_name", [{"artist_credit": 1, "position": 0, "artist": 1, "name": "Duration Band"}], inv)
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
            {"id": 1000, "gid": "d0000001-0000-0000-0000-000000001000", "name": "Dual Cut", "artist_credit": 1, "length": 65000, "video": False},
            {"id": 1001, "gid": "d0000001-0000-0000-0000-000000001001", "name": "Dual Cut", "artist_credit": 1, "length": 290000, "video": False},
            {"id": 1002, "gid": "d0000001-0000-0000-0000-000000001002", "name": "Supported Cut", "artist_credit": 1, "length": 65000, "video": False},
            {"id": 1003, "gid": "d0000001-0000-0000-0000-000000001003", "name": "Supported Cut", "artist_credit": 1, "length": 290000, "video": False},
        ],
        inv,
    )
    _write_mb_table(store, sid, "recording_gid_redirect", [], inv)
    atomic_write_json(store.manifest_path(sid, "table_inventory.json"), {"snapshot_id": sid, "tables": inv})
    build_duckdb_catalog(store, sid, materialize_indexes=False, allow_incomplete=True)

    private_dir = tmp_path / "private"
    hist_path = private_dir / "history.listenome.gz"
    _save_history(
        hist_path,
        {
            "version": 2,
            "listeners": [{"id": "l1", "name": "L1", "timeZone": "America/Los_Angeles"}],
            "accounts": [{"id": "acc1", "listenerId": "l1", "provider": "spotify"}],
            "imports": [{"id": "import-1", "accountId": "acc1", "format": "spotify-standard", "version": "1", "synthetic": True}],
            "artists": [{"id": "a1", "name": "Duration Band", "ownerId": "l1"}],
            "albums": [{"id": "alb1", "artistId": "a1", "name": "Unknown album"}],
            "recordings": [
                {"id": "r-single-partial", "artistId": "a1", "name": "Dual Cut"},
                {"id": "r-supported-mode", "artistId": "a1", "name": "Supported Cut"},
            ],
            "tracks": [
                {"id": "t1", "artistId": "a1", "albumId": "alb1", "recordingId": "r-single-partial", "name": "Dual Cut"},
                {"id": "t2", "artistId": "a1", "albumId": "alb1", "recordingId": "r-supported-mode", "name": "Supported Cut"},
            ],
            "rows": [
                # Single 65s playback -> MUST NOT select 65s recording!
                [1700000000000, 0, 65000, "", True, "unknown", ["0:1"], []],
                # Three 290s likely-complete playbacks (strict majority >= 3 + full-play evidence) -> CAN disambiguate as probable & flagged used_duration_for_matching!
                [1700000001000, 1, 290000, "", True, "likely", ["0:2"], []],
                [1700000002000, 1, 290000, "", True, "likely", ["0:3"], []],
                [1700000003000, 1, 290000, "", True, "likely", ["0:4"], []],
            ],
        },
    )

    res_dir = private_dir / "catalog-resolution"
    resolve_listening_history(store, sid, hist_path, res_dir, private_root=private_dir)
    gen_dir, _ = load_verified_generation(res_dir, expected_snapshot_id=sid, expected_history_path=hist_path)
    rec = {r["local_recording_id"]: r for r in pq.read_table(gen_dir / "resolved_recordings.parquet").to_pylist()}

    assert rec["r-single-partial"]["status"] == "ambiguous"
    assert rec["r-single-partial"]["supported_observed_length_ms"] is None
    assert rec["r-supported-mode"]["status"] == "probable"
    assert rec["r-supported-mode"]["resolved_recording_mbid"] == "d0000001-0000-0000-0000-000000001003"
    assert rec["r-supported-mode"]["used_duration_for_matching"] is True

    # Ungated duration concordance must EXCLUDE r-supported-mode because duration was used for matching!
    ev = evaluate_enrichment(store, sid, hist_path, res_dir, private_root=private_dir, run_masked_benchmark=False)
    assert ev["duration_enrichment"]["ungated_concordance_against_supported_observed_lengths"]["sample_recordings"] == 0
    assert ev["duration_enrichment"]["duration_gated_conditional_concordance"]["sample_recordings"] == 1


# =============================================================================
# P1-5, P2-4, P2-5, P2-6: Unidentified plays, zero-play exclusion, named <= 100%,
# null release status != Official, no fabricated canonical IDs, multi-ISRC canonical
# =============================================================================
def test_p1_5_p2_4_p2_5_denominators_null_status_and_canonical_separation(tmp_path: Path) -> None:
    store = LocalCatalogStore(tmp_path / "catalog")
    sid = "mb-p15__canon-none"
    inv: dict[str, Any] = {}

    # Catalog WITHOUT mb_canonical tables + a release with NULL status!
    _write_mb_table(store, sid, "artist", [{"id": 1, "gid": "a0000001-0000-0000-0000-000000000001", "name": "Status Band", "sort_name": "Status Band", "ended": False}], inv)
    _write_mb_table(store, sid, "artist_gid_redirect", [], inv)
    _write_mb_table(store, sid, "artist_credit", [{"id": 1, "name": "Status Band", "artist_count": 1}], inv)
    _write_mb_table(store, sid, "artist_credit_name", [{"artist_credit": 1, "position": 0, "artist": 1, "name": "Status Band"}], inv)
    _write_mb_table(store, sid, "release_status", [{"id": 1, "name": "Official"}], inv)
    _write_mb_table(store, sid, "release_group_primary_type", [{"id": 1, "name": "Album"}], inv)
    _write_mb_table(store, sid, "release_group_secondary_type", [{"id": 1, "name": "Compilation"}], inv)
    _write_mb_table(store, sid, "release_group_secondary_type_join", [], inv)
    _write_mb_table(
        store, sid, "release_group",
        [
            {"id": 10, "gid": "b0000001-0000-0000-0000-000000000010", "name": "Named Album", "artist_credit": 1, "type": 1},
            {"id": 11, "gid": "b0000001-0000-0000-0000-000000000011", "name": "Unknown Status Album", "artist_credit": 1, "type": 1},
        ],
        inv,
    )
    _write_mb_table(
        store, sid, "release",
        [
            {"id": 100, "gid": "c0000001-0000-0000-0000-000000000100", "name": "Named Album", "artist_credit": 1, "release_group": 10, "status": 1},
            # NULL release status -> MUST NOT be counted as Official!
            {"id": 101, "gid": "c0000001-0000-0000-0000-000000000101", "name": "Unknown Status Album", "artist_credit": 1, "release_group": 11, "status": None},
        ],
        inv,
    )
    _write_mb_table(store, sid, "release_gid_redirect", [], inv)
    _write_mb_table(store, sid, "medium", [{"id": 200, "release": 100, "position": 1}, {"id": 201, "release": 101, "position": 1}], inv)
    _write_mb_table(
        store, sid, "recording",
        [
            {"id": 1000, "gid": "d0000001-0000-0000-0000-000000001000", "name": "Song A", "artist_credit": 1, "length": 200000, "video": False},
            {"id": 1001, "gid": "d0000001-0000-0000-0000-000000001001", "name": "Song Null Status", "artist_credit": 1, "length": 210000, "video": False},
        ],
        inv,
    )
    _write_mb_table(store, sid, "recording_gid_redirect", [], inv)
    _write_mb_table(
        store, sid, "track",
        [
            {"id": 300, "gid": "e0000001-0000-0000-0000-000000000300", "recording": 1000, "medium": 200, "position": 1, "name": "Song A", "artist_credit": 1, "length": 200000},
            {"id": 301, "gid": "e0000001-0000-0000-0000-000000000301", "recording": 1001, "medium": 201, "position": 1, "name": "Song Null Status", "artist_credit": 1, "length": 210000},
        ],
        inv,
    )
    atomic_write_json(store.manifest_path(sid, "table_inventory.json"), {"snapshot_id": sid, "tables": inv})
    build_duckdb_catalog(store, sid, materialize_indexes=False, allow_incomplete=True)

    private_dir = tmp_path / "private"
    hist_path = private_dir / "history.listenome.gz"
    _save_history(
        hist_path,
        {
            "version": 2,
            "listeners": [{"id": "l1", "name": "L1", "timeZone": "America/Los_Angeles"}],
            "accounts": [{"id": "acc1", "listenerId": "l1", "provider": "spotify"}],
            "imports": [{"id": "import-1", "accountId": "acc1", "format": "spotify-extended", "version": "1", "synthetic": True}],
            "artists": [
                {"id": "a1", "name": "Status Band", "ownerId": "l1"},
                {"id": "a-zero", "name": "Zero Play Artist", "ownerId": "l1"},
            ],
            "albums": [
                {"id": "alb-named", "artistId": "a1", "name": "Named Album"},
                # Placeholder album WITH a valid release MBID (Astra P1-5 repro!)
                {"id": "alb-ph-id", "artistId": "a1", "name": "Unknown album", "identifiers": {"musicbrainz": "c0000001-0000-0000-0000-000000000100"}},
                {"id": "alb-ph-null", "artistId": "a1", "name": "Unknown album"},
                {"id": "alb-zero", "artistId": "a-zero", "name": "Zero Album"},
            ],
            "recordings": [
                {"id": "r1", "artistId": "a1", "name": "Song A"},
                {"id": "r2", "artistId": "a1", "name": "Song Null Status"},
                {"id": "r-zero", "artistId": "a-zero", "name": "Zero Song"},
            ],
            "tracks": [
                {"id": "t1", "artistId": "a1", "albumId": "alb-named", "recordingId": "r1", "name": "Song A"},
                {"id": "t2", "artistId": "a1", "albumId": "alb-ph-id", "recordingId": "r1", "name": "Song A"},
                {"id": "t3", "artistId": "a1", "albumId": "alb-ph-null", "recordingId": "r2", "name": "Song Null Status"},
                {"id": "t-zero", "artistId": "a-zero", "albumId": "alb-zero", "recordingId": "r-zero", "name": "Zero Song"},
            ],
            "rows": [
                # 1 named play, 1 placeholder-with-MBID play, 1 null-status placeholder play, 1 UNIDENTIFIED play (tidx = -1)!
                [1700000000000, 0, 200000, "", True, "likely", ["0:1"], []],
                [1700000001000, 1, 200000, "", True, "likely", ["0:2"], []],
                [1700000002000, 2, 210000, "", True, "likely", ["0:3"], []],
                [1700000003000, -1, 150000, "", True, "unknown", ["0:4"], []],
            ],
        },
    )

    res_dir = private_dir / "catalog-resolution"
    resolve_listening_history(store, sid, hist_path, res_dir, private_root=private_dir)
    gen_dir, _ = load_verified_generation(res_dir, expected_snapshot_id=sid, expected_history_path=hist_path)

    # P2-4: Without mb_canonical, canonical MBIDs must remain NULL (never fabricated!)
    rec = {r["local_recording_id"]: r for r in pq.read_table(gen_dir / "resolved_recordings.parquet").to_pylist()}
    assert rec["r1"]["canonical_recording_mbid"] is None
    # P2-5: Null status release MUST NOT be counted as Official!
    assert rec["r2"]["official_release_group_count"] == 0
    assert rec["r2"]["unknown_status_release_group_count"] == 1
    assert rec["r2"]["album_multiplicity_class"] == "only_unknown_status_releases"
    assert rec["r2"]["inferred_release_group_mbid"] is None

    # P1-5: Conserved denominators include unidentified plays, named % NEVER exceeds 100%, zero-play entities excluded!
    ev = evaluate_enrichment(store, sid, hist_path, res_dir, private_root=private_dir, run_masked_benchmark=False)
    den = ev["overall"]["denominators"]
    assert den["all_qualifying_plays"] == 4
    assert den["identifiable_qualifying_plays"] == 3
    assert den["unidentified_qualifying_plays"] == 1
    assert den["all_observed_ms"] == 760000
    assert den["unidentified_observed_ms"] == 150000

    assert ev["overall"]["artists"]["catalog_total"] == 2
    assert ev["overall"]["artists"]["listened_unique_total"] == 1
    assert ev["overall"]["frequently_displayed_entities"]["top_25"]["artists_total"] == 1

    albs = ev["overall"]["albums_and_release_groups"]
    assert albs["unique_named"] == 1
    assert albs["named_verified"] == 1
    assert albs["named_verified_pct"] == 100.0
    assert albs["named_verified_or_probable_of_named_plays_pct"] == 100.0
    assert albs["placeholder_verified_by_id"] == 1
    assert ev["overall"]["artists"]["play_weighted_verified_of_all_pct"] == 75.0
    assert ev["overall"]["artists"]["play_weighted_verified_or_probable_of_identifiable_pct"] == 100.0


def test_p2_4_multi_isrc_canonical_and_p2_5_missing_status_table(tmp_path: Path) -> None:
    store = LocalCatalogStore(tmp_path / "catalog")
    sid = "mb-isrc__canon-isrc"
    inv: dict[str, Any] = {}

    # Omit release_status table intentionally to verify 'status_unavailable'!
    _write_mb_table(store, sid, "artist", [{"id": 1, "gid": "a0000001-0000-0000-0000-000000000001", "name": "ISRC Band", "sort_name": "ISRC Band", "ended": False}], inv)
    _write_mb_table(store, sid, "artist_gid_redirect", [], inv)
    _write_mb_table(store, sid, "artist_credit", [{"id": 1, "name": "ISRC Band", "artist_count": 1}], inv)
    _write_mb_table(store, sid, "artist_credit_name", [{"artist_credit": 1, "position": 0, "artist": 1, "name": "ISRC Band"}], inv)
    _write_mb_table(store, sid, "release_group", [], inv)
    _write_mb_table(store, sid, "release", [], inv)
    _write_mb_table(store, sid, "release_gid_redirect", [], inv)
    _write_mb_table(store, sid, "medium", [], inv)
    _write_mb_table(store, sid, "track", [], inv)
    _write_mb_table(
        store, sid, "recording",
        [
            {"id": 1000, "gid": "d0000001-0000-0000-0000-000000001000", "name": "Shared ISRC", "artist_credit": 1, "length": 200000, "video": False},
            {"id": 1001, "gid": "d0000001-0000-0000-0000-000000001001", "name": "Shared ISRC", "artist_credit": 1, "length": 201000, "video": False},
        ],
        inv,
    )
    _write_mb_table(store, sid, "recording_gid_redirect", [], inv)
    _write_mb_table(
        store, sid, "isrc",
        [
            {"id": 1, "recording": 1000, "isrc": "USRC99999999"},
            {"id": 2, "recording": 1001, "isrc": "USRC99999999"},
        ],
        inv,
    )
    _write_canonical_table(
        store, sid, "canonical_recording_redirect",
        {
            "recording_mbid": ["d0000001-0000-0000-0000-000000001000", "d0000001-0000-0000-0000-000000001001"],
            "canonical_recording_mbid": ["d0000001-0000-0000-0000-000000001000", "d0000001-0000-0000-0000-000000001000"],
            "canonical_release_mbid": ["c0000001-0000-0000-0000-000000000100", "c0000001-0000-0000-0000-000000000100"],
        },
        inv,
    )
    atomic_write_json(store.manifest_path(sid, "table_inventory.json"), {"snapshot_id": sid, "tables": inv})
    build_duckdb_catalog(store, sid, materialize_indexes=False, allow_incomplete=True)

    private_dir = tmp_path / "private"
    hist_path = private_dir / "history.listenome.gz"
    _save_history(
        hist_path,
        {
            "version": 2,
            "listeners": [{"id": "l1", "name": "L1", "timeZone": "America/Los_Angeles"}],
            "accounts": [{"id": "acc1", "listenerId": "l1", "provider": "spotify"}],
            "imports": [{"id": "import-1", "accountId": "acc1", "format": "spotify-standard", "version": "1", "synthetic": True}],
            "artists": [{"id": "a1", "name": "ISRC Band", "ownerId": "l1"}],
            "albums": [{"id": "alb1", "artistId": "a1", "name": "Unknown album"}],
            "recordings": [{"id": "r1", "artistId": "a1", "name": "Shared ISRC", "identifiers": {"isrc": "USRC99999999"}}],
            "tracks": [{"id": "t1", "artistId": "a1", "albumId": "alb1", "recordingId": "r1", "name": "Shared ISRC"}],
            "rows": [[1700000000000, 0, 200000, "", True, "likely", ["0:1"], []]],
        },
    )

    res_dir = private_dir / "catalog-resolution"
    resolve_listening_history(store, sid, hist_path, res_dir, private_root=private_dir)
    gen_dir, _ = load_verified_generation(res_dir, expected_snapshot_id=sid, expected_history_path=hist_path)
    rec = pq.read_table(gen_dir / "resolved_recordings.parquet").to_pylist()[0]
    # Multi-ISRC resolving to one canonical group must NOT fabricate an arbitrary exact recording MBID!
    assert rec["status"] == "probable"
    assert rec["match_method"] == "isrc_canonical_group"
    assert rec["match_scope"] == "canonical_recording"
    assert rec["resolved_recording_mbid"] is None
    assert rec["canonical_recording_mbid"] == "d0000001-0000-0000-0000-000000001000"
    assert rec["album_multiplicity_class"] == "status_unavailable"

