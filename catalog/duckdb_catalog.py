"""Build DuckDB analytical and entity-resolution catalog interfaces over validated Parquet tables."""

from __future__ import annotations

import json
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .config import LICENSE_TIERS
from .download import infer_inclusion_profile
from .duckdb_runtime import DuckDBLimits, open_public_duckdb_builder
from .extract import expected_tables_for_profile
from .storage import (
    CatalogStore,
    LocalCatalogStore,
    S3CatalogStore,
    atomic_write_json,
    compute_catalog_fingerprint,
    directory_size_bytes,
    ensure_safe_subpath,
)


def _sql_quote(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def _validate_catalog_inventory_completeness(
    local_store: LocalCatalogStore,
    snapshot_id: str,
    inventory: dict[str, Any],
    *,
    allow_incomplete: bool,
) -> tuple[bool, dict[str, Any] | None]:
    """Validate that table inventory represents a complete extraction before promoting to `validated`.

    Returns `(is_complete, manifest_data_or_None)`.
    Raises ValueError if the inventory is incomplete/interrupted/partial and `allow_incomplete=False`.
    """
    tables = inventory.get("tables", {})
    if not tables:
        raise ValueError(f"No extracted tables registered for snapshot {snapshot_id}")

    manifest_path = local_store.manifest_path(snapshot_id, "snapshot_manifest.json")
    manifest_data: dict[str, Any] | None = None
    if manifest_path.is_file():
        manifest_data = json.loads(manifest_path.read_text(encoding="utf-8"))
        if manifest_data.get("snapshot_id") != snapshot_id:
            raise ValueError(f"Snapshot manifest ID mismatch for {snapshot_id}")

    if inventory.get("extraction_complete") is False:
        if not allow_incomplete:
            raise ValueError(
                f"Refusing to validate incomplete or partial extraction for {snapshot_id} "
                "(extraction_complete=False). Re-run complete `extract` before `build-db`."
            )
        return False, manifest_data

    if manifest_data is not None:
        profile = infer_inclusion_profile(manifest_data)
        expected_tables = expected_tables_for_profile(profile)
        missing_tables = sorted(expected_tables - set(tables.keys()))
        if missing_tables:
            if not allow_incomplete:
                raise ValueError(
                    f"Refusing to validate incomplete catalog {snapshot_id}: missing {len(missing_tables)} "
                    f"expected table(s) for inclusion_profile={profile} (e.g. {missing_tables[:10]})."
                )
            return False, manifest_data
        if inventory.get("extraction_complete") is not True:
            if not allow_incomplete:
                raise ValueError(
                    f"Refusing to validate catalog {snapshot_id}: table_inventory.json does not certify "
                    "extraction_complete=True."
                )
            return False, manifest_data
        return True, manifest_data

    # No snapshot_manifest.json present (synthetic/unit-test fixture only)
    if not allow_incomplete:
        raise ValueError(
            f"Refusing to validate catalog {snapshot_id} without a verified snapshot_manifest.json "
            "and complete extraction inventory."
        )
    return False, None


def build_duckdb_catalog(
    local_store: LocalCatalogStore,
    snapshot_id: str,
    *,
    parquet_store: CatalogStore | None = None,
    materialize_indexes: bool = True,
    limits: DuckDBLimits | None = None,
    promote_latest: bool = True,
    allow_incomplete: bool = False,
) -> dict[str, Any]:
    """Create or replace catalog.duckdb for a snapshot with license-separated schemas & views.

    Validation guarantees:
    - Refuses remote S3 parquet stores (disabled/deferred for M4.9C).
    - Refuses incomplete, interrupted, or selective extractions unless `allow_incomplete=True`
      (reserved for minimal synthetic unit tests).
    - Computes a verified `catalog_fingerprint` binding source hashes, extraction version,
      and all registered Parquet SHA-256 digests.
    - Reserves `state='validated'` and `manifests/latest.json` STRICTLY for complete validated catalogs.
    """
    if isinstance(parquet_store, S3CatalogStore):
        raise RuntimeError(
            "Remote S3 DuckDB catalog construction is disabled and deferred for M4.9C."
        )

    t0 = time.monotonic()
    read_store: CatalogStore = parquet_store or local_store
    inv_path = local_store.manifest_path(snapshot_id, "table_inventory.json")
    inventory = json.loads(inv_path.read_text(encoding="utf-8"))
    if inventory.get("snapshot_id") != snapshot_id:
        raise ValueError(f"Table inventory snapshot mismatch for {snapshot_id}")

    is_complete, manifest_data = _validate_catalog_inventory_completeness(
        local_store, snapshot_id, inventory, allow_incomplete=allow_incomplete
    )
    tables: dict[str, dict[str, Any]] = inventory["tables"]
    final_state = "validated" if is_complete else "validated_partial"

    # Verify every Parquet digest and compute the target post-validation catalog fingerprint
    # BEFORE building DuckDB so ref.catalog_info, snapshot_manifest.json, and manifests/latest.json
    # publish the exact same fingerprint on the very first completed build.
    catalog_fingerprint = compute_catalog_fingerprint(
        local_store,
        snapshot_id,
        verify_parquet_digests=(parquet_store is None),
        manifest_state_override=(final_state if manifest_data is not None else None),
    )

    db_path = ensure_safe_subpath(local_store.root, Path("duckdb") / snapshot_id / "catalog.duckdb")

    views_created = 0
    materialized_tables: list[str] = []

    with open_public_duckdb_builder(db_path, local_store.root, limits=limits) as (con, tmp_db):
        con.execute("CREATE SCHEMA mb_core;")
        con.execute("CREATE SCHEMA mb_canonical;")
        con.execute("CREATE SCHEMA mb_derived;")
        con.execute("CREATE SCHEMA mb_caa;")
        con.execute("CREATE SCHEMA ref;")

        present: dict[str, set[str]] = {
            "mb_core": set(),
            "mb_canonical": set(),
            "mb_derived": set(),
            "mb_caa": set(),
        }

        group_to_schema = {
            "core": "mb_core",
            "canonical": "mb_canonical",
            "derived": "mb_derived",
            "cover_art_archive": "mb_caa",
        }

        for tname, meta in sorted(tables.items()):
            pgroup = meta["parquet_group"]
            schema_name = group_to_schema.get(pgroup)
            if not schema_name:
                continue
            p_name = meta["parquet_name"]
            if parquet_store is None:
                local_pq = local_store.parquet_path(snapshot_id, meta["license_tier"], pgroup, p_name)
                if not local_pq.is_file():
                    raise FileNotFoundError(f"Registered Parquet table missing: {local_pq}")
            uri = read_store.parquet_uri(snapshot_id, meta["license_tier"], pgroup, p_name)
            con.execute(
                f'CREATE VIEW {schema_name}."{p_name}" AS SELECT * FROM read_parquet({_sql_quote(uri)});'
            )
            present[schema_name].add(p_name)
            views_created += 1

        # --- Metadata & Catalog Fingerprint tables ---
        con.execute(
            """
            CREATE TABLE ref.catalog_info (
                snapshot_id VARCHAR,
                catalog_fingerprint VARCHAR,
                extraction_complete BOOLEAN,
                built_at_utc VARCHAR
            );
            """
        )
        now = datetime.now(timezone.utc).isoformat()
        con.execute(
            "INSERT INTO ref.catalog_info VALUES (?, ?, ?, ?)",
            [snapshot_id, catalog_fingerprint, is_complete, now],
        )
        materialized_tables.append("ref.catalog_info")

        con.execute(
            """
            CREATE TABLE ref.manifest_metadata (
                snapshot_id VARCHAR,
                table_name VARCHAR,
                duckdb_schema VARCHAR,
                license_tier VARCHAR,
                license_spdx VARCHAR,
                domain VARCHAR,
                row_count BIGINT,
                parquet_bytes BIGINT
            );
            """
        )
        rows_meta = [
            (
                snapshot_id,
                meta["parquet_name"],
                group_to_schema.get(meta["parquet_group"], "unknown"),
                meta["license_tier"],
                LICENSE_TIERS.get(meta["license_tier"], {}).get("spdx", "unknown"),
                meta.get("domain", "unknown"),
                int(meta.get("rows", 0)),
                int(meta.get("parquet_bytes", 0)),
            )
            for meta in tables.values()
        ]
        con.executemany(
            "INSERT INTO ref.manifest_metadata VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            rows_meta,
        )
        materialized_tables.append("ref.manifest_metadata")

        # --- Redirect views (CC0) ---
        if {"artist", "artist_gid_redirect"} <= present["mb_core"]:
            con.execute(
                """
                CREATE VIEW ref.artist_redirects AS
                SELECT
                    r.gid AS old_mbid,
                    a.id AS artist_id,
                    a.gid AS canonical_mbid,
                    a.name AS artist_name,
                    'gid_redirect' AS redirect_kind
                FROM mb_core.artist_gid_redirect r
                JOIN mb_core.artist a ON a.id = r.new_id;
                """
            )
            views_created += 1

        if {"release_group", "release_group_gid_redirect"} <= present["mb_core"]:
            con.execute(
                """
                CREATE VIEW ref.release_group_redirects AS
                SELECT
                    r.gid AS old_mbid,
                    rg.id AS release_group_id,
                    rg.gid AS canonical_mbid,
                    rg.name AS release_group_name,
                    'gid_redirect' AS redirect_kind
                FROM mb_core.release_group_gid_redirect r
                JOIN mb_core.release_group rg ON rg.id = r.new_id;
                """
            )
            views_created += 1

        if {"release", "release_gid_redirect"} <= present["mb_core"]:
            con.execute(
                """
                CREATE VIEW ref.release_redirects AS
                SELECT
                    r.gid AS old_mbid,
                    rel.id AS release_id,
                    rel.gid AS target_mbid,
                    'gid_redirect' AS redirect_kind
                FROM mb_core.release_gid_redirect r
                JOIN mb_core.release rel ON rel.id = r.new_id;
                """
            )
            views_created += 1

        if {"recording", "recording_gid_redirect"} <= present["mb_core"]:
            con.execute(
                """
                CREATE VIEW ref.recording_redirects AS
                SELECT
                    r.gid AS old_mbid,
                    rec.id AS recording_id,
                    rec.gid AS target_mbid,
                    'gid_redirect' AS redirect_kind
                FROM mb_core.recording_gid_redirect r
                JOIN mb_core.recording rec ON rec.id = r.new_id;
                """
            )
            views_created += 1

        # --- Core Artist Profile view (CC0) ---
        if {"artist", "artist_type", "area", "iso_3166_1", "gender"} <= present["mb_core"]:
            con.execute(
                """
                CREATE VIEW ref.artists_enriched AS
                WITH area_iso AS (
                    SELECT area, MIN(code) AS country_code
                    FROM mb_core.iso_3166_1
                    GROUP BY area
                )
                SELECT
                    a.id AS artist_id,
                    a.gid AS artist_mbid,
                    a.name AS artist_name,
                    a.sort_name,
                    atp.name AS artist_type,
                    g.name AS gender,
                    ar.id AS area_id,
                    ar.gid AS area_mbid,
                    ar.name AS area_name,
                    ai.country_code,
                    ba.name AS begin_area_name,
                    a.begin_date_year,
                    a.begin_date_month,
                    a.begin_date_day,
                    a.end_date_year,
                    a.end_date_month,
                    a.end_date_day,
                    a.ended,
                    a.comment AS disambiguation
                FROM mb_core.artist a
                LEFT JOIN mb_core.artist_type atp ON atp.id = a.type
                LEFT JOIN mb_core.gender g ON g.id = a.gender
                LEFT JOIN mb_core.area ar ON ar.id = a.area
                LEFT JOIN area_iso ai ON ai.area = a.area
                LEFT JOIN mb_core.area ba ON ba.id = a.begin_area;
                """
            )
            views_created += 1

        # --- CC0 Earliest release date per release and release_group ---
        if {"release", "release_country", "release_unknown_country"} <= present["mb_core"]:
            con.execute(
                """
                CREATE VIEW ref.release_first_dates_cc0 AS
                WITH all_dates AS (
                    SELECT release, date_year, date_month, date_day FROM mb_core.release_country
                    UNION ALL
                    SELECT release, date_year, date_month, date_day FROM mb_core.release_unknown_country
                ),
                ranked AS (
                    SELECT
                        release,
                        date_year,
                        date_month,
                        date_day,
                        ROW_NUMBER() OVER (
                            PARTITION BY release
                            ORDER BY
                                COALESCE(date_year, 9999),
                                COALESCE(date_month, 99),
                                COALESCE(date_day, 99)
                        ) AS rn
                    FROM all_dates
                    WHERE date_year IS NOT NULL
                )
                SELECT release AS release_id, date_year AS first_year, date_month AS first_month, date_day AS first_day
                FROM ranked WHERE rn = 1;
                """
            )
            con.execute(
                """
                CREATE VIEW ref.release_group_first_dates_cc0 AS
                WITH ranked AS (
                    SELECT
                        rel.release_group AS release_group_id,
                        d.first_year,
                        d.first_month,
                        d.first_day,
                        ROW_NUMBER() OVER (
                            PARTITION BY rel.release_group
                            ORDER BY
                                COALESCE(d.first_year, 9999),
                                COALESCE(d.first_month, 99),
                                COALESCE(d.first_day, 99)
                        ) AS rn
                    FROM mb_core.release rel
                    JOIN ref.release_first_dates_cc0 d ON d.release_id = rel.id
                )
                SELECT release_group_id, first_year, first_month, first_day
                FROM ranked WHERE rn = 1;
                """
            )
            views_created += 2

        # --- Relationship / Musical Knowledge Graph views (CC0) ---
        if {"l_artist_artist", "link", "link_type", "artist"} <= present["mb_core"]:
            con.execute(
                """
                CREATE VIEW ref.artist_relationships AS
                SELECT
                    l.id AS relationship_id,
                    a0.id AS source_artist_id,
                    a0.gid AS source_artist_mbid,
                    a0.name AS source_artist_name,
                    a1.id AS target_artist_id,
                    a1.gid AS target_artist_mbid,
                    a1.name AS target_artist_name,
                    lt.name AS link_type_name,
                    lt.link_phrase,
                    lt.reverse_link_phrase,
                    lk.begin_date_year,
                    lk.begin_date_month,
                    lk.begin_date_day,
                    lk.end_date_year,
                    lk.end_date_month,
                    lk.end_date_day,
                    lk.ended,
                    l.entity0_credit,
                    l.entity1_credit,
                    l.link AS link_id
                FROM mb_core.l_artist_artist l
                JOIN mb_core.link lk ON lk.id = l.link
                JOIN mb_core.link_type lt ON lt.id = lk.link_type
                JOIN mb_core.artist a0 ON a0.id = l.entity0
                JOIN mb_core.artist a1 ON a1.id = l.entity1;
                """
            )
            views_created += 1

        # --- Supplementary Genre & Tag views (explicitly labeled CC-BY-NC-SA-3.0) ---
        if "genre" in present["mb_core"] and {"tag", "artist_tag"} <= present["mb_derived"]:
            con.execute(
                """
                CREATE VIEW ref.artist_genres AS
                SELECT
                    atg.artist AS artist_id,
                    g.id AS genre_id,
                    g.gid AS genre_mbid,
                    g.name AS genre_name,
                    atg.count AS vote_count,
                    'CC-BY-NC-SA-3.0' AS license_spdx
                FROM mb_derived.artist_tag atg
                JOIN mb_derived.tag t ON t.id = atg.tag
                JOIN mb_core.genre g ON lower(g.name) = lower(t.name)
                WHERE atg.count > 0;
                """
            )
            views_created += 1

        if "genre" in present["mb_core"] and {"tag", "release_group_tag"} <= present["mb_derived"]:
            con.execute(
                """
                CREATE VIEW ref.release_group_genres AS
                SELECT
                    rgt.release_group AS release_group_id,
                    g.id AS genre_id,
                    g.gid AS genre_mbid,
                    g.name AS genre_name,
                    rgt.count AS vote_count,
                    'CC-BY-NC-SA-3.0' AS license_spdx
                FROM mb_derived.release_group_tag rgt
                JOIN mb_derived.tag t ON t.id = rgt.tag
                JOIN mb_core.genre g ON lower(g.name) = lower(t.name)
                WHERE rgt.count > 0;
                """
            )
            views_created += 1

        if "genre" in present["mb_core"] and {"tag", "recording_tag"} <= present["mb_derived"]:
            con.execute(
                """
                CREATE VIEW ref.recording_genres AS
                SELECT
                    rt.recording AS recording_id,
                    g.id AS genre_id,
                    g.gid AS genre_mbid,
                    g.name AS genre_name,
                    rt.count AS vote_count,
                    'CC-BY-NC-SA-3.0' AS license_spdx
                FROM mb_derived.recording_tag rt
                JOIN mb_derived.tag t ON t.id = rt.tag
                JOIN mb_core.genre g ON lower(g.name) = lower(t.name)
                WHERE rt.count > 0;
                """
            )
            views_created += 1

        # --- Cover Art Archive Front Cover Local Metadata View ---
        if (
            {"cover_art", "cover_art_type", "art_type", "release_group_cover_art"} <= present["mb_caa"]
            and {"release", "release_group", "release_status"} <= present["mb_core"]
        ):
            con.execute(
                """
                CREATE VIEW ref.caa_front_covers AS
                WITH art_flags AS (
                    SELECT
                        cat.id AS cover_art_id,
                        BOOL_OR(lower(atp.name) = 'front') AS has_front,
                        BOOL_OR(lower(atp.name) <> 'front') AS has_non_front
                    FROM mb_caa.cover_art_type cat
                    JOIN mb_caa.art_type atp ON atp.id = cat.type_id
                    GROUP BY cat.id
                )
                SELECT
                    ca.id AS cover_art_id,
                    ca.release AS release_id,
                    rel.gid AS release_mbid,
                    rel.release_group AS release_group_id,
                    rg.gid AS release_group_mbid,
                    rs.name AS release_status,
                    (rgca.release IS NOT NULL) AS is_rg_representative,
                    COALESCE(af.has_front, FALSE) AS has_front,
                    COALESCE(af.has_non_front, FALSE) AS has_non_front,
                    ca.comment,
                    ca.mime_type,
                    ca.ordering,
                    ca.thumb_250_filesize,
                    (ca.edits_pending = 0) AS no_edits_pending,
                    'CC-BY-NC-SA-3.0' AS metadata_license_spdx
                FROM mb_caa.cover_art ca
                JOIN mb_core.release rel ON rel.id = ca.release
                JOIN mb_core.release_group rg ON rg.id = rel.release_group
                LEFT JOIN mb_core.release_status rs ON rs.id = rel.status
                LEFT JOIN art_flags af ON af.cover_art_id = ca.id
                LEFT JOIN mb_caa.release_group_cover_art rgca
                    ON rgca.release_group = rel.release_group AND rgca.release = ca.release;
                """
            )
            views_created += 1

        # --- Deduplicated Materialized External URL Crosswalks (Spotify) ---
        # Deduplicates (entity_type, entity_id, entity_mbid, spotify_id) pairs so multiple
        # l_*_url link rows pointing to the same Spotify ID never inflate cardinality.
        if materialize_indexes and {"url", "l_artist_url", "l_recording_url", "l_release_url", "l_release_group_url"} <= present["mb_core"]:
            print("[duckdb] Materializing deduplicated verified external URL crosswalks (Spotify)...", flush=True)
            con.execute(
                """
                CREATE TABLE ref.spotify_crosswalks AS
                WITH raw_links AS (
                    SELECT 'artist' AS entity_type, l.entity0 AS entity_id, a.gid AS entity_mbid,
                           regexp_extract(u.url, 'open\\.spotify\\.com/artist/([A-Za-z0-9]{22})', 1) AS spotify_id,
                           u.url
                    FROM mb_core.l_artist_url l
                    JOIN mb_core.url u ON u.id = l.entity1
                    JOIN mb_core.artist a ON a.id = l.entity0
                    WHERE u.url LIKE '%open.spotify.com/artist/%'
                    UNION ALL
                    SELECT 'recording' AS entity_type, l.entity0 AS entity_id, r.gid AS entity_mbid,
                           regexp_extract(u.url, 'open\\.spotify\\.com/track/([A-Za-z0-9]{22})', 1) AS spotify_id,
                           u.url
                    FROM mb_core.l_recording_url l
                    JOIN mb_core.url u ON u.id = l.entity1
                    JOIN mb_core.recording r ON r.id = l.entity0
                    WHERE u.url LIKE '%open.spotify.com/track/%'
                    UNION ALL
                    SELECT 'release' AS entity_type, l.entity0 AS entity_id, rel.gid AS entity_mbid,
                           regexp_extract(u.url, 'open\\.spotify\\.com/album/([A-Za-z0-9]{22})', 1) AS spotify_id,
                           u.url
                    FROM mb_core.l_release_url l
                    JOIN mb_core.url u ON u.id = l.entity1
                    JOIN mb_core.release rel ON rel.id = l.entity0
                    WHERE u.url LIKE '%open.spotify.com/album/%'
                )
                SELECT entity_type, entity_id, entity_mbid, spotify_id, MIN(url) AS url
                FROM raw_links
                WHERE spotify_id IS NOT NULL AND spotify_id <> ''
                GROUP BY entity_type, entity_id, entity_mbid, spotify_id;
                """
            )
            materialized_tables.append("ref.spotify_crosswalks")

        con.execute("CHECKPOINT;")
        con.close()
        tmp_db.replace(db_path)

    # Mark snapshot validated and advance manifests/latest.json ONLY when complete!
    manifest_path = local_store.manifest_path(snapshot_id, "snapshot_manifest.json")
    if manifest_data is not None and manifest_path.is_file():
        manifest_data["state"] = final_state
        manifest_data["validated_at_utc"] = now
        manifest_data["catalog_fingerprint"] = catalog_fingerprint
        atomic_write_json(manifest_path, manifest_data)
        verified_fp = compute_catalog_fingerprint(
            local_store, snapshot_id, verify_parquet_digests=False
        )
        if verified_fp != catalog_fingerprint:
            raise RuntimeError(
                f"Post-validation catalog fingerprint drift detected for {snapshot_id}: "
                f"expected {catalog_fingerprint}, got {verified_fp}"
            )

    if is_complete and promote_latest and parquet_store is None:
        local_store.write_latest_snapshot_id(
            snapshot_id,
            {"validated_at_utc": now, "catalog_fingerprint": catalog_fingerprint},
        )

    return {
        "snapshot_id": snapshot_id,
        "state": final_state,
        "extraction_complete": is_complete,
        "catalog_fingerprint": catalog_fingerprint,
        "duckdb_path": str(db_path),
        "duckdb_bytes": directory_size_bytes(db_path),
        "views_created": views_created,
        "materialized_tables": materialized_tables,
        "elapsed_seconds": round(time.monotonic() - t0, 2),
    }
