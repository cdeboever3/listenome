"""Integration tests for entity resolution, redirects, canonicalization, ambiguity, and evaluation."""

from __future__ import annotations

import gzip
import json
from pathlib import Path

import duckdb
import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from catalog.artwork_hints import export_artwork_hints
from catalog.covers import release_group_covers
from catalog.duckdb_catalog import build_duckdb_catalog
from catalog.duckdb_runtime import open_private_duckdb
from catalog.evaluate import evaluate_enrichment
from catalog.generations import load_verified_generation
from catalog.resolve import resolve_listening_history
from catalog.schema import MB_TABLES
from catalog.storage import LocalCatalogStore, atomic_write_json, sha256_file


def _write_mb_table(
    store: LocalCatalogStore,
    snapshot_id: str,
    table_name: str,
    rows: list[dict],
    inventory_tables: dict,
) -> None:
    spec = MB_TABLES[table_name]
    schema = spec.arrow_schema()
    dest = store.parquet_path(snapshot_id, spec.license_tier, spec.parquet_group, spec.parquet_name)
    dest.parent.mkdir(parents=True, exist_ok=True)
    cols = {}
    for field in schema:
        vals = [r.get(field.name) for r in rows]
        cols[field.name] = pa.array(vals, type=field.type)
    tbl = pa.Table.from_pydict(cols, schema=schema)
    pq.write_table(tbl, dest, compression="zstd")
    inventory_tables[table_name] = {
        "table": table_name,
        "parquet_name": spec.parquet_name,
        "license_tier": spec.license_tier,
        "parquet_group": spec.parquet_group,
        "domain": spec.domain,
        "rows": tbl.num_rows,
        "parquet_bytes": dest.stat().st_size,
        "parquet_sha256": sha256_file(dest),
        "relative_parquet_path": dest.relative_to(store.root).as_posix(),
    }


def _write_canonical_table(
    store: LocalCatalogStore,
    snapshot_id: str,
    table_name: str,
    data: dict[str, list],
    inventory_tables: dict,
) -> None:
    dest = store.parquet_path(snapshot_id, "cc0", "canonical", table_name)
    dest.parent.mkdir(parents=True, exist_ok=True)
    tbl = pa.Table.from_pydict(data)
    pq.write_table(tbl, dest, compression="zstd")
    inventory_tables[table_name] = {
        "table": table_name,
        "parquet_name": table_name,
        "license_tier": "cc0",
        "parquet_group": "canonical",
        "domain": "canonical",
        "rows": tbl.num_rows,
        "parquet_bytes": dest.stat().st_size,
        "parquet_sha256": sha256_file(dest),
        "relative_parquet_path": dest.relative_to(store.root).as_posix(),
    }


