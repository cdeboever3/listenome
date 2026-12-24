"""Independent metadata enrichment evaluation with conserved denominators and masked-ID benchmarks.

All stdout and evaluation-report.json outputs are strictly aggregate and anonymized (listeners 1..N).
Private stratified manual validation samples are saved ONLY inside the private resolution directory
with mode 0600.
"""

from __future__ import annotations

import copy
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .duckdb_runtime import DuckDBLimits, open_private_duckdb
from .generations import load_verified_generation
from .resolve import _load_history_json, resolve_history_in_memory
from .storage import LocalCatalogStore, atomic_write_json, ensure_not_inside_repo, validate_disjoint_roots


def _pct(num: int | float, den: int | float) -> float:
    return round(100.0 * num / den, 2) if den else 0.0


def run_masked_identifier_benchmark(
    store: LocalCatalogStore,
    snapshot_id: str,
    history_path: Path,
    con: Any,
    *,
    private_root: Path,
    limits: DuckDBLimits | None = None,
    max_entities: int = 2000,
) -> dict[str, Any]:
    """Mask verified direct MusicBrainz identifiers on a cloned in-memory history and measure
    recovery precision, recall, false-positive rate, and abstention rate against held-out labels.
    """
    gold_artists = {
        r[0]: r[1]
        for r in con.execute(
            """
            SELECT local_artist_id, resolved_artist_mbid
            FROM ev.resolved_artists
            WHERE status = 'verified' AND match_method IN ('mbid_exact', 'mbid_redirect')
              AND resolved_artist_mbid IS NOT NULL
            """
        ).fetchall()
    }
    gold_albums = {
        r[0]: r[1]
        for r in con.execute(
            """
            SELECT local_album_id, resolved_release_group_mbid
            FROM ev.resolved_albums
            WHERE status = 'verified' AND match_method IN ('mbid_release_exact', 'mbid_release_redirect')
              AND NOT is_placeholder AND resolved_release_group_mbid IS NOT NULL
            """
        ).fetchall()
    }
    gold_recs = {
        r[0]: (r[1], r[2])
        for r in con.execute(
            """
            SELECT local_recording_id, resolved_recording_mbid, canonical_recording_mbid
            FROM ev.resolved_recordings
            WHERE status = 'verified' AND match_method IN ('mbid_recording_exact', 'mbid_recording_redirect')
              AND resolved_recording_mbid IS NOT NULL
            """
        ).fetchall()
    }

    if not (gold_artists or gold_albums or gold_recs):
        return {
            "executed": False,
            "reason": "no_verified_direct_mbid_entities_available",
            "artists": None,
            "albums_release_group": None,
            "recordings": None,
        }

    history = _load_history_json(history_path)
    masked = copy.deepcopy(history)

    # Cap deterministically if history is huge so benchmark stays fast while preserving full context
    target_artists = set(sorted(gold_artists)[:max_entities])
    target_albums = set(sorted(gold_albums)[:max_entities])
    target_recs = set(sorted(gold_recs)[:max_entities])

    for a in masked.get("artists", []):
        if a["id"] in target_artists and a.get("identifiers"):
            a["identifiers"] = {k: v for k, v in a["identifiers"].items() if k != "musicbrainz"}
    for alb in masked.get("albums", []):
        if alb["id"] in target_albums and alb.get("identifiers"):
            alb["identifiers"] = {k: v for k, v in alb["identifiers"].items() if k != "musicbrainz"}
    for rec in masked.get("recordings", []):
        if rec["id"] in target_recs and rec.get("identifiers"):
            rec["identifiers"] = {k: v for k, v in rec["identifiers"].items() if k not in ("musicbrainz", "spotify", "isrc")}

    pred = resolve_history_in_memory(store, snapshot_id, masked, private_root=private_root, limits=limits)

    def _score_simple(
        gold: dict[str, str],
        targets: set[str],
        preds: list[dict[str, Any]],
        id_col: str,
        mbid_col: str,
    ) -> dict[str, Any]:
        pmap = {row[id_col]: row for row in preds}
        correct = wrong = abstained = verified_correct = verified_wrong = 0
        for lid in sorted(targets):
            row = pmap.get(lid)
            if not row or row["status"] not in ("verified", "probable") or not row.get(mbid_col):
                abstained += 1
                continue
            if row[mbid_col] == gold[lid]:
                correct += 1
                if row["status"] == "verified":
                    verified_correct += 1
            else:
                wrong += 1
                if row["status"] == "verified":
                    verified_wrong += 1
        attempted = correct + wrong
        total = len(targets)
        return {
            "gold_count": total,
            "correct": correct,
            "wrong": wrong,
            "abstained": abstained,
            "precision_pct": _pct(correct, attempted),
            "recall_pct": _pct(correct, total),
            "abstention_pct": _pct(abstained, total),
            "verified_precision_pct": _pct(verified_correct, verified_correct + verified_wrong),
        }

    # Recordings: distinguish exact recording recovery vs canonical-group recovery
    rec_pmap = {row["local_recording_id"]: row for row in pred["recordings"]}
    r_exact = r_canon = r_wrong = r_abstained = r_ver_ok = r_ver_bad = 0
    for lid in sorted(target_recs):
        gold_exact, gold_canon = gold_recs[lid]
        row = rec_pmap.get(lid)
        if not row or row["status"] not in ("verified", "probable"):
            r_abstained += 1
            continue
        p_exact = row.get("resolved_recording_mbid")
        p_canon = row.get("canonical_recording_mbid")
        if p_exact and p_exact == gold_exact:
            r_exact += 1
            if row["status"] == "verified":
                r_ver_ok += 1
        elif (p_canon and (p_canon == gold_exact or (gold_canon and p_canon == gold_canon))) or (
            p_exact and gold_canon and p_exact == gold_canon
        ):
            r_canon += 1
            if row["status"] == "verified":
                r_ver_ok += 1
        else:
            r_wrong += 1
            if row["status"] == "verified":
                r_ver_bad += 1

    r_recovered = r_exact + r_canon
    r_attempted = r_recovered + r_wrong
    r_total = len(target_recs)

    return {
        "executed": True,
        "artists": _score_simple(gold_artists, target_artists, pred["artists"], "local_artist_id", "resolved_artist_mbid"),
        "albums_release_group": _score_simple(
            gold_albums, target_albums, pred["albums"], "local_album_id", "resolved_release_group_mbid"
        ),
        "recordings": {
            "gold_count": r_total,
            "recovered_exact": r_exact,
            "recovered_canonical": r_canon,
            "wrong": r_wrong,
            "abstained": r_abstained,
            "precision_pct": _pct(r_recovered, r_attempted),
            "recall_pct": _pct(r_recovered, r_total),
            "abstention_pct": _pct(r_abstained, r_total),
            "verified_precision_pct": _pct(r_ver_ok, r_ver_ok + r_ver_bad),
        },
    }


