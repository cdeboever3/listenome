"""Multi-level metadata enrichment evaluation, duration & missing-album audit, and validation sampling.

All stdout/report metrics are strictly aggregate and anonymized (listeners numbered 1..N).
Private manual validation samples are saved ONLY inside the private resolution directory (mode 0600).
"""

from __future__ import annotations

import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .duckdb_runtime import DuckDBLimits, open_private_duckdb
from .generations import load_verified_generation
from .storage import LocalCatalogStore, atomic_write_json, ensure_not_inside_repo, validate_disjoint_roots


def _pct(num: int | float, den: int | float) -> float:
    return round(100.0 * num / den, 2) if den else 0.0


def evaluate_enrichment(
    store: LocalCatalogStore,
    snapshot_id: str,
    history_path: str | Path,
    resolution_dir: str | Path,
    *,
    private_root: str | Path | None = None,
    limits: DuckDBLimits | None = None,
) -> dict[str, Any]:
    """Produce an auditable aggregate evaluation report across all listening histories."""
    t0 = time.monotonic()
    res_p = Path(resolution_dir).resolve()
    hist_p = Path(history_path).resolve()
    priv_root = Path(private_root).expanduser().resolve() if private_root is not None else res_p.parent
    validate_disjoint_roots(store.root, priv_root)
    validate_disjoint_roots(store.root, res_p)
    ensure_not_inside_repo(priv_root)

    db_path = store.root / "duckdb" / snapshot_id / "catalog.duckdb"
    if not db_path.is_file() or db_path.is_symlink():
        raise FileNotFoundError(f"Catalog DuckDB not found at {db_path}")

    gen_dir, gen_manifest = load_verified_generation(
        res_p,
        expected_snapshot_id=snapshot_id,
        expected_history_path=hist_p,
        require_history_match=True,
        verify_output_digests=True,
    )

    with open_private_duckdb(db_path, priv_root, store.root, limits=limits) as (con, _spill_dir):
        con.execute("ATTACH ':memory:' AS ev;")
        con.execute("USE cat;")
        for name in (
            "resolved_artists",
            "resolved_albums",
            "resolved_recordings",
            "resolved_tracks",
            "ambiguous_candidates",
            "source_summary",
        ):
            p = str(gen_dir / f"{name}.parquet").replace("'", "''")
            con.execute(f"CREATE VIEW ev.{name} AS SELECT * FROM read_parquet('{p}');")

        existing = {
            (r[0], r[1])
            for r in con.execute(
                "SELECT table_schema, table_name FROM information_schema.tables WHERE table_catalog = 'cat'"
            ).fetchall()
        }
        has_artist_genres = ("ref", "artist_genres") in existing
        has_rg_genres = ("ref", "release_group_genres") in existing
        has_rg_dates_cc0 = ("ref", "release_group_first_dates_cc0") in existing
        has_rg_meta = ("mb_derived", "release_group_meta") in existing
        has_artist_rels = ("ref", "artist_relationships") in existing
        has_artists_enriched = ("ref", "artists_enriched") in existing

        # ------------------------------------------------------------------
        # 1. Overall & Per-Listener Unique Entity Coverage
        # ------------------------------------------------------------------
        listeners = [
            r[0]
            for r in con.execute(
                "SELECT DISTINCT listener_index FROM ev.resolved_tracks ORDER BY listener_index"
            ).fetchall()
        ]

        def entity_breakdown(where_clause: str = "TRUE") -> dict[str, Any]:
            # Artists (only those with qualifying plays or all catalog artists)
            art_rows = con.execute(
                f"""
                WITH active_artists AS (
                    SELECT local_artist_id, SUM(qualifying_plays) AS plays, SUM(observed_ms_total) AS obs_ms
                    FROM ev.resolved_tracks
                    WHERE {where_clause}
                    GROUP BY local_artist_id
                )
                SELECT
                    COUNT(*) AS total_artists,
                    SUM(CASE WHEN ra.status = 'matched' THEN 1 ELSE 0 END) AS matched_artists,
                    SUM(CASE WHEN ra.status = 'ambiguous' THEN 1 ELSE 0 END) AS ambiguous_artists,
                    SUM(CASE WHEN ra.status = 'unresolved' THEN 1 ELSE 0 END) AS unresolved_artists,
                    SUM(CASE WHEN ra.source_artist_mbid IS NOT NULL THEN 1 ELSE 0 END) AS baseline_mbid_artists,
                    SUM(aa.plays) AS total_plays,
                    SUM(CASE WHEN ra.status = 'matched' THEN aa.plays ELSE 0 END) AS matched_plays,
                    SUM(CASE WHEN ra.source_artist_mbid IS NOT NULL THEN aa.plays ELSE 0 END) AS baseline_mbid_plays,
                    SUM(aa.obs_ms) AS total_obs_ms,
                    SUM(CASE WHEN ra.status = 'matched' THEN aa.obs_ms ELSE 0 END) AS matched_obs_ms
                FROM active_artists aa
                JOIN ev.resolved_artists ra ON ra.local_artist_id = aa.local_artist_id;
                """
            ).fetchone()

            # Albums (named vs placeholder)
            alb_rows = con.execute(
                f"""
                WITH active_albums AS (
                    SELECT local_album_id, SUM(qualifying_plays) AS plays, SUM(observed_ms_total) AS obs_ms
                    FROM ev.resolved_tracks
                    WHERE {where_clause}
                    GROUP BY local_album_id
                )
                SELECT
                    COUNT(*) AS total_albums,
                    SUM(CASE WHEN NOT ralb.is_placeholder THEN 1 ELSE 0 END) AS named_albums,
                    SUM(CASE WHEN ralb.is_placeholder THEN 1 ELSE 0 END) AS placeholder_albums,
                    SUM(CASE WHEN ralb.status = 'matched' THEN 1 ELSE 0 END) AS matched_albums,
                    SUM(CASE WHEN ralb.match_scope = 'exact_release' THEN 1 ELSE 0 END) AS exact_release_albums,
                    SUM(CASE WHEN ralb.match_scope = 'release_group' THEN 1 ELSE 0 END) AS release_group_albums,
                    SUM(CASE WHEN ralb.status = 'ambiguous' THEN 1 ELSE 0 END) AS ambiguous_albums,
                    SUM(CASE WHEN ralb.status = 'unresolved' THEN 1 ELSE 0 END) AS unresolved_albums,
                    SUM(CASE WHEN ralb.source_album_mbid IS NOT NULL THEN 1 ELSE 0 END) AS baseline_mbid_albums,
                    SUM(CASE WHEN NOT ralb.is_placeholder THEN aa.plays ELSE 0 END) AS named_album_plays,
                    SUM(CASE WHEN ralb.status = 'matched' THEN aa.plays ELSE 0 END) AS matched_album_plays,
                    SUM(CASE WHEN ralb.source_album_mbid IS NOT NULL THEN aa.plays ELSE 0 END) AS baseline_mbid_album_plays,
                    SUM(CASE WHEN ralb.status = 'matched' THEN aa.obs_ms ELSE 0 END) AS matched_album_obs_ms
                FROM active_albums aa
                JOIN ev.resolved_albums ralb ON ralb.local_album_id = aa.local_album_id;
                """
            ).fetchone()

            # Recordings
            rec_rows = con.execute(
                f"""
                WITH active_recs AS (
                    SELECT local_recording_id, SUM(qualifying_plays) AS plays, SUM(observed_ms_total) AS obs_ms
                    FROM ev.resolved_tracks
                    WHERE {where_clause}
                    GROUP BY local_recording_id
                )
                SELECT
                    COUNT(*) AS total_recs,
                    SUM(CASE WHEN rr.status = 'matched' THEN 1 ELSE 0 END) AS matched_recs,
                    SUM(CASE WHEN rr.match_scope = 'exact_recording' THEN 1 ELSE 0 END) AS exact_recs,
                    SUM(CASE WHEN rr.match_scope = 'canonical_recording' THEN 1 ELSE 0 END) AS canonical_recs,
                    SUM(CASE WHEN rr.status = 'ambiguous' THEN 1 ELSE 0 END) AS ambiguous_recs,
                    SUM(CASE WHEN rr.status = 'unresolved' THEN 1 ELSE 0 END) AS unresolved_recs,
                    SUM(CASE WHEN rr.source_recording_mbid IS NOT NULL THEN 1 ELSE 0 END) AS baseline_mbid_recs,
                    SUM(CASE WHEN rr.source_spotify_uri IS NOT NULL THEN 1 ELSE 0 END) AS baseline_spotify_recs,
                    SUM(ar.plays) AS total_plays,
                    SUM(CASE WHEN rr.status = 'matched' THEN ar.plays ELSE 0 END) AS matched_plays,
                    SUM(CASE WHEN rr.match_scope = 'exact_recording' THEN ar.plays ELSE 0 END) AS exact_plays,
                    SUM(CASE WHEN rr.match_scope = 'canonical_recording' THEN ar.plays ELSE 0 END) AS canonical_plays,
                    SUM(CASE WHEN rr.source_recording_mbid IS NOT NULL THEN ar.plays ELSE 0 END) AS baseline_mbid_plays,
                    SUM(ar.obs_ms) AS total_obs_ms,
                    SUM(CASE WHEN rr.status = 'matched' THEN ar.obs_ms ELSE 0 END) AS matched_obs_ms
                FROM active_recs ar
                JOIN ev.resolved_recordings rr ON rr.local_recording_id = ar.local_recording_id;
                """
            ).fetchone()

            # Top-K frequently displayed / historically important artists & recordings
            topk = {}
            for k in (25, 100, 500):
                ta = con.execute(
                    f"""
                    WITH ranked AS (
                        SELECT rt.local_artist_id, SUM(rt.qualifying_plays) AS plays,
                               ROW_NUMBER() OVER (ORDER BY SUM(rt.qualifying_plays) DESC, rt.local_artist_id) AS rn
                        FROM ev.resolved_tracks rt
                        WHERE {where_clause}
                        GROUP BY rt.local_artist_id
                    )
                    SELECT COUNT(*), SUM(CASE WHEN ra.status = 'matched' THEN 1 ELSE 0 END)
                    FROM ranked r
                    JOIN ev.resolved_artists ra ON ra.local_artist_id = r.local_artist_id
                    WHERE r.rn <= {k};
                    """
                ).fetchone()
                tr = con.execute(
                    f"""
                    WITH ranked AS (
                        SELECT rt.local_recording_id, SUM(rt.qualifying_plays) AS plays,
                               ROW_NUMBER() OVER (ORDER BY SUM(rt.qualifying_plays) DESC, rt.local_recording_id) AS rn
                        FROM ev.resolved_tracks rt
                        WHERE {where_clause}
                        GROUP BY rt.local_recording_id
                    )
                    SELECT COUNT(*), SUM(CASE WHEN rr.status = 'matched' THEN 1 ELSE 0 END)
                    FROM ranked r
                    JOIN ev.resolved_recordings rr ON rr.local_recording_id = r.local_recording_id
                    WHERE r.rn <= {k};
                    """
                ).fetchone()
                topk[f"top_{k}"] = {
                    "artists_matched": int(ta[1] or 0),
                    "artists_total": int(ta[0] or 0),
                    "artists_pct": _pct(ta[1] or 0, ta[0] or 0),
                    "recordings_matched": int(tr[1] or 0),
                    "recordings_total": int(tr[0] or 0),
                    "recordings_pct": _pct(tr[1] or 0, tr[0] or 0),
                }

            return {
                "artists": {
                    "unique_total": int(art_rows[0] or 0),
                    "unique_matched": int(art_rows[1] or 0),
                    "unique_ambiguous": int(art_rows[2] or 0),
                    "unique_unresolved": int(art_rows[3] or 0),
                    "unique_matched_pct": _pct(art_rows[1] or 0, art_rows[0] or 0),
                    "baseline_mbid_unique": int(art_rows[4] or 0),
                    "baseline_mbid_unique_pct": _pct(art_rows[4] or 0, art_rows[0] or 0),
                    "play_weighted_total": int(art_rows[5] or 0),
                    "play_weighted_matched": int(art_rows[6] or 0),
                    "play_weighted_matched_pct": _pct(art_rows[6] or 0, art_rows[5] or 0),
                    "baseline_mbid_plays_pct": _pct(art_rows[7] or 0, art_rows[5] or 0),
                    "time_weighted_obs_ms_total": int(art_rows[8] or 0),
                    "time_weighted_obs_ms_matched": int(art_rows[9] or 0),
                    "time_weighted_matched_pct": _pct(art_rows[9] or 0, art_rows[8] or 0),
                },
                "albums_and_release_groups": {
                    "unique_total": int(alb_rows[0] or 0),
                    "unique_named": int(alb_rows[1] or 0),
                    "unique_placeholder": int(alb_rows[2] or 0),
                    "unique_matched": int(alb_rows[3] or 0),
                    "unique_matched_of_named_pct": _pct(alb_rows[3] or 0, alb_rows[1] or 0),
                    "exact_release_matches": int(alb_rows[4] or 0),
                    "release_group_matches": int(alb_rows[5] or 0),
                    "unique_ambiguous": int(alb_rows[6] or 0),
                    "unique_unresolved": int(alb_rows[7] or 0),
                    "baseline_mbid_unique": int(alb_rows[8] or 0),
                    "named_album_plays": int(alb_rows[9] or 0),
                    "matched_album_plays": int(alb_rows[10] or 0),
                    "matched_of_named_plays_pct": _pct(alb_rows[10] or 0, alb_rows[9] or 0),
                    "matched_of_all_plays_pct": _pct(alb_rows[10] or 0, art_rows[5] or 0),
                    "baseline_mbid_album_plays_pct": _pct(alb_rows[11] or 0, art_rows[5] or 0),
                    "matched_album_obs_ms": int(alb_rows[12] or 0),
                },
                "recordings": {
                    "unique_total": int(rec_rows[0] or 0),
                    "unique_matched": int(rec_rows[1] or 0),
                    "exact_recording_matches": int(rec_rows[2] or 0),
                    "canonical_recording_matches": int(rec_rows[3] or 0),
                    "unique_ambiguous": int(rec_rows[4] or 0),
                    "unique_unresolved": int(rec_rows[5] or 0),
                    "unique_matched_pct": _pct(rec_rows[1] or 0, rec_rows[0] or 0),
                    "baseline_mbid_unique": int(rec_rows[6] or 0),
                    "baseline_spotify_uri_unique": int(rec_rows[7] or 0),
                    "play_weighted_total": int(rec_rows[8] or 0),
                    "play_weighted_matched": int(rec_rows[9] or 0),
                    "play_weighted_exact": int(rec_rows[10] or 0),
                    "play_weighted_canonical": int(rec_rows[11] or 0),
                    "play_weighted_matched_pct": _pct(rec_rows[9] or 0, rec_rows[8] or 0),
                    "baseline_mbid_plays_pct": _pct(rec_rows[12] or 0, rec_rows[8] or 0),
                    "time_weighted_obs_ms_total": int(rec_rows[13] or 0),
                    "time_weighted_obs_ms_matched": int(rec_rows[14] or 0),
                    "time_weighted_matched_pct": _pct(rec_rows[14] or 0, rec_rows[13] or 0),
                },
                "frequently_displayed_entities": topk,
            }

        overall = entity_breakdown("TRUE")
        per_listener = {
            f"listener_{li}": entity_breakdown(f"listener_index = {li}")
            for li in listeners
        }

        # ------------------------------------------------------------------
        # 2. Match Method Distributions
        # ------------------------------------------------------------------
        methods = {
            "artists": [
                {"method": r[0], "confidence": r[1], "status": r[2], "count": int(r[3])}
                for r in con.execute(
                    "SELECT match_method, confidence, status, COUNT(*) FROM ev.resolved_artists GROUP BY 1,2,3 ORDER BY 4 DESC"
                ).fetchall()
            ],
            "albums": [
                {"method": r[0], "confidence": r[1], "match_scope": r[2], "status": r[3], "count": int(r[4])}
                for r in con.execute(
                    "SELECT match_method, confidence, match_scope, status, COUNT(*) FROM ev.resolved_albums GROUP BY 1,2,3,4 ORDER BY 5 DESC"
                ).fetchall()
            ],
            "recordings": [
                {"method": r[0], "confidence": r[1], "match_scope": r[2], "status": r[3], "count": int(r[4]), "plays": int(r[5] or 0)}
                for r in con.execute(
                    "SELECT match_method, confidence, match_scope, status, COUNT(*), SUM(qualifying_plays) FROM ev.resolved_recordings GROUP BY 1,2,3,4 ORDER BY 5 DESC"
                ).fetchall()
            ],
        }

        # ------------------------------------------------------------------
        # 3. Cross-Listener Harmonization Impact (before vs after M4.9)
        # ------------------------------------------------------------------
        xlistener_art = con.execute(
            """
            WITH active AS (
                SELECT DISTINCT local_artist_id, listener_index
                FROM ev.resolved_tracks WHERE qualifying_plays > 0
            ),
            matched AS (
                SELECT ra.resolved_artist_mbid, COUNT(DISTINCT a.listener_index) AS listeners_cnt,
                       COUNT(DISTINCT a.local_artist_id) AS local_ids_cnt
                FROM active a
                JOIN ev.resolved_artists ra ON ra.local_artist_id = a.local_artist_id
                WHERE ra.resolved_artist_mbid IS NOT NULL
                GROUP BY ra.resolved_artist_mbid
            )
            SELECT
                COUNT(*) AS distinct_global_artist_mbids,
                SUM(local_ids_cnt) AS unified_local_artist_ids,
                SUM(CASE WHEN listeners_cnt >= 2 THEN 1 ELSE 0 END) AS shared_by_2plus_listeners,
                SUM(CASE WHEN listeners_cnt >= 3 THEN 1 ELSE 0 END) AS shared_by_3plus_listeners,
                SUM(CASE WHEN listeners_cnt = (SELECT COUNT(DISTINCT listener_index) FROM active) THEN 1 ELSE 0 END) AS shared_by_all_listeners
            FROM matched;
            """
        ).fetchone()

        xlistener_rec = con.execute(
            """
            WITH active AS (
                SELECT DISTINCT local_recording_id, listener_index
                FROM ev.resolved_tracks WHERE qualifying_plays > 0
            ),
            matched AS (
                SELECT rr.canonical_recording_mbid, COUNT(DISTINCT a.listener_index) AS listeners_cnt,
                       COUNT(DISTINCT a.local_recording_id) AS local_ids_cnt
                FROM active a
                JOIN ev.resolved_recordings rr ON rr.local_recording_id = a.local_recording_id
                WHERE rr.canonical_recording_mbid IS NOT NULL
                GROUP BY rr.canonical_recording_mbid
            )
            SELECT
                COUNT(*) AS distinct_global_canonical_recordings,
                SUM(local_ids_cnt) AS unified_local_recording_ids,
                SUM(CASE WHEN listeners_cnt >= 2 THEN 1 ELSE 0 END) AS shared_by_2plus_listeners,
                SUM(CASE WHEN listeners_cnt >= 3 THEN 1 ELSE 0 END) AS shared_by_3plus_listeners
            FROM matched;
            """
        ).fetchone()

        cross_listener = {
            "baseline_cross_listener_shared_ids": 0,
            "harmonized_artists": {
                "distinct_global_mbids": int(xlistener_art[0] or 0),
                "unified_local_artist_ids": int(xlistener_art[1] or 0),
                "shared_by_2plus_listeners": int(xlistener_art[2] or 0),
                "shared_by_3plus_listeners": int(xlistener_art[3] or 0),
                "shared_by_all_listeners": int(xlistener_art[4] or 0),
            },
            "harmonized_recordings": {
                "distinct_global_canonical_mbids": int(xlistener_rec[0] or 0),
                "unified_local_recording_ids": int(xlistener_rec[1] or 0),
                "shared_by_2plus_listeners": int(xlistener_rec[2] or 0),
                "shared_by_3plus_listeners": int(xlistener_rec[3] or 0),
            },
        }

        # ------------------------------------------------------------------
        # 4. Duration Enrichment Analysis (Observed vs M2 Heuristic vs Catalog Estimate)
        # ------------------------------------------------------------------
        dur_row = con.execute(
            """
            SELECT
                SUM(qualifying_plays) AS total_plays,
                SUM(unknown_duration_plays) AS baseline_unknown_dur_plays,
                SUM(CASE WHEN unknown_duration_plays > 0 AND catalog_duration_ms IS NOT NULL AND catalog_duration_ms > 0
                         THEN unknown_duration_plays ELSE 0 END) AS catalog_estimable_unknown_plays,
                SUM(CASE WHEN unknown_duration_plays > 0 AND catalog_duration_ms IS NOT NULL AND catalog_duration_ms > 0
                         THEN unknown_duration_plays * catalog_duration_ms ELSE 0 END) AS catalog_estimated_ms_added,
                SUM(observed_ms_total) AS total_observed_ms,
                SUM(estimated_ms_total) AS baseline_m2_estimated_ms
            FROM ev.resolved_tracks;
            """
        ).fetchone()

        # Cross-validate catalog_duration_ms against observed_mode_ms on tracks with >= 3 full plays!
        dur_val = con.execute(
            """
            WITH pairs AS (
                SELECT ABS(observed_mode_ms - catalog_duration_ms) AS abs_err_ms
                FROM ev.resolved_recordings
                WHERE status = 'matched'
                  AND observed_dur_count >= 3
                  AND observed_mode_ms IS NOT NULL
                  AND catalog_duration_ms IS NOT NULL
                  AND catalog_duration_ms > 0
            )
            SELECT
                COUNT(*) AS validated_recordings,
                MEDIAN(abs_err_ms) AS median_abs_err_ms,
                QUANTILE_CONT(abs_err_ms, 0.90) AS p90_abs_err_ms,
                SUM(CASE WHEN abs_err_ms <= 2000 THEN 1 ELSE 0 END) AS within_2s,
                SUM(CASE WHEN abs_err_ms <= 5000 THEN 1 ELSE 0 END) AS within_5s,
                SUM(CASE WHEN abs_err_ms <= 10000 THEN 1 ELSE 0 END) AS within_10s
            FROM pairs;
            """
        ).fetchone()

        duration_analysis = {
            "semantics_note": (
                "Observed durations, M2 scrobble heuristics, and MusicBrainz catalog length estimates "
                "are strictly separated. Catalog estimates do NOT overwrite existing app totals."
            ),
            "total_qualifying_plays": int(dur_row[0] or 0),
            "baseline_unknown_duration_plays": int(dur_row[1] or 0),
            "catalog_estimable_previously_unknown_plays": int(dur_row[2] or 0),
            "unknown_duration_recovery_pct": _pct(dur_row[2] or 0, dur_row[1] or 0),
            "catalog_estimated_hours_recoverable": round((dur_row[3] or 0) / 3_600_000.0, 2),
            "baseline_observed_hours": round((dur_row[4] or 0) / 3_600_000.0, 2),
            "baseline_m2_estimated_hours": round((dur_row[5] or 0) / 3_600_000.0, 2),
            "validation_against_observed_tracks": {
                "recordings_with_3plus_observed_plays": int(dur_val[0] or 0),
                "median_abs_error_ms": round(float(dur_val[1]), 1) if dur_val[1] is not None else None,
                "p90_abs_error_ms": round(float(dur_val[2]), 1) if dur_val[2] is not None else None,
                "within_2s_pct": _pct(dur_val[3] or 0, dur_val[0] or 0),
                "within_5s_pct": _pct(dur_val[4] or 0, dur_val[0] or 0),
                "within_10s_pct": _pct(dur_val[5] or 0, dur_val[0] or 0),
            },
        }

        # ------------------------------------------------------------------
        # 5. Missing Album Investigation (especially Listeners 2-6!)
        # ------------------------------------------------------------------
        missing_album_by_listener: dict[str, Any] = {}
        for li in listeners:
            rows_m = con.execute(
                f"""
                SELECT
                    album_multiplicity_class,
                    missing_album_attribution_status,
                    COUNT(*) AS tracks,
                    SUM(qualifying_plays) AS plays
                FROM ev.resolved_tracks
                WHERE listener_index = {li} AND album_is_placeholder
                GROUP BY 1, 2
                ORDER BY plays DESC;
                """
            ).fetchall()
            tot_placeholder_plays = sum(int(r[3] or 0) for r in rows_m)
            tot_placeholder_tracks = sum(int(r[2] or 0) for r in rows_m)
            missing_album_by_listener[f"listener_{li}"] = {
                "placeholder_tracks": tot_placeholder_tracks,
                "placeholder_plays": tot_placeholder_plays,
                "breakdown": [
                    {
                        "multiplicity_class": r[0],
                        "attribution_status": r[1],
                        "tracks": int(r[2]),
                        "plays": int(r[3] or 0),
                        "plays_pct": _pct(r[3] or 0, tot_placeholder_plays),
                    }
                    for r in rows_m
                ],
            }

        missing_album_overall = con.execute(
            """
            SELECT
                album_multiplicity_class,
                missing_album_attribution_status,
                COUNT(*) AS tracks,
                SUM(qualifying_plays) AS plays
            FROM ev.resolved_tracks
            WHERE album_is_placeholder
            GROUP BY 1, 2
            ORDER BY plays DESC;
            """
        ).fetchall()
        tot_ph_plays = sum(int(r[3] or 0) for r in missing_album_overall)
        missing_album_investigation = {
            "policy_note": (
                "Recordings appearing on multiple official release groups are NEVER assigned a specific "
                "album playback history. Single-release-group candidates are tracked strictly as "
                "inferred catalog candidates, separate from source-provided album metadata."
            ),
            "total_placeholder_plays": tot_ph_plays,
            "overall_breakdown": [
                {
                    "multiplicity_class": r[0],
                    "attribution_status": r[1],
                    "tracks": int(r[2]),
                    "plays": int(r[3] or 0),
                    "plays_pct": _pct(r[3] or 0, tot_ph_plays),
                }
                for r in missing_album_overall
            ],
            "per_listener": missing_album_by_listener,
        }

        # ------------------------------------------------------------------
        # 6. Catalog Enrichment Depth (Genres, Release Dates, Geography, Relationships)
        # ------------------------------------------------------------------
        enrichment_depth: dict[str, Any] = {}
        total_active_plays = int(overall["artists"]["play_weighted_total"])
        total_active_artists = int(overall["artists"]["unique_total"])

        if has_artist_genres:
            g_row = con.execute(
                """
                WITH active AS (
                    SELECT local_artist_id, SUM(qualifying_plays) AS plays
                    FROM ev.resolved_tracks GROUP BY 1
                ),
                with_g AS (
                    SELECT DISTINCT artist_id FROM ref.artist_genres
                )
                SELECT
                    SUM(CASE WHEN wg.artist_id IS NOT NULL THEN 1 ELSE 0 END) AS artists_with_genre,
                    SUM(CASE WHEN wg.artist_id IS NOT NULL THEN a.plays ELSE 0 END) AS plays_with_artist_genre
                FROM active a
                JOIN ev.resolved_artists ra ON ra.local_artist_id = a.local_artist_id
                LEFT JOIN with_g wg ON wg.artist_id = ra.resolved_artist_id;
                """
            ).fetchone()
            enrichment_depth["artist_genres_cc_by_nc_sa"] = {
                "artists_covered": int(g_row[0] or 0),
                "artists_pct": _pct(g_row[0] or 0, total_active_artists),
                "plays_covered": int(g_row[1] or 0),
                "plays_pct": _pct(g_row[1] or 0, total_active_plays),
            }

        if has_artists_enriched:
            geo_row = con.execute(
                """
                WITH active AS (
                    SELECT local_artist_id, SUM(qualifying_plays) AS plays
                    FROM ev.resolved_tracks GROUP BY 1
                )
                SELECT
                    SUM(CASE WHEN ae.area_name IS NOT NULL THEN 1 ELSE 0 END) AS artists_with_area,
                    SUM(CASE WHEN ae.area_name IS NOT NULL THEN a.plays ELSE 0 END) AS plays_with_area,
                    SUM(CASE WHEN ae.country_code IS NOT NULL THEN 1 ELSE 0 END) AS artists_with_country,
                    SUM(CASE WHEN ae.country_code IS NOT NULL THEN a.plays ELSE 0 END) AS plays_with_country,
                    SUM(CASE WHEN ae.begin_date_year IS NOT NULL THEN 1 ELSE 0 END) AS artists_with_begin_year
                FROM active a
                JOIN ev.resolved_artists ra ON ra.local_artist_id = a.local_artist_id
                LEFT JOIN ref.artists_enriched ae ON ae.artist_id = ra.resolved_artist_id;
                """
            ).fetchone()
            enrichment_depth["artist_geography_and_lifespan_cc0"] = {
                "artists_with_area": int(geo_row[0] or 0),
                "artists_with_area_pct": _pct(geo_row[0] or 0, total_active_artists),
                "plays_with_area_pct": _pct(geo_row[1] or 0, total_active_plays),
                "artists_with_iso_country": int(geo_row[2] or 0),
                "plays_with_iso_country_pct": _pct(geo_row[3] or 0, total_active_plays),
                "artists_with_begin_year": int(geo_row[4] or 0),
            }

        if has_artist_rels:
            rel_row = con.execute(
                """
                WITH active_mb AS (
                    SELECT DISTINCT ra.resolved_artist_id AS artist_id
                    FROM ev.resolved_tracks rt
                    JOIN ev.resolved_artists ra ON ra.local_artist_id = rt.local_artist_id
                    WHERE ra.resolved_artist_id IS NOT NULL
                ),
                rel_artists AS (
                    SELECT source_artist_id AS artist_id FROM ref.artist_relationships
                    WHERE source_artist_id IN (SELECT artist_id FROM active_mb)
                    UNION
                    SELECT target_artist_id AS artist_id FROM ref.artist_relationships
                    WHERE target_artist_id IN (SELECT artist_id FROM active_mb)
                ),
                internal_edges AS (
                    SELECT COUNT(*) AS cnt
                    FROM ref.artist_relationships
                    WHERE source_artist_id IN (SELECT artist_id FROM active_mb)
                      AND target_artist_id IN (SELECT artist_id FROM active_mb)
                )
                SELECT
                    (SELECT COUNT(*) FROM active_mb) AS matched_global_artists,
                    (SELECT COUNT(*) FROM rel_artists) AS artists_with_any_relationship,
                    (SELECT cnt FROM internal_edges) AS edges_between_listened_artists;
                """
            ).fetchone()
            enrichment_depth["artist_relationships_cc0"] = {
                "distinct_matched_artists": int(rel_row[0] or 0),
                "artists_with_relationships": int(rel_row[1] or 0),
                "artists_with_relationships_pct": _pct(rel_row[1] or 0, rel_row[0] or 0),
                "edges_connecting_listened_artists": int(rel_row[2] or 0),
            }

        if has_rg_dates_cc0:
            rd_row = con.execute(
                """
                WITH active_alb AS (
                    SELECT local_album_id, SUM(qualifying_plays) AS plays
                    FROM ev.resolved_tracks GROUP BY 1
                )
                SELECT
                    SUM(CASE WHEN d.first_year IS NOT NULL THEN 1 ELSE 0 END) AS albums_with_year,
                    SUM(CASE WHEN d.first_year IS NOT NULL THEN a.plays ELSE 0 END) AS plays_with_album_year
                FROM active_alb a
                JOIN ev.resolved_albums ralb ON ralb.local_album_id = a.local_album_id
                LEFT JOIN ref.release_group_first_dates_cc0 d ON d.release_group_id = ralb.resolved_release_group_id;
                """
            ).fetchone()
            enrichment_depth["release_group_first_dates_cc0"] = {
                "named_albums_with_first_year": int(rd_row[0] or 0),
                "plays_with_album_first_year": int(rd_row[1] or 0),
                "plays_with_album_first_year_pct": _pct(rd_row[1] or 0, total_active_plays),
            }

        # ------------------------------------------------------------------
        # 7. Private Manual Validation Sample (saved ONLY to private dir!)
        # ------------------------------------------------------------------
        sample = {
            "generated_at_utc": datetime.now(timezone.utc).isoformat(),
            "privacy_warning": "PRIVATE LOCAL AUDIT SAMPLE — DO NOT COMMIT OR SHARE OUTSIDE listenome-private/",
            "top_matched_artists": [
                dict(zip(["listener_index", "source_name", "resolved_name", "mbid", "method", "confidence", "plays"], r))
                for r in con.execute(
                    """
                    SELECT ra.listener_index, ra.source_artist_name, ra.resolved_artist_name, ra.resolved_artist_mbid,
                           ra.match_method, ra.confidence, SUM(rt.qualifying_plays) AS plays
                    FROM ev.resolved_artists ra
                    JOIN ev.resolved_tracks rt ON rt.local_artist_id = ra.local_artist_id
                    WHERE ra.status = 'matched'
                    GROUP BY 1,2,3,4,5,6
                    ORDER BY plays DESC LIMIT 20;
                    """
                ).fetchall()
            ],
            "top_ambiguous_artists": [
                dict(zip(["listener_index", "source_name", "method", "candidate_count", "plays"], r))
                for r in con.execute(
                    """
                    SELECT ra.listener_index, ra.source_artist_name, ra.match_method, ra.candidate_count, SUM(rt.qualifying_plays) AS plays
                    FROM ev.resolved_artists ra
                    JOIN ev.resolved_tracks rt ON rt.local_artist_id = ra.local_artist_id
                    WHERE ra.status = 'ambiguous'
                    GROUP BY 1,2,3,4
                    ORDER BY plays DESC LIMIT 20;
                    """
                ).fetchall()
            ],
            "top_unresolved_artists": [
                dict(zip(["listener_index", "source_name", "plays"], r))
                for r in con.execute(
                    """
                    SELECT ra.listener_index, ra.source_artist_name, SUM(rt.qualifying_plays) AS plays
                    FROM ev.resolved_artists ra
                    JOIN ev.resolved_tracks rt ON rt.local_artist_id = ra.local_artist_id
                    WHERE ra.status = 'unresolved'
                    GROUP BY 1,2
                    ORDER BY plays DESC LIMIT 20;
                    """
                ).fetchall()
            ],
            "top_canonical_matched_recordings": [
                dict(zip(["listener_index", "source_artist", "source_recording", "resolved_recording", "method", "confidence", "obs_ms", "cat_ms", "plays"], r))
                for r in con.execute(
                    """
                    SELECT rr.listener_index, ra.source_artist_name, rr.source_recording_name, rr.resolved_recording_name,
                           rr.match_method, rr.confidence, rr.observed_mode_ms, rr.catalog_duration_ms, rr.qualifying_plays
                    FROM ev.resolved_recordings rr
                    JOIN ev.resolved_artists ra ON ra.local_artist_id = rr.local_artist_id
                    WHERE rr.match_scope = 'canonical_recording'
                    ORDER BY rr.qualifying_plays DESC LIMIT 20;
                    """
                ).fetchall()
            ],
            "top_ambiguous_or_conflict_recordings": [
                dict(zip(["listener_index", "source_artist", "source_recording", "method", "candidate_count", "evidence", "plays"], r))
                for r in con.execute(
                    """
                    SELECT rr.listener_index, ra.source_artist_name, rr.source_recording_name,
                           rr.match_method, rr.candidate_count, rr.evidence_note, rr.qualifying_plays
                    FROM ev.resolved_recordings rr
                    JOIN ev.resolved_artists ra ON ra.local_artist_id = rr.local_artist_id
                    WHERE rr.status = 'ambiguous' OR COALESCE(rr.evidence_note, '') LIKE '%conflict%'
                    ORDER BY rr.qualifying_plays DESC LIMIT 20;
                    """
                ).fetchall()
            ],
        }
        atomic_write_json(res_p / "manual-validation-sample.json", sample, mode=0o600)

    report = {
        "snapshot_id": snapshot_id,
        "generation_id": gen_manifest["generation_id"],
        "source_history_sha256": gen_manifest["source_history_sha256"],
        "conservation": gen_manifest.get("conservation"),
        "evaluated_at_utc": datetime.now(timezone.utc).isoformat(),
        "listener_count": len(listeners),
        "overall": overall,
        "per_listener": per_listener,
        "match_methods": methods,
        "cross_listener_harmonization": cross_listener,
        "duration_enrichment": duration_analysis,
        "missing_album_investigation": missing_album_investigation,
        "enrichment_depth": enrichment_depth,
        "manual_validation_sample_counts": {k: len(v) for k, v in sample.items() if isinstance(v, list)},
        "elapsed_seconds": round(time.monotonic() - t0, 2),
    }
    atomic_write_json(res_p / "evaluation-report.json", report, mode=0o600)
    return report
