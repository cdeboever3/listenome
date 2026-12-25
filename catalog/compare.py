"""Private, ephemeral projection for Compare. Only emit to a caller's pipe."""
from __future__ import annotations

import contextlib
import gzip
import json
import sys
from pathlib import Path

from .context import CONTEXT_TABLES, load_context, project_context, publish_context
from .duckdb_runtime import DuckDBLimits, open_private_duckdb
from .generations import load_verified_generation
from .similarity import project_similarity
from .storage import LocalCatalogStore, compute_catalog_fingerprint, ensure_safe_subpath, sha256_file


def project_tables(con, generation: Path) -> dict:
    for table in ("artists", "recordings", "albums"):
        con.read_parquet(str(generation / f"resolved_{table}.parquet")).create_view(f"local_{table}")
    # Filter scopes here, before any keys cross the application boundary.
    artists = con.execute("""
        SELECT local_artist_id,
               CASE WHEN match_scope = 'artist_credit' THEN 'credit' ELSE status END,
               CASE WHEN match_scope = 'exact_artist' AND status IN ('verified','probable')
                    THEN resolved_artist_mbid END
        FROM local_artists ORDER BY 1
    """).fetchall()
    recordings = con.execute("""
        SELECT local_recording_id, status,
               CASE WHEN match_scope IN ('exact_recording','canonical_recording')
                         AND status IN ('verified','probable')
                    THEN coalesce(canonical_recording_mbid, resolved_recording_mbid) END
        FROM local_recordings ORDER BY 1
    """).fetchall()
    albums = con.execute("""
        SELECT local_album_id, CASE WHEN is_placeholder THEN 'missing_source_album' ELSE status END,
               CASE WHEN NOT is_placeholder AND length(trim(source_album_name)) > 0
                         AND match_scope IN ('exact_release','release_group')
                         AND status IN ('verified','probable') THEN resolved_release_group_mbid END
        FROM local_albums ORDER BY 1
    """).fetchall()
    genres = con.execute("""
        WITH eligible AS (
            SELECT DISTINCT resolved_artist_id, resolved_artist_mbid FROM local_artists
            WHERE match_scope = 'exact_artist' AND status IN ('verified','probable')
        )
        SELECT resolved_artist_mbid, list(genre_name ORDER BY vote_count DESC, genre_name)
        FROM (
            SELECT DISTINCT resolved_artist_mbid, genre_name, vote_count
            FROM eligible JOIN cat.ref.artist_genres ON resolved_artist_id = artist_id
            WHERE vote_count > 0
            QUALIFY row_number() OVER (PARTITION BY resolved_artist_mbid
                                       ORDER BY vote_count DESC, genre_name) <= 5
        ) GROUP BY 1 ORDER BY 1
    """).fetchall()
    return dict(artist=artists, recording=recordings, album=albums, genres=genres)


def played_artists(con, generation: Path) -> set[str]:
    """Matched artists with at least five qualifying plays for one listener, the floor for any similarity evidence."""
    con.read_parquet(str(generation / "resolved_tracks.parquet")).create_view("local_tracks")
    return {row[0] for row in con.execute("""
        SELECT DISTINCT a.resolved_artist_mbid::VARCHAR FROM local_tracks t JOIN local_artists a USING (local_artist_id)
        WHERE a.match_scope = 'exact_artist' AND a.status IN ('verified','probable') AND t.qualifying_plays > 0
        GROUP BY t.listener_id, a.resolved_artist_mbid HAVING sum(t.qualifying_plays) >= 5
    """).fetchall()}


PROVENANCE = ("resolution_schema_version", "generation_id", "source_history_sha256", "snapshot_id", "catalog_fingerprint")


def verified_inputs(root: Path, public_tables: tuple[str, ...]):
    """Bind the validated inventory, then rehash the public tables actually read."""
    private = root / "listenome-private"
    if private.is_symlink():
        raise ValueError("Unsafe private directory")
    store = LocalCatalogStore(root / "listenome-catalog")
    snapshot = store.read_latest_snapshot_id()
    if not snapshot:
        raise ValueError("Missing validated catalog")
    latest = json.loads(store.latest_manifest_path().read_text())
    fp = compute_catalog_fingerprint(store, snapshot, verify_parquet_digests=False)
    if latest.get("catalog_fingerprint") != fp or latest["snapshot_id"] != snapshot or latest["state"] != "validated":
        raise ValueError("Stale catalog")
    tables = json.loads(store.manifest_path(snapshot, "table_inventory.json").read_text())["tables"]
    for name in public_tables:
        table = tables[name]
        if sha256_file(ensure_safe_subpath(store.root, table["relative_parquet_path"])) != table["parquet_sha256"]:
            raise ValueError("Stale public data")
    resolution = private / "catalog-resolution"
    generation, manifest = load_verified_generation(
        resolution, expected_snapshot_id=snapshot, expected_catalog_fingerprint=fp,
        expected_history_path=private / "history.listenome.gz", private_root=private,
    )
    pointer = json.loads((resolution / "current-generation.json").read_text())
    if (generation != resolution / "generations" / manifest["generation_id"]
            or any(pointer[k] != manifest[k] for k in PROVENANCE)
            or not all(f"{name}.parquet" in manifest["output_files"] for name in (
                "resolved_artists", "resolved_albums", "resolved_recordings", "resolved_tracks",
                "ambiguous_candidates", "source_summary"))):
        raise ValueError("Incomplete generation")
    return store, private, generation, manifest


@contextlib.contextmanager
def catalog_connection(store, private: Path, manifest: dict):
    snapshot, fp = manifest["snapshot_id"], manifest["catalog_fingerprint"]
    db = store.root / "duckdb" / snapshot / "catalog.duckdb"
    with open_private_duckdb(db, private, store.root, limits=DuckDBLimits(threads=4)) as (con, _):
        if con.execute("SELECT snapshot_id, catalog_fingerprint FROM cat.ref.catalog_info").fetchall() != [(snapshot, fp)]:
            raise ValueError("Stale catalog database")
        yield con


def project(root: Path) -> dict:
    store, private, generation, manifest = verified_inputs(root, ("artist_tag", "genre", "tag"))
    provenance = {k: manifest[k] for k in PROVENANCE}
    with catalog_connection(store, private, manifest) as con:
        tables = project_tables(con, generation)
        return {
            "provenance": {**provenance, "resolved_at_utc": manifest["resolved_at_utc"]},
            "tagsLicense": "CC-BY-NC-SA-3.0", **tables,
            # Optional. Compare works without it and falls back to fewer kinds of evidence.
            "context": load_context(private, provenance),
            "similarity": project_similarity(con, store.root, played_artists(con, generation)),
        }


def build_context(root: Path) -> dict:
    """Rebuild the musical context for the active generation. Offline and read-only outside the private output."""
    store, private, generation, manifest = verified_inputs(root, CONTEXT_TABLES)
    with catalog_connection(store, private, manifest) as con:
        payload = project_context(con, generation)
    return publish_context(private, payload, {k: manifest[k] for k in PROVENANCE})


if __name__ == "__main__":
    import os
    import stat
    mode = os.fstat(sys.stdout.fileno()).st_mode
    if not stat.S_ISFIFO(mode) and not stat.S_ISSOCK(mode):
        sys.exit("Private comparison requires a pipe")
    data = project(Path(__file__).resolve().parents[2])
    sys.stdout.buffer.write(gzip.compress(json.dumps(data, separators=(",", ":")).encode(), compresslevel=1))