def _build_fixture_catalog(tmp_path: Path) -> tuple[LocalCatalogStore, str]:
    store = LocalCatalogStore(tmp_path / "catalog")
    sid = "mb-fixture__canon-fixture"
    inv_tables: dict = {}

    # Artists:
    # 1: Radiohead (direct & redirect target)
    # 2, 3: Two homonymous artists named "Aurora" (id=2 has song "Runaway", id=3 has song "Other")
    # 4, 5: Two homonymous artists named "Ghost" (neither corroborated -> stays ambiguous!)
    # 6: Artist B with alias "The Alias"
    _write_mb_table(
        store,
        sid,
        "artist",
        [
            {"id": 1, "gid": "a74b1b7f-71a5-4011-9441-d0b5e4122711", "name": "Radiohead", "sort_name": "Radiohead", "type": 2, "area": 1, "begin_date_year": 1985, "ended": False},
            {"id": 2, "gid": "11111111-1111-1111-1111-111111111112", "name": "Aurora", "sort_name": "Aurora", "type": 1, "area": 2, "comment": "Norwegian singer", "ended": False},
            {"id": 3, "gid": "11111111-1111-1111-1111-111111111113", "name": "Aurora", "sort_name": "Aurora", "type": 2, "area": 1, "comment": "UK trance duo", "ended": False},
            {"id": 4, "gid": "11111111-1111-1111-1111-111111111114", "name": "Ghost", "sort_name": "Ghost", "type": 2, "comment": "Swedish rock band", "ended": False},
            {"id": 5, "gid": "11111111-1111-1111-1111-111111111115", "name": "Ghost", "sort_name": "Ghost", "type": 2, "comment": "Japanese psych band", "ended": False},
            {"id": 6, "gid": "11111111-1111-1111-1111-111111111116", "name": "Miro Lane", "sort_name": "Lane, Miro", "type": 1, "ended": False},
        ],
        inv_tables,
    )
    _write_mb_table(
        store, sid, "artist_gid_redirect",
        [{"gid": "99999999-9999-9999-9999-999999999991", "new_id": 1}],
        inv_tables,
    )
    _write_mb_table(store, sid, "artist_type", [{"id": 1, "name": "Person"}, {"id": 2, "name": "Group"}], inv_tables)
    _write_mb_table(store, sid, "gender", [{"id": 1, "name": "Female"}], inv_tables)
    _write_mb_table(store, sid, "area", [{"id": 1, "gid": "aa000000-0000-0000-0000-000000000001", "name": "United Kingdom"}, {"id": 2, "gid": "aa000000-0000-0000-0000-000000000002", "name": "Norway"}], inv_tables)
    _write_mb_table(store, sid, "iso_3166_1", [{"area": 1, "code": "GB"}, {"area": 2, "code": "NO"}], inv_tables)
    _write_mb_table(store, sid, "artist_alias", [{"id": 1, "artist": 6, "name": "The Alias"}], inv_tables)
    _write_mb_table(
        store,
        sid,
        "artist_credit",
        [
            {"id": 1, "name": "Radiohead", "artist_count": 1},
            {"id": 2, "name": "Aurora", "artist_count": 1},
            {"id": 3, "name": "Aurora", "artist_count": 1},
            {"id": 6, "name": "Miro Lane", "artist_count": 1},
            {"id": 7, "name": "Radiohead & Miro Lane", "artist_count": 2},
        ],
        inv_tables,
    )
    _write_mb_table(
        store,
        sid,
        "artist_credit_name",
        [
            {"artist_credit": 1, "position": 0, "artist": 1, "name": "Radiohead"},
            {"artist_credit": 2, "position": 0, "artist": 2, "name": "Aurora"},
            {"artist_credit": 3, "position": 0, "artist": 3, "name": "Aurora"},
            {"artist_credit": 6, "position": 0, "artist": 6, "name": "Miro Lane"},
            {"artist_credit": 7, "position": 0, "artist": 1, "name": "Radiohead"},
            {"artist_credit": 7, "position": 1, "artist": 6, "name": "Miro Lane"},
        ],
        inv_tables,
    )

    # Release groups & Releases
    _write_mb_table(store, sid, "release_status", [{"id": 1, "name": "Official"}, {"id": 2, "name": "Promotion"}], inv_tables)
    _write_mb_table(store, sid, "release_group_primary_type", [{"id": 1, "name": "Album"}, {"id": 3, "name": "Single"}], inv_tables)
    _write_mb_table(store, sid, "release_group_secondary_type_join", [], inv_tables)
    _write_mb_table(
        store,
        sid,
        "release_group",
        [
            {"id": 10, "gid": "6e335887-60ba-38f0-95af-fae7774336bf", "name": "In Rainbows", "artist_credit": 1, "type": 1},
            {"id": 11, "gid": "6e335887-60ba-38f0-95af-fae7774336b2", "name": "In Rainbows", "artist_credit": 1, "type": 3},
            {"id": 12, "gid": "6e335887-60ba-38f0-95af-fae7774336b3", "name": "All My Demons", "artist_credit": 2, "type": 1},
            {"id": 13, "gid": "6e335887-60ba-38f0-95af-fae7774336b4", "name": "Best Of Radiohead", "artist_credit": 1, "type": 1},
        ],
        inv_tables,
    )
    _write_mb_table(
        store,
        sid,
        "release",
        [
            {"id": 100, "gid": "e95dfc91-ed85-47b3-a870-6844dbdc39fa", "name": "In Rainbows", "artist_credit": 1, "release_group": 10, "status": 2},
            {"id": 101, "gid": "e9b0f69e-ee3d-36ed-8c12-f8ee65f87e45", "name": "In Rainbows", "artist_credit": 1, "release_group": 10, "status": 1},
            {"id": 102, "gid": "e9b0f69e-ee3d-36ed-8c12-f8ee65f87e46", "name": "In Rainbows", "artist_credit": 1, "release_group": 11, "status": 1},
            {"id": 103, "gid": "e9b0f69e-ee3d-36ed-8c12-f8ee65f87e47", "name": "All My Demons", "artist_credit": 2, "release_group": 12, "status": 1},
            {"id": 104, "gid": "e9b0f69e-ee3d-36ed-8c12-f8ee65f87e48", "name": "Best Of Radiohead", "artist_credit": 1, "release_group": 13, "status": 1},
        ],
        inv_tables,
    )
    _write_mb_table(store, sid, "release_gid_redirect", [], inv_tables)
    _write_mb_table(
        store,
        sid,
        "release_country",
        [
            {"release": 101, "country": 1, "date_year": 2007, "date_month": 10, "date_day": 10},
            {"release": 103, "country": 2, "date_year": 2016, "date_month": 3, "date_day": 11},
        ],
        inv_tables,
    )
    _write_mb_table(store, sid, "release_unknown_country", [], inv_tables)

    # Recordings, Media, Tracks, ISRCs, URL crosswalks
    _write_mb_table(
        store,
        sid,
        "recording",
        [
            {"id": 1000, "gid": "c0000001-0000-0000-0000-000000000001", "name": "15 Step", "artist_credit": 1, "length": 237000, "video": False},
            {"id": 1001, "gid": "c0000001-0000-0000-0000-000000000002", "name": "Reckoner", "artist_credit": 1, "length": 290000, "video": False},
            {"id": 1002, "gid": "c0000001-0000-0000-0000-000000000003", "name": "Runaway", "artist_credit": 2, "length": 248000, "video": False},
            {"id": 1003, "gid": "c0000001-0000-0000-0000-000000000004", "name": "Spotify Track", "artist_credit": 1, "length": 200000, "video": False},
            {"id": 1004, "gid": "c0000001-0000-0000-0000-000000000005", "name": "ISRC Song", "artist_credit": 6, "length": 215000, "video": False},
            {"id": 1005, "gid": "c0000001-0000-0000-0000-000000000006", "name": "Weird Fishes", "artist_credit": 1, "length": 318000, "video": False},
        ],
        inv_tables,
    )
    _write_mb_table(
        store, sid, "recording_gid_redirect",
        [{"gid": "c9999999-0000-0000-0000-000000000001", "new_id": 1000}],
        inv_tables,
    )
    _write_mb_table(
        store,
        sid,
        "medium",
        [
            {"id": 200, "release": 101, "position": 1},
            {"id": 201, "release": 102, "position": 1},
            {"id": 202, "release": 103, "position": 1},
            {"id": 203, "release": 104, "position": 1},
        ],
        inv_tables,
    )
    _write_mb_table(
        store,
        sid,
        "track",
        [
            # 15 Step appears on TWO official RGs (In Rainbows Album + Best Of) -> multi-album!
            {"id": 300, "gid": "trk00001-0000-0000-0000-000000000001", "recording": 1000, "medium": 200, "position": 1, "name": "15 Step", "artist_credit": 1, "length": 237000},
            {"id": 301, "gid": "trk00001-0000-0000-0000-000000000002", "recording": 1001, "medium": 200, "position": 7, "name": "Reckoner", "artist_credit": 1, "length": 290000},
            {"id": 302, "gid": "trk00001-0000-0000-0000-000000000003", "recording": 1005, "medium": 200, "position": 4, "name": "Weird Fishes", "artist_credit": 1, "length": 318000},
            {"id": 303, "gid": "trk00001-0000-0000-0000-000000000004", "recording": 1000, "medium": 203, "position": 1, "name": "15 Step", "artist_credit": 1, "length": 237000},
            # Runaway appears on ONLY ONE official RG (All My Demons) -> single RG candidate!
            {"id": 304, "gid": "trk00001-0000-0000-0000-000000000005", "recording": 1002, "medium": 202, "position": 1, "name": "Runaway", "artist_credit": 2, "length": 248000},
            # Single RG 11 only has Reckoner
            {"id": 305, "gid": "trk00001-0000-0000-0000-000000000006", "recording": 1001, "medium": 201, "position": 1, "name": "Reckoner", "artist_credit": 1, "length": 290000},
        ],
        inv_tables,
    )
    _write_mb_table(store, sid, "isrc", [{"id": 1, "recording": 1004, "isrc": "USRC17607839"}], inv_tables)

    # External Spotify URL crosswalk
    _write_mb_table(
        store,
        sid,
        "url",
        [{"id": 50, "gid": "url00001-0000-0000-0000-000000000050", "url": "https://open.spotify.com/track/2fuCquhmrzHpu5xcA1ci9x"}],
        inv_tables,
    )
    _write_mb_table(store, sid, "l_artist_url", [], inv_tables)
    _write_mb_table(store, sid, "l_release_url", [], inv_tables)
    _write_mb_table(store, sid, "l_release_group_url", [], inv_tables)
    _write_mb_table(store, sid, "l_recording_url", [{"id": 1, "link": 1, "entity0": 1003, "entity1": 50}], inv_tables)

    # Relationships & Genres & CAA
    _write_mb_table(store, sid, "link_type", [{"id": 1, "name": "member of band", "link_phrase": "member of", "reverse_link_phrase": "has member"}], inv_tables)
    _write_mb_table(store, sid, "link", [{"id": 1, "link_type": 1, "begin_date_year": 1985, "ended": False}], inv_tables)
    _write_mb_table(store, sid, "l_artist_artist", [{"id": 1, "link": 1, "entity0": 6, "entity1": 1, "entity0_credit": "", "entity1_credit": ""}], inv_tables)
    _write_mb_table(store, sid, "genre", [{"id": 1, "gid": "gen00001-0000-0000-0000-000000000001", "name": "art rock"}], inv_tables)
    _write_mb_table(store, sid, "tag", [{"id": 1, "name": "art rock", "ref_count": 100}], inv_tables)
    _write_mb_table(store, sid, "artist_tag", [{"artist": 1, "tag": 1, "count": 50}], inv_tables)

    # CAA: In Rainbows Official release 101 is representative approved front; All My Demons has NO cover art
    _write_mb_table(store, sid, "cover_art_archive.art_type", [{"id": 1, "name": "Front"}, {"id": 2, "name": "Back"}], inv_tables)
    _write_mb_table(store, sid, "cover_art_archive.image_type", [{"mime_type": "image/jpeg", "suffix": "jpg"}], inv_tables)
    _write_mb_table(
        store, sid, "cover_art_archive.cover_art",
        [
            {"id": 9001, "release": 101, "comment": "", "ordering": 1, "edits_pending": 0, "mime_type": "image/jpeg", "thumb_250_filesize": 12000},
            {"id": 9002, "release": 100, "comment": "Promo disc", "ordering": 1, "edits_pending": 0, "mime_type": "image/jpeg", "thumb_250_filesize": 11000},
        ],
        inv_tables,
    )
    _write_mb_table(
        store, sid, "cover_art_archive.cover_art_type",
        [{"id": 9001, "type_id": 1}, {"id": 9002, "type_id": 1}],
        inv_tables,
    )
    _write_mb_table(
        store, sid, "cover_art_archive.release_group_cover_art",
        [{"release_group": 10, "release": 101}],
        inv_tables,
    )

    # Canonical data tables
    _write_canonical_table(
        store,
        sid,
        "canonical_musicbrainz_data",
        {
            "id": [1, 2],
            "artist_credit_id": [1, 2],
            "artist_mbids": ["{a74b1b7f-71a5-4011-9441-d0b5e4122711}", "{11111111-1111-1111-1111-111111111112}"],
            "artist_credit_name": ["Radiohead", "Aurora"],
            "release_mbid": ["e9b0f69e-ee3d-36ed-8c12-f8ee65f87e45", "e9b0f69e-ee3d-36ed-8c12-f8ee65f87e47"],
            "release_name": ["In Rainbows", "All My Demons"],
            "recording_mbid": ["c0000001-0000-0000-0000-000000000001", "c0000001-0000-0000-0000-000000000003"],
            "recording_name": ["15 Step", "Runaway"],
            "combined_lookup": ["radiohead15step", "aurorarunaway"],
            "score": [100, 100],
            "year": [2007, 2016],
        },
        inv_tables,
    )
    _write_canonical_table(
        store,
        sid,
        "canonical_recording_redirect",
        {"recording_mbid": ["c0000001-0000-0000-0000-000000000001"], "canonical_recording_mbid": ["c0000001-0000-0000-0000-000000000001"], "canonical_release_mbid": ["e9b0f69e-ee3d-36ed-8c12-f8ee65f87e45"]},
        inv_tables,
    )
    _write_canonical_table(
        store,
        sid,
        "canonical_release_redirect",
        {"release_mbid": ["e95dfc91-ed85-47b3-a870-6844dbdc39fa"], "canonical_release_mbid": ["e9b0f69e-ee3d-36ed-8c12-f8ee65f87e45"]},
        inv_tables,
    )

    atomic_write_json(store.manifest_path(sid, "table_inventory.json"), {"snapshot_id": sid, "tables": inv_tables})
    store.write_latest_snapshot_id(sid)
    build_duckdb_catalog(store, sid, materialize_indexes=True, allow_incomplete=True)
    return store, sid


