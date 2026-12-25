"""Independent metadata enrichment evaluation with conserved denominators, honest concordance metrics,
separated identifier-free vs provider-assisted masked benchmarks, and stratified manual audit sampling.

All stdout and evaluation-report.json outputs are strictly aggregate and anonymized (listeners 1..N).
Private stratified manual validation samples are saved ONLY inside the private resolution directory
with mode 0600.
"""

from __future__ import annotations

import copy
import math
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Sequence

from .duckdb_runtime import DuckDBLimits, open_private_duckdb
from .generations import load_verified_generation
from .history_subset import validate_history_listener_scope
from .normalize import fold_text, strip_benign_remaster_suffix, valid_mbid, version_qualifiers
from .resolve import _load_history_json, resolve_history_in_memory
from .storage import (
    LocalCatalogStore,
    atomic_write_json,
    compute_catalog_fingerprint,
    ensure_not_inside_repo,
    ensure_safe_contained_path,
    ensure_safe_private_output_file,
    validate_disjoint_roots,
)


def _pct(num: int | float, den: int | float) -> float:
    return round(100.0 * num / den, 2) if den else 0.0


def _wilson_ci95(k: int, n: int) -> list[float] | None:
    """Return 95% Wilson score confidence interval [low_pct, high_pct] for k successes in n trials."""
    if n <= 0:
        return None
    z = 1.959963984540054
    p = k / n
    denom = 1.0 + (z * z) / n
    center = (p + (z * z) / (2.0 * n)) / denom
    half = (z * math.sqrt((p * (1.0 - p) + (z * z) / (4.0 * n)) / n)) / denom
    return [round(max(0.0, (center - half) * 100.0), 2), round(min(100.0, (center + half) * 100.0), 2)]


