"""Unit and integration tests for catalog schema, streaming extraction, DuckDB views, and S3 sync."""

from __future__ import annotations

import bz2
import hashlib
import io
import json
import tarfile
from pathlib import Path

import duckdb
import pyarrow.parquet as pq
import pytest
import zstandard as zstd

from catalog.download import parse_sha256sums, verify_snapshot_checksums
from catalog.duckdb_catalog import build_duckdb_catalog
from catalog.extract import extract_snapshot, unescape_pg_copy_string
from catalog.normalize import (
    combined_canonical_lookup,
    extract_spotify_track_id,
    fold_text,
    strip_benign_remaster_suffix,
    valid_mbid,
    version_qualifiers,
)
from catalog.schema import MB_TABLES
from catalog.storage import LocalCatalogStore, S3CatalogStore, atomic_write_json


def _add_tar_bytes(tf: tarfile.TarFile, name: str, data: bytes) -> None:
    info = tarfile.TarInfo(name=name)
    info.size = len(data)
    tf.addfile(info, io.BytesIO(data))


def _make_tar_bz2(dest: Path, members: dict[str, bytes]) -> str:
    dest.parent.mkdir(parents=True, exist_ok=True)
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as tf:
        for name, data in members.items():
            _add_tar_bytes(tf, name, data)
    compressed = bz2.compress(buf.getvalue())
    dest.write_bytes(compressed)
    return hashlib.sha256(compressed).hexdigest()


def _make_tar_zst(dest: Path, members: dict[str, bytes]) -> str:
    dest.parent.mkdir(parents=True, exist_ok=True)
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as tf:
        for name, data in members.items():
            _add_tar_bytes(tf, name, data)
    compressed = zstd.ZstdCompressor().compress(buf.getvalue())
    dest.write_bytes(compressed)
    return hashlib.sha256(compressed).hexdigest()


def test_normalization_and_version_safety() -> None:
    assert fold_text("  Björk’s —  Track  ") == "björk's - track"
    assert combined_canonical_lookup("Björk", "Jóga!") == "bjorkjoga"
    assert strip_benign_remaster_suffix("Paranoid Android - 2017 Remaster") == "paranoid android"
    assert strip_benign_remaster_suffix("OK Computer (Deluxe Edition)") == "ok computer"
    # Distinct musical versions must NEVER be stripped
    assert "live" in version_qualifiers("Creep (Live at Glastonbury)")
    assert "remix" in version_qualifiers("Everything in Its Right Place (Remix)")
    assert strip_benign_remaster_suffix("Creep (Acoustic)") == "creep (acoustic)"
    assert valid_mbid("A74B1B7F-71A5-4011-9441-D0B5E4122711") == "a74b1b7f-71a5-4011-9441-d0b5e4122711"
    assert valid_mbid("not-a-uuid") is None
    assert extract_spotify_track_id("spotify:track:2fuCquhmrzHpu5xcA1ci9x") == "2fuCquhmrzHpu5xcA1ci9x"
    assert extract_spotify_track_id("spotify:episode:2fuCquhmrzHpu5xcA1ci9x") is None


def test_pg_copy_unescaping_and_sha256_parsing() -> None:
    assert unescape_pg_copy_string(r"Hello\\World\tTab\nLine") == "Hello\\World\tTab\nLine"
    assert unescape_pg_copy_string("Plain title") == "Plain title"
    parsed = parse_sha256sums(
        "f25ad7bd23357b6dae13a0b42bf7b3592ebfa8eff7ebe75c845ee64b23a7e3be *mbdump.tar.bz2\n"
    )
    assert parsed["mbdump.tar.bz2"] == "f25ad7bd23357b6dae13a0b42bf7b3592ebfa8eff7ebe75c845ee64b23a7e3be"