def test_full_entity_resolution_evaluation_and_artwork_hints(tmp_path: Path) -> None:
    store, sid = _build_fixture_catalog(tmp_path)

    # Create synthetic 2-listener history (Listener 1: Last.fm + Spotify extended; Listener 2: Spotify standard without albums)
    history = {
        "version": 2,
        "listeners": [
            {"id": "l1", "name": "Synthetic One", "timeZone": "America/Los_Angeles"},
            {"id": "l2", "name": "Synthetic Two", "timeZone": "America/Los_Angeles"},
        ],
        "accounts": [
            {"id": "acc1", "listenerId": "l1", "provider": "lastfm"},
            {"id": "acc2", "listenerId": "l2", "provider": "spotify"},
        ],
        "imports": [
            {"id": "import-1", "accountId": "acc1", "format": "lastfm-pages", "version": "1", "synthetic": True},
            {"id": "import-2", "accountId": "acc2", "format": "spotify-standard", "version": "1", "synthetic": True},
        ],
        "artists": [
            # Listener 1: redirected Radiohead MBID, homonym Aurora (corroborated), ambiguous Ghost, alias The Alias, collab credit
            {"id": "a1-rh", "name": "Radiohead", "ownerId": "l1", "identifiers": {"musicbrainz": "99999999-9999-9999-9999-999999999991"}},
            {"id": "a1-aur", "name": "Aurora", "ownerId": "l1"},
            {"id": "a1-gho", "name": "Ghost", "ownerId": "l1"},
            {"id": "a1-ali", "name": "The Alias", "ownerId": "l1"},
            {"id": "a1-col", "name": "Radiohead & Miro Lane", "ownerId": "l1"},
            # Listener 2: text-only Radiohead and Aurora (no MBIDs!)
            {"id": "a2-rh", "name": "Radiohead", "ownerId": "l2"},
            {"id": "a2-aur", "name": "Aurora", "ownerId": "l2"},
        ],
        "albums": [
            # Promo MBID for In Rainbows (exact release match!)
            {"id": "alb1-ir", "artistId": "a1-rh", "name": "In Rainbows", "identifiers": {"musicbrainz": "e95dfc91-ed85-47b3-a870-6844dbdc39fa"}},
            # Multi-RG title disambiguated by track overlap (In Rainbows Album vs Single)
            {"id": "alb1-ir-text", "artistId": "a1-rh", "name": "In Rainbows"},
            # Named album without CAA cover
            {"id": "alb1-amd", "artistId": "a1-aur", "name": "All My Demons"},
            # Placeholders for Listener 2 (Spotify standard)
            {"id": "alb2-unk-rh", "artistId": "a2-rh", "name": "Unknown album"},
            {"id": "alb2-unk-aur", "artistId": "a2-aur", "name": "Unknown album"},
            {"id": "alb1-unk-gho", "artistId": "a1-gho", "name": "Unknown album"},
            {"id": "alb1-unk-ali", "artistId": "a1-ali", "name": "Unknown album"},
        ],
        "recordings": [
            # Redirected recording MBID (15 Step)
            {"id": "r1-15", "artistId": "a1-rh", "name": "15 Step", "identifiers": {"musicbrainz": "c9999999-0000-0000-0000-000000000001"}},
            # Weird Fishes (helps disambiguate In Rainbows Album over Single)
            {"id": "r1-wf", "artistId": "a1-rh", "name": "Weird Fishes"},
            # Spotify URL crosswalk match
            {"id": "r1-sp", "artistId": "a1-rh", "name": "Spotify Track", "identifiers": {"spotify": "spotify:track:2fuCquhmrzHpu5xcA1ci9x"}},
            # ISRC match
            {"id": "r1-isrc", "artistId": "a1-ali", "name": "ISRC Song", "identifiers": {"isrc": "USRC17607839"}},
            # Aurora Runaway (corroborates Norwegian Aurora over UK trance Aurora)
            {"id": "r1-run", "artistId": "a1-aur", "name": "Runaway"},
            # Uncorroborated Ghost song
            {"id": "r1-gho", "artistId": "a1-gho", "name": "Mysterious Song"},
            # Listener 2: 15 Step (remaster suffix, multi-album!) + 15 Step (Live) MUST NOT merge with studio canonical!
            {"id": "r2-15-rem", "artistId": "a2-rh", "name": "15 Step - 2017 Remaster"},
            {"id": "r2-15-live", "artistId": "a2-rh", "name": "15 Step (Live)"},
            # Listener 2: Aurora Runaway (single official RG candidate!)
            {"id": "r2-run", "artistId": "a2-aur", "name": "Runaway"},
        ],
        "tracks": [
            {"id": "t1-15", "artistId": "a1-rh", "albumId": "alb1-ir", "recordingId": "r1-15", "name": "15 Step"},
            {"id": "t1-wf", "artistId": "a1-rh", "albumId": "alb1-ir-text", "recordingId": "r1-wf", "name": "Weird Fishes"},
            {"id": "t1-sp", "artistId": "a1-rh", "albumId": "alb1-ir", "recordingId": "r1-sp", "name": "Spotify Track"},
            {"id": "t1-isrc", "artistId": "a1-ali", "albumId": "alb1-unk-ali", "recordingId": "r1-isrc", "name": "ISRC Song"},
            {"id": "t1-run", "artistId": "a1-aur", "albumId": "alb1-amd", "recordingId": "r1-run", "name": "Runaway"},
            {"id": "t1-gho", "artistId": "a1-gho", "albumId": "alb1-unk-gho", "recordingId": "r1-gho", "name": "Mysterious Song"},
            {"id": "t2-15-rem", "artistId": "a2-rh", "albumId": "alb2-unk-rh", "recordingId": "r2-15-rem", "name": "15 Step - 2017 Remaster"},
            {"id": "t2-15-live", "artistId": "a2-rh", "albumId": "alb2-unk-rh", "recordingId": "r2-15-live", "name": "15 Step (Live)"},
            {"id": "t2-run", "artistId": "a2-aur", "albumId": "alb2-unk-aur", "recordingId": "r2-run", "name": "Runaway"},
        ],
        "rows": [
            # Listener 1 scrobble with unknown duration -> recoverable via catalog length!
            [1700000000000, 0, None, "", True, "assumed", ["0:1"], []],
            [1700000001000, 1, 318000, "", True, "likely", ["0:2"], []],
            [1700000002000, 2, 200000, "", True, "likely", ["0:3"], []],
            [1700000003000, 3, 215000, "", True, "likely", ["0:4"], []],
            [1700000004000, 4, 248000, "", True, "likely", ["0:5"], []],
            [1700000005000, 5, 180000, "", True, "likely", ["0:6"], []],
            # Listener 2 observed durations
            [1700000006000, 6, 237000, "", True, "likely", ["1:1"], []],
            [1700000007000, 7, 260000, "", True, "likely", ["1:2"], []],
            [1700000008000, 8, 248000, "", True, "likely", ["1:3"], []],
        ],
    }

    private_dir = tmp_path / "private"
    private_dir.mkdir()
    hist_path = private_dir / "history.listenome.gz"
    with gzip.open(hist_path, "wt", encoding="utf-8") as fh:
        json.dump(history, fh)

    res_dir = private_dir / "catalog-resolution"
    res = resolve_listening_history(store, sid, hist_path, res_dir, private_root=private_dir)
    assert res["output_counts"]["resolved_artists"] == 7
    assert res["conservation"]["entity_uniqueness_verified"] is True
    assert res["conservation"]["analytical_conservation_verified"] is True

    gen_dir, _ = load_verified_generation(res_dir, expected_snapshot_id=sid, expected_history_path=hist_path)

    # Inspect resolved artists
    art = {r["local_artist_id"]: r for r in pq.read_table(gen_dir / "resolved_artists.parquet").to_pylist()}
    assert art["a1-rh"]["status"] == "verified"
    assert art["a1-rh"]["match_method"] == "mbid_redirect"
    assert art["a1-rh"]["editorial_redirect_from_mbid"] == "99999999-9999-9999-9999-999999999991"
    assert art["a1-rh"]["resolved_artist_mbid"] == "a74b1b7f-71a5-4011-9441-d0b5e4122711"
    assert art["a1-aur"]["status"] == "verified"
    assert art["a1-aur"]["match_method"] == "name_exact_corroborated"
    assert art["a1-aur"]["resolved_artist_mbid"] == "11111111-1111-1111-1111-111111111112"
    assert art["a1-gho"]["status"] == "ambiguous"
    assert art["a1-ali"]["status"] == "probable"
    assert art["a1-ali"]["match_method"] == "alias_exact_unique"
    assert art["a1-col"]["status"] == "probable"
    assert art["a1-col"]["match_method"] == "artist_credit_exact"
    assert art["a1-col"]["match_scope"] == "artist_credit"
    assert art["a2-rh"]["resolved_artist_mbid"] == art["a1-rh"]["resolved_artist_mbid"]

    # Inspect resolved albums
    alb = {r["local_album_id"]: r for r in pq.read_table(gen_dir / "resolved_albums.parquet").to_pylist()}
    assert alb["alb1-ir"]["status"] == "verified"
    assert alb["alb1-ir"]["match_scope"] == "exact_release"
    assert alb["alb1-ir"]["canonical_release_mbid"] == "e9b0f69e-ee3d-36ed-8c12-f8ee65f87e45"
    assert alb["alb1-ir-text"]["status"] == "probable"
    assert alb["alb1-ir-text"]["match_method"] == "artist_and_rg_track_corroborated"
    assert alb["alb1-ir-text"]["resolved_release_group_mbid"] == "6e335887-60ba-38f0-95af-fae7774336bf"
    assert alb["alb2-unk-rh"]["status"] == "missing_source_album"

    # Inspect resolved recordings
    rec = {r["local_recording_id"]: r for r in pq.read_table(gen_dir / "resolved_recordings.parquet").to_pylist()}
    assert rec["r1-15"]["status"] == "verified"
    assert rec["r1-15"]["match_method"] == "mbid_recording_redirect"
    assert rec["r1-15"]["editorial_redirect_from_mbid"] == "c9999999-0000-0000-0000-000000000001"
    assert rec["r1-sp"]["status"] == "verified"
    assert rec["r1-sp"]["match_method"] == "spotify_url_crosswalk"
    assert rec["r1-isrc"]["status"] == "verified"
    assert rec["r1-isrc"]["match_method"] == "isrc_exact"
    assert rec["r2-15-rem"]["status"] == "probable"
    assert rec["r2-15-rem"]["match_method"] == "canonical_data_unremastered"
    assert rec["r2-15-rem"]["match_scope"] == "canonical_recording"
    assert rec["r2-15-rem"]["resolved_recording_mbid"] is None
    assert rec["r2-15-rem"]["canonical_recording_mbid"] == "c0000001-0000-0000-0000-000000000001"
    # Live version MUST NOT silently merge into studio canonical recording!
    assert rec["r2-15-live"]["status"] == "unresolved"

    # Inspect missing album multiplicity (never falsely assign played album!)
    trk = {r["local_track_id"]: r for r in pq.read_table(gen_dir / "resolved_tracks.parquet").to_pylist()}
    assert trk["t2-15-rem"]["official_release_group_count"] == 2
    assert trk["t2-15-rem"]["missing_album_attribution_status"] == "ambiguous_or_unverified_release_group_unassigned"
    assert trk["t2-run"]["official_release_group_count"] == 1
    assert trk["t2-run"]["missing_album_attribution_status"] == "inferred_single_release_group_hypothesis"

    # Inspect evaluation report (aggregate only; no private names leaked!)
    ev = evaluate_enrichment(store, sid, hist_path, res_dir, private_root=private_dir)
    ev_text = json.dumps(ev)
    assert "Synthetic One" not in ev_text
    assert "Radiohead" not in ev_text
    assert ev["cross_listener_harmonization"]["harmonized_artists_verified_or_probable"]["shared_by_2plus_listeners"] == 2
    assert ev["duration_enrichment"]["all_unknown_duration_plays"] == 1
    assert ev["duration_enrichment"]["catalog_estimable_verified_or_probable_plays"] == 1
    assert ev["enrichment_depth"]["artist_genres_cc_by_nc_sa"]["artists_covered"] >= 2
    assert ev["masked_identifier_benchmark"]["executed"] is True

    # Export local artwork hints: ONLY verified albums (alb1-ir & alb1-amd; alb1-ir-text is probable -> excluded!)
    hints_path = res_dir / "artwork-hints.json"
    hints_summary = export_artwork_hints(
        store, sid, res_dir, hints_path, history_path=hist_path, private_root=private_dir
    )
    assert hints_summary["albums_with_local_official_front"] == 1
    assert hints_summary["albums_confirmed_no_official_front"] == 1
    hints_data = json.loads(hints_path.read_text(encoding="utf-8"))
    assert hints_data["version"] == 2
    assert "alb1-ir-text" not in hints_data["albums"]
    ir_hint = hints_data["albums"]["alb1-ir"]
    assert ir_hint["resolutionStatus"] == "verified"
    assert ir_hint["caa"]["hasOfficialFront"] is True
    assert ir_hint["caa"]["approvalVerifiedLocally"] is False
    assert ir_hint["caa"]["metadataLicenseSpdx"] == "CC-BY-NC-SA-3.0"
    assert ir_hint["caa"]["representativeOfficialReleaseMbid"] == "e9b0f69e-ee3d-36ed-8c12-f8ee65f87e45"
    amd_hint = hints_data["albums"]["alb1-amd"]
    assert amd_hint["caa"]["hasOfficialFront"] is False

    # Suggested albums get the same evidence straight from a public release group.
    in_rainbows, unknown = ir_hint["releaseGroupMbid"], "00000000-0000-0000-0000-000000000000"
    db_path = store.root / "duckdb" / sid / "catalog.duckdb"
    with open_private_duckdb(db_path, private_dir, store.root) as (con, _):
        covers = release_group_covers(con, sid, [in_rainbows, amd_hint["releaseGroupMbid"], unknown])
        assert release_group_covers(con, sid, [unknown]) == {}
        with pytest.raises(ValueError):
            release_group_covers(con, sid, ["not-an-mbid"])
    assert set(covers) == {in_rainbows, amd_hint["releaseGroupMbid"]}
    assert covers[in_rainbows]["officialFrontReleaseMbids"] == ir_hint["caa"]["officialFrontReleaseMbids"]
    assert covers[amd_hint["releaseGroupMbid"]]["hasOfficialFront"] is False