def evaluate_enrichment(
    store: LocalCatalogStore,
    snapshot_id: str,
    history_path: str | Path,
    resolution_dir: str | Path,
    *,
    private_root: str | Path | None = None,
    limits: DuckDBLimits | None = None,
    run_masked_benchmark: bool = True,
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
        has_rg_dates_cc0 = ("ref", "release_group_first_dates_cc0") in existing
        has_artist_rels = ("ref", "artist_relationships") in existing
        has_artists_enriched = ("ref", "artists_enriched") in existing

        listeners = [
            r[0]
            for r in con.execute(
                "SELECT DISTINCT listener_index FROM ev.source_summary ORDER BY listener_index"
            ).fetchall()
        ]

        # ------------------------------------------------------------------
        # 1. Conserved Overall & Per-Listener Coverage (retaining unidentified plays!)
        # ------------------------------------------------------------------
        def entity_breakdown(listener_filter: str = "TRUE") -> dict[str, Any]:
            # Exact conserved denominators from source_summary!
            s_row = con.execute(
                f"""
                SELECT
                    COALESCE(SUM(total_events), 0),
                    COALESCE(SUM(qualifying_plays), 0),
                    COALESCE(SUM(identified_qualifying_plays), 0),
                    COALESCE(SUM(unidentified_qualifying_plays), 0),
                    COALESCE(SUM(observed_ms_total), 0),
                    COALESCE(SUM(identified_observed_ms_total), 0),
                    COALESCE(SUM(unidentified_observed_ms_total), 0),
                    COALESCE(SUM(estimated_ms_total), 0),
                    COALESCE(SUM(unknown_duration_plays), 0)
                FROM ev.source_summary
                WHERE {listener_filter};
                """
            ).fetchone()
            all_plays = int(s_row[1])
            ident_plays = int(s_row[2])
            unident_plays = int(s_row[3])
            all_obs_ms = int(s_row[4])
            ident_obs_ms = int(s_row[5])

            # Artists: ONLY listened-to artists (plays > 0) for active denominators; report catalog total separately
            art_rows = con.execute(
                f"""
                WITH active_artists AS (
                    SELECT local_artist_id, SUM(qualifying_plays) AS plays, SUM(observed_ms_total) AS obs_ms
                    FROM ev.resolved_tracks
                    WHERE {listener_filter}
                    GROUP BY local_artist_id
                    HAVING SUM(qualifying_plays) > 0
                )
                SELECT
                    (SELECT COUNT(*) FROM ev.resolved_artists WHERE {listener_filter}) AS catalog_artists,
                    COUNT(*) AS listened_artists,
                    SUM(CASE WHEN ra.status = 'verified' THEN 1 ELSE 0 END) AS verified_artists,
                    SUM(CASE WHEN ra.status = 'probable' THEN 1 ELSE 0 END) AS probable_artists,
                    SUM(CASE WHEN ra.status IN ('verified', 'probable') AND ra.resolved_artist_mbid IS NOT NULL THEN 1 ELSE 0 END) AS single_mbid_artists,
                    SUM(CASE WHEN ra.match_scope = 'artist_credit' THEN 1 ELSE 0 END) AS artist_credit_only,
                    SUM(CASE WHEN ra.status = 'ambiguous' THEN 1 ELSE 0 END) AS ambiguous_artists,
                    SUM(CASE WHEN ra.status = 'conflicting' THEN 1 ELSE 0 END) AS conflicting_artists,
                    SUM(CASE WHEN ra.status = 'unresolved' THEN 1 ELSE 0 END) AS unresolved_artists,
                    SUM(CASE WHEN ra.source_artist_mbid IS NOT NULL THEN 1 ELSE 0 END) AS baseline_mbid_artists,
                    SUM(CASE WHEN ra.status = 'verified' THEN aa.plays ELSE 0 END) AS verified_plays,
                    SUM(CASE WHEN ra.status = 'probable' THEN aa.plays ELSE 0 END) AS probable_plays,
                    SUM(CASE WHEN ra.status = 'conflicting' THEN aa.plays ELSE 0 END) AS conflicting_plays,
                    SUM(CASE WHEN ra.source_artist_mbid IS NOT NULL THEN aa.plays ELSE 0 END) AS baseline_mbid_plays,
                    SUM(CASE WHEN ra.status = 'verified' THEN aa.obs_ms ELSE 0 END) AS verified_obs_ms,
                    SUM(CASE WHEN ra.status = 'probable' THEN aa.obs_ms ELSE 0 END) AS probable_obs_ms
                FROM active_artists aa
                JOIN ev.resolved_artists ra ON ra.local_artist_id = aa.local_artist_id;
                """
            ).fetchone()

            # Albums: strict numerator/denominator alignment (named vs placeholder NEVER mixed!)
            alb_rows = con.execute(
                f"""
                WITH active_albums AS (
                    SELECT local_album_id, SUM(qualifying_plays) AS plays, SUM(observed_ms_total) AS obs_ms
                    FROM ev.resolved_tracks
                    WHERE {listener_filter}
                    GROUP BY local_album_id
                    HAVING SUM(qualifying_plays) > 0
                )
                SELECT
                    (SELECT COUNT(*) FROM ev.resolved_albums WHERE {listener_filter}) AS catalog_albums,
                    COUNT(*) AS listened_albums,
                    SUM(CASE WHEN NOT ralb.is_placeholder THEN 1 ELSE 0 END) AS named_albums,
                    SUM(CASE WHEN ralb.is_placeholder THEN 1 ELSE 0 END) AS placeholder_albums,
                    SUM(CASE WHEN NOT ralb.is_placeholder AND ralb.status = 'verified' THEN 1 ELSE 0 END) AS named_verified,
                    SUM(CASE WHEN NOT ralb.is_placeholder AND ralb.status = 'probable' THEN 1 ELSE 0 END) AS named_probable,
                    SUM(CASE WHEN NOT ralb.is_placeholder AND ralb.status = 'ambiguous' THEN 1 ELSE 0 END) AS named_ambiguous,
                    SUM(CASE WHEN NOT ralb.is_placeholder AND ralb.status = 'conflicting' THEN 1 ELSE 0 END) AS named_conflicting,
                    SUM(CASE WHEN NOT ralb.is_placeholder AND ralb.status = 'unresolved' THEN 1 ELSE 0 END) AS named_unresolved,
                    SUM(CASE WHEN ralb.is_placeholder AND ralb.status = 'verified' THEN 1 ELSE 0 END) AS placeholder_verified_by_id,
                    SUM(CASE WHEN ralb.match_scope = 'exact_release' AND ralb.status = 'verified' THEN 1 ELSE 0 END) AS exact_release_verified,
                    SUM(CASE WHEN ralb.match_scope = 'release_group' AND ralb.status IN ('verified', 'probable') THEN 1 ELSE 0 END) AS release_group_resolved,
                    SUM(CASE WHEN NOT ralb.is_placeholder THEN aa.plays ELSE 0 END) AS named_album_plays,
                    SUM(CASE WHEN NOT ralb.is_placeholder AND ralb.status = 'verified' THEN aa.plays ELSE 0 END) AS named_verified_plays,
                    SUM(CASE WHEN NOT ralb.is_placeholder AND ralb.status = 'probable' THEN aa.plays ELSE 0 END) AS named_probable_plays,
                    SUM(CASE WHEN ralb.is_placeholder AND ralb.status = 'verified' THEN aa.plays ELSE 0 END) AS placeholder_verified_plays,
                    SUM(CASE WHEN ralb.status IN ('verified', 'probable') THEN aa.plays ELSE 0 END) AS all_resolved_album_plays,
                    SUM(CASE WHEN ralb.status IN ('verified', 'probable') THEN aa.obs_ms ELSE 0 END) AS all_resolved_album_obs_ms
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
                    WHERE {listener_filter}
                    GROUP BY local_recording_id
                    HAVING SUM(qualifying_plays) > 0
                )
                SELECT
                    (SELECT COUNT(*) FROM ev.resolved_recordings WHERE {listener_filter}) AS catalog_recs,
                    COUNT(*) AS listened_recs,
                    SUM(CASE WHEN rr.status = 'verified' THEN 1 ELSE 0 END) AS verified_recs,
                    SUM(CASE WHEN rr.status = 'probable' THEN 1 ELSE 0 END) AS probable_recs,
                    SUM(CASE WHEN rr.match_scope = 'exact_recording' AND rr.status IN ('verified', 'probable') THEN 1 ELSE 0 END) AS exact_recs,
                    SUM(CASE WHEN rr.match_scope = 'canonical_recording' AND rr.status IN ('verified', 'probable') THEN 1 ELSE 0 END) AS canonical_recs,
                    SUM(CASE WHEN rr.status = 'ambiguous' THEN 1 ELSE 0 END) AS ambiguous_recs,
                    SUM(CASE WHEN rr.status = 'conflicting' THEN 1 ELSE 0 END) AS conflicting_recs,
                    SUM(CASE WHEN rr.status = 'unresolved' THEN 1 ELSE 0 END) AS unresolved_recs,
                    SUM(CASE WHEN rr.source_recording_mbid IS NOT NULL THEN 1 ELSE 0 END) AS baseline_mbid_recs,
                    SUM(CASE WHEN rr.source_spotify_uri IS NOT NULL THEN 1 ELSE 0 END) AS baseline_spotify_recs,
                    SUM(CASE WHEN rr.status = 'verified' THEN ar.plays ELSE 0 END) AS verified_plays,
                    SUM(CASE WHEN rr.status = 'probable' THEN ar.plays ELSE 0 END) AS probable_plays,
                    SUM(CASE WHEN rr.match_scope = 'exact_recording' AND rr.status IN ('verified', 'probable') THEN ar.plays ELSE 0 END) AS exact_plays,
                    SUM(CASE WHEN rr.match_scope = 'canonical_recording' AND rr.status IN ('verified', 'probable') THEN ar.plays ELSE 0 END) AS canonical_plays,
                    SUM(CASE WHEN rr.status = 'conflicting' THEN ar.plays ELSE 0 END) AS conflicting_plays,
                    SUM(CASE WHEN rr.status = 'verified' THEN ar.obs_ms ELSE 0 END) AS verified_obs_ms,
                    SUM(CASE WHEN rr.status = 'probable' THEN ar.obs_ms ELSE 0 END) AS probable_obs_ms
                FROM active_recs ar
                JOIN ev.resolved_recordings rr ON rr.local_recording_id = ar.local_recording_id;
                """
            ).fetchone()

            # Top-K listened-to entities (strictly plays > 0!)
            topk = {}
            for k in (25, 100, 500):
                ta = con.execute(
                    f"""
                    WITH ranked AS (
                        SELECT rt.local_artist_id, SUM(rt.qualifying_plays) AS plays,
                               ROW_NUMBER() OVER (ORDER BY SUM(rt.qualifying_plays) DESC, rt.local_artist_id) AS rn
                        FROM ev.resolved_tracks rt
                        WHERE {listener_filter}
                        GROUP BY rt.local_artist_id
                        HAVING SUM(rt.qualifying_plays) > 0
                    )
                    SELECT COUNT(*),
                           SUM(CASE WHEN ra.status = 'verified' THEN 1 ELSE 0 END),
                           SUM(CASE WHEN ra.status IN ('verified', 'probable') THEN 1 ELSE 0 END)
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
                        WHERE {listener_filter}
                        GROUP BY rt.local_recording_id
                        HAVING SUM(rt.qualifying_plays) > 0
                    )
                    SELECT COUNT(*),
                           SUM(CASE WHEN rr.status = 'verified' THEN 1 ELSE 0 END),
                           SUM(CASE WHEN rr.status IN ('verified', 'probable') THEN 1 ELSE 0 END)
                    FROM ranked r
                    JOIN ev.resolved_recordings rr ON rr.local_recording_id = r.local_recording_id
                    WHERE r.rn <= {k};
                    """
                ).fetchone()
                topk[f"top_{k}"] = {
                    "artists_total": int(ta[0] or 0),
                    "artists_verified": int(ta[1] or 0),
                    "artists_verified_or_probable": int(ta[2] or 0),
                    "artists_verified_pct": _pct(ta[1] or 0, ta[0] or 0),
                    "recordings_total": int(tr[0] or 0),
                    "recordings_verified": int(tr[1] or 0),
                    "recordings_verified_or_probable": int(tr[2] or 0),
                    "recordings_verified_pct": _pct(tr[1] or 0, tr[0] or 0),
                }

            art_ver = int(art_rows[2] or 0)
            art_prob = int(art_rows[3] or 0)
            art_ver_plays = int(art_rows[10] or 0)
            art_prob_plays = int(art_rows[11] or 0)
            art_ver_obs = int(art_rows[14] or 0)
            art_prob_obs = int(art_rows[15] or 0)

            alb_named = int(alb_rows[2] or 0)
            alb_named_ver = int(alb_rows[4] or 0)
            alb_named_prob = int(alb_rows[5] or 0)
            alb_named_plays = int(alb_rows[12] or 0)
            alb_named_ver_plays = int(alb_rows[13] or 0)
            alb_named_prob_plays = int(alb_rows[14] or 0)

            rec_ver = int(rec_rows[2] or 0)
            rec_prob = int(rec_rows[3] or 0)
            rec_ver_plays = int(rec_rows[11] or 0)
            rec_prob_plays = int(rec_rows[12] or 0)
            rec_ver_obs = int(rec_rows[16] or 0)
            rec_prob_obs = int(rec_rows[17] or 0)

            return {
                "denominators": {
                    "total_events": int(s_row[0]),
                    "all_qualifying_plays": all_plays,
                    "identifiable_qualifying_plays": ident_plays,
                    "unidentified_qualifying_plays": unident_plays,
                    "all_observed_ms": all_obs_ms,
                    "identifiable_observed_ms": ident_obs_ms,
                    "unidentified_observed_ms": int(s_row[6]),
                    "all_estimated_ms": int(s_row[7]),
                    "all_unknown_duration_plays": int(s_row[8]),
                },
                "artists": {
                    "catalog_total": int(art_rows[0] or 0),
                    "listened_unique_total": int(art_rows[1] or 0),
                    "unique_verified": art_ver,
                    "unique_probable": art_prob,
                    "unique_single_artist_mbid": int(art_rows[4] or 0),
                    "unique_artist_credit_only": int(art_rows[5] or 0),
                    "unique_ambiguous": int(art_rows[6] or 0),
                    "unique_conflicting": int(art_rows[7] or 0),
                    "unique_unresolved": int(art_rows[8] or 0),
                    "unique_verified_pct": _pct(art_ver, art_rows[1] or 0),
                    "unique_verified_or_probable_pct": _pct(art_ver + art_prob, art_rows[1] or 0),
                    "baseline_mbid_unique": int(art_rows[9] or 0),
                    "play_weighted_verified": art_ver_plays,
                    "play_weighted_probable": art_prob_plays,
                    "play_weighted_conflicting": int(art_rows[12] or 0),
                    "play_weighted_verified_of_all_pct": _pct(art_ver_plays, all_plays),
                    "play_weighted_verified_or_probable_of_all_pct": _pct(art_ver_plays + art_prob_plays, all_plays),
                    "play_weighted_verified_or_probable_of_identifiable_pct": _pct(art_ver_plays + art_prob_plays, ident_plays),
                    "time_weighted_verified_or_probable_of_all_obs_pct": _pct(art_ver_obs + art_prob_obs, all_obs_ms),
                    "time_weighted_verified_or_probable_of_identifiable_obs_pct": _pct(art_ver_obs + art_prob_obs, ident_obs_ms),
                },
                "albums_and_release_groups": {
                    "catalog_total": int(alb_rows[0] or 0),
                    "listened_unique_total": int(alb_rows[1] or 0),
                    "unique_named": alb_named,
                    "unique_placeholder": int(alb_rows[3] or 0),
                    "named_verified": alb_named_ver,
                    "named_probable": alb_named_prob,
                    "named_ambiguous": int(alb_rows[6] or 0),
                    "named_conflicting": int(alb_rows[7] or 0),
                    "named_unresolved": int(alb_rows[8] or 0),
                    "named_verified_pct": _pct(alb_named_ver, alb_named),
                    "named_verified_or_probable_pct": _pct(alb_named_ver + alb_named_prob, alb_named),
                    "placeholder_verified_by_id": int(alb_rows[9] or 0),
                    "exact_release_verified": int(alb_rows[10] or 0),
                    "release_group_resolved": int(alb_rows[11] or 0),
                    "named_album_plays": alb_named_plays,
                    "named_verified_plays": alb_named_ver_plays,
                    "named_probable_plays": alb_named_prob_plays,
                    "named_verified_or_probable_of_named_plays_pct": _pct(alb_named_ver_plays + alb_named_prob_plays, alb_named_plays),
                    "placeholder_verified_plays": int(alb_rows[15] or 0),
                    "all_resolved_album_of_all_plays_pct": _pct(alb_rows[16] or 0, all_plays),
                    "all_resolved_album_of_identifiable_plays_pct": _pct(alb_rows[16] or 0, ident_plays),
                    "all_resolved_album_of_all_obs_pct": _pct(alb_rows[17] or 0, all_obs_ms),
                },
                "recordings": {
                    "catalog_total": int(rec_rows[0] or 0),
                    "listened_unique_total": int(rec_rows[1] or 0),
                    "unique_verified": rec_ver,
                    "unique_probable": rec_prob,
                    "exact_recording_matches": int(rec_rows[4] or 0),
                    "canonical_recording_matches": int(rec_rows[5] or 0),
                    "unique_ambiguous": int(rec_rows[6] or 0),
                    "unique_conflicting": int(rec_rows[7] or 0),
                    "unique_unresolved": int(rec_rows[8] or 0),
                    "unique_verified_pct": _pct(rec_ver, rec_rows[1] or 0),
                    "unique_verified_or_probable_pct": _pct(rec_ver + rec_prob, rec_rows[1] or 0),
                    "baseline_mbid_unique": int(rec_rows[9] or 0),
                    "baseline_spotify_uri_unique": int(rec_rows[10] or 0),
                    "play_weighted_verified": rec_ver_plays,
                    "play_weighted_probable": rec_prob_plays,
                    "play_weighted_exact": int(rec_rows[13] or 0),
                    "play_weighted_canonical": int(rec_rows[14] or 0),
                    "play_weighted_conflicting": int(rec_rows[15] or 0),
                    "play_weighted_verified_of_all_pct": _pct(rec_ver_plays, all_plays),
                    "play_weighted_verified_or_probable_of_all_pct": _pct(rec_ver_plays + rec_prob_plays, all_plays),
                    "play_weighted_verified_or_probable_of_identifiable_pct": _pct(rec_ver_plays + rec_prob_plays, ident_plays),
                    "time_weighted_verified_or_probable_of_all_obs_pct": _pct(rec_ver_obs + rec_prob_obs, all_obs_ms),
                    "time_weighted_verified_or_probable_of_identifiable_obs_pct": _pct(rec_ver_obs + rec_prob_obs, ident_obs_ms),
                },
                "frequently_displayed_entities": topk,
            }

        overall = entity_breakdown("TRUE")
        per_listener = {f"listener_{li}": entity_breakdown(f"listener_index = {li}") for li in listeners}

        # ------------------------------------------------------------------
        # 2. Stratified Breakdowns (provider, script, version qualifiers, popularity, method)
        # ------------------------------------------------------------------
        def _stratify_recordings(col: str) -> list[dict[str, Any]]:
            rows_s = con.execute(
                f"""
                SELECT
                    {col} AS stratum,
                    COUNT(*) AS unique_recs,
                    SUM(CASE WHEN status = 'verified' THEN 1 ELSE 0 END) AS verified,
                    SUM(CASE WHEN status = 'probable' THEN 1 ELSE 0 END) AS probable,
                    SUM(CASE WHEN status = 'ambiguous' THEN 1 ELSE 0 END) AS ambiguous,
                    SUM(CASE WHEN status = 'conflicting' THEN 1 ELSE 0 END) AS conflicting,
                    SUM(CASE WHEN status = 'unresolved' THEN 1 ELSE 0 END) AS unresolved,
                    SUM(qualifying_plays) AS plays,
                    SUM(CASE WHEN status IN ('verified', 'probable') THEN qualifying_plays ELSE 0 END) AS resolved_plays
                FROM ev.resolved_recordings
                WHERE qualifying_plays > 0
                GROUP BY 1
                ORDER BY plays DESC, stratum;
                """
            ).fetchall()
            return [
                {
                    "stratum": r[0],
                    "unique_recordings": int(r[1]),
                    "verified": int(r[2]),
                    "probable": int(r[3]),
                    "ambiguous": int(r[4]),
                    "conflicting": int(r[5]),
                    "unresolved": int(r[6]),
                    "plays": int(r[7] or 0),
                    "resolved_plays_pct": _pct(r[8] or 0, r[7] or 0),
                }
                for r in rows_s
            ]

        popularity_strata = con.execute(
            """
            WITH ranked AS (
                SELECT *,
                    ROW_NUMBER() OVER (PARTITION BY listener_index ORDER BY qualifying_plays DESC, local_recording_id) AS rn
                FROM ev.resolved_recordings
                WHERE qualifying_plays > 0
            ),
            bucketed AS (
                SELECT
                    CASE
                        WHEN rn <= 25 THEN 'top_25'
                        WHEN rn <= 100 THEN 'rank_26_100'
                        WHEN rn <= 500 THEN 'rank_101_500'
                        WHEN qualifying_plays = 1 THEN 'long_tail_single_play'
                        ELSE 'mid_long_tail_gt_500'
                    END AS stratum,
                    status,
                    qualifying_plays
                FROM ranked
            )
            SELECT
                stratum,
                COUNT(*) AS unique_recs,
                SUM(CASE WHEN status = 'verified' THEN 1 ELSE 0 END) AS verified,
                SUM(CASE WHEN status = 'probable' THEN 1 ELSE 0 END) AS probable,
                SUM(CASE WHEN status = 'ambiguous' THEN 1 ELSE 0 END) AS ambiguous,
                SUM(CASE WHEN status = 'conflicting' THEN 1 ELSE 0 END) AS conflicting,
                SUM(CASE WHEN status = 'unresolved' THEN 1 ELSE 0 END) AS unresolved,
                SUM(qualifying_plays) AS plays,
                SUM(CASE WHEN status IN ('verified', 'probable') THEN qualifying_plays ELSE 0 END) AS resolved_plays
            FROM bucketed
            GROUP BY 1
            ORDER BY plays DESC;
            """
        ).fetchall()

        stratified = {
            "recordings_by_provider": _stratify_recordings("provider_scope"),
            "recordings_by_script": _stratify_recordings("script_bucket"),
            "recordings_by_version_qualifier": _stratify_recordings("qualifier_bucket"),
            "recordings_by_popularity_tier": [
                {
                    "stratum": r[0],
                    "unique_recordings": int(r[1]),
                    "verified": int(r[2]),
                    "probable": int(r[3]),
                    "ambiguous": int(r[4]),
                    "conflicting": int(r[5]),
                    "unresolved": int(r[6]),
                    "plays": int(r[7] or 0),
                    "resolved_plays_pct": _pct(r[8] or 0, r[7] or 0),
                }
                for r in popularity_strata
            ],
        }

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
        # 3. Cross-Listener Harmonization with Meaningful Raw-Identifier Baseline
        # ------------------------------------------------------------------
        raw_shared_art = con.execute(
            """
            WITH active AS (
                SELECT DISTINCT rt.local_artist_id, rt.listener_index, ra.source_artist_mbid
                FROM ev.resolved_tracks rt
                JOIN ev.resolved_artists ra ON ra.local_artist_id = rt.local_artist_id
                WHERE rt.qualifying_plays > 0 AND ra.source_artist_mbid IS NOT NULL
            )
            SELECT COUNT(*) FROM (
                SELECT source_artist_mbid FROM active GROUP BY 1 HAVING COUNT(DISTINCT listener_index) >= 2
            );
            """
        ).fetchone()[0]

        raw_shared_rec = con.execute(
            """
            WITH active AS (
                SELECT DISTINCT rt.local_recording_id, rt.listener_index,
                       COALESCE(rr.source_recording_mbid, rr.source_spotify_uri) AS raw_id
                FROM ev.resolved_tracks rt
                JOIN ev.resolved_recordings rr ON rr.local_recording_id = rt.local_recording_id
                WHERE rt.qualifying_plays > 0 AND COALESCE(rr.source_recording_mbid, rr.source_spotify_uri) IS NOT NULL
            )
            SELECT COUNT(*) FROM (
                SELECT raw_id FROM active GROUP BY 1 HAVING COUNT(DISTINCT listener_index) >= 2
            );
            """
        ).fetchone()[0]

        def _xlistener_artists(status_filter: str) -> dict[str, int]:
            row = con.execute(
                f"""
                WITH active AS (
                    SELECT DISTINCT local_artist_id, listener_index
                    FROM ev.resolved_tracks WHERE qualifying_plays > 0
                ),
                matched AS (
                    SELECT ra.resolved_artist_mbid, COUNT(DISTINCT a.listener_index) AS listeners_cnt,
                           COUNT(DISTINCT a.local_artist_id) AS local_ids_cnt
                    FROM active a
                    JOIN ev.resolved_artists ra ON ra.local_artist_id = a.local_artist_id
                    WHERE ra.resolved_artist_mbid IS NOT NULL AND ra.status IN ({status_filter})
                    GROUP BY ra.resolved_artist_mbid
                )
                SELECT
                    COUNT(*),
                    COALESCE(SUM(local_ids_cnt), 0),
                    COALESCE(SUM(CASE WHEN listeners_cnt >= 2 THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN listeners_cnt >= 3 THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN listeners_cnt = (SELECT COUNT(DISTINCT listener_index) FROM active) THEN 1 ELSE 0 END), 0)
                FROM matched;
                """
            ).fetchone()
            return {
                "distinct_global_mbids": int(row[0] or 0),
                "unified_local_artist_ids": int(row[1] or 0),
                "shared_by_2plus_listeners": int(row[2] or 0),
                "shared_by_3plus_listeners": int(row[3] or 0),
                "shared_by_all_listeners": int(row[4] or 0),
            }

        def _xlistener_recs(status_filter: str) -> dict[str, int]:
            row = con.execute(
                f"""
                WITH active AS (
                    SELECT DISTINCT local_recording_id, listener_index
                    FROM ev.resolved_tracks WHERE qualifying_plays > 0
                ),
                matched AS (
                    SELECT COALESCE(rr.canonical_recording_mbid, rr.resolved_recording_mbid) AS shared_mbid,
                           COUNT(DISTINCT a.listener_index) AS listeners_cnt,
                           COUNT(DISTINCT a.local_recording_id) AS local_ids_cnt
                    FROM active a
                    JOIN ev.resolved_recordings rr ON rr.local_recording_id = a.local_recording_id
                    WHERE COALESCE(rr.canonical_recording_mbid, rr.resolved_recording_mbid) IS NOT NULL
                      AND rr.status IN ({status_filter})
                    GROUP BY 1
                )
                SELECT
                    COUNT(*),
                    COALESCE(SUM(local_ids_cnt), 0),
                    COALESCE(SUM(CASE WHEN listeners_cnt >= 2 THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN listeners_cnt >= 3 THEN 1 ELSE 0 END), 0)
                FROM matched;
                """
            ).fetchone()
            return {
                "distinct_global_recording_mbids": int(row[0] or 0),
                "unified_local_recording_ids": int(row[1] or 0),
                "shared_by_2plus_listeners": int(row[2] or 0),
                "shared_by_3plus_listeners": int(row[3] or 0),
            }

        cross_listener = {
            "baseline_listener_scoped_local_ids_shared": 0,
            "baseline_raw_source_identifiers_shared": {
                "artists_shared_by_2plus_listeners": int(raw_shared_art or 0),
                "recordings_shared_by_2plus_listeners": int(raw_shared_rec or 0),
            },
            "harmonized_artists_verified_only": _xlistener_artists("'verified'"),
            "harmonized_artists_verified_or_probable": _xlistener_artists("'verified', 'probable'"),
            "harmonized_recordings_verified_only": _xlistener_recs("'verified'"),
            "harmonized_recordings_verified_or_probable": _xlistener_recs("'verified', 'probable'"),
        }

        # ------------------------------------------------------------------
        # 4. Held-Out Duration Enrichment Validation (strictly where duration NOT used for matching!)
        # ------------------------------------------------------------------
        dur_row = con.execute(
            """
            SELECT
                COALESCE(SUM(unknown_duration_plays), 0) AS ident_unk_plays,
                COALESCE(SUM(CASE WHEN unknown_duration_plays > 0 AND recording_status = 'verified'
                                   AND catalog_duration_ms IS NOT NULL AND catalog_duration_ms > 0
                                  THEN unknown_duration_plays ELSE 0 END), 0) AS ver_est_plays,
                COALESCE(SUM(CASE WHEN unknown_duration_plays > 0 AND recording_status IN ('verified', 'probable')
                                   AND catalog_duration_ms IS NOT NULL AND catalog_duration_ms > 0
                                  THEN unknown_duration_plays ELSE 0 END), 0) AS all_est_plays,
                COALESCE(SUM(CASE WHEN unknown_duration_plays > 0 AND recording_status IN ('verified', 'probable')
                                   AND catalog_duration_ms IS NOT NULL AND catalog_duration_ms > 0
                                  THEN unknown_duration_plays * catalog_duration_ms ELSE 0 END), 0) AS est_ms_added
            FROM ev.resolved_tracks;
            """
        ).fetchone()

        # Held-out validation: ONLY recordings where used_duration_for_matching = FALSE
        # AND supported_observed_length_ms IS NOT NULL (strict >=3 plays & majority mode!)
        dur_val = con.execute(
            """
            WITH pairs AS (
                SELECT ABS(supported_observed_length_ms - catalog_duration_ms) AS abs_err_ms
                FROM ev.resolved_recordings
                WHERE status IN ('verified', 'probable')
                  AND NOT used_duration_for_matching
                  AND supported_observed_length_ms IS NOT NULL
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

        all_unk_plays = overall["denominators"]["all_unknown_duration_plays"]
        duration_analysis = {
            "semantics_note": (
                "Observed durations, M2 scrobble heuristics, and MusicBrainz catalog length estimates "
                "are strictly separated. Validation is performed ONLY on held-out recordings where "
                "duration was NOT used in matching and observed length meets >=3 plays strict-majority support."
            ),
            "all_unknown_duration_plays": all_unk_plays,
            "identifiable_unknown_duration_plays": int(dur_row[0] or 0),
            "catalog_estimable_verified_only_plays": int(dur_row[1] or 0),
            "catalog_estimable_verified_or_probable_plays": int(dur_row[2] or 0),
            "unknown_duration_recovery_of_all_pct": _pct(dur_row[2] or 0, all_unk_plays),
            "catalog_estimated_hours_recoverable": round((dur_row[3] or 0) / 3_600_000.0, 2),
            "baseline_observed_hours": round(overall["denominators"]["all_observed_ms"] / 3_600_000.0, 2),
            "baseline_m2_estimated_hours": round(overall["denominators"]["all_estimated_ms"] / 3_600_000.0, 2),
            "held_out_validation_against_supported_observed_lengths": {
                "held_out_recordings": int(dur_val[0] or 0),
                "median_abs_error_ms": round(float(dur_val[1]), 1) if dur_val[1] is not None else None,
                "p90_abs_error_ms": round(float(dur_val[2]), 1) if dur_val[2] is not None else None,
                "within_2s_pct": _pct(dur_val[3] or 0, dur_val[0] or 0),
                "within_5s_pct": _pct(dur_val[4] or 0, dur_val[0] or 0),
                "within_10s_pct": _pct(dur_val[5] or 0, dur_val[0] or 0),
            },
        }

        # ------------------------------------------------------------------
        # 5. Missing Album Investigation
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
                WHERE listener_index = {li} AND album_is_placeholder AND qualifying_plays > 0
                GROUP BY 1, 2
                ORDER BY plays DESC;
                """
            ).fetchall()
            tot_ph_plays = sum(int(r[3] or 0) for r in rows_m)
            missing_album_by_listener[f"listener_{li}"] = {
                "placeholder_tracks": sum(int(r[2] or 0) for r in rows_m),
                "placeholder_plays": tot_ph_plays,
                "breakdown": [
                    {
                        "multiplicity_class": r[0],
                        "attribution_status": r[1],
                        "tracks": int(r[2]),
                        "plays": int(r[3] or 0),
                        "plays_pct": _pct(r[3] or 0, tot_ph_plays),
                    }
                    for r in rows_m
                ],
            }

        missing_overall = con.execute(
            """
            SELECT album_multiplicity_class, missing_album_attribution_status, COUNT(*), SUM(qualifying_plays)
            FROM ev.resolved_tracks
            WHERE album_is_placeholder AND qualifying_plays > 0
            GROUP BY 1, 2 ORDER BY 4 DESC;
            """
        ).fetchall()
        tot_ph = sum(int(r[3] or 0) for r in missing_overall)
        missing_album_investigation = {
            "policy_note": (
                "Null release status is preserved as unknown (never assumed Official). Recordings "
                "appearing on multiple or unknown-status release groups are NEVER assigned a played album."
            ),
            "total_placeholder_plays": tot_ph,
            "overall_breakdown": [
                {
                    "multiplicity_class": r[0],
                    "attribution_status": r[1],
                    "tracks": int(r[2]),
                    "plays": int(r[3] or 0),
                    "plays_pct": _pct(r[3] or 0, tot_ph),
                }
                for r in missing_overall
            ],
            "per_listener": missing_album_by_listener,
        }

        # ------------------------------------------------------------------
        # 6. Catalog Enrichment Depth (Genres, Geography, Relationships, Release Dates)
        # ------------------------------------------------------------------
        enrichment_depth: dict[str, Any] = {}
        all_plays_denom = overall["denominators"]["all_qualifying_plays"]
        listened_artists_denom = overall["artists"]["listened_unique_total"]

        if has_artist_genres:
            g_row = con.execute(
                """
                WITH active AS (
                    SELECT local_artist_id, SUM(qualifying_plays) AS plays
                    FROM ev.resolved_tracks GROUP BY 1 HAVING SUM(qualifying_plays) > 0
                ),
                with_g AS (SELECT DISTINCT artist_id FROM ref.artist_genres)
                SELECT
                    SUM(CASE WHEN wg.artist_id IS NOT NULL THEN 1 ELSE 0 END),
                    SUM(CASE WHEN wg.artist_id IS NOT NULL THEN a.plays ELSE 0 END)
                FROM active a
                JOIN ev.resolved_artists ra ON ra.local_artist_id = a.local_artist_id
                LEFT JOIN with_g wg ON wg.artist_id = ra.resolved_artist_id AND ra.status IN ('verified', 'probable');
                """
            ).fetchone()
            enrichment_depth["artist_genres_cc_by_nc_sa"] = {
                "artists_covered": int(g_row[0] or 0),
                "artists_pct": _pct(g_row[0] or 0, listened_artists_denom),
                "plays_covered": int(g_row[1] or 0),
                "plays_of_all_pct": _pct(g_row[1] or 0, all_plays_denom),
            }

        if has_artists_enriched:
            geo_row = con.execute(
                """
                WITH active AS (
                    SELECT local_artist_id, SUM(qualifying_plays) AS plays
                    FROM ev.resolved_tracks GROUP BY 1 HAVING SUM(qualifying_plays) > 0
                )
                SELECT
                    SUM(CASE WHEN ae.area_name IS NOT NULL THEN 1 ELSE 0 END),
                    SUM(CASE WHEN ae.area_name IS NOT NULL THEN a.plays ELSE 0 END),
                    SUM(CASE WHEN ae.country_code IS NOT NULL THEN 1 ELSE 0 END),
                    SUM(CASE WHEN ae.country_code IS NOT NULL THEN a.plays ELSE 0 END),
                    SUM(CASE WHEN ae.begin_date_year IS NOT NULL THEN 1 ELSE 0 END)
                FROM active a
                JOIN ev.resolved_artists ra ON ra.local_artist_id = a.local_artist_id
                LEFT JOIN ref.artists_enriched ae ON ae.artist_id = ra.resolved_artist_id AND ra.status IN ('verified', 'probable');
                """
            ).fetchone()
            enrichment_depth["artist_geography_and_lifespan_cc0"] = {
                "artists_with_area": int(geo_row[0] or 0),
                "artists_with_area_pct": _pct(geo_row[0] or 0, listened_artists_denom),
                "plays_with_area_of_all_pct": _pct(geo_row[1] or 0, all_plays_denom),
                "artists_with_iso_country": int(geo_row[2] or 0),
                "plays_with_iso_country_of_all_pct": _pct(geo_row[3] or 0, all_plays_denom),
                "artists_with_begin_year": int(geo_row[4] or 0),
            }

        if has_artist_rels:
            rel_row = con.execute(
                """
                WITH active_mb AS (
                    SELECT DISTINCT ra.resolved_artist_id AS artist_id
                    FROM ev.resolved_tracks rt
                    JOIN ev.resolved_artists ra ON ra.local_artist_id = rt.local_artist_id
                    WHERE rt.qualifying_plays > 0
                      AND ra.resolved_artist_id IS NOT NULL
                      AND ra.status IN ('verified', 'probable')
                ),
                rel_artists AS (
                    SELECT source_artist_id AS artist_id FROM ref.artist_relationships
                    WHERE source_artist_id IN (SELECT artist_id FROM active_mb)
                    UNION
                    SELECT target_artist_id AS artist_id FROM ref.artist_relationships
                    WHERE target_artist_id IN (SELECT artist_id FROM active_mb)
                ),
                internal_edges AS (
                    SELECT COUNT(*) AS cnt FROM ref.artist_relationships
                    WHERE source_artist_id IN (SELECT artist_id FROM active_mb)
                      AND target_artist_id IN (SELECT artist_id FROM active_mb)
                )
                SELECT
                    (SELECT COUNT(*) FROM active_mb),
                    (SELECT COUNT(*) FROM rel_artists),
                    (SELECT cnt FROM internal_edges);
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
                    FROM ev.resolved_tracks GROUP BY 1 HAVING SUM(qualifying_plays) > 0
                )
                SELECT
                    SUM(CASE WHEN d.first_year IS NOT NULL THEN 1 ELSE 0 END),
                    SUM(CASE WHEN d.first_year IS NOT NULL THEN a.plays ELSE 0 END)
                FROM active_alb a
                JOIN ev.resolved_albums ralb ON ralb.local_album_id = a.local_album_id
                LEFT JOIN ref.release_group_first_dates_cc0 d
                    ON d.release_group_id = ralb.resolved_release_group_id AND ralb.status IN ('verified', 'probable');
                """
            ).fetchone()
            enrichment_depth["release_group_first_dates_cc0"] = {
                "albums_with_first_year": int(rd_row[0] or 0),
                "plays_with_album_first_year": int(rd_row[1] or 0),
                "plays_with_album_first_year_of_all_pct": _pct(rd_row[1] or 0, all_plays_denom),
            }

        # ------------------------------------------------------------------
        # 7. Independent Masked-Identifier Recovery Benchmark (P2-6)
        # ------------------------------------------------------------------
        masked_benchmark = (
            run_masked_identifier_benchmark(
                store, snapshot_id, hist_p, con, private_root=priv_root, limits=limits
            )
            if run_masked_benchmark
            else {"executed": False, "reason": "skipped_by_caller"}
        )

        # ------------------------------------------------------------------
        # 8. Deterministic Stratified Manual Validation Sample (PRIVATE ONLY, mode 0600)
        # ------------------------------------------------------------------
        def _sample_recs(where_sql: str, order_sql: str, limit: int = 15) -> list[dict[str, Any]]:
            cols = [
                "listener_index", "provider_scope", "script_bucket", "qualifier_bucket",
                "source_artist", "source_recording", "resolved_recording", "status",
                "match_method", "confidence", "match_scope", "supported_obs_ms",
                "catalog_ms", "conflict_candidate", "evidence_note", "plays",
            ]
            rows_q = con.execute(
                f"""
                SELECT rr.listener_index, rr.provider_scope, rr.script_bucket, rr.qualifier_bucket,
                       ra.source_artist_name, rr.source_recording_name, rr.resolved_recording_name,
                       rr.status, rr.match_method, rr.confidence, rr.match_scope,
                       rr.supported_observed_length_ms, rr.catalog_duration_ms,
                       rr.conflict_candidate_name, rr.evidence_note, rr.qualifying_plays
                FROM ev.resolved_recordings rr
                JOIN ev.resolved_artists ra ON ra.local_artist_id = rr.local_artist_id
                WHERE rr.qualifying_plays > 0 AND ({where_sql})
                ORDER BY {order_sql}
                LIMIT {limit};
                """
            ).fetchall()
            return [dict(zip(cols, r)) for r in rows_q]

        sample = {
            "generated_at_utc": datetime.now(timezone.utc).isoformat(),
            "privacy_warning": "PRIVATE LOCAL STRATIFIED AUDIT SAMPLE — DO NOT COMMIT OR SHARE OUTSIDE listenome-private/",
            "top_verified_recordings": _sample_recs("rr.status = 'verified'", "rr.qualifying_plays DESC, rr.local_recording_id"),
            "random_verified_long_tail": _sample_recs(
                "rr.status = 'verified' AND rr.qualifying_plays <= 3", "md5(rr.local_recording_id)"
            ),
            "random_probable_canonical": _sample_recs(
                "rr.status = 'probable'", "md5(rr.local_recording_id)"
            ),
            "conflicting_recordings": _sample_recs(
                "rr.status = 'conflicting'", "rr.qualifying_plays DESC, md5(rr.local_recording_id)"
            ),
            "ambiguous_recordings": _sample_recs(
                "rr.status = 'ambiguous'", "rr.qualifying_plays DESC, md5(rr.local_recording_id)"
            ),
            "unresolved_recordings_stratified": _sample_recs(
                "rr.status = 'unresolved'", "md5(rr.local_recording_id)"
            ),
            "non_latin_script_sample": _sample_recs(
                "rr.script_bucket = 'non_latin'", "md5(rr.local_recording_id)"
            ),
            "distinct_version_qualifier_sample": _sample_recs(
                "rr.qualifier_bucket = 'distinct_version_qualifier'", "md5(rr.local_recording_id)"
            ),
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
        "stratified": stratified,
        "match_methods": methods,
        "masked_identifier_benchmark": masked_benchmark,
        "cross_listener_harmonization": cross_listener,
        "duration_enrichment": duration_analysis,
        "missing_album_investigation": missing_album_investigation,
        "enrichment_depth": enrichment_depth,
        "manual_validation_sample_counts": {k: len(v) for k, v in sample.items() if isinstance(v, list)},
        "elapsed_seconds": round(time.monotonic() - t0, 2),
    }
    atomic_write_json(res_p / "evaluation-report.json", report, mode=0o600)
    return report