def _freeze_independent_gold_labels(
    history: dict[str, Any],
    con: Any,
    *,
    has_canonical_rec_redir: bool,
    has_artist_alias: bool,
) -> dict[str, Any]:
    """Freeze evaluation labels directly from raw source MusicBrainz IDs verified against `cat.mb_core`,
    strictly INDEPENDENT of production `ev.resolved_*` decisions.
    """
    raw_artists = history.get("artists", [])
    raw_albums = history.get("albums", [])
    raw_recs = history.get("recordings", [])

    # 1. Artists with raw source MBID verified directly against mb_core.artist (+ redirect + name/alias check)
    art_mbids = {
        a["id"]: valid_mbid((a.get("identifiers") or {}).get("musicbrainz"))
        for a in raw_artists
    }
    art_names = {a["id"]: a.get("name") or "" for a in raw_artists}
    unique_art_mbids = sorted({m for m in art_mbids.values() if m})
    mb_art_lookup: dict[str, tuple[int, str, str, str]] = {}
    if unique_art_mbids:
        placeholders = ", ".join(["?"] * len(unique_art_mbids))
        for gid, aid, canon_gid, name, sort_name in con.execute(
            f"""
            SELECT a.gid, a.id, a.gid, a.name, a.sort_name
            FROM mb_core.artist a WHERE a.gid IN ({placeholders})
            UNION ALL
            SELECT r.gid, a.id, a.gid, a.name, a.sort_name
            FROM mb_core.artist_gid_redirect r
            JOIN mb_core.artist a ON a.id = r.new_id
            WHERE r.gid IN ({placeholders})
            """,
            unique_art_mbids + unique_art_mbids,
        ).fetchall():
            mb_art_lookup[gid] = (int(aid), str(canon_gid), str(name or ""), str(sort_name or ""))

    artist_aliases: dict[int, set[str]] = {}
    if has_artist_alias and mb_art_lookup:
        aids = sorted({v[0] for v in mb_art_lookup.values()})
        ph = ", ".join(["?"] * len(aids))
        for aid, aname in con.execute(
            f"SELECT artist, name FROM mb_core.artist_alias WHERE artist IN ({ph})", aids
        ).fetchall():
            artist_aliases.setdefault(int(aid), set()).add(fold_text(aname))

    gold_artists: dict[str, str] = {}
    for aid, src_mbid in art_mbids.items():
        if not src_mbid or src_mbid not in mb_art_lookup:
            continue
        mb_id, canon_gid, mb_name, mb_sort = mb_art_lookup[src_mbid]
        src_f = fold_text(art_names.get(aid, ""))
        if not src_f or src_f in {fold_text(mb_name), fold_text(mb_sort)} or src_f in artist_aliases.get(mb_id, set()):
            gold_artists[aid] = canon_gid

    # 2. Named albums with raw source release MBID verified directly against mb_core.release -> release_group
    alb_mbids = {
        alb["id"]: valid_mbid((alb.get("identifiers") or {}).get("musicbrainz"))
        for alb in raw_albums
    }
    unique_alb_mbids = sorted({m for m in alb_mbids.values() if m})
    mb_alb_lookup: dict[str, tuple[str, str, str, str]] = {}
    if unique_alb_mbids:
        ph = ", ".join(["?"] * len(unique_alb_mbids))
        for src_gid, rel_name, rg_gid, rg_name in con.execute(
            f"""
            SELECT rel.gid, rel.name, rg.gid, rg.name
            FROM mb_core.release rel
            JOIN mb_core.release_group rg ON rg.id = rel.release_group
            WHERE rel.gid IN ({ph})
            UNION ALL
            SELECT rgr.gid, rel.name, rg.gid, rg.name
            FROM mb_core.release_gid_redirect rgr
            JOIN mb_core.release rel ON rel.id = rgr.new_id
            JOIN mb_core.release_group rg ON rg.id = rel.release_group
            WHERE rgr.gid IN ({ph})
            """,
            unique_alb_mbids + unique_alb_mbids,
        ).fetchall():
            mb_alb_lookup[str(src_gid)] = (str(rel_name or ""), str(rg_gid), str(rg_name or ""), str(src_gid))

    gold_albums: dict[str, str] = {}
    for alb in raw_albums:
        name = alb.get("name") or ""
        folded = fold_text(name)
        if not folded or folded == "unknown album":
            continue
        src_mbid = alb_mbids.get(alb["id"])
        if not src_mbid or src_mbid not in mb_alb_lookup:
            continue
        rel_name, rg_gid, rg_name, _ = mb_alb_lookup[src_mbid]
        unrem = strip_benign_remaster_suffix(name)
        if folded in {fold_text(rel_name), fold_text(rg_name)} or (
            unrem and unrem in {fold_text(rel_name), fold_text(rg_name)}
        ):
            gold_albums[alb["id"]] = rg_gid

    # 3. Recordings with raw source recording MBID verified directly against mb_core.recording (+ canonical family)
    rec_mbids = {
        r["id"]: valid_mbid((r.get("identifiers") or {}).get("musicbrainz"))
        for r in raw_recs
    }
    unique_rec_mbids = sorted({m for m in rec_mbids.values() if m})
    mb_rec_lookup: dict[str, tuple[str, str, str | None]] = {}
    if unique_rec_mbids:
        ph = ", ".join(["?"] * len(unique_rec_mbids))
        canon_join = (
            "LEFT JOIN mb_canonical.canonical_recording_redirect crr ON crr.recording_mbid = rec.gid"
            if has_canonical_rec_redir
            else ""
        )
        canon_col = "crr.canonical_recording_mbid" if has_canonical_rec_redir else "CAST(NULL AS VARCHAR)"
        for src_gid, rec_gid, rec_name, canon_gid in con.execute(
            f"""
            SELECT rec.gid, rec.gid, rec.name, {canon_col}
            FROM mb_core.recording rec
            {canon_join}
            WHERE rec.gid IN ({ph})
            UNION ALL
            SELECT rgr.gid, rec.gid, rec.name, {canon_col}
            FROM mb_core.recording_gid_redirect rgr
            JOIN mb_core.recording rec ON rec.id = rgr.new_id
            {canon_join}
            WHERE rgr.gid IN ({ph})
            """,
            unique_rec_mbids + unique_rec_mbids,
        ).fetchall():
            mb_rec_lookup[str(src_gid)] = (
                str(rec_gid),
                str(rec_name or ""),
                str(canon_gid) if canon_gid is not None else None,
            )

    gold_recs: dict[str, tuple[str, str | None]] = {}
    for r in raw_recs:
        src_mbid = rec_mbids.get(r["id"])
        if not src_mbid or src_mbid not in mb_rec_lookup:
            continue
        rec_gid, mb_name, canon_gid = mb_rec_lookup[src_mbid]
        title = r.get("name") or ""
        folded = fold_text(title)
        unrem = strip_benign_remaster_suffix(title)
        if version_qualifiers(title) != version_qualifiers(mb_name):
            continue
        if folded == fold_text(mb_name) or (unrem and unrem == fold_text(mb_name)):
            gold_recs[r["id"]] = (rec_gid, canon_gid)

    return {
        "artists": gold_artists,
        "albums": gold_albums,
        "recordings": gold_recs,
    }


