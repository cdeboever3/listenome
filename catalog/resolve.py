"""Local, provider-independent entity resolution against the MusicBrainz reference catalog.

Conservative, explainable matching across Spotify, Last.fm, and future listening providers.
Preserves all original source identifiers and metadata alongside resolved reference identities.
Distinguishes exact release/recording matches from broader canonical associations.
Never silently merges distinct recordings/artists/releases or modifies listening event totals.
"""

from __future__ import annotations

import gzip
import json
import os
import resource
import time
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import duckdb
import pyarrow as pa

from . import RESOLUTION_SCHEMA_VERSION
from .duckdb_runtime import DuckDBLimits, open_private_duckdb
from .generations import abort_staging_generation, begin_staging_generation, finalize_generation
from .normalize import (
    combined_canonical_lookup,
    extract_spotify_track_id,
    fold_text,
    strip_benign_remaster_suffix,
    valid_mbid,
    version_qualifiers,
)
from .storage import LocalCatalogStore, ensure_not_inside_repo, sha256_file, validate_disjoint_roots


def _load_history_json(history_path: Path) -> dict[str, Any]:
    if str(history_path).endswith(".gz"):
        with gzip.open(history_path, "rt", encoding="utf-8") as fh:
            return json.load(fh)
    return json.loads(history_path.read_text(encoding="utf-8"))


def _extract_source_tables(history: dict[str, Any]) -> tuple[dict[str, pa.Table], dict[str, Any]]:
    """Convert Listenome snapshot JSON into normalized Arrow tables plus conserved source totals."""
    listeners = history["listeners"]
    listener_idx_map = {l["id"]: idx + 1 for idx, l in enumerate(listeners)}
    accounts = {a["id"]: a for a in history["accounts"]}
    imports = history["imports"]
    imp_to_listener = [accounts[imp["accountId"]]["listenerId"] for imp in imports]
    imp_to_provider = [accounts[imp["accountId"]].get("provider", "unknown") for imp in imports]

    artists_raw = history["artists"]
    albums_raw = history["albums"]
    recordings_raw = history["recordings"]
    tracks_raw = history["tracks"]
    rows = history.get("rows", [])

    # Aggregate event counts and durations (conserving BOTH identified and unidentified rows!)
    track_plays: Counter[str] = Counter()
    track_obs_ms_total: Counter[str] = Counter()
    track_est_ms_total: Counter[str] = Counter()
    track_unk_dur_plays: Counter[str] = Counter()
    rec_obs_durations: dict[str, list[int]] = defaultdict(list)
    artist_owner_fallback: dict[str, str] = {}

    per_listener_totals: dict[int, dict[str, int]] = {
        idx + 1: {
            "total_events": 0,
            "qualifying_plays": 0,
            "identified_qualifying_plays": 0,
            "unidentified_qualifying_plays": 0,
            "observed_ms_total": 0,
            "identified_observed_ms_total": 0,
            "unidentified_observed_ms_total": 0,
            "estimated_ms_total": 0,
            "identified_estimated_ms_total": 0,
            "unidentified_estimated_ms_total": 0,
            "unknown_duration_plays": 0,
            "identified_unknown_duration_plays": 0,
            "unidentified_unknown_duration_plays": 0,
        }
        for idx in range(len(listeners))
    }
    track_providers: dict[str, set[str]] = defaultdict(set)

    for row in rows:
        # [atMs, trackIdx, ms, method, qualifies, completion, refs, evidence, alternateTrackIds]
        _at_ms, tidx, ms, method, qualifies, _comp, refs, _ev, *_rest = row
        imp_idx = int(refs[0].split(":", 1)[0]) if refs else 0
        lid = imp_to_listener[imp_idx] if imp_to_listener else ""
        li = listener_idx_map.get(lid, 0)
        lt = per_listener_totals.setdefault(
            li,
            {
                "total_events": 0,
                "qualifying_plays": 0,
                "identified_qualifying_plays": 0,
                "unidentified_qualifying_plays": 0,
                "observed_ms_total": 0,
                "identified_observed_ms_total": 0,
                "unidentified_observed_ms_total": 0,
                "estimated_ms_total": 0,
                "identified_estimated_ms_total": 0,
                "unidentified_estimated_ms_total": 0,
                "unknown_duration_plays": 0,
                "identified_unknown_duration_plays": 0,
                "unidentified_unknown_duration_plays": 0,
            },
        )
        lt["total_events"] += 1
        if not qualifies:
            continue
        lt["qualifying_plays"] += 1
        is_identified = tidx != -1
        if is_identified:
            lt["identified_qualifying_plays"] += 1
        else:
            lt["unidentified_qualifying_plays"] += 1

        if ms is None:
            lt["unknown_duration_plays"] += 1
            if is_identified:
                lt["identified_unknown_duration_plays"] += 1
            else:
                lt["unidentified_unknown_duration_plays"] += 1
        elif method:
            ms_int = int(ms)
            lt["estimated_ms_total"] += ms_int
            if is_identified:
                lt["identified_estimated_ms_total"] += ms_int
            else:
                lt["unidentified_estimated_ms_total"] += ms_int
        else:
            ms_int = int(ms)
            lt["observed_ms_total"] += ms_int
            if is_identified:
                lt["identified_observed_ms_total"] += ms_int
            else:
                lt["unidentified_observed_ms_total"] += ms_int

        if not is_identified:
            continue

        t = tracks_raw[tidx]
        tid = t["id"]
        aid = t["artistId"]
        rid = t["recordingId"]
        if aid not in artist_owner_fallback and lid:
            artist_owner_fallback[aid] = lid
        for ref in refs or ():
            r_imp = int(ref.split(":", 1)[0])
            if 0 <= r_imp < len(imp_to_provider):
                track_providers[tid].add(imp_to_provider[r_imp])
        track_plays[tid] += 1
        if ms is None:
            track_unk_dur_plays[tid] += 1
        elif method:
            track_est_ms_total[tid] += int(ms)
        else:
            ms_int = int(ms)
            track_obs_ms_total[tid] += ms_int
            if ms_int >= 30_000:
                rec_obs_durations[rid].append(ms_int)

    # Summarize observed duration per recording (mode if supported, plus p90/max)
    rec_dur_summary: dict[str, tuple[int, int | None, int | None]] = {}
    for rid, durs in rec_obs_durations.items():
        durs.sort()
        n = len(durs)
        p90 = durs[int(0.9 * (n - 1))]
        # Exact ms mode (or 1-second bucket mode) if >= 2 occurrences
        counts = Counter(durs)
        top_ms, top_cnt = counts.most_common(1)[0]
        mode_ms = top_ms if top_cnt >= 2 else p90
        rec_dur_summary[rid] = (n, mode_ms, durs[-1])

    # Build artists table
    artist_rows = []
    artist_map: dict[str, dict[str, Any]] = {}
    for a in artists_raw:
        ids = a.get("identifiers") or {}
        lid = a.get("ownerId") or artist_owner_fallback.get(a["id"]) or ""
        rec = {
            "local_artist_id": a["id"],
            "listener_id": lid,
            "listener_index": listener_idx_map.get(lid, 0),
            "artist_name": a["name"],
            "artist_folded": fold_text(a["name"]),
            "source_artist_mbid": valid_mbid(ids.get("musicbrainz")),
            "source_artist_spotify_id": ids.get("spotify"),
        }
        artist_rows.append(rec)
        artist_map[a["id"]] = rec

    # Build albums table
    album_rows = []
    album_map: dict[str, dict[str, Any]] = {}
    for alb in albums_raw:
        ids = alb.get("identifiers") or {}
        a_info = artist_map.get(alb["artistId"], {})
        name = alb.get("name") or ""
        folded = fold_text(name)
        is_placeholder = (not folded) or (folded == "unknown album")
        rec = {
            "local_album_id": alb["id"],
            "local_artist_id": alb["artistId"],
            "listener_id": a_info.get("listener_id", ""),
            "listener_index": a_info.get("listener_index", 0),
            "album_name": name,
            "album_folded": folded,
            "album_unremastered_folded": strip_benign_remaster_suffix(name),
            "album_version_qualifiers": "|".join(sorted(version_qualifiers(name))),
            "is_placeholder": is_placeholder,
            "source_album_mbid": valid_mbid(ids.get("musicbrainz")),
            "source_album_spotify_id": ids.get("spotify"),
        }
        album_rows.append(rec)
        album_map[alb["id"]] = rec

    # Build recordings table (enriched with linked track/album context and observed duration)
    rec_to_albums: dict[str, list[str]] = defaultdict(list)
    rec_plays: Counter[str] = Counter()
    for t in tracks_raw:
        rec_to_albums[t["recordingId"]].append(t["albumId"])
        rec_plays[t["recordingId"]] += track_plays[t["id"]]

    recording_rows = []
    for r in recordings_raw:
        ids = r.get("identifiers") or {}
        a_info = artist_map.get(r["artistId"], {})
        title = r.get("name") or ""
        folded = fold_text(title)
        unrem = strip_benign_remaster_suffix(title)
        a_name = a_info.get("artist_name", "")
        n_obs, mode_ms, max_ms = rec_dur_summary.get(r["id"], (0, None, None))
        # Pick primary non-placeholder album if recording has a unique named album in this listener
        linked_albums = rec_to_albums.get(r["id"], [])
        named_albums = [aid for aid in linked_albums if not album_map.get(aid, {}).get("is_placeholder", True)]
        primary_album_id = named_albums[0] if len(set(named_albums)) == 1 else (
            linked_albums[0] if len(set(linked_albums)) == 1 else None
        )
        recording_rows.append(
            {
                "local_recording_id": r["id"],
                "local_artist_id": r["artistId"],
                "primary_local_album_id": primary_album_id,
                "listener_id": a_info.get("listener_id", ""),
                "listener_index": a_info.get("listener_index", 0),
                "recording_name": title,
                "recording_folded": folded,
                "recording_unremastered_folded": unrem,
                "version_qualifiers": "|".join(sorted(version_qualifiers(title))),
                "combined_lookup": combined_canonical_lookup(a_name, title),
                "combined_lookup_unremastered": combined_canonical_lookup(a_name, unrem) if unrem != folded else "",
                "source_recording_mbid": valid_mbid(ids.get("musicbrainz")),
                "source_spotify_uri": ids.get("spotify"),
                "source_spotify_track_id": extract_spotify_track_id(ids.get("spotify")),
                "source_isrc": ids.get("isrc"),
                "source_duration_ms": r.get("durationMs"),
                "observed_dur_count": n_obs,
                "observed_mode_ms": mode_ms,
                "observed_max_ms": max_ms,
                "qualifying_plays": rec_plays[r["id"]],
            }
        )

    # Build tracks table
    track_rows = []
    for t in tracks_raw:
        a_info = artist_map.get(t["artistId"], {})
        alb_info = album_map.get(t["albumId"], {})
        track_rows.append(
            {
                "local_track_id": t["id"],
                "local_artist_id": t["artistId"],
                "local_album_id": t["albumId"],
                "local_recording_id": t["recordingId"],
                "listener_id": a_info.get("listener_id", ""),
                "listener_index": a_info.get("listener_index", 0),
                "track_name": t["name"],
                "track_folded": fold_text(t["name"]),
                "album_is_placeholder": alb_info.get("is_placeholder", True),
                "qualifying_plays": track_plays[t["id"]],
                "observed_ms_total": track_obs_ms_total[t["id"]],
                "estimated_ms_total": track_est_ms_total[t["id"]],
                "unknown_duration_plays": track_unk_dur_plays[t["id"]],
            }
        )

    def to_table(items: list[dict[str, Any]], schema: pa.Schema) -> pa.Table:
        if not items:
            return pa.Table.from_arrays([pa.array([], type=f.type) for f in schema], schema=schema)
        cols = {f.name: [row[f.name] for row in items] for f in schema}
        return pa.Table.from_pydict(cols, schema=schema)

    artist_schema = pa.schema([
        ("local_artist_id", pa.string()),
        ("listener_id", pa.string()),
        ("listener_index", pa.int32()),
        ("artist_name", pa.string()),
        ("artist_folded", pa.string()),
        ("source_artist_mbid", pa.string()),
        ("source_artist_spotify_id", pa.string()),
    ])
    album_schema = pa.schema([
        ("local_album_id", pa.string()),
        ("local_artist_id", pa.string()),
        ("listener_id", pa.string()),
        ("listener_index", pa.int32()),
        ("album_name", pa.string()),
        ("album_folded", pa.string()),
        ("album_unremastered_folded", pa.string()),
        ("album_version_qualifiers", pa.string()),
        ("is_placeholder", pa.bool_()),
        ("source_album_mbid", pa.string()),
        ("source_album_spotify_id", pa.string()),
    ])
    rec_schema = pa.schema([
        ("local_recording_id", pa.string()),
        ("local_artist_id", pa.string()),
        ("primary_local_album_id", pa.string()),
        ("listener_id", pa.string()),
        ("listener_index", pa.int32()),
        ("recording_name", pa.string()),
        ("recording_folded", pa.string()),
        ("recording_unremastered_folded", pa.string()),
        ("version_qualifiers", pa.string()),
        ("combined_lookup", pa.string()),
        ("combined_lookup_unremastered", pa.string()),
        ("source_recording_mbid", pa.string()),
        ("source_spotify_uri", pa.string()),
        ("source_spotify_track_id", pa.string()),
        ("source_isrc", pa.string()),
        ("source_duration_ms", pa.int64()),
        ("observed_dur_count", pa.int32()),
        ("observed_mode_ms", pa.int64()),
        ("observed_max_ms", pa.int64()),
        ("qualifying_plays", pa.int64()),
    ])
    track_schema = pa.schema([
        ("local_track_id", pa.string()),
        ("local_artist_id", pa.string()),
        ("local_album_id", pa.string()),
        ("local_recording_id", pa.string()),
        ("listener_id", pa.string()),
        ("listener_index", pa.int32()),
        ("track_name", pa.string()),
        ("track_folded", pa.string()),
        ("album_is_placeholder", pa.bool_()),
        ("qualifying_plays", pa.int64()),
        ("observed_ms_total", pa.int64()),
        ("estimated_ms_total", pa.int64()),
        ("unknown_duration_plays", pa.int64()),
    ])

    summary_rows = [
        {"listener_index": li, **vals}
        for li, vals in sorted(per_listener_totals.items())
    ]
    summary_schema = pa.schema([
        ("listener_index", pa.int32()),
        ("total_events", pa.int64()),
        ("qualifying_plays", pa.int64()),
        ("identified_qualifying_plays", pa.int64()),
        ("unidentified_qualifying_plays", pa.int64()),
        ("observed_ms_total", pa.int64()),
        ("identified_observed_ms_total", pa.int64()),
        ("unidentified_observed_ms_total", pa.int64()),
        ("estimated_ms_total", pa.int64()),
        ("identified_estimated_ms_total", pa.int64()),
        ("unidentified_estimated_ms_total", pa.int64()),
        ("unknown_duration_plays", pa.int64()),
        ("identified_unknown_duration_plays", pa.int64()),
        ("unidentified_unknown_duration_plays", pa.int64()),
    ])

    totals = {
        k: sum(v[k] for v in per_listener_totals.values())
        for k in next(iter(per_listener_totals.values()), {
            "total_events": 0,
            "qualifying_plays": 0,
            "identified_qualifying_plays": 0,
            "unidentified_qualifying_plays": 0,
            "observed_ms_total": 0,
            "identified_observed_ms_total": 0,
            "unidentified_observed_ms_total": 0,
            "estimated_ms_total": 0,
            "identified_estimated_ms_total": 0,
            "unidentified_estimated_ms_total": 0,
            "unknown_duration_plays": 0,
            "identified_unknown_duration_plays": 0,
            "unidentified_unknown_duration_plays": 0,
        })
    }

    return (
        {
            "src_artists": to_table(artist_rows, artist_schema),
            "src_albums": to_table(album_rows, album_schema),
            "src_recordings": to_table(recording_rows, rec_schema),
            "src_tracks": to_table(track_rows, track_schema),
            "source_summary": to_table(summary_rows, summary_schema),
        },
        totals,
    )