def test_streaming_extraction_checksums_license_separation_and_s3_plan(tmp_path: Path) -> None:
    store = LocalCatalogStore(tmp_path / "catalog")
    snapshot_id = "mb-20261216-002810__canon-20261217-080002"

    # Build minimal synthetic core, derived, CAA, and canonical archives
    artist_row = (
        '1\ta74b1b7f-71a5-4011-9441-d0b5e4122711\t"12" Band\\\\Name\tBand, 12"\t'
        "1985\t\\N\t\\N\t\\N\t\\N\t\\N\t2\t1\t\\N\t\\N\t0\t2026-01-01 00:00:00+00\tf\t\\N\t\\N\n"
    ).encode("utf-8")
    genre_row = b"1\t11111111-1111-1111-1111-111111111111\talternative rock\t\t0\t2026-01-01 00:00:00+00\n"
    core_sha = _make_tar_bz2(
        store.snapshot_path("musicbrainz-fullexport", "20261216-002810", "mbdump.tar.bz2"),
        {
            "TIMESTAMP": b"2026-12-16 00:28:10+00\n",
            "SCHEMA_SEQUENCE": b"30\n",
            "COPYING": b"CC0 1.0 Public Domain\n",
            "mbdump/artist": artist_row,
            "mbdump/genre": genre_row,
            "mbdump/artist_gid_redirect": b"",  # empty table edge case
        },
    )

    tag_row = b"10\talternative rock\t1\n"
    artist_tag_row = b"1\t10\t42\t2026-01-01 00:00:00+00\n"
    derived_sha = _make_tar_bz2(
        store.snapshot_path("musicbrainz-fullexport", "20261216-002810", "mbdump-derived.tar.bz2"),
        {
            "SCHEMA_SEQUENCE": b"30\n",
            "COPYING": b"CC BY-NC-SA 3.0\n",
            "mbdump/tag": tag_row,
            "mbdump/artist_tag": artist_tag_row,
        },
    )

    canon_csv = (
        "id,artist_credit_id,artist_mbids,artist_credit_name,release_mbid,release_name,"
        "recording_mbid,recording_name,combined_lookup,score\n"
        "1,1,a74b1b7f-71a5-4011-9441-d0b5e4122711,Test Artist,"
        "22222222-2222-2222-2222-222222222222,Test Album,"
        "33333333-3333-3333-3333-333333333333,Test Song,testartisttestsong,100\n"
    ).encode("utf-8")
    canon_rec_redir = b"recording_mbid,canonical_recording_mbid,canonical_release_mbid\n"
    canon_rel_redir = b"release_mbid,canonical_release_mbid,release_group_mbid\n"
    canon_sha = _make_tar_zst(
        store.snapshot_path(
            "musicbrainz-canonical",
            "musicbrainz-canonical-dump-20261217-080002",
            "musicbrainz-canonical-dump-20261217-080002.tar.zst",
        ),
        {
            "musicbrainz-canonical-dump-20261217-080002/canonical/canonical_musicbrainz_data.csv": canon_csv,
            "musicbrainz-canonical-dump-20261217-080002/canonical/canonical_recording_redirect.csv": canon_rec_redir,
            "musicbrainz-canonical-dump-20261217-080002/canonical/canonical_release_redirect.csv": canon_rel_redir,
        },
    )

    manifest = {
        "pipeline_schema_version": 1,
        "snapshot_id": snapshot_id,
        "sources": {
            "musicbrainz_fullexport": {
                "version": "20261216-002810",
                "files": [
                    {
                        "filename": "mbdump.tar.bz2",
                        "relative_path": "snapshots/musicbrainz-fullexport/20261216-002810/mbdump.tar.bz2",
                        "sha256": core_sha,
                        "license_tier": "cc0",
                    },
                    {
                        "filename": "mbdump-derived.tar.bz2",
                        "relative_path": "snapshots/musicbrainz-fullexport/20261216-002810/mbdump-derived.tar.bz2",
                        "sha256": derived_sha,
                        "license_tier": "supplementary_cc_by_nc_sa",
                    },
                ],
            },
            "musicbrainz_canonical": {
                "version": "musicbrainz-canonical-dump-20261217-080002",
                "files": [
                    {
                        "filename": "musicbrainz-canonical-dump-20261217-080002.tar.zst",
                        "relative_path": (
                            "snapshots/musicbrainz-canonical/"
                            "musicbrainz-canonical-dump-20261217-080002/"
                            "musicbrainz-canonical-dump-20261217-080002.tar.zst"
                        ),
                        "sha256": canon_sha,
                        "license_tier": "cc0",
                    }
                ],
            },
        },
    }
    atomic_write_json(store.manifest_path(snapshot_id, "snapshot_manifest.json"), manifest)
    atomic_write_json(store.manifest_path(snapshot_id, "license_manifest.json"), {"snapshot_id": snapshot_id})
    store.write_latest_snapshot_id(snapshot_id)

    # 1. Verify checksums pass
    ver = verify_snapshot_checksums(store, snapshot_id)
    assert ver["all_verified"] is True

    # 2. Extract (minimal synthetic subset of tables) and check Parquet license separation and PG COPY escaping
    ext = extract_snapshot(store, snapshot_id, min_free_disk_gib=0.0, require_all_targets=False)
    assert ext["table_count"] == 8
    artist_pq = store.parquet_path(snapshot_id, "cc0", "core", "artist")
    tag_pq = store.parquet_path(snapshot_id, "supplementary_cc_by_nc_sa", "derived", "artist_tag")
    canon_pq = store.parquet_path(snapshot_id, "cc0", "canonical", "canonical_musicbrainz_data")
    assert artist_pq.exists() and tag_pq.exists() and canon_pq.exists()

    artist_tbl = pq.read_table(artist_pq).to_pydict()
    assert artist_tbl["name"] == ['"12" Band\\Name']
    assert artist_tbl["ended"] == [False]
    assert artist_tbl["end_date_year"] == [None]

    # Resumable second run skips already-extracted tables
    ext2 = extract_snapshot(store, snapshot_id, min_free_disk_gib=0.0, require_all_targets=False)
    assert all(a["extracted"] == 0 for a in ext2["archives"])

    # 3. Build DuckDB (partial synthetic subset requires explicit allow_incomplete=True)
    with pytest.raises(ValueError, match="incomplete|partial"):
        build_duckdb_catalog(store, snapshot_id, materialize_indexes=False)
    db_info = build_duckdb_catalog(store, snapshot_id, materialize_indexes=False, allow_incomplete=True)
    con = duckdb.connect(db_info["duckdb_path"], read_only=True)
    try:
        genres = con.execute("SELECT genre_name, vote_count, license_spdx FROM ref.artist_genres").fetchall()
        assert genres == [("alternative rock", 42, "CC-BY-NC-SA-3.0")]
        canon_rows = con.execute("SELECT recording_mbid FROM mb_canonical.canonical_musicbrainz_data").fetchall()
        assert canon_rows == [("33333333-3333-3333-3333-333333333333",)]
    finally:
        con.close()

    # 4. S3 URI layout remains defined, while S3 sync execution/planning is explicitly disabled for M4.9C
    s3 = S3CatalogStore("listenome-ref-bucket", "catalog")
    assert s3.parquet_uri(snapshot_id, "cc0", "core", "artist").startswith("s3://listenome-ref-bucket/catalog/parquet/")
    with pytest.raises(RuntimeError, match="disabled and deferred"):
        s3.plan_sync(store, snapshot_id)
    with pytest.raises(RuntimeError, match="disabled and deferred"):
        s3.execute_sync([], dry_run=True)
    assert "artist" in MB_TABLES