def _score_simple_entity(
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
    ver_attempted = verified_correct + verified_wrong
    return {
        "denominator_gold_count": total,
        "attempted": attempted,
        "correct": correct,
        "wrong": wrong,
        "abstained": abstained,
        "precision_pct": _pct(correct, attempted),
        "precision_ci95_pct": _wilson_ci95(correct, attempted),
        "recovery_pct": _pct(correct, total),
        "wrong_assignment_pct": _pct(wrong, total),
        "abstention_pct": _pct(abstained, total),
        "verified_attempted": ver_attempted,
        "verified_correct": verified_correct,
        "verified_wrong": verified_wrong,
        "verified_precision_pct": _pct(verified_correct, ver_attempted),
        "verified_precision_ci95_pct": _wilson_ci95(verified_correct, ver_attempted),
    }


def _score_recordings_strict(
    gold_recs: dict[str, tuple[str, str | None]],
    targets: set[str],
    preds: list[dict[str, Any]],
) -> dict[str, Any]:
    """Score recording recovery with STRICT separation of exact-identity vs canonical-family accuracy.

    An incorrect `resolved_recording_mbid` is ALWAYS counted as `exact_wrong`, even if its
    `canonical_recording_mbid` happens to match the gold canonical family.
    """
    pmap = {row["local_recording_id"]: row for row in preds}
    total = len(targets)

    # 1. Exact-identity scoring (strictly resolved_recording_mbid == gold_exact)
    ex_correct = ex_wrong = ex_abstained = ex_ver_ok = ex_ver_bad = 0
    # 2. Canonical-family scoring (strictly over gold recordings with a known mb_canonical family)
    can_gold_total = can_correct = can_wrong = can_abstained = can_ver_ok = can_ver_bad = 0

    for lid in sorted(targets):
        gold_exact, gold_canon = gold_recs[lid]
        row = pmap.get(lid)
        is_matched = bool(row and row["status"] in ("verified", "probable"))
        is_verified = bool(row and row["status"] == "verified")
        p_exact = row.get("resolved_recording_mbid") if is_matched else None
        p_canon = row.get("canonical_recording_mbid") if is_matched else None

        # Exact-identity check: ONLY when resolver claims an exact recording MBID
        if not p_exact:
            ex_abstained += 1
        elif p_exact == gold_exact:
            ex_correct += 1
            if is_verified:
                ex_ver_ok += 1
        else:
            # Wrong exact recording is ALWAYS an exact mismatch, regardless of canonical family!
            ex_wrong += 1
            if is_verified:
                ex_ver_bad += 1

        # Canonical-family check: strictly over gold entities with a canonical family in mb_canonical
        if gold_canon is not None:
            can_gold_total += 1
            pred_family = p_canon or p_exact
            if not pred_family:
                can_abstained += 1
            elif pred_family == gold_canon:
                can_correct += 1
                if is_verified:
                    can_ver_ok += 1
            else:
                can_wrong += 1
                if is_verified:
                    can_ver_bad += 1

    ex_attempted = ex_correct + ex_wrong
    ex_ver_attempted = ex_ver_ok + ex_ver_bad
    can_attempted = can_correct + can_wrong
    can_ver_attempted = can_ver_ok + can_ver_bad

    return {
        "exact_identity": {
            "denominator_gold_count": total,
            "attempted": ex_attempted,
            "correct": ex_correct,
            "wrong": ex_wrong,
            "abstained": ex_abstained,
            "precision_pct": _pct(ex_correct, ex_attempted),
            "precision_ci95_pct": _wilson_ci95(ex_correct, ex_attempted),
            "recovery_pct": _pct(ex_correct, total),
            "wrong_assignment_pct": _pct(ex_wrong, total),
            "abstention_pct": _pct(ex_abstained, total),
            "verified_attempted": ex_ver_attempted,
            "verified_correct": ex_ver_ok,
            "verified_wrong": ex_ver_bad,
            "verified_precision_pct": _pct(ex_ver_ok, ex_ver_attempted),
            "verified_precision_ci95_pct": _wilson_ci95(ex_ver_ok, ex_ver_attempted),
        },
        "canonical_family": {
            "denominator_canonical_gold_count": can_gold_total,
            "attempted": can_attempted,
            "correct": can_correct,
            "wrong": can_wrong,
            "abstained": can_abstained,
            "precision_pct": _pct(can_correct, can_attempted),
            "precision_ci95_pct": _wilson_ci95(can_correct, can_attempted),
            "recovery_pct": _pct(can_correct, can_gold_total),
            "wrong_assignment_pct": _pct(can_wrong, can_gold_total),
            "abstention_pct": _pct(can_abstained, can_gold_total),
            "verified_attempted": can_ver_attempted,
            "verified_correct": can_ver_ok,
            "verified_wrong": can_ver_bad,
            "verified_precision_pct": _pct(can_ver_ok, can_ver_attempted),
            "verified_precision_ci95_pct": _wilson_ci95(can_ver_ok, can_ver_attempted),
        },
    }


def run_masked_identifier_benchmark(
    store: LocalCatalogStore,
    snapshot_id: str,
    history_path: Path,
    con: Any,
    *,
    private_root: Path,
    limits: DuckDBLimits | None = None,
    max_entities: int = 2000,
    has_canonical_rec_redir: bool = True,
    has_artist_alias: bool = True,
) -> dict[str, Any]:
    """Run separated identifier-free and provider-assisted masked-ID concordance benchmarks.

    Guarantees:
    - Gold labels are frozen directly from raw source MusicBrainz IDs against `mb_core`,
      independently of production resolution decisions.
    - `identifier_free_recovery` masks ALL provider identifiers (`musicbrainz`, `spotify`, `isrc`)
      consistently across ALL artists, albums, and recordings to prevent cross-entity ID leakage.
    - `provider_assisted_recovery` masks `musicbrainz` across all entities while retaining
      non-MB provider IDs (`spotify`, `isrc`) for entities carrying them.
    - Reports exact-identity and canonical-family metrics strictly separately, with Wilson 95% CIs.
    """
    history = _load_history_json(history_path)
    gold = _freeze_independent_gold_labels(
        history,
        con,
        has_canonical_rec_redir=has_canonical_rec_redir,
        has_artist_alias=has_artist_alias,
    )
    gold_artists: dict[str, str] = gold["artists"]
    gold_albums: dict[str, str] = gold["albums"]
    gold_recs: dict[str, tuple[str, str | None]] = gold["recordings"]

    if not (gold_artists or gold_albums or gold_recs):
        return {
            "executed": False,
            "reason": "no_verified_direct_mbid_entities_available",
            "metric_interpretation": (
                "Concordance against frozen verified MusicBrainz source identifiers "
                "(self-held-out concordance, not independent external ground truth)."
            ),
            "identifier_free_recovery": None,
            "provider_assisted_recovery": None,
        }

    target_artists = set(sorted(gold_artists)[:max_entities])
    target_albums = set(sorted(gold_albums)[:max_entities])
    target_recs = set(sorted(gold_recs)[:max_entities])

    # 1. IDENTIFIER-FREE BENCHMARK: strip ALL provider IDs across ALL entities so zero
    #    propagated IDs (e.g. recording Spotify URI -> artist crosswalk) can leak!
    masked_id_free = copy.deepcopy(history)
    for section in ("artists", "albums", "recordings"):
        for item in masked_id_free.get(section, []):
            if item.get("identifiers"):
                item["identifiers"] = {
                    k: v for k, v in item["identifiers"].items() if k not in ("musicbrainz", "spotify", "isrc")
                }

    pred_free = resolve_history_in_memory(
        store, snapshot_id, masked_id_free, private_root=private_root, limits=limits
    )
    id_free_result = {
        "masking_policy": "all_provider_ids_stripped_across_all_entities",
        "artists": _score_simple_entity(
            gold_artists, target_artists, pred_free["artists"], "local_artist_id", "resolved_artist_mbid"
        ),
        "albums_release_group": _score_simple_entity(
            gold_albums, target_albums, pred_free["albums"], "local_album_id", "resolved_release_group_mbid"
        ),
        "recordings": _score_recordings_strict(gold_recs, target_recs, pred_free["recordings"]),
    }

    # 2. PROVIDER-ASSISTED BENCHMARK: strip `musicbrainz` across all entities, keep `spotify`/`isrc`,
    #    and score strictly on targets that actually carry non-MB provider identifiers!
    artists_with_non_mb: set[str] = set()
    for a in history.get("artists", []):
        ids = a.get("identifiers") or {}
        if a["id"] in target_artists and ids.get("spotify"):
            artists_with_non_mb.add(a["id"])
    recs_with_non_mb: set[str] = set()
    for r in history.get("recordings", []):
        ids = r.get("identifiers") or {}
        if ids.get("spotify") or ids.get("isrc"):
            if r["id"] in target_recs:
                recs_with_non_mb.add(r["id"])
            if r.get("artistId") in target_artists and ids.get("spotify"):
                artists_with_non_mb.add(r["artistId"])

    if artists_with_non_mb or recs_with_non_mb:
        masked_provider = copy.deepcopy(history)
        for section in ("artists", "albums", "recordings"):
            for item in masked_provider.get(section, []):
                if item.get("identifiers"):
                    item["identifiers"] = {
                        k: v for k, v in item["identifiers"].items() if k != "musicbrainz"
                    }
        pred_prov = resolve_history_in_memory(
            store, snapshot_id, masked_provider, private_root=private_root, limits=limits
        )
        provider_assisted_result: dict[str, Any] = {
            "executed": True,
            "masking_policy": "musicbrainz_stripped_non_mb_provider_ids_retained",
            "artists": _score_simple_entity(
                gold_artists, artists_with_non_mb, pred_prov["artists"], "local_artist_id", "resolved_artist_mbid"
            ),
            "recordings": _score_recordings_strict(gold_recs, recs_with_non_mb, pred_prov["recordings"]),
        }
    else:
        provider_assisted_result = {
            "executed": False,
            "reason": "no_gold_entities_with_non_mb_provider_ids",
            "artists": None,
            "recordings": None,
        }

    return {
        "executed": True,
        "metric_interpretation": (
            "Concordance against frozen verified MusicBrainz source identifiers "
            "(self-held-out masked-ID concordance, not independent external ground truth). "
            "Exact-identity accuracy and canonical-family accuracy are reported strictly separately."
        ),
        "identifier_free_recovery": id_free_result,
        "provider_assisted_recovery": provider_assisted_result,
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
    expected_listener_ids: Sequence[str] | None = None,
    allow_multiple_listeners: bool = True,
) -> dict[str, Any]:
    """Produce an auditable aggregate evaluation report across the scoped listening history."""
    t0 = time.monotonic()
    hist_raw = Path(history_path).expanduser()
    if hist_raw.is_symlink() or hist_raw.parent.is_symlink() or not hist_raw.is_file():
        raise FileNotFoundError(f"Source history file missing or unsafe: {hist_raw}")
    hist_p = hist_raw.resolve()

    if expected_listener_ids is not None or not allow_multiple_listeners:
        validate_history_listener_scope(
            _load_history_json(hist_p),
            expected_listener_ids=expected_listener_ids,
            allow_multiple_listeners=allow_multiple_listeners,
        )

    res_raw = Path(resolution_dir).expanduser()
    if res_raw.is_symlink():
        raise ValueError(f"Resolution directory must not be a symlink: {res_raw}")

    priv_raw = Path(private_root).expanduser() if private_root is not None else res_raw.parent
    if priv_raw.is_symlink():
        raise ValueError(f"Private root must not be a symlink: {priv_raw}")
    priv_root = priv_raw.resolve()

    validate_disjoint_roots(store.root, priv_root)
    res_p = ensure_safe_contained_path(priv_root, res_raw, label="resolution directory", allow_root=True)
    validate_disjoint_roots(store.root, res_p)
    ensure_not_inside_repo(priv_root)

    db_path = store.root / "duckdb" / snapshot_id / "catalog.duckdb"
    if not db_path.is_file() or db_path.is_symlink():
        raise FileNotFoundError(f"Catalog DuckDB not found at {db_path}")

    # Verify catalog fingerprint BEFORE trusting any derived resolution generation!
    catalog_fingerprint = compute_catalog_fingerprint(store, snapshot_id, verify_parquet_digests=True)
    gen_dir, gen_manifest = load_verified_generation(
        res_p,
        expected_snapshot_id=snapshot_id,
        expected_catalog_fingerprint=catalog_fingerprint,
        expected_history_path=hist_p,
        private_root=priv_root,
        require_history_match=True,
        verify_output_digests=True,
    )

    sample_out_path = ensure_safe_private_output_file(
        priv_root, res_p / "manual-validation-sample.json", label="manual validation sample", forbidden_paths=[hist_p]
    )
    report_out_path = ensure_safe_private_output_file(
        priv_root, res_p / "evaluation-report.json", label="evaluation report", forbidden_paths=[hist_p]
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
        has_canon_rec_redir = ("mb_canonical", "canonical_recording_redirect") in existing
        has_artist_alias = ("mb_core", "artist_alias") in existing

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
                    SUM(CASE WHEN rr.status = 'probable' THEN ar.obs_ms ELSE 0 END) AS probable_obs_ms,
                    SUM(CASE WHEN rr.match_scope = 'exact_recording' AND rr.status = 'verified' THEN 1 ELSE 0 END) AS exact_verified_recs,
                    SUM(CASE WHEN rr.match_scope = 'exact_recording' AND rr.status = 'probable' THEN 1 ELSE 0 END) AS exact_probable_recs,
                    SUM(CASE WHEN rr.match_scope = 'canonical_recording' AND rr.status = 'verified' THEN 1 ELSE 0 END) AS canonical_verified_recs,
                    SUM(CASE WHEN rr.match_scope = 'canonical_recording' AND rr.status = 'probable' THEN 1 ELSE 0 END) AS canonical_probable_recs,
                    SUM(CASE WHEN rr.match_scope = 'exact_recording' AND rr.status = 'verified' THEN ar.plays ELSE 0 END) AS exact_verified_plays,
                    SUM(CASE WHEN rr.match_scope = 'exact_recording' AND rr.status = 'probable' THEN ar.plays ELSE 0 END) AS exact_probable_plays,
                    SUM(CASE WHEN rr.match_scope = 'canonical_recording' AND rr.status = 'verified' THEN ar.plays ELSE 0 END) AS canonical_verified_plays,
                    SUM(CASE WHEN rr.match_scope = 'canonical_recording' AND rr.status = 'probable' THEN ar.plays ELSE 0 END) AS canonical_probable_plays
                FROM active_recs ar
                JOIN ev.resolved_recordings rr ON rr.local_recording_id = ar.local_recording_id;
                """
            ).fetchone()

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
                    "exact_recording_verified": int(rec_rows[18] or 0),
                    "exact_recording_probable": int(rec_rows[19] or 0),
                    "canonical_recording_matches": int(rec_rows[5] or 0),
                    "canonical_recording_verified": int(rec_rows[20] or 0),
                    "canonical_recording_probable": int(rec_rows[21] or 0),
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
                    "play_weighted_exact_verified": int(rec_rows[22] or 0),
                    "play_weighted_exact_probable": int(rec_rows[23] or 0),
                    "play_weighted_canonical": int(rec_rows[14] or 0),
                    "play_weighted_canonical_verified": int(rec_rows[24] or 0),
                    "play_weighted_canonical_probable": int(rec_rows[25] or 0),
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
        # 2. Stratified Breakdowns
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

        imported_mbid_namespaces = [
            {
                "namespace": r[0] or "none",
                "status": r[1],
                "match_scope": r[2],
                "unique_recordings": int(r[3]),
                "plays": int(r[4] or 0),
            }
            for r in con.execute(
                """
                SELECT
                    source_recording_mbid_namespace,
                    status,
                    match_scope,
                    COUNT(*) AS unique_recs,
                    SUM(qualifying_plays) AS plays
                FROM ev.resolved_recordings
                WHERE qualifying_plays > 0
                GROUP BY 1, 2, 3
                ORDER BY 5 DESC, 4 DESC;
                """
            ).fetchall()
        ]

        stratified = {
            "recordings_by_provider": _stratify_recordings("provider_scope"),
            "recordings_by_script": _stratify_recordings("script_bucket"),
            "recordings_by_version_qualifier": _stratify_recordings("qualifier_bucket"),
            "recordings_by_imported_mbid_namespace": imported_mbid_namespaces,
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
        # 3. Cross-Listener Harmonization with Independent Per-Namespace Raw Baselines
        # ------------------------------------------------------------------
        def _count_shared_raw(sql_select: str) -> int:
            return int(
                con.execute(
                    f"""
                    WITH active AS ({sql_select})
                    SELECT COUNT(*) FROM (
                        SELECT raw_id FROM active GROUP BY 1 HAVING COUNT(DISTINCT listener_index) >= 2
                    );
                    """
                ).fetchone()[0]
                or 0
            )

        raw_art_mbid = _count_shared_raw(
            """
            SELECT DISTINCT rt.listener_index, ra.source_artist_mbid AS raw_id
            FROM ev.resolved_tracks rt
            JOIN ev.resolved_artists ra ON ra.local_artist_id = rt.local_artist_id
            WHERE rt.qualifying_plays > 0 AND ra.source_artist_mbid IS NOT NULL
            """
        )
        raw_art_spotify = _count_shared_raw(
            """
            SELECT DISTINCT rt.listener_index, ra.source_artist_spotify_id AS raw_id
            FROM ev.resolved_tracks rt
            JOIN ev.resolved_artists ra ON ra.local_artist_id = rt.local_artist_id
            WHERE rt.qualifying_plays > 0 AND ra.source_artist_spotify_id IS NOT NULL
            """
        )
        raw_rec_mbid = _count_shared_raw(
            """
            SELECT DISTINCT rt.listener_index, rr.source_recording_mbid AS raw_id
            FROM ev.resolved_tracks rt
            JOIN ev.resolved_recordings rr ON rr.local_recording_id = rt.local_recording_id
            WHERE rt.qualifying_plays > 0 AND rr.source_recording_mbid IS NOT NULL
            """
        )
        raw_rec_spotify = _count_shared_raw(
            """
            SELECT DISTINCT rt.listener_index, rr.source_spotify_uri AS raw_id
            FROM ev.resolved_tracks rt
            JOIN ev.resolved_recordings rr ON rr.local_recording_id = rt.local_recording_id
            WHERE rt.qualifying_plays > 0 AND rr.source_spotify_uri IS NOT NULL
            """
        )
        raw_rec_isrc = _count_shared_raw(
            """
            SELECT DISTINCT rt.listener_index, upper(trim(rr.source_isrc)) AS raw_id
            FROM ev.resolved_tracks rt
            JOIN ev.resolved_recordings rr ON rr.local_recording_id = rt.local_recording_id
            WHERE rt.qualifying_plays > 0 AND rr.source_isrc IS NOT NULL AND trim(rr.source_isrc) <> ''
            """
        )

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
            "baseline_raw_source_identifiers_by_namespace": {
                "artists_musicbrainz_mbid_shared_2plus": raw_art_mbid,
                "artists_spotify_id_shared_2plus": raw_art_spotify,
                "recordings_musicbrainz_mbid_shared_2plus": raw_rec_mbid,
                "recordings_spotify_uri_shared_2plus": raw_rec_spotify,
                "recordings_isrc_shared_2plus": raw_rec_isrc,
            },
            "harmonized_artists_verified_only": _xlistener_artists("'verified'"),
            "harmonized_artists_verified_or_probable": _xlistener_artists("'verified', 'probable'"),
            "harmonized_recordings_verified_only": _xlistener_recs("'verified'"),
            "harmonized_recordings_verified_or_probable": _xlistener_recs("'verified', 'probable'"),
        }

        # ------------------------------------------------------------------
        # 4. Non-Circular Duration Concordance Analysis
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

        def _dur_concordance(where_clause: str) -> dict[str, Any]:
            row = con.execute(
                f"""
                WITH pairs AS (
                    SELECT ABS(supported_observed_length_ms - catalog_duration_ms) AS abs_err_ms
                    FROM ev.resolved_recordings
                    WHERE status IN ('verified', 'probable')
                      AND supported_observed_length_ms IS NOT NULL
                      AND catalog_duration_ms IS NOT NULL
                      AND catalog_duration_ms > 0
                      AND ({where_clause})
                )
                SELECT
                    COUNT(*) AS n,
                    MEDIAN(abs_err_ms) AS med,
                    QUANTILE_CONT(abs_err_ms, 0.90) AS p90,
                    SUM(CASE WHEN abs_err_ms <= 2000 THEN 1 ELSE 0 END) AS w2,
                    SUM(CASE WHEN abs_err_ms <= 5000 THEN 1 ELSE 0 END) AS w5,
                    SUM(CASE WHEN abs_err_ms <= 10000 THEN 1 ELSE 0 END) AS w10
                FROM pairs;
                """
            ).fetchone()
            n = int(row[0] or 0)
            return {
                "sample_recordings": n,
                "median_abs_diff_ms": round(float(row[1]), 1) if row[1] is not None else None,
                "p90_abs_diff_ms": round(float(row[2]), 1) if row[2] is not None else None,
                "within_2s_pct": _pct(row[3] or 0, n),
                "within_2s_ci95_pct": _wilson_ci95(int(row[3] or 0), n),
                "within_5s_pct": _pct(row[4] or 0, n),
                "within_10s_pct": _pct(row[5] or 0, n),
            }

        all_unk_plays = overall["denominators"]["all_unknown_duration_plays"]
        duration_analysis = {
            "semantics_note": (
                "Observed durations, M2 scrobble heuristics, and MusicBrainz catalog length estimates "
                "are strictly separated. Agreement between supported playback modes and catalog lengths "
                "is reported honestly as concordance / conditional agreement (not independent ground truth). "
                "`ungated_concordance` strictly excludes EVERY recording where duration was inspected as a "
                "conflict gate OR disambiguation tie-breaker."
            ),
            "all_unknown_duration_plays": all_unk_plays,
            "identifiable_unknown_duration_plays": int(dur_row[0] or 0),
            "catalog_estimable_verified_only_plays": int(dur_row[1] or 0),
            "catalog_estimable_verified_or_probable_plays": int(dur_row[2] or 0),
            "unknown_duration_recovery_of_all_pct": _pct(dur_row[2] or 0, all_unk_plays),
            "catalog_estimated_hours_recoverable": round((dur_row[3] or 0) / 3_600_000.0, 2),
            "baseline_observed_hours": round(overall["denominators"]["all_observed_ms"] / 3_600_000.0, 2),
            "baseline_m2_estimated_hours": round(overall["denominators"]["all_estimated_ms"] / 3_600_000.0, 2),
            "ungated_concordance_against_supported_observed_lengths": _dur_concordance(
                "NOT used_duration_for_matching AND NOT duration_gated_matching"
            ),
            "duration_gated_conditional_concordance": _dur_concordance(
                "used_duration_for_matching OR duration_gated_matching"
            ),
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
        # 6. Catalog Enrichment Depth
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
        # 7. Separated Identifier-Free & Provider-Assisted Masked Benchmarks
        # ------------------------------------------------------------------
        masked_benchmark = (
            run_masked_identifier_benchmark(
                store,
                snapshot_id,
                hist_p,
                con,
                private_root=priv_root,
                limits=limits,
                has_canonical_rec_redir=has_canon_rec_redir,
                has_artist_alias=has_artist_alias,
            )
            if run_masked_benchmark
            else {"executed": False, "reason": "skipped_by_caller"}
        )

        # ------------------------------------------------------------------
        # 8. Stratified Manual Audit Protocol (Artists + Albums + Recordings, PRIVATE ONLY 0600)
        # ------------------------------------------------------------------
        def _sample_artists(where_sql: str, order_sql: str, limit: int = 12) -> list[dict[str, Any]]:
            cols = [
                "listener_index", "provider_scope", "script_bucket", "source_artist",
                "resolved_artist", "resolved_artist_mbid", "status", "match_method",
                "confidence", "match_scope", "conflict_candidate", "evidence_note", "plays",
            ]
            rows_q = con.execute(
                f"""
                WITH ap AS (
                    SELECT local_artist_id, SUM(qualifying_plays) AS plays
                    FROM ev.resolved_tracks GROUP BY 1 HAVING SUM(qualifying_plays) > 0
                )
                SELECT ra.listener_index, ra.provider_scope, ra.script_bucket, ra.source_artist_name,
                       ra.resolved_artist_name, ra.resolved_artist_mbid, ra.status, ra.match_method,
                       ra.confidence, ra.match_scope, ra.conflict_candidate_name, ra.evidence_note, ap.plays
                FROM ev.resolved_artists ra
                JOIN ap ON ap.local_artist_id = ra.local_artist_id
                WHERE ({where_sql})
                ORDER BY {order_sql}
                LIMIT {limit};
                """
            ).fetchall()
            return [dict(zip(cols, r)) for r in rows_q]

        def _sample_albums(where_sql: str, order_sql: str, limit: int = 12) -> list[dict[str, Any]]:
            cols = [
                "listener_index", "provider_scope", "script_bucket", "qualifier_bucket",
                "source_artist", "source_album", "resolved_release_group", "resolved_release_group_mbid",
                "resolved_release_mbid", "status", "match_method", "confidence", "match_scope",
                "conflict_candidate", "evidence_note", "plays",
            ]
            rows_q = con.execute(
                f"""
                WITH ap AS (
                    SELECT local_album_id, SUM(qualifying_plays) AS plays
                    FROM ev.resolved_tracks GROUP BY 1 HAVING SUM(qualifying_plays) > 0
                )
                SELECT ralb.listener_index, ralb.provider_scope, ralb.script_bucket, ralb.qualifier_bucket,
                       ra.source_artist_name, ralb.source_album_name, ralb.resolved_release_group_name,
                       ralb.resolved_release_group_mbid, ralb.resolved_release_mbid, ralb.status,
                       ralb.match_method, ralb.confidence, ralb.match_scope, ralb.conflict_candidate_name,
                       ralb.evidence_note, ap.plays
                FROM ev.resolved_albums ralb
                JOIN ev.resolved_artists ra ON ra.local_artist_id = ralb.local_artist_id
                JOIN ap ON ap.local_album_id = ralb.local_album_id
                WHERE NOT ralb.is_placeholder AND ({where_sql})
                ORDER BY {order_sql}
                LIMIT {limit};
                """
            ).fetchall()
            return [dict(zip(cols, r)) for r in rows_q]

        def _sample_recs(where_sql: str, order_sql: str, limit: int = 15) -> list[dict[str, Any]]:
            cols = [
                "listener_index", "provider_scope", "script_bucket", "qualifier_bucket",
                "source_artist", "source_recording", "resolved_recording", "resolved_recording_mbid",
                "canonical_recording_mbid", "status", "match_method", "confidence", "match_scope",
                "supported_obs_ms", "catalog_ms", "conflict_candidate", "evidence_note", "plays",
            ]
            rows_q = con.execute(
                f"""
                SELECT rr.listener_index, rr.provider_scope, rr.script_bucket, rr.qualifier_bucket,
                       ra.source_artist_name, rr.source_recording_name, rr.resolved_recording_name,
                       rr.resolved_recording_mbid, rr.canonical_recording_mbid, rr.status,
                       rr.match_method, rr.confidence, rr.match_scope,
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
            "snapshot_id": snapshot_id,
            "catalog_fingerprint": catalog_fingerprint,
            "privacy_warning": "PRIVATE LOCAL STRATIFIED AUDIT SAMPLE — DO NOT COMMIT OR SHARE OUTSIDE listenome-private/",
            "audit_protocol": {
                "labels": [
                    "exact_correct",
                    "canonical_family_correct_only",
                    "wrong_assignment",
                    "appropriately_abstained_ambiguous_or_conflicting",
                    "missed_resolvable_entity",
                    "genuinely_absent_from_musicbrainz",
                ],
                "instructions": (
                    "Review sampled artists, named albums, and recordings across confidence categories "
                    "and difficult strata (homonyms, collaborations, non-Latin scripts, version qualifiers, "
                    "and single-play long tail) using local MusicBrainz catalog evidence only (no external "
                    "transmission of private listening metadata) without circularly relying on pipeline "
                    "assignment labels. Record aggregate error rates and Wilson 95% CIs per stratum."
                ),
            },
            "artists": {
                "verified_top": _sample_artists("ra.status = 'verified'", "ap.plays DESC, ra.local_artist_id"),
                "verified_long_tail": _sample_artists("ra.status = 'verified' AND ap.plays <= 3", "md5(ra.local_artist_id)"),
                "probable_alias_or_credit": _sample_artists("ra.status = 'probable'", "md5(ra.local_artist_id)"),
                "ambiguous_homonyms": _sample_artists("ra.status = 'ambiguous'", "ap.plays DESC, md5(ra.local_artist_id)"),
                "conflicting": _sample_artists("ra.status = 'conflicting'", "ap.plays DESC, md5(ra.local_artist_id)"),
                "unresolved": _sample_artists("ra.status = 'unresolved'", "md5(ra.local_artist_id)"),
                "non_latin_script": _sample_artists("ra.script_bucket = 'non_latin'", "md5(ra.local_artist_id)"),
            },
            "albums": {
                "verified_exact_release": _sample_albums("ralb.status = 'verified' AND ralb.match_scope = 'exact_release'", "ap.plays DESC, md5(ralb.local_album_id)"),
                "verified_release_group": _sample_albums("ralb.status = 'verified' AND ralb.match_scope = 'release_group'", "ap.plays DESC, md5(ralb.local_album_id)"),
                "probable": _sample_albums("ralb.status = 'probable'", "md5(ralb.local_album_id)"),
                "ambiguous": _sample_albums("ralb.status = 'ambiguous'", "ap.plays DESC, md5(ralb.local_album_id)"),
                "conflicting": _sample_albums("ralb.status = 'conflicting'", "ap.plays DESC, md5(ralb.local_album_id)"),
                "unresolved": _sample_albums("ralb.status = 'unresolved'", "md5(ralb.local_album_id)"),
            },
            "recordings": {
                "top_verified": _sample_recs("rr.status = 'verified'", "rr.qualifying_plays DESC, rr.local_recording_id"),
                "random_verified_long_tail": _sample_recs("rr.status = 'verified' AND rr.qualifying_plays <= 3", "md5(rr.local_recording_id)"),
                "random_probable_canonical": _sample_recs("rr.status = 'probable'", "md5(rr.local_recording_id)"),
                "conflicting": _sample_recs("rr.status = 'conflicting'", "rr.qualifying_plays DESC, md5(rr.local_recording_id)"),
                "ambiguous": _sample_recs("rr.status = 'ambiguous'", "rr.qualifying_plays DESC, md5(rr.local_recording_id)"),
                "unresolved_stratified": _sample_recs("rr.status = 'unresolved'", "md5(rr.local_recording_id)"),
                "non_latin_script": _sample_recs("rr.script_bucket = 'non_latin'", "md5(rr.local_recording_id)"),
                "distinct_version_qualifier": _sample_recs("rr.qualifier_bucket = 'distinct_version_qualifier'", "md5(rr.local_recording_id)"),
            },
        }
        atomic_write_json(sample_out_path, sample, mode=0o600)

    sample_counts = {
        section: {k: len(v) for k, v in items.items()}
        for section, items in (
            ("artists", sample["artists"]),
            ("albums", sample["albums"]),
            ("recordings", sample["recordings"]),
        )
    }

    report = {
        "snapshot_id": snapshot_id,
        "catalog_fingerprint": catalog_fingerprint,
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
        "manual_validation_sample_counts": sample_counts,
        "elapsed_seconds": round(time.monotonic() - t0, 2),
    }
    atomic_write_json(report_out_path, report, mode=0o600)
    return report