def _sql_fold(col: str) -> str:
    """SQL expression matching Listenome's fold_text() normalization (NFC/case/quotes/dashes/spaces)."""
    return (
        f"trim(regexp_replace("
        f"regexp_replace("
        f"regexp_replace(lower(nfc_normalize(COALESCE({col}, ''))), '[‘’ʼ′`]', '''', 'g'), "
        f"'[‐‑‒–—―−]', '-', 'g'), "
        f"'\\s+', ' ', 'g'))"
    )


def _sql_version_qualifiers(col: str) -> str:
    """Extract sorted pipe-delimited distinct musical version qualifiers in SQL."""
    # Check distinct musical version words conservatively
    return (
        f"array_to_string(list_sort(list_distinct("
        f"regexp_extract_all(lower(COALESCE({col}, '')), "
        f"'\\b(live|remix|acoustic|unplugged|demo|instrumental|karaoke|a\\s*cappella|acapella|radio\\s+edit|dub|extended\\s+mix|club\\s+mix|reprise|commentary)\\b')"
        f")), '|')"
    )


def _copy_table_to_parquet(con: duckdb.DuckDBPyConnection, sql_table: str, dest: Path) -> int:
    """Stream DuckDB table directly to ZSTD Parquet without materializing in Python memory."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    quoted = str(dest).replace("'", "''")
    con.execute(f"COPY (SELECT * FROM {sql_table}) TO '{quoted}' (FORMAT PARQUET, COMPRESSION ZSTD);")
    os.chmod(dest, 0o600)
    return int(con.execute(f"SELECT COUNT(*) FROM {sql_table}").fetchone()[0])


def _verify_resolution_invariants(
    con: duckdb.DuckDBPyConnection,
    source_totals: dict[str, int],
) -> dict[str, Any]:
    """Enforce strict 1-to-1 entity uniqueness and analytical conservation before publishing."""
    checks = [
        ("src_artists", "resolved_artists", "local_artist_id"),
        ("src_albums", "resolved_albums", "local_album_id"),
        ("src_recordings", "resolved_recordings", "local_recording_id"),
        ("src_tracks", "resolved_tracks", "local_track_id"),
    ]
    entity_counts: dict[str, int] = {}
    for src_tbl, res_tbl, id_col in checks:
        src_n = int(con.execute(f"SELECT COUNT(*) FROM work.{src_tbl}").fetchone()[0])
        res_n, res_dist = con.execute(
            f"SELECT COUNT(*), COUNT(DISTINCT {id_col}) FROM work.{res_tbl}"
        ).fetchone()
        if int(res_n) != src_n or int(res_dist) != src_n:
            raise AssertionError(
                f"Resolution cardinality invariant violated for {res_tbl}: "
                f"source={src_n}, output_rows={res_n}, distinct_ids={res_dist}"
            )
        entity_counts[res_tbl] = src_n

    # Verify exact analytical conservation on resolved_tracks
    t_plays, t_obs, t_est, t_unk = con.execute(
        """
        SELECT
            COALESCE(SUM(qualifying_plays), 0),
            COALESCE(SUM(observed_ms_total), 0),
            COALESCE(SUM(estimated_ms_total), 0),
            COALESCE(SUM(unknown_duration_plays), 0)
        FROM work.resolved_tracks;
        """
    ).fetchone()
    r_plays = int(
        con.execute("SELECT COALESCE(SUM(qualifying_plays), 0) FROM work.resolved_recordings").fetchone()[0]
    )

    exp_plays = int(source_totals["identified_qualifying_plays"])
    exp_obs = int(source_totals["identified_observed_ms_total"])
    exp_est = int(source_totals["identified_estimated_ms_total"])
    exp_unk = int(source_totals["identified_unknown_duration_plays"])

    if int(t_plays) != exp_plays or r_plays != exp_plays:
        raise AssertionError(
            f"Qualifying plays conservation violated: source_identified={exp_plays}, "
            f"resolved_tracks={t_plays}, resolved_recordings={r_plays}"
        )
    if int(t_obs) != exp_obs:
        raise AssertionError(f"Observed ms conservation violated: source={exp_obs}, resolved_tracks={t_obs}")
    if int(t_est) != exp_est:
        raise AssertionError(f"Estimated ms conservation violated: source={exp_est}, resolved_tracks={t_est}")
    if int(t_unk) != exp_unk:
        raise AssertionError(
            f"Unknown-duration plays conservation violated: source={exp_unk}, resolved_tracks={t_unk}"
        )

    return {
        "entity_uniqueness_verified": True,
        "analytical_conservation_verified": True,
        "entity_counts": entity_counts,
        **source_totals,
    }


def resolve_listening_history(
    store: LocalCatalogStore,
    snapshot_id: str,
    history_path: str | Path,
    out_dir: str | Path,
    *,
    private_root: str | Path | None = None,
    limits: DuckDBLimits | None = None,
) -> dict[str, Any]:
    """Run deterministic, local, provider-independent entity resolution via DuckDB.

    Uses owner-only DuckDB temporary spill storage inside `private_root`, enforces strict
    disjointness from the public catalog root, verifies entity uniqueness & analytical
    conservation invariants, and atomically publishes a digest-bound resolution generation.
    """
    t0 = time.monotonic()
    history_raw = Path(history_path).expanduser()
    if history_raw.is_symlink() or not history_raw.is_file():
        raise FileNotFoundError(f"Source history file missing or symlinked: {history_raw}")
    history_p = history_raw.resolve()

    out_raw = Path(out_dir).expanduser()
    if out_raw.is_symlink():
        raise ValueError(f"Resolution output directory must not be a symlink: {out_raw}")
    out_p = out_raw.resolve()

    priv_root = Path(private_root).expanduser().resolve() if private_root is not None else out_p.parent
    validate_disjoint_roots(store.root, priv_root)
    validate_disjoint_roots(store.root, out_p)
    ensure_not_inside_repo(priv_root)
    ensure_not_inside_repo(out_p)

    db_path = store.root / "duckdb" / snapshot_id / "catalog.duckdb"
    if not db_path.is_file() or db_path.is_symlink():
        raise FileNotFoundError(f"DuckDB catalog not found at {db_path}. Run `build-db` first.")

    snap_manifest_path = store.manifest_path(snapshot_id, "snapshot_manifest.json")
    snap_manifest_sha = sha256_file(snap_manifest_path) if snap_manifest_path.is_file() else None
    source_history_sha = sha256_file(history_p)

    history = _load_history_json(history_p)
    src_tables, source_totals = _extract_source_tables(history)

    gen_id, staging_dir = begin_staging_generation(out_p)
    try:
        with open_private_duckdb(db_path, priv_root, store.root, limits=limits) as (con, _spill_dir):
            con.execute("ATTACH ':memory:' AS work;")
            con.execute("USE cat;")
            for name, tbl in src_tables.items():
                con.register(f"_arrow_{name}", tbl)
                con.execute(f"CREATE TABLE work.{name} AS SELECT * FROM _arrow_{name};")

            # Check which optional tables exist in this catalog snapshot
            existing_schemas = {
                (r[0], r[1])
                for r in con.execute(
                    "SELECT table_schema, table_name FROM information_schema.tables WHERE table_catalog = 'cat'"
                ).fetchall()
            }
            has_canonical = ("mb_canonical", "canonical_musicbrainz_data") in existing_schemas
            has_canon_rec_redir = ("mb_canonical", "canonical_recording_redirect") in existing_schemas
            has_canon_rel_redir = ("mb_canonical", "canonical_release_redirect") in existing_schemas
            has_spotify_xwalk = ("ref", "spotify_crosswalks") in existing_schemas
            has_isrc = ("mb_core", "isrc") in existing_schemas
            has_artist_alias = ("mb_core", "artist_alias") in existing_schemas
            has_release_status = ("mb_core", "release_status") in existing_schemas

            # =====================================================================
            # STAGE 1: ARTIST RESOLUTION
            # =====================================================================
            t_art = time.monotonic()
            # 1a. Direct MBID exact + redirect
            con.execute(
                f"""
                CREATE TABLE work.artist_direct AS
                SELECT
                    sa.local_artist_id,
                    COALESCE(a_dir.id, a_red.id) AS artist_id,
                    COALESCE(a_dir.gid, a_red.gid) AS artist_mbid,
                    COALESCE(a_dir.name, a_red.name) AS mb_artist_name,
                    CASE
                        WHEN a_dir.id IS NOT NULL THEN 'mbid_exact'
                        WHEN a_red.id IS NOT NULL THEN 'mbid_redirect'
                    END AS match_method,
                    'high' AS confidence,
                    'exact_artist' AS match_scope,
                    (sa.artist_folded = {_sql_fold('COALESCE(a_dir.name, a_red.name)')}) AS name_agrees
                FROM work.src_artists sa
                LEFT JOIN mb_core.artist a_dir ON sa.source_artist_mbid = a_dir.gid
                LEFT JOIN mb_core.artist_gid_redirect agr ON a_dir.id IS NULL AND sa.source_artist_mbid = agr.gid
                LEFT JOIN mb_core.artist a_red ON a_red.id = agr.new_id
                WHERE a_dir.id IS NOT NULL OR a_red.id IS NOT NULL;
                """
            )

            # 1b. Provider crosswalk (Spotify artist ID if present, OR corroborated Spotify track crosswalk)
            if has_spotify_xwalk:
                con.execute(
                    """
                    CREATE TABLE work.artist_crosswalk_cand AS
                    SELECT DISTINCT
                        sa.local_artist_id,
                        a.id AS artist_id,
                        a.gid AS artist_mbid,
                        a.name AS mb_artist_name,
                        'spotify_artist_crosswalk' AS method_kind
                    FROM work.src_artists sa
                    JOIN ref.spotify_crosswalks sx
                        ON sx.entity_type = 'artist' AND sa.source_artist_spotify_id = sx.spotify_id
                    JOIN mb_core.artist a ON a.id = sx.entity_id
                    WHERE sa.local_artist_id NOT IN (SELECT local_artist_id FROM work.artist_direct)
                    UNION ALL
                    SELECT DISTINCT
                        sr.local_artist_id,
                        a.id AS artist_id,
                        a.gid AS artist_mbid,
                        a.name AS mb_artist_name,
                        'spotify_track_artist_crosswalk' AS method_kind
                    FROM work.src_recordings sr
                    JOIN ref.spotify_crosswalks sx
                        ON sx.entity_type = 'recording' AND sr.source_spotify_track_id = sx.spotify_id
                    JOIN mb_core.recording rec ON rec.id = sx.entity_id
                    JOIN mb_core.artist_credit ac ON ac.id = rec.artist_credit AND ac.artist_count = 1
                    JOIN mb_core.artist_credit_name acn ON acn.artist_credit = ac.id
                    JOIN mb_core.artist a ON a.id = acn.artist
                    WHERE sr.local_artist_id NOT IN (SELECT local_artist_id FROM work.artist_direct);

                    CREATE TABLE work.artist_crosswalk AS
                    WITH grouped AS (
                        SELECT local_artist_id, COUNT(DISTINCT artist_id) AS cnt,
                               ANY_VALUE(artist_id) AS artist_id,
                               ANY_VALUE(artist_mbid) AS artist_mbid,
                               ANY_VALUE(mb_artist_name) AS mb_artist_name,
                               MIN(method_kind) AS match_method
                        FROM work.artist_crosswalk_cand
                        GROUP BY local_artist_id
                    )
                    SELECT local_artist_id, artist_id, artist_mbid, mb_artist_name,
                           match_method, 'high' AS confidence, 'exact_artist' AS match_scope
                    FROM grouped WHERE cnt = 1;
                    """
                )
            else:
                con.execute(
                    """
                    CREATE TABLE work.artist_crosswalk (
                        local_artist_id VARCHAR, artist_id INTEGER, artist_mbid VARCHAR,
                        mb_artist_name VARCHAR, match_method VARCHAR, confidence VARCHAR, match_scope VARCHAR
                    );
                    """
                )

            # 1c. Exact folded primary artist name candidates for remaining artists
            con.execute(
                f"""
                CREATE TABLE work.unresolved_artists_1 AS
                SELECT sa.*
                FROM work.src_artists sa
                WHERE sa.local_artist_id NOT IN (SELECT local_artist_id FROM work.artist_direct)
                  AND sa.local_artist_id NOT IN (SELECT local_artist_id FROM work.artist_crosswalk)
                  AND sa.artist_folded <> '';

                CREATE TABLE work.mb_artist_name_hits AS
                WITH needed AS (SELECT DISTINCT artist_folded FROM work.unresolved_artists_1)
                SELECT
                    a.id AS artist_id,
                    a.gid AS artist_mbid,
                    a.name AS mb_artist_name,
                    a.comment AS disambiguation,
                    {_sql_fold('a.name')} AS mb_folded
                FROM mb_core.artist a
                WHERE {_sql_fold('a.name')} IN (SELECT artist_folded FROM needed);

                CREATE TABLE work.artist_name_cands AS
                SELECT
                    ua.local_artist_id,
                    h.artist_id,
                    h.artist_mbid,
                    h.mb_artist_name,
                    h.disambiguation,
                    COUNT(*) OVER (PARTITION BY ua.local_artist_id) AS cand_count
                FROM work.unresolved_artists_1 ua
                JOIN work.mb_artist_name_hits h ON h.mb_folded = ua.artist_folded;
                """
            )

            # Unique primary name hits
            con.execute(
                """
                CREATE TABLE work.artist_name_unique AS
                SELECT local_artist_id, artist_id, artist_mbid, mb_artist_name,
                       'name_exact_unique' AS match_method, 'high' AS confidence, 'exact_artist' AS match_scope
                FROM work.artist_name_cands
                WHERE cand_count = 1;
                """
            )

            # Disambiguate homonymous artists (cand_count > 1) using listener's recordings & albums!
            con.execute(
                f"""
                CREATE TABLE work.artist_homonym_cands AS
                SELECT * FROM work.artist_name_cands WHERE cand_count > 1;

                CREATE TABLE work.homonym_artist_titles AS
                WITH cand_ids AS (SELECT DISTINCT artist_id FROM work.artist_homonym_cands),
                cand_credits AS (
                    SELECT DISTINCT acn.artist AS artist_id, acn.artist_credit
                    FROM mb_core.artist_credit_name acn
                    WHERE acn.artist IN (SELECT artist_id FROM cand_ids)
                )
                SELECT DISTINCT cc.artist_id, {_sql_fold('r.name')} AS title_folded, 'recording' AS kind
                FROM cand_credits cc
                JOIN mb_core.recording r ON r.artist_credit = cc.artist_credit
                UNION ALL
                SELECT DISTINCT cc.artist_id, {_sql_fold('rg.name')} AS title_folded, 'release_group' AS kind
                FROM cand_credits cc
                JOIN mb_core.release_group rg ON rg.artist_credit = cc.artist_credit;

                CREATE TABLE work.homonym_scores AS
                WITH listener_titles AS (
                    SELECT DISTINCT local_artist_id, recording_folded AS title_folded, 'recording' AS kind
                    FROM work.src_recordings
                    WHERE local_artist_id IN (SELECT DISTINCT local_artist_id FROM work.artist_homonym_cands)
                      AND recording_folded <> ''
                    UNION
                    SELECT DISTINCT local_artist_id, album_folded AS title_folded, 'release_group' AS kind
                    FROM work.src_albums
                    WHERE local_artist_id IN (SELECT DISTINCT local_artist_id FROM work.artist_homonym_cands)
                      AND NOT is_placeholder
                )
                SELECT
                    c.local_artist_id,
                    c.artist_id,
                    c.artist_mbid,
                    c.mb_artist_name,
                    c.disambiguation,
                    COUNT(DISTINCT CASE WHEN lt.kind = 'recording' AND ht.kind = 'recording' THEN lt.title_folded END) AS rec_hits,
                    COUNT(DISTINCT CASE WHEN lt.kind = 'release_group' AND ht.kind = 'release_group' THEN lt.title_folded END) AS rg_hits,
                    COUNT(DISTINCT CASE WHEN ht.title_folded IS NOT NULL THEN lt.title_folded || ':' || lt.kind END) AS total_hits
                FROM work.artist_homonym_cands c
                LEFT JOIN listener_titles lt ON lt.local_artist_id = c.local_artist_id
                LEFT JOIN work.homonym_artist_titles ht
                    ON ht.artist_id = c.artist_id AND ht.title_folded = lt.title_folded AND ht.kind = lt.kind
                GROUP BY c.local_artist_id, c.artist_id, c.artist_mbid, c.mb_artist_name, c.disambiguation;

                CREATE TABLE work.artist_homonym_resolved AS
                WITH ranked AS (
                    SELECT *,
                        ROW_NUMBER() OVER (PARTITION BY local_artist_id ORDER BY total_hits DESC, rec_hits DESC, rg_hits DESC, artist_mbid ASC) AS rn,
                        SUM(CASE WHEN total_hits > 0 THEN 1 ELSE 0 END) OVER (PARTITION BY local_artist_id) AS matching_candidates,
                        MAX(total_hits) OVER (PARTITION BY local_artist_id) AS max_hits
                    FROM work.homonym_scores
                ),
                second_best AS (
                    SELECT local_artist_id, MAX(CASE WHEN rn = 2 THEN total_hits ELSE 0 END) AS second_hits
                    FROM ranked GROUP BY local_artist_id
                )
                SELECT
                    r.local_artist_id,
                    r.artist_id,
                    r.artist_mbid,
                    r.mb_artist_name,
                    'name_exact_corroborated' AS match_method,
                    CASE WHEN r.total_hits >= 2 AND sb.second_hits = 0 THEN 'high' ELSE 'medium' END AS confidence,
                    'exact_artist' AS match_scope,
                    r.total_hits AS corroborating_hits,
                    r.rec_hits,
                    r.rg_hits,
                    r.matching_candidates
                FROM ranked r
                JOIN second_best sb ON sb.local_artist_id = r.local_artist_id
                WHERE r.rn = 1
                  AND r.total_hits >= 1
                  AND (
                      -- Conservative: strictly unique corroborating homonym!
                      sb.second_hits = 0
                      -- Or overwhelming corroboration (>= 5 distinct tracks/albums and >= 5x runner-up)
                      OR (r.total_hits >= 5 AND r.total_hits >= 5 * sb.second_hits)
                  );
                """
            )

            # 1d. Artist Alias match for still-unresolved artists (excluding already ambiguous homonyms)
            if has_artist_alias:
                con.execute(
                    f"""
                    CREATE TABLE work.unresolved_artists_2 AS
                    SELECT ua.*
                    FROM work.unresolved_artists_1 ua
                    WHERE ua.local_artist_id NOT IN (SELECT local_artist_id FROM work.artist_name_cands);

                    CREATE TABLE work.artist_alias_cands AS
                    WITH needed AS (SELECT DISTINCT artist_folded FROM work.unresolved_artists_2),
                    alias_hits AS (
                        SELECT DISTINCT
                            aa.artist AS artist_id,
                            a.gid AS artist_mbid,
                            a.name AS mb_artist_name,
                            a.comment AS disambiguation,
                            {_sql_fold('aa.name')} AS alias_folded
                        FROM mb_core.artist_alias aa
                        JOIN mb_core.artist a ON a.id = aa.artist
                        WHERE {_sql_fold('aa.name')} IN (SELECT artist_folded FROM needed)
                    )
                    SELECT
                        ua.local_artist_id,
                        ah.artist_id,
                        ah.artist_mbid,
                        ah.mb_artist_name,
                        ah.disambiguation,
                        COUNT(*) OVER (PARTITION BY ua.local_artist_id) AS cand_count
                    FROM work.unresolved_artists_2 ua
                    JOIN alias_hits ah ON ah.alias_folded = ua.artist_folded;

                    CREATE TABLE work.artist_alias_unique AS
                    SELECT local_artist_id, artist_id, artist_mbid, mb_artist_name,
                           'alias_exact_unique' AS match_method, 'medium' AS confidence, 'exact_artist' AS match_scope
                    FROM work.artist_alias_cands
                    WHERE cand_count = 1;
                    """
                )
            else:
                con.execute(
                    """
                    CREATE TABLE work.artist_alias_cands (
                        local_artist_id VARCHAR, artist_id INTEGER, artist_mbid VARCHAR,
                        mb_artist_name VARCHAR, disambiguation VARCHAR, cand_count BIGINT
                    );
                    CREATE TABLE work.artist_alias_unique (
                        local_artist_id VARCHAR, artist_id INTEGER, artist_mbid VARCHAR,
                        mb_artist_name VARCHAR, match_method VARCHAR, confidence VARCHAR, match_scope VARCHAR
                    );
                    """
                )

            # 1e. Exact multi-artist credit match (e.g. "Artist A & Artist B") without splitting!
            con.execute(
                f"""
                CREATE TABLE work.unresolved_artists_3 AS
                SELECT ua.*
                FROM work.unresolved_artists_1 ua
                WHERE ua.local_artist_id NOT IN (SELECT local_artist_id FROM work.artist_name_cands)
                  AND ua.local_artist_id NOT IN (SELECT local_artist_id FROM work.artist_alias_cands);

                CREATE TABLE work.artist_credit_cands AS
                WITH needed AS (SELECT DISTINCT artist_folded FROM work.unresolved_artists_3),
                ac_hits AS (
                    SELECT
                        ac.id AS artist_credit_id,
                        ac.name AS credit_name,
                        ac.artist_count,
                        {_sql_fold('ac.name')} AS ac_folded
                    FROM mb_core.artist_credit ac
                    WHERE {_sql_fold('ac.name')} IN (SELECT artist_folded FROM needed)
                )
                SELECT
                    ua.local_artist_id,
                    h.artist_credit_id,
                    h.credit_name,
                    h.artist_count,
                    COUNT(*) OVER (PARTITION BY ua.local_artist_id) AS cand_count
                FROM work.unresolved_artists_3 ua
                JOIN ac_hits h ON h.ac_folded = ua.artist_folded;

                CREATE TABLE work.artist_credit_unique AS
                WITH single_ac AS (
                    SELECT * FROM work.artist_credit_cands WHERE cand_count = 1
                ),
                ac_members AS (
                    SELECT
                        acn.artist_credit AS artist_credit_id,
                        LIST(a.gid ORDER BY acn.position) AS member_mbids,
                        MIN(CASE WHEN acn.position = 0 THEN a.id END) AS primary_artist_id,
                        MIN(CASE WHEN acn.position = 0 THEN a.gid END) AS primary_artist_mbid
                    FROM mb_core.artist_credit_name acn
                    JOIN mb_core.artist a ON a.id = acn.artist
                    WHERE acn.artist_credit IN (SELECT artist_credit_id FROM single_ac)
                    GROUP BY acn.artist_credit
                )
                SELECT
                    s.local_artist_id,
                    CASE WHEN s.artist_count = 1 THEN m.primary_artist_id ELSE NULL END AS artist_id,
                    CASE WHEN s.artist_count = 1 THEN m.primary_artist_mbid ELSE NULL END AS artist_mbid,
                    s.artist_credit_id,
                    array_to_string(m.member_mbids, ',') AS member_artist_mbids,
                    s.credit_name AS mb_artist_name,
                    'artist_credit_exact' AS match_method,
                    'medium' AS confidence,
                    CASE WHEN s.artist_count = 1 THEN 'exact_artist' ELSE 'artist_credit' END AS match_scope
                FROM single_ac s
                JOIN ac_members m ON m.artist_credit_id = s.artist_credit_id;
                """
            )

            # Combine Artist Resolution table
            con.execute(
                """
                CREATE TABLE work.resolved_artists AS
                WITH matched AS (
                    SELECT local_artist_id, artist_id, artist_mbid, CAST(NULL AS INTEGER) AS artist_credit_id,
                           artist_mbid AS member_artist_mbids, mb_artist_name, match_method, confidence, match_scope,
                           CAST(name_agrees AS VARCHAR) AS evidence_note
                    FROM work.artist_direct
                    UNION ALL
                    SELECT local_artist_id, artist_id, artist_mbid, CAST(NULL AS INTEGER), artist_mbid,
                           mb_artist_name, match_method, confidence, match_scope, 'crosswalk'
                    FROM work.artist_crosswalk
                    UNION ALL
                    SELECT local_artist_id, artist_id, artist_mbid, CAST(NULL AS INTEGER), artist_mbid,
                           mb_artist_name, match_method, confidence, match_scope, 'unique_primary_name'
                    FROM work.artist_name_unique
                    UNION ALL
                    SELECT local_artist_id, artist_id, artist_mbid, CAST(NULL AS INTEGER), artist_mbid,
                           mb_artist_name, match_method, confidence, match_scope,
                           'corroborating_hits=' || CAST(corroborating_hits AS VARCHAR)
                    FROM work.artist_homonym_resolved
                    UNION ALL
                    SELECT local_artist_id, artist_id, artist_mbid, CAST(NULL AS INTEGER), artist_mbid,
                           mb_artist_name, match_method, confidence, match_scope, 'unique_alias'
                    FROM work.artist_alias_unique
                    UNION ALL
                    SELECT local_artist_id, artist_id, artist_mbid, artist_credit_id, member_artist_mbids,
                           mb_artist_name, match_method, confidence, match_scope, 'unique_artist_credit'
                    FROM work.artist_credit_unique
                ),
                ambig_raw AS (
                    SELECT local_artist_id, COUNT(*) AS cand_count, 'homonym_uncorroborated' AS reason
                    FROM work.artist_homonym_cands
                    WHERE local_artist_id NOT IN (SELECT local_artist_id FROM work.artist_homonym_resolved)
                    GROUP BY local_artist_id
                    UNION ALL
                    SELECT local_artist_id, COUNT(*), 'multiple_aliases'
                    FROM work.artist_alias_cands WHERE cand_count > 1
                    GROUP BY local_artist_id
                    UNION ALL
                    SELECT local_artist_id, COUNT(*), 'multiple_artist_credits'
                    FROM work.artist_credit_cands WHERE cand_count > 1
                    GROUP BY local_artist_id
                ),
                ambig_ids AS (
                    SELECT
                        local_artist_id,
                        MAX(cand_count) AS cand_count,
                        array_to_string(list_sort(list_distinct(list(reason))), ';') AS reason
                    FROM ambig_raw
                    GROUP BY local_artist_id
                )
                SELECT
                    sa.local_artist_id,
                    sa.listener_id,
                    sa.listener_index,
                    sa.artist_name AS source_artist_name,
                    sa.source_artist_mbid,
                    sa.source_artist_spotify_id,
                    CASE
                        WHEN m.local_artist_id IS NOT NULL THEN 'matched'
                        WHEN ab.local_artist_id IS NOT NULL THEN 'ambiguous'
                        ELSE 'unresolved'
                    END AS status,
                    m.artist_id AS resolved_artist_id,
                    m.artist_mbid AS resolved_artist_mbid,
                    m.artist_credit_id AS resolved_artist_credit_id,
                    m.member_artist_mbids,
                    m.mb_artist_name AS resolved_artist_name,
                    COALESCE(m.match_method, ab.reason, 'no_match') AS match_method,
                    COALESCE(m.confidence, 'none') AS confidence,
                    COALESCE(m.match_scope, 'none') AS match_scope,
                    COALESCE(ab.cand_count, CASE WHEN m.local_artist_id IS NOT NULL THEN 1 ELSE 0 END) AS candidate_count,
                    m.evidence_note
                FROM work.src_artists sa
                LEFT JOIN matched m ON m.local_artist_id = sa.local_artist_id
                LEFT JOIN ambig_ids ab ON ab.local_artist_id = sa.local_artist_id AND m.local_artist_id IS NULL;
                """
            )
            t_art_elapsed = round(time.monotonic() - t_art, 2)

            # =====================================================================
            # STAGE 2: NAMED ALBUM / RELEASE & RELEASE-GROUP RESOLUTION
            # =====================================================================
            t_alb = time.monotonic()
            # 2a. Verify existing album/release MBIDs (with redirect support & conservative credit/title check!)
            canon_rel_join = (
                "LEFT JOIN mb_canonical.canonical_release_redirect crr ON crr.release_mbid = COALESCE(rel_dir.gid, rel_red.gid)"
                if has_canon_rel_redir
                else ""
            )
            canon_rel_expr = (
                "COALESCE(crr.canonical_release_mbid, COALESCE(rel_dir.gid, rel_red.gid))"
                if has_canon_rel_redir
                else "COALESCE(rel_dir.gid, rel_red.gid)"
            )
            status_join = "LEFT JOIN mb_core.release_status rs ON rs.id = COALESCE(rel_dir.status, rel_red.status)" if has_release_status else ""
            status_expr = "rs.name" if has_release_status else "CAST(NULL AS VARCHAR)"

            con.execute(
                f"""
                CREATE TABLE work.album_mbid_check AS
                WITH rel_lookup AS (
                    SELECT
                        alb.local_album_id,
                        alb.local_artist_id,
                        alb.album_folded,
                        alb.is_placeholder,
                        alb.source_album_mbid,
                        ra.resolved_artist_id,
                        ra.source_artist_name,
                        COALESCE(rel_dir.id, rel_red.id) AS release_id,
                        COALESCE(rel_dir.gid, rel_red.gid) AS release_mbid,
                        COALESCE(rel_dir.name, rel_red.name) AS mb_release_name,
                        COALESCE(rel_dir.artist_credit, rel_red.artist_credit) AS mb_artist_credit,
                        COALESCE(rel_dir.release_group, rel_red.release_group) AS release_group_id,
                        {status_expr} AS release_status,
                        {canon_rel_expr} AS canonical_release_mbid,
                        CASE
                            WHEN rel_dir.id IS NOT NULL THEN 'mbid_release_exact'
                            WHEN rel_red.id IS NOT NULL THEN 'mbid_release_redirect'
                        END AS raw_method
                    FROM work.src_albums alb
                    JOIN work.resolved_artists ra ON ra.local_artist_id = alb.local_artist_id
                    LEFT JOIN mb_core.release rel_dir ON alb.source_album_mbid = rel_dir.gid
                    LEFT JOIN mb_core.release_gid_redirect rgr ON rel_dir.id IS NULL AND alb.source_album_mbid = rgr.gid
                    LEFT JOIN mb_core.release rel_red ON rel_red.id = rgr.new_id
                    {status_join}
                    {canon_rel_join}
                    WHERE alb.source_album_mbid IS NOT NULL
                      AND (rel_dir.id IS NOT NULL OR rel_red.id IS NOT NULL)
                ),
                rel_credits AS (
                    SELECT DISTINCT rl.local_album_id, acn.artist
                    FROM rel_lookup rl
                    JOIN mb_core.artist_credit_name acn ON acn.artist_credit = rl.mb_artist_credit
                )
                SELECT
                    rl.local_album_id,
                    rl.release_id,
                    rl.release_mbid,
                    rl.canonical_release_mbid,
                    rl.release_group_id,
                    rg.gid AS release_group_mbid,
                    rg.name AS mb_release_group_name,
                    rl.release_status,
                    rl.raw_method,
                    (rl.is_placeholder OR rl.album_folded = {_sql_fold('rl.mb_release_name')} OR rl.album_folded = {_sql_fold('rg.name')}) AS title_agrees,
                    (
                        (rl.resolved_artist_id IS NOT NULL AND EXISTS (
                            SELECT 1 FROM rel_credits rc WHERE rc.local_album_id = rl.local_album_id AND rc.artist = rl.resolved_artist_id
                        ))
                        OR {_sql_fold('rl.source_artist_name')} = {_sql_fold('ac.name')}
                    ) AS artist_agrees
                FROM rel_lookup rl
                JOIN mb_core.release_group rg ON rg.id = rl.release_group_id
                JOIN mb_core.artist_credit ac ON ac.id = rl.mb_artist_credit;

                CREATE TABLE work.album_direct AS
                SELECT
                    local_album_id,
                    release_id,
                    release_mbid,
                    canonical_release_mbid,
                    release_group_id,
                    release_group_mbid,
                    mb_release_group_name,
                    release_status,
                    raw_method AS match_method,
                    'high' AS confidence,
                    'exact_release' AS match_scope,
                    'verified_id' AS evidence_note
                FROM work.album_mbid_check
                WHERE title_agrees AND artist_agrees;
                """
            )

            # 2b. Artist + Release-Group / Release exact folded title match for remaining named albums
            con.execute(
                f"""
                CREATE TABLE work.unresolved_albums_1 AS
                SELECT alb.*, ra.resolved_artist_id
                FROM work.src_albums alb
                JOIN work.resolved_artists ra ON ra.local_artist_id = alb.local_artist_id
                WHERE NOT alb.is_placeholder
                  AND alb.local_album_id NOT IN (SELECT local_album_id FROM work.album_direct)
                  AND ra.resolved_artist_id IS NOT NULL;

                CREATE TABLE work.cand_artist_rgs AS
                WITH needed_artists AS (SELECT DISTINCT resolved_artist_id AS artist_id FROM work.unresolved_albums_1),
                artist_credits AS (
                    SELECT DISTINCT acn.artist AS artist_id, acn.artist_credit
                    FROM mb_core.artist_credit_name acn
                    WHERE acn.artist IN (SELECT artist_id FROM needed_artists)
                )
                SELECT DISTINCT
                    ac.artist_id,
                    rg.id AS release_group_id,
                    rg.gid AS release_group_mbid,
                    rg.name AS rg_name,
                    {_sql_fold('rg.name')} AS rg_folded,
                    rg.type AS primary_type_id
                FROM artist_credits ac
                JOIN mb_core.release_group rg ON rg.artist_credit = ac.artist_credit;

                -- Exact RG match
                CREATE TABLE work.album_rg_exact_cands AS
                SELECT
                    ua.local_album_id,
                    c.release_group_id,
                    c.release_group_mbid,
                    c.rg_name,
                    c.primary_type_id,
                    COUNT(*) OVER (PARTITION BY ua.local_album_id) AS cand_count
                FROM work.unresolved_albums_1 ua
                JOIN work.cand_artist_rgs c
                    ON c.artist_id = ua.resolved_artist_id AND c.rg_folded = ua.album_folded;

                CREATE TABLE work.album_rg_unique AS
                SELECT
                    local_album_id,
                    CAST(NULL AS INTEGER) AS release_id,
                    CAST(NULL AS VARCHAR) AS release_mbid,
                    CAST(NULL AS VARCHAR) AS canonical_release_mbid,
                    release_group_id,
                    release_group_mbid,
                    rg_name AS mb_release_group_name,
                    CAST(NULL AS VARCHAR) AS release_status,
                    'artist_and_rg_exact_unique' AS match_method,
                    'high' AS confidence,
                    'release_group' AS match_scope,
                    'unique_rg_title' AS evidence_note
                FROM work.album_rg_exact_cands
                WHERE cand_count = 1;

                -- Disambiguate multiple RG candidates with same title (e.g., Album vs Single) via track overlap!
                CREATE TABLE work.album_rg_multi_resolved AS
                WITH multi AS (SELECT * FROM work.album_rg_exact_cands WHERE cand_count > 1),
                rg_tracks AS (
                    SELECT DISTINCT rel.release_group AS release_group_id, {_sql_fold('t.name')} AS track_folded
                    FROM mb_core.release rel
                    JOIN mb_core.medium m ON m.release = rel.id
                    JOIN mb_core.track t ON t.medium = m.id
                    WHERE rel.release_group IN (SELECT DISTINCT release_group_id FROM multi)
                ),
                album_tracks AS (
                    SELECT DISTINCT local_album_id, track_folded
                    FROM work.src_tracks
                    WHERE local_album_id IN (SELECT DISTINCT local_album_id FROM multi)
                ),
                scored AS (
                    SELECT
                        m.local_album_id,
                        m.release_group_id,
                        m.release_group_mbid,
                        m.rg_name,
                        m.primary_type_id,
                        COUNT(DISTINCT rt.track_folded) AS matched_tracks,
                        (SELECT COUNT(*) FROM album_tracks at2 WHERE at2.local_album_id = m.local_album_id) AS total_tracks
                    FROM multi m
                    LEFT JOIN album_tracks at1 ON at1.local_album_id = m.local_album_id
                    LEFT JOIN rg_tracks rt ON rt.release_group_id = m.release_group_id AND rt.track_folded = at1.track_folded
                    GROUP BY m.local_album_id, m.release_group_id, m.release_group_mbid, m.rg_name, m.primary_type_id
                ),
                ranked AS (
                    SELECT *,
                        ROW_NUMBER() OVER (
                            PARTITION BY local_album_id
                            ORDER BY matched_tracks DESC, CASE WHEN primary_type_id = 1 THEN 0 ELSE 1 END, release_group_mbid ASC
                        ) AS rn,
                        MAX(matched_tracks) OVER (PARTITION BY local_album_id) AS best_tracks
                    FROM scored
                ),
                second_t AS (
                    SELECT local_album_id, MAX(CASE WHEN rn = 2 THEN matched_tracks ELSE 0 END) AS second_tracks
                    FROM ranked GROUP BY local_album_id
                )
                SELECT
                    r.local_album_id,
                    CAST(NULL AS INTEGER) AS release_id,
                    CAST(NULL AS VARCHAR) AS release_mbid,
                    CAST(NULL AS VARCHAR) AS canonical_release_mbid,
                    r.release_group_id,
                    r.release_group_mbid,
                    r.rg_name AS mb_release_group_name,
                    CAST(NULL AS VARCHAR) AS release_status,
                    'artist_and_rg_track_corroborated' AS match_method,
                    CASE WHEN r.matched_tracks >= 2 THEN 'high' ELSE 'medium' END AS confidence,
                    'release_group' AS match_scope,
                    'matched_tracks=' || CAST(r.matched_tracks AS VARCHAR) || '/' || CAST(r.total_tracks AS VARCHAR) AS evidence_note
                FROM ranked r
                JOIN second_t s ON s.local_album_id = r.local_album_id
                WHERE r.rn = 1 AND r.matched_tracks > s.second_tracks AND r.matched_tracks >= 1;

                -- 2c. Exact Release title (different from RG title, e.g., Deluxe Edition) mapping to a single RG
                CREATE TABLE work.unresolved_albums_2 AS
                SELECT * FROM work.unresolved_albums_1
                WHERE local_album_id NOT IN (SELECT local_album_id FROM work.album_rg_exact_cands);

                CREATE TABLE work.album_rel_title_cands AS
                WITH needed_artists AS (SELECT DISTINCT resolved_artist_id AS artist_id FROM work.unresolved_albums_2),
                artist_credits AS (
                    SELECT DISTINCT acn.artist AS artist_id, acn.artist_credit
                    FROM mb_core.artist_credit_name acn
                    WHERE acn.artist IN (SELECT artist_id FROM needed_artists)
                ),
                rel_hits AS (
                    SELECT DISTINCT
                        ac.artist_id,
                        rel.release_group AS release_group_id,
                        rg.gid AS release_group_mbid,
                        rg.name AS rg_name,
                        {_sql_fold('rel.name')} AS rel_folded
                    FROM artist_credits ac
                    JOIN mb_core.release rel ON rel.artist_credit = ac.artist_credit
                    JOIN mb_core.release_group rg ON rg.id = rel.release_group
                )
                SELECT
                    ua.local_album_id,
                    h.release_group_id,
                    h.release_group_mbid,
                    h.rg_name,
                    COUNT(*) OVER (PARTITION BY ua.local_album_id) AS cand_count
                FROM work.unresolved_albums_2 ua
                JOIN rel_hits h ON h.artist_id = ua.resolved_artist_id AND h.rel_folded = ua.album_folded;

                CREATE TABLE work.album_rel_title_unique AS
                SELECT
                    local_album_id,
                    CAST(NULL AS INTEGER) AS release_id,
                    CAST(NULL AS VARCHAR) AS release_mbid,
                    CAST(NULL AS VARCHAR) AS canonical_release_mbid,
                    release_group_id,
                    release_group_mbid,
                    rg_name AS mb_release_group_name,
                    CAST(NULL AS VARCHAR) AS release_status,
                    'artist_and_release_exact_unique' AS match_method,
                    'high' AS confidence,
                    'release_group' AS match_scope,
                    'unique_release_title_to_rg' AS evidence_note
                FROM work.album_rel_title_cands
                WHERE cand_count = 1;

                -- 2d. Unremastered RG title match (only if benign edition/remaster suffix stripped, version qualifiers match)
                CREATE TABLE work.unresolved_albums_3 AS
                SELECT * FROM work.unresolved_albums_2
                WHERE local_album_id NOT IN (SELECT local_album_id FROM work.album_rel_title_cands)
                  AND album_unremastered_folded <> ''
                  AND album_unremastered_folded <> album_folded;

                CREATE TABLE work.album_rg_unrem_unique AS
                WITH cands AS (
                    SELECT
                        ua.local_album_id,
                        c.release_group_id,
                        c.release_group_mbid,
                        c.rg_name,
                        COUNT(*) OVER (PARTITION BY ua.local_album_id) AS cand_count
                    FROM work.unresolved_albums_3 ua
                    JOIN work.cand_artist_rgs c
                        ON c.artist_id = ua.resolved_artist_id
                       AND c.rg_folded = ua.album_unremastered_folded
                       AND ua.album_version_qualifiers = {_sql_version_qualifiers('c.rg_name')}
                )
                SELECT
                    local_album_id,
                    CAST(NULL AS INTEGER) AS release_id,
                    CAST(NULL AS VARCHAR) AS release_mbid,
                    CAST(NULL AS VARCHAR) AS canonical_release_mbid,
                    release_group_id,
                    release_group_mbid,
                    rg_name AS mb_release_group_name,
                    CAST(NULL AS VARCHAR) AS release_status,
                    'artist_and_rg_unremastered' AS match_method,
                    'medium' AS confidence,
                    'release_group' AS match_scope,
                    'benign_edition_suffix_stripped' AS evidence_note
                FROM cands WHERE cand_count = 1;

                -- Combine Album Resolution table
                CREATE TABLE work.resolved_albums AS
                WITH matched AS (
                    SELECT * FROM work.album_direct
                    UNION ALL SELECT * FROM work.album_rg_unique
                    UNION ALL SELECT * FROM work.album_rg_multi_resolved
                    UNION ALL SELECT * FROM work.album_rel_title_unique
                    UNION ALL SELECT * FROM work.album_rg_unrem_unique
                ),
                ambig_raw AS (
                    SELECT local_album_id, COUNT(*) AS cand_count, 'multiple_release_groups' AS reason
                    FROM work.album_rg_exact_cands
                    WHERE cand_count > 1 AND local_album_id NOT IN (SELECT local_album_id FROM work.album_rg_multi_resolved)
                    GROUP BY local_album_id
                    UNION ALL
                    SELECT local_album_id, COUNT(*), 'multiple_release_titles'
                    FROM work.album_rel_title_cands WHERE cand_count > 1
                    GROUP BY local_album_id
                ),
                ambig AS (
                    SELECT
                        local_album_id,
                        MAX(cand_count) AS cand_count,
                        array_to_string(list_sort(list_distinct(list(reason))), ';') AS reason
                    FROM ambig_raw
                    GROUP BY local_album_id
                ),
                mbid_conflict AS (
                    SELECT DISTINCT local_album_id FROM work.album_mbid_check WHERE NOT (title_agrees AND artist_agrees)
                )
                SELECT
                    alb.local_album_id,
                    alb.local_artist_id,
                    alb.listener_id,
                    alb.listener_index,
                    alb.album_name AS source_album_name,
                    alb.is_placeholder,
                    alb.source_album_mbid,
                    CASE
                        WHEN alb.is_placeholder AND m.local_album_id IS NULL THEN 'missing_source_album'
                        WHEN m.local_album_id IS NOT NULL THEN 'matched'
                        WHEN ab.local_album_id IS NOT NULL THEN 'ambiguous'
                        ELSE 'unresolved'
                    END AS status,
                    m.release_id AS resolved_release_id,
                    m.release_mbid AS resolved_release_mbid,
                    m.canonical_release_mbid,
                    m.release_group_id AS resolved_release_group_id,
                    m.release_group_mbid AS resolved_release_group_mbid,
                    m.mb_release_group_name AS resolved_release_group_name,
                    m.release_status,
                    CASE
                        WHEN alb.is_placeholder AND m.local_album_id IS NULL THEN 'missing_source_album'
                        WHEN m.local_album_id IS NOT NULL THEN m.match_method
                        WHEN ab.local_album_id IS NOT NULL THEN ab.reason
                        WHEN mc.local_album_id IS NOT NULL THEN 'mbid_conflict_unresolved'
                        ELSE 'no_match'
                    END AS match_method,
                    COALESCE(m.confidence, 'none') AS confidence,
                    COALESCE(m.match_scope, 'none') AS match_scope,
                    COALESCE(ab.cand_count, CASE WHEN m.local_album_id IS NOT NULL THEN 1 ELSE 0 END) AS candidate_count,
                    CASE
                        WHEN mc.local_album_id IS NOT NULL AND m.local_album_id IS NOT NULL THEN COALESCE(m.evidence_note, '') || ';source_mbid_conflict'
                        WHEN mc.local_album_id IS NOT NULL THEN 'source_mbid_conflict'
                        ELSE m.evidence_note
                    END AS evidence_note
                FROM work.src_albums alb
                LEFT JOIN matched m ON m.local_album_id = alb.local_album_id
                LEFT JOIN ambig ab ON ab.local_album_id = alb.local_album_id AND m.local_album_id IS NULL
                LEFT JOIN mbid_conflict mc ON mc.local_album_id = alb.local_album_id;
                """
            )
            t_alb_elapsed = round(time.monotonic() - t_alb, 2)

            # =====================================================================
            # STAGE 3: RECORDING / TRACK RESOLUTION
            # =====================================================================
            t_rec = time.monotonic()
            canon_rec_join = (
                "LEFT JOIN mb_canonical.canonical_recording_redirect crr ON crr.recording_mbid = rec.gid"
                if has_canon_rec_redir
                else ""
            )
            canon_rec_mbid_expr = "COALESCE(crr.canonical_recording_mbid, rec.gid)" if has_canon_rec_redir else "rec.gid"
            canon_rec_rel_expr = "crr.canonical_release_mbid" if has_canon_rec_redir else "CAST(NULL AS VARCHAR)"

            # 3a. Direct Recording MBID (exact + gid_redirect) with conservative artist agreement check
            con.execute(
                f"""
                CREATE TABLE work.rec_mbid_check AS
                WITH rec_lookup AS (
                    SELECT
                        sr.local_recording_id,
                        sr.local_artist_id,
                        sr.recording_folded,
                        sr.source_recording_mbid,
                        ra.resolved_artist_id,
                        ra.source_artist_name,
                        COALESCE(r_dir.id, r_red.id) AS recording_id,
                        COALESCE(r_dir.gid, r_red.gid) AS recording_mbid,
                        COALESCE(r_dir.name, r_red.name) AS mb_recording_name,
                        COALESCE(r_dir.length, r_red.length) AS catalog_duration_ms,
                        COALESCE(r_dir.artist_credit, r_red.artist_credit) AS mb_artist_credit,
                        CASE
                            WHEN r_dir.id IS NOT NULL THEN 'mbid_recording_exact'
                            WHEN r_red.id IS NOT NULL THEN 'mbid_recording_redirect'
                        END AS raw_method
                    FROM work.src_recordings sr
                    JOIN work.resolved_artists ra ON ra.local_artist_id = sr.local_artist_id
                    LEFT JOIN mb_core.recording r_dir ON sr.source_recording_mbid = r_dir.gid
                    LEFT JOIN mb_core.recording_gid_redirect rgr ON r_dir.id IS NULL AND sr.source_recording_mbid = rgr.gid
                    LEFT JOIN mb_core.recording r_red ON r_red.id = rgr.new_id
                    WHERE sr.source_recording_mbid IS NOT NULL
                      AND (r_dir.id IS NOT NULL OR r_red.id IS NOT NULL)
                ),
                rec_credits AS (
                    SELECT DISTINCT rl.local_recording_id, acn.artist
                    FROM rec_lookup rl
                    JOIN mb_core.artist_credit_name acn ON acn.artist_credit = rl.mb_artist_credit
                )
                SELECT
                    rl.local_recording_id,
                    rl.recording_id,
                    rl.recording_mbid,
                    rl.mb_recording_name,
                    rl.catalog_duration_ms,
                    rl.raw_method,
                    (
                        (rl.resolved_artist_id IS NOT NULL AND EXISTS (
                            SELECT 1 FROM rec_credits rc WHERE rc.local_recording_id = rl.local_recording_id AND rc.artist = rl.resolved_artist_id
                        ))
                        OR {_sql_fold('rl.source_artist_name')} = {_sql_fold('ac.name')}
                    ) AS artist_agrees
                FROM rec_lookup rl
                JOIN mb_core.artist_credit ac ON ac.id = rl.mb_artist_credit;

                CREATE TABLE work.rec_direct AS
                SELECT
                    c.local_recording_id,
                    c.recording_id,
                    c.recording_mbid,
                    {canon_rec_mbid_expr} AS canonical_recording_mbid,
                    {canon_rec_rel_expr} AS canonical_release_mbid,
                    c.mb_recording_name,
                    c.catalog_duration_ms,
                    c.raw_method AS match_method,
                    'high' AS confidence,
                    'exact_recording' AS match_scope,
                    'verified_recording_mbid' AS evidence_note
                FROM work.rec_mbid_check c
                JOIN mb_core.recording rec ON rec.id = c.recording_id
                {canon_rec_join}
                WHERE c.artist_agrees;
                """
            )

            # 3b. Verified Spotify URL Crosswalk (spotify:track:<id> -> l_recording_url)
            if has_spotify_xwalk:
                con.execute(
                    f"""
                    CREATE TABLE work.rec_spotify_xwalk AS
                    WITH hits AS (
                        SELECT
                            sr.local_recording_id,
                            rec.id AS recording_id,
                            rec.gid AS recording_mbid,
                            {canon_rec_mbid_expr} AS canonical_recording_mbid,
                            {canon_rec_rel_expr} AS canonical_release_mbid,
                            rec.name AS mb_recording_name,
                            rec.length AS catalog_duration_ms,
                            COUNT(*) OVER (PARTITION BY sr.local_recording_id) AS cnt
                        FROM work.src_recordings sr
                        JOIN ref.spotify_crosswalks sx
                            ON sx.entity_type = 'recording' AND sr.source_spotify_track_id = sx.spotify_id
                        JOIN mb_core.recording rec ON rec.id = sx.entity_id
                        {canon_rec_join}
                        WHERE sr.source_spotify_track_id IS NOT NULL
                          AND sr.local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_direct)
                    )
                    SELECT
                        local_recording_id, recording_id, recording_mbid, canonical_recording_mbid,
                        canonical_release_mbid, mb_recording_name, catalog_duration_ms,
                        'spotify_url_crosswalk' AS match_method, 'high' AS confidence,
                        'exact_recording' AS match_scope, 'verified_spotify_url' AS evidence_note
                    FROM hits WHERE cnt = 1;
                    """
                )
            else:
                con.execute(
                    """
                    CREATE TABLE work.rec_spotify_xwalk (
                        local_recording_id VARCHAR, recording_id INTEGER, recording_mbid VARCHAR,
                        canonical_recording_mbid VARCHAR, canonical_release_mbid VARCHAR,
                        mb_recording_name VARCHAR, catalog_duration_ms INTEGER,
                        match_method VARCHAR, confidence VARCHAR, match_scope VARCHAR, evidence_note VARCHAR
                    );
                    """
                )

            # 3c. ISRC exact match (for future providers supplying ISRCs, and verified in tests)
            if has_isrc:
                con.execute(
                    f"""
                    CREATE TABLE work.rec_isrc AS
                    WITH hits AS (
                        SELECT
                            sr.local_recording_id,
                            rec.id AS recording_id,
                            rec.gid AS recording_mbid,
                            {canon_rec_mbid_expr} AS canonical_recording_mbid,
                            {canon_rec_rel_expr} AS canonical_release_mbid,
                            rec.name AS mb_recording_name,
                            rec.length AS catalog_duration_ms,
                            COUNT(DISTINCT {canon_rec_mbid_expr}) OVER (PARTITION BY sr.local_recording_id) AS canon_cnt,
                            ROW_NUMBER() OVER (PARTITION BY sr.local_recording_id ORDER BY rec.gid) AS rn
                        FROM work.src_recordings sr
                        JOIN mb_core.isrc i ON upper(trim(sr.source_isrc)) = upper(i.isrc)
                        JOIN mb_core.recording rec ON rec.id = i.recording
                        {canon_rec_join}
                        WHERE sr.source_isrc IS NOT NULL
                          AND sr.local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_direct)
                          AND sr.local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_spotify_xwalk)
                    )
                    SELECT
                        local_recording_id, recording_id, recording_mbid, canonical_recording_mbid,
                        canonical_release_mbid, mb_recording_name, catalog_duration_ms,
                        'isrc_exact' AS match_method, 'high' AS confidence,
                        'exact_recording' AS match_scope, 'verified_isrc' AS evidence_note
                    FROM hits WHERE canon_cnt = 1 AND rn = 1;
                    """
                )
            else:
                con.execute(
                    """
                    CREATE TABLE work.rec_isrc (
                        local_recording_id VARCHAR, recording_id INTEGER, recording_mbid VARCHAR,
                        canonical_recording_mbid VARCHAR, canonical_release_mbid VARCHAR,
                        mb_recording_name VARCHAR, catalog_duration_ms INTEGER,
                        match_method VARCHAR, confidence VARCHAR, match_scope VARCHAR, evidence_note VARCHAR
                    );
                    """
                )

            # 3d. Artist + Resolved Release Group + Track Title exact match
            con.execute(
                f"""
                CREATE TABLE work.unresolved_recs_1 AS
                SELECT
                    sr.*,
                    ra.resolved_artist_id,
                    ra.resolved_artist_mbid,
                    ra.source_artist_name,
                    ralb.resolved_release_group_id,
                    ralb.resolved_release_id
                FROM work.src_recordings sr
                JOIN work.resolved_artists ra ON ra.local_artist_id = sr.local_artist_id
                LEFT JOIN work.resolved_albums ralb ON ralb.local_album_id = sr.primary_local_album_id
                WHERE sr.local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_direct)
                  AND sr.local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_spotify_xwalk)
                  AND sr.local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_isrc);

                CREATE TABLE work.rec_rg_track_cands AS
                WITH needed_rgs AS (
                    SELECT DISTINCT resolved_release_group_id AS rg_id
                    FROM work.unresolved_recs_1
                    WHERE resolved_release_group_id IS NOT NULL
                ),
                rg_recs AS (
                    SELECT DISTINCT
                        rel.release_group AS rg_id,
                        rec.id AS recording_id,
                        rec.gid AS recording_mbid,
                        {canon_rec_mbid_expr} AS canonical_recording_mbid,
                        {canon_rec_rel_expr} AS canonical_release_mbid,
                        rec.name AS mb_recording_name,
                        rec.length AS catalog_duration_ms,
                        {_sql_fold('t.name')} AS track_folded,
                        {_sql_fold('rec.name')} AS rec_folded
                    FROM mb_core.release rel
                    JOIN mb_core.medium m ON m.release = rel.id
                    JOIN mb_core.track t ON t.medium = m.id
                    JOIN mb_core.recording rec ON rec.id = t.recording
                    {canon_rec_join}
                    WHERE rel.release_group IN (SELECT rg_id FROM needed_rgs)
                )
                SELECT
                    ur.local_recording_id,
                    rr.recording_id,
                    rr.recording_mbid,
                    rr.canonical_recording_mbid,
                    rr.canonical_release_mbid,
                    rr.mb_recording_name,
                    rr.catalog_duration_ms,
                    CASE
                        WHEN ur.observed_mode_ms IS NOT NULL AND rr.catalog_duration_ms IS NOT NULL
                        THEN ABS(ur.observed_mode_ms - rr.catalog_duration_ms)
                        ELSE NULL
                    END AS dur_diff_ms,
                    COUNT(DISTINCT rr.recording_id) OVER (PARTITION BY ur.local_recording_id) AS distinct_rec_cnt,
                    COUNT(DISTINCT rr.canonical_recording_mbid) OVER (PARTITION BY ur.local_recording_id) AS distinct_canon_cnt
                FROM work.unresolved_recs_1 ur
                JOIN rg_recs rr
                    ON rr.rg_id = ur.resolved_release_group_id
                   AND (rr.track_folded = ur.recording_folded OR rr.rec_folded = ur.recording_folded);

                CREATE TABLE work.rec_rg_track_resolved AS
                WITH ranked AS (
                    SELECT *,
                        ROW_NUMBER() OVER (
                            PARTITION BY local_recording_id
                            ORDER BY
                                CASE WHEN dur_diff_ms IS NOT NULL AND dur_diff_ms <= 5000 THEN 0 ELSE 1 END,
                                COALESCE(dur_diff_ms, 999999999),
                                CASE WHEN recording_mbid = canonical_recording_mbid THEN 0 ELSE 1 END,
                                recording_mbid ASC
                        ) AS rn,
                        SUM(CASE WHEN dur_diff_ms IS NOT NULL AND dur_diff_ms <= 5000 THEN 1 ELSE 0 END)
                            OVER (PARTITION BY local_recording_id) AS dur_exact_cnt
                    FROM work.rec_rg_track_cands
                )
                SELECT
                    local_recording_id,
                    recording_id,
                    recording_mbid,
                    canonical_recording_mbid,
                    canonical_release_mbid,
                    mb_recording_name,
                    catalog_duration_ms,
                    CASE
                        WHEN distinct_rec_cnt = 1 THEN 'artist_rg_track_exact'
                        WHEN distinct_canon_cnt = 1 THEN 'artist_rg_track_canonical'
                        ELSE 'artist_rg_track_duration_disambiguated'
                    END AS match_method,
                    'high' AS confidence,
                    CASE WHEN distinct_rec_cnt = 1 THEN 'exact_recording' ELSE 'canonical_recording' END AS match_scope,
                    'rg_candidates=' || CAST(distinct_rec_cnt AS VARCHAR) AS evidence_note
                FROM ranked
                WHERE rn = 1
                  AND (distinct_rec_cnt = 1 OR distinct_canon_cnt = 1 OR dur_exact_cnt = 1);
                """
            )

            # 3e. Authoritative MusicBrainz Canonical Data lookup (conservative: artist MBID + version + duration checks!)
            if has_canonical:
                con.execute(
                    f"""
                    CREATE TABLE work.unresolved_recs_2 AS
                    SELECT * FROM work.unresolved_recs_1
                    WHERE local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_rg_track_resolved);

                    CREATE TABLE work.rec_canonical_lookup AS
                    WITH raw_hits AS (
                        SELECT
                            ur.local_recording_id,
                            rec.id AS recording_id,
                            c.recording_mbid,
                            c.recording_mbid AS canonical_recording_mbid,
                            c.release_mbid AS canonical_release_mbid,
                            c.recording_name AS mb_recording_name,
                            rec.length AS catalog_duration_ms,
                            ur.recording_folded,
                            {_sql_fold('c.recording_name')} AS canon_rec_folded,
                            ur.observed_mode_ms,
                            ur.resolved_artist_mbid,
                            c.artist_mbids,
                            ur.version_qualifiers AS src_vqual,
                            {_sql_version_qualifiers('c.recording_name')} AS mb_vqual,
                            'exact' AS lookup_kind
                        FROM work.unresolved_recs_2 ur
                        JOIN mb_canonical.canonical_musicbrainz_data c
                            ON c.combined_lookup = ur.combined_lookup
                        LEFT JOIN mb_core.recording rec ON rec.gid = c.recording_mbid
                        WHERE ur.combined_lookup <> ''
                    ),
                    filtered AS (
                        SELECT *
                        FROM raw_hits
                        WHERE
                            -- If artist resolved to MBID, require MBID agreement!
                            (resolved_artist_mbid IS NULL OR strpos(COALESCE(artist_mbids, ''), resolved_artist_mbid) > 0)
                            -- Never merge distinct version qualifiers (live/remix/acoustic/demo/instrumental)
                            AND src_vqual = mb_vqual
                            -- Duration compatibility guard: observed full-play mode cannot exceed catalog length by > 15s
                            AND (
                                observed_mode_ms IS NULL
                                OR catalog_duration_ms IS NULL
                                OR observed_mode_ms <= catalog_duration_ms + 15000
                            )
                    ),
                    ranked AS (
                        SELECT *,
                            COUNT(DISTINCT recording_mbid) OVER (PARTITION BY local_recording_id) AS cnt,
                            ROW_NUMBER() OVER (PARTITION BY local_recording_id ORDER BY recording_mbid) AS rn
                        FROM filtered
                    )
                    SELECT
                        local_recording_id,
                        recording_id,
                        recording_mbid,
                        canonical_recording_mbid,
                        canonical_release_mbid,
                        mb_recording_name,
                        catalog_duration_ms,
                        'canonical_data_lookup' AS match_method,
                        CASE
                            WHEN resolved_artist_mbid IS NOT NULL AND recording_folded = canon_rec_folded
                                 AND (observed_mode_ms IS NULL OR catalog_duration_ms IS NULL OR ABS(observed_mode_ms - catalog_duration_ms) <= 5000)
                            THEN 'high'
                            ELSE 'medium'
                        END AS confidence,
                        'canonical_recording' AS match_scope,
                        CASE
                            WHEN resolved_artist_mbid IS NOT NULL THEN 'canonical_lookup_artist_verified'
                            ELSE 'canonical_lookup_text'
                        END AS evidence_note
                    FROM ranked
                    WHERE cnt = 1 AND rn = 1;
                    """
                )
            else:
                con.execute(
                    """
                    CREATE TABLE work.rec_canonical_lookup (
                        local_recording_id VARCHAR, recording_id INTEGER, recording_mbid VARCHAR,
                        canonical_recording_mbid VARCHAR, canonical_release_mbid VARCHAR,
                        mb_recording_name VARCHAR, catalog_duration_ms INTEGER,
                        match_method VARCHAR, confidence VARCHAR, match_scope VARCHAR, evidence_note VARCHAR
                    );
                    """
                )

            # 3f. Artist + Exact Folded Recording Name (unique, canonical-redirect-unique, or duration-disambiguated)
            con.execute(
                f"""
                CREATE TABLE work.unresolved_recs_3 AS
                SELECT * FROM work.unresolved_recs_1
                WHERE local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_rg_track_resolved)
                  AND local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_canonical_lookup)
                  AND resolved_artist_id IS NOT NULL
                  AND recording_folded <> '';

                CREATE TABLE work.rec_artist_title_cands AS
                WITH needed_artists AS (SELECT DISTINCT resolved_artist_id AS artist_id FROM work.unresolved_recs_3),
                artist_credits AS (
                    SELECT DISTINCT acn.artist AS artist_id, acn.artist_credit
                    FROM mb_core.artist_credit_name acn
                    WHERE acn.artist IN (SELECT artist_id FROM needed_artists)
                ),
                mb_recs AS (
                    SELECT
                        ac.artist_id,
                        rec.id AS recording_id,
                        rec.gid AS recording_mbid,
                        {canon_rec_mbid_expr} AS canonical_recording_mbid,
                        {canon_rec_rel_expr} AS canonical_release_mbid,
                        rec.name AS mb_recording_name,
                        rec.length AS catalog_duration_ms,
                        {_sql_fold('rec.name')} AS rec_folded
                    FROM artist_credits ac
                    JOIN mb_core.recording rec ON rec.artist_credit = ac.artist_credit
                    {canon_rec_join}
                )
                SELECT
                    ur.local_recording_id,
                    mr.recording_id,
                    mr.recording_mbid,
                    mr.canonical_recording_mbid,
                    mr.canonical_release_mbid,
                    mr.mb_recording_name,
                    mr.catalog_duration_ms,
                    CASE
                        WHEN ur.observed_mode_ms IS NOT NULL AND mr.catalog_duration_ms IS NOT NULL
                        THEN ABS(ur.observed_mode_ms - mr.catalog_duration_ms)
                        ELSE NULL
                    END AS dur_diff_ms,
                    COUNT(DISTINCT mr.recording_id) OVER (PARTITION BY ur.local_recording_id) AS distinct_rec_cnt,
                    COUNT(DISTINCT mr.canonical_recording_mbid) OVER (PARTITION BY ur.local_recording_id) AS distinct_canon_cnt
                FROM work.unresolved_recs_3 ur
                JOIN mb_recs mr ON mr.artist_id = ur.resolved_artist_id AND mr.rec_folded = ur.recording_folded;

                CREATE TABLE work.rec_artist_title_resolved AS
                WITH ranked AS (
                    SELECT *,
                        ROW_NUMBER() OVER (
                            PARTITION BY local_recording_id
                            ORDER BY
                                CASE WHEN dur_diff_ms IS NOT NULL AND dur_diff_ms <= 4000 THEN 0 ELSE 1 END,
                                COALESCE(dur_diff_ms, 999999999),
                                CASE WHEN recording_mbid = canonical_recording_mbid THEN 0 ELSE 1 END,
                                recording_mbid ASC
                        ) AS rn,
                        SUM(CASE WHEN dur_diff_ms IS NOT NULL AND dur_diff_ms <= 4000 THEN 1 ELSE 0 END)
                            OVER (PARTITION BY local_recording_id) AS dur_exact_cnt
                    FROM work.rec_artist_title_cands
                )
                SELECT
                    local_recording_id,
                    recording_id,
                    recording_mbid,
                    canonical_recording_mbid,
                    canonical_release_mbid,
                    mb_recording_name,
                    catalog_duration_ms,
                    CASE
                        WHEN distinct_rec_cnt = 1 THEN 'artist_recording_exact_unique'
                        WHEN distinct_canon_cnt = 1 THEN 'artist_recording_canonical_unique'
                        ELSE 'artist_recording_duration_disambiguated'
                    END AS match_method,
                    CASE WHEN distinct_rec_cnt = 1 THEN 'high' ELSE 'medium' END AS confidence,
                    CASE WHEN distinct_rec_cnt = 1 THEN 'exact_recording' ELSE 'canonical_recording' END AS match_scope,
                    'candidates=' || CAST(distinct_rec_cnt AS VARCHAR) AS evidence_note
                FROM ranked
                WHERE rn = 1
                  AND (distinct_rec_cnt = 1 OR distinct_canon_cnt = 1 OR dur_exact_cnt = 1);
                """
            )

            # 3g. Benign remaster-stripped canonical lookup (only when artist resolved & version qualifiers match!)
            if has_canonical:
                con.execute(
                    f"""
                    CREATE TABLE work.rec_canonical_unremastered AS
                    WITH remaining AS (
                        SELECT * FROM work.unresolved_recs_1
                        WHERE local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_rg_track_resolved)
                          AND local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_canonical_lookup)
                          AND local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_artist_title_resolved)
                          AND resolved_artist_mbid IS NOT NULL
                          AND combined_lookup_unremastered <> ''
                    ),
                    hits AS (
                        SELECT
                            r.local_recording_id,
                            rec.id AS recording_id,
                            c.recording_mbid,
                            c.recording_mbid AS canonical_recording_mbid,
                            c.release_mbid AS canonical_release_mbid,
                            c.recording_name AS mb_recording_name,
                            rec.length AS catalog_duration_ms,
                            COUNT(DISTINCT c.recording_mbid) OVER (PARTITION BY r.local_recording_id) AS cnt,
                            ROW_NUMBER() OVER (PARTITION BY r.local_recording_id ORDER BY c.recording_mbid) AS rn
                        FROM remaining r
                        JOIN mb_canonical.canonical_musicbrainz_data c
                            ON c.combined_lookup = r.combined_lookup_unremastered
                        LEFT JOIN mb_core.recording rec ON rec.gid = c.recording_mbid
                        WHERE strpos(COALESCE(c.artist_mbids, ''), r.resolved_artist_mbid) > 0
                          AND r.version_qualifiers = {_sql_version_qualifiers('c.recording_name')}
                          AND (r.observed_mode_ms IS NULL OR rec.length IS NULL OR r.observed_mode_ms <= rec.length + 15000)
                    )
                    SELECT
                        local_recording_id, recording_id, recording_mbid, canonical_recording_mbid,
                        canonical_release_mbid, mb_recording_name, catalog_duration_ms,
                        'canonical_data_unremastered' AS match_method, 'medium' AS confidence,
                        'canonical_recording' AS match_scope, 'benign_remaster_suffix_stripped' AS evidence_note
                    FROM hits WHERE cnt = 1 AND rn = 1;
                    """
                )
            else:
                con.execute(
                    """
                    CREATE TABLE work.rec_canonical_unremastered (
                        local_recording_id VARCHAR, recording_id INTEGER, recording_mbid VARCHAR,
                        canonical_recording_mbid VARCHAR, canonical_release_mbid VARCHAR,
                        mb_recording_name VARCHAR, catalog_duration_ms INTEGER,
                        match_method VARCHAR, confidence VARCHAR, match_scope VARCHAR, evidence_note VARCHAR
                    );
                    """
                )

            # Combine Recording Resolution table
            con.execute(
                """
                CREATE TABLE work.resolved_recordings_base AS
                WITH matched AS (
                    SELECT * FROM work.rec_direct
                    UNION ALL SELECT * FROM work.rec_spotify_xwalk
                    UNION ALL SELECT * FROM work.rec_isrc
                    UNION ALL SELECT * FROM work.rec_rg_track_resolved
                    UNION ALL SELECT * FROM work.rec_canonical_lookup
                    UNION ALL SELECT * FROM work.rec_artist_title_resolved
                    UNION ALL SELECT * FROM work.rec_canonical_unremastered
                ),
                ambig_raw AS (
                    SELECT local_recording_id, COUNT(DISTINCT recording_id) AS cand_count, 'multiple_recordings_in_rg' AS reason
                    FROM work.rec_rg_track_cands
                    WHERE local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_rg_track_resolved)
                    GROUP BY local_recording_id
                    UNION ALL
                    SELECT local_recording_id, COUNT(DISTINCT recording_id), 'multiple_artist_recordings'
                    FROM work.rec_artist_title_cands
                    WHERE local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_artist_title_resolved)
                    GROUP BY local_recording_id
                ),
                ambig AS (
                    SELECT
                        local_recording_id,
                        MAX(cand_count) AS cand_count,
                        array_to_string(list_sort(list_distinct(list(reason))), ';') AS reason
                    FROM ambig_raw
                    GROUP BY local_recording_id
                ),
                mbid_conflict AS (
                    SELECT DISTINCT local_recording_id FROM work.rec_mbid_check WHERE NOT artist_agrees
                )
                SELECT
                    sr.local_recording_id,
                    sr.local_artist_id,
                    sr.primary_local_album_id,
                    sr.listener_id,
                    sr.listener_index,
                    sr.recording_name AS source_recording_name,
                    sr.source_recording_mbid,
                    sr.source_spotify_uri,
                    sr.source_isrc,
                    sr.observed_dur_count,
                    sr.observed_mode_ms,
                    sr.observed_max_ms,
                    sr.qualifying_plays,
                    CASE
                        WHEN m.local_recording_id IS NOT NULL THEN 'matched'
                        WHEN ab.local_recording_id IS NOT NULL THEN 'ambiguous'
                        ELSE 'unresolved'
                    END AS status,
                    m.recording_id AS resolved_recording_id,
                    m.recording_mbid AS resolved_recording_mbid,
                    m.canonical_recording_mbid,
                    m.canonical_release_mbid,
                    m.mb_recording_name AS resolved_recording_name,
                    m.catalog_duration_ms,
                    CASE
                        WHEN m.local_recording_id IS NOT NULL THEN m.match_method
                        WHEN ab.local_recording_id IS NOT NULL THEN ab.reason
                        WHEN mc.local_recording_id IS NOT NULL THEN 'mbid_conflict_unresolved'
                        ELSE 'no_match'
                    END AS match_method,
                    COALESCE(m.confidence, 'none') AS confidence,
                    COALESCE(m.match_scope, 'none') AS match_scope,
                    COALESCE(ab.cand_count, CASE WHEN m.local_recording_id IS NOT NULL THEN 1 ELSE 0 END) AS candidate_count,
                    CASE
                        WHEN mc.local_recording_id IS NOT NULL AND m.local_recording_id IS NOT NULL THEN COALESCE(m.evidence_note, '') || ';source_mbid_conflict'
                        WHEN mc.local_recording_id IS NOT NULL THEN 'source_mbid_conflict'
                        ELSE m.evidence_note
                    END AS evidence_note
                FROM work.src_recordings sr
                LEFT JOIN matched m ON m.local_recording_id = sr.local_recording_id
                LEFT JOIN ambig ab ON ab.local_recording_id = sr.local_recording_id AND m.local_recording_id IS NULL
                LEFT JOIN mbid_conflict mc ON mc.local_recording_id = sr.local_recording_id;
                """
            )

            # =====================================================================
            # STAGE 4: MISSING-ALBUM RELEASE-GROUP MULTIPLICITY ANALYSIS (NON-DESTRUCTIVE!)
            # =====================================================================
            # For every resolved recording, measure how many official release groups and official
            # studio album/EP release groups contain it — NEVER assigning a played album when ambiguous!
            has_rg_sec = ("mb_core", "release_group_secondary_type_join") in existing_schemas
            has_rg_prim = ("mb_core", "release_group_primary_type") in existing_schemas
            sec_join = (
                """
                LEFT JOIN (
                    SELECT release_group,
                           BOOL_OR(secondary_type IN (1, 6, 7, 8, 9, 10)) AS is_secondary_non_studio
                    FROM mb_core.release_group_secondary_type_join
                    GROUP BY release_group
                ) rgsec ON rgsec.release_group = rg.id
                """
                if has_rg_sec
                else ""
            )
            sec_cond = "AND NOT COALESCE(rgsec.is_secondary_non_studio, FALSE)" if has_rg_sec else ""
            prim_join = "LEFT JOIN mb_core.release_group_primary_type rgpt ON rgpt.id = rg.type" if has_rg_prim else ""
            prim_cond = "rgpt.name IN ('Album', 'EP')" if has_rg_prim else "rg.type IN (1, 2)"
            off_join = "LEFT JOIN mb_core.release_status rs ON rs.id = rel.status" if has_release_status else ""
            off_cond = "COALESCE(rs.name, 'Official') = 'Official'" if has_release_status else "TRUE"

            con.execute(
                f"""
                CREATE TABLE work.rec_rg_appearances AS
                WITH resolved_rec_ids AS (
                    SELECT DISTINCT resolved_recording_id AS rec_id
                    FROM work.resolved_recordings_base
                    WHERE resolved_recording_id IS NOT NULL
                ),
                rec_rgs AS (
                    SELECT DISTINCT
                        t.recording AS rec_id,
                        rg.id AS rg_id,
                        rg.gid AS rg_mbid,
                        rg.name AS rg_name,
                        ({prim_cond} {sec_cond}) AS is_studio_album_or_ep
                    FROM mb_core.track t
                    JOIN mb_core.medium m ON m.id = t.medium
                    JOIN mb_core.release rel ON rel.id = m.release
                    JOIN mb_core.release_group rg ON rg.id = rel.release_group
                    {off_join}
                    {prim_join}
                    {sec_join}
                    WHERE t.recording IN (SELECT rec_id FROM resolved_rec_ids)
                      AND {off_cond}
                )
                SELECT
                    rec_id,
                    COUNT(DISTINCT rg_id) AS official_rg_count,
                    COUNT(DISTINCT CASE WHEN is_studio_album_or_ep THEN rg_id END) AS studio_album_rg_count,
                    CASE WHEN COUNT(DISTINCT rg_id) = 1 THEN MIN(rg_mbid) ELSE NULL END AS sole_official_rg_mbid,
                    CASE WHEN COUNT(DISTINCT rg_id) = 1 THEN MIN(rg_name) ELSE NULL END AS sole_official_rg_name,
                    CASE WHEN COUNT(DISTINCT CASE WHEN is_studio_album_or_ep THEN rg_id END) = 1
                         THEN MIN(CASE WHEN is_studio_album_or_ep THEN rg_mbid END) ELSE NULL END AS sole_studio_rg_mbid
                FROM rec_rgs
                GROUP BY rec_id;

                CREATE TABLE work.resolved_recordings AS
                SELECT
                    b.*,
                    COALESCE(app.official_rg_count, 0) AS official_release_group_count,
                    COALESCE(app.studio_album_rg_count, 0) AS studio_album_rg_count,
                    app.sole_official_rg_mbid,
                    app.sole_official_rg_name,
                    app.sole_studio_rg_mbid,
                    CASE
                        WHEN b.status <> 'matched' THEN 'unresolved_recording'
                        WHEN COALESCE(app.official_rg_count, 0) = 0 THEN 'no_official_release_group'
                        WHEN app.official_rg_count = 1 THEN 'single_official_release_group'
                        WHEN app.studio_album_rg_count = 1 THEN 'single_studio_album_plus_other_releases'
                        WHEN app.studio_album_rg_count > 1 THEN 'multiple_studio_albums'
                        ELSE 'multiple_non_album_releases'
                    END AS album_multiplicity_class
                FROM work.resolved_recordings_base b
                LEFT JOIN work.rec_rg_appearances app ON app.rec_id = b.resolved_recording_id;
                """
            )

            # =====================================================================
            # STAGE 5: UNIFIED TRACK RESOLUTION & AMBIGUOUS CANDIDATES LOG
            # =====================================================================
            con.execute(
                """
                CREATE TABLE work.resolved_tracks AS
                SELECT
                    st.local_track_id,
                    st.local_artist_id,
                    st.local_album_id,
                    st.local_recording_id,
                    st.listener_id,
                    st.listener_index,
                    st.track_name AS source_track_name,
                    st.album_is_placeholder,
                    st.qualifying_plays,
                    st.observed_ms_total,
                    st.estimated_ms_total,
                    st.unknown_duration_plays,
                    ra.status AS artist_status,
                    ra.resolved_artist_mbid,
                    ra.resolved_artist_name,
                    ra.match_method AS artist_match_method,
                    ralb.status AS album_status,
                    ralb.resolved_release_mbid,
                    ralb.resolved_release_group_mbid,
                    ralb.match_scope AS album_match_scope,
                    rr.status AS recording_status,
                    rr.resolved_recording_mbid,
                    rr.canonical_recording_mbid,
                    rr.canonical_release_mbid,
                    rr.catalog_duration_ms,
                    rr.match_method AS recording_match_method,
                    rr.confidence AS recording_confidence,
                    rr.match_scope AS recording_match_scope,
                    rr.official_release_group_count,
                    rr.studio_album_rg_count,
                    rr.sole_official_rg_mbid,
                    rr.album_multiplicity_class,
                    CASE
                        WHEN NOT st.album_is_placeholder THEN 'source_provided'
                        WHEN rr.status <> 'matched' THEN 'unresolved'
                        WHEN rr.official_release_group_count = 1 THEN 'inferred_single_release_group_candidate'
                        ELSE 'ambiguous_multi_release_group_unassigned'
                    END AS missing_album_attribution_status
                FROM work.src_tracks st
                JOIN work.resolved_artists ra ON ra.local_artist_id = st.local_artist_id
                JOIN work.resolved_albums ralb ON ralb.local_album_id = st.local_album_id
                JOIN work.resolved_recordings rr ON rr.local_recording_id = st.local_recording_id;

                -- Ambiguous candidates table (capped at top 10 per entity for auditability)
                CREATE TABLE work.ambiguous_candidates AS
                WITH art_ambig AS (
                    SELECT
                        'artist' AS entity_type,
                        local_artist_id AS local_entity_id,
                        artist_mbid AS candidate_mbid,
                        mb_artist_name AS candidate_name,
                        disambiguation AS candidate_detail,
                        total_hits AS corroboration_score,
                        ROW_NUMBER() OVER (PARTITION BY local_artist_id ORDER BY total_hits DESC, artist_mbid) AS rank_num
                    FROM work.homonym_scores
                    WHERE local_artist_id NOT IN (SELECT local_artist_id FROM work.artist_homonym_resolved)
                ),
                alb_ambig AS (
                    SELECT
                        'album' AS entity_type,
                        local_album_id AS local_entity_id,
                        release_group_mbid AS candidate_mbid,
                        rg_name AS candidate_name,
                        'rg_primary_type=' || COALESCE(CAST(primary_type_id AS VARCHAR), 'null') AS candidate_detail,
                        CAST(0 AS BIGINT) AS corroboration_score,
                        ROW_NUMBER() OVER (PARTITION BY local_album_id ORDER BY release_group_mbid) AS rank_num
                    FROM work.album_rg_exact_cands
                    WHERE cand_count > 1 AND local_album_id NOT IN (SELECT local_album_id FROM work.album_rg_multi_resolved)
                ),
                rec_ambig AS (
                    SELECT
                        'recording' AS entity_type,
                        local_recording_id AS local_entity_id,
                        recording_mbid AS candidate_mbid,
                        mb_recording_name AS candidate_name,
                        'catalog_ms=' || COALESCE(CAST(catalog_duration_ms AS VARCHAR), 'null')
                            || ';dur_diff_ms=' || COALESCE(CAST(dur_diff_ms AS VARCHAR), 'null') AS candidate_detail,
                        CAST(0 AS BIGINT) AS corroboration_score,
                        ROW_NUMBER() OVER (PARTITION BY local_recording_id ORDER BY COALESCE(dur_diff_ms, 999999999), recording_mbid) AS rank_num
                    FROM work.rec_artist_title_cands
                    WHERE local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_artist_title_resolved)
                )
                SELECT entity_type, local_entity_id, candidate_mbid, candidate_name, candidate_detail, corroboration_score, rank_num
                FROM art_ambig WHERE rank_num <= 10
                UNION ALL
                SELECT entity_type, local_entity_id, candidate_mbid, candidate_name, candidate_detail, corroboration_score, rank_num
                FROM alb_ambig WHERE rank_num <= 10
                UNION ALL
                SELECT entity_type, local_entity_id, candidate_mbid, candidate_name, candidate_detail, corroboration_score, rank_num
                FROM rec_ambig WHERE rank_num <= 10;
                """
            )
            t_rec_elapsed = round(time.monotonic() - t_rec, 2)

            # Enforce strict 1-to-1 entity uniqueness and analytical conservation BEFORE publishing
            conservation = _verify_resolution_invariants(con, source_totals)

            # Stream private Parquet artifacts directly from DuckDB (zero Python full-table copy!)
            exports = [
                ("resolved_artists", "resolved_artists.parquet"),
                ("resolved_albums", "resolved_albums.parquet"),
                ("resolved_recordings", "resolved_recordings.parquet"),
                ("resolved_tracks", "resolved_tracks.parquet"),
                ("ambiguous_candidates", "ambiguous_candidates.parquet"),
                ("source_summary", "source_summary.parquet"),
            ]
            counts: dict[str, int] = {}
            for tbl_name, fname in exports:
                counts[tbl_name] = _copy_table_to_parquet(con, f"work.{tbl_name}", staging_dir / fname)

            # Aggregate summary (strictly anonymous — zero private names!)
            art_summary = dict(
                con.execute("SELECT status, COUNT(*) FROM work.resolved_artists GROUP BY status").fetchall()
            )
            alb_summary = dict(
                con.execute("SELECT status, COUNT(*) FROM work.resolved_albums GROUP BY status").fetchall()
            )
            rec_summary = dict(
                con.execute("SELECT status, COUNT(*) FROM work.resolved_recordings GROUP BY status").fetchall()
            )

        peak_rss_bytes = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        peak_rss_mib = (
            round(peak_rss_bytes / (1024 * 1024), 1)
            if os.uname().sysname == "Darwin"
            else round(peak_rss_bytes / 1024, 1)
        )

        manifest = finalize_generation(
            out_p,
            gen_id,
            staging_dir,
            snapshot_id=snapshot_id,
            snapshot_manifest_sha256=snap_manifest_sha,
            source_history_path=history_p,
            source_history_sha256=source_history_sha,
            output_filenames=[fname for _, fname in exports],
            row_counts=counts,
            conservation=conservation,
            extra={
                "artist_status": art_summary,
                "album_status": alb_summary,
                "recording_status": rec_summary,
                "timings_seconds": {
                    "artists": t_art_elapsed,
                    "albums": t_alb_elapsed,
                    "recordings_and_tracks": t_rec_elapsed,
                    "total": round(time.monotonic() - t0, 2),
                },
                "peak_rss_mib": peak_rss_mib,
            },
        )
        return manifest
    except BaseException:
        abort_staging_generation(staging_dir)
        raise
