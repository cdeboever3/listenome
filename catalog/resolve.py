"""Local, provider-independent entity resolution against the MusicBrainz reference catalog.

Architecture:
- Stage separation: candidate generation -> unified evidence evaluation -> final assignment.
- Explicit states: `verified`, `probable`, `ambiguous`, `conflicting`, `unresolved`
  (plus `missing_source_album` for unnamed placeholder albums without an album MBID).
- Separate identity layers: exact entity MBID, editorial GID redirect provenance,
  canonical representative MBID (strictly from `mb_canonical`), and non-destructive
  inferred missing-album release-group hypothesis.
- Strong-identifier reconciliation: collects ALL applicable strong identifiers (MBID,
  Spotify crosswalk, ISRC) before assigning verified confidence and abstains (`conflicting`)
  whenever independently supported identifiers disagree.
- Conservative artist/credit & version handling: never lets homonym name equality override a
  contradictory artist identity, keeps solo artists separate from multi-artist collaborations,
  enforces artist-confidence ceilings on child entities, requires recording AND track version
  agreement, requires complete canonical-family agreement across competing candidates, and
  requires >=3 strict-majority full-play observations before duration disambiguation.
- Enforces strict 1-to-1 entity uniqueness, exact analytical conservation invariants,
  owner-only private DuckDB spill containment, physical private-root containment, and
  atomic catalog-fingerprint-bound generations.
"""

from __future__ import annotations

import gzip
import json
import os
import resource
import time
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Sequence

import duckdb
import pyarrow as pa

from .duckdb_runtime import DuckDBLimits, open_private_duckdb
from .generations import abort_staging_generation, begin_staging_generation, finalize_generation
from .history_subset import validate_history_listener_scope
from .normalize import (
    canonical_token,
    combined_canonical_lookup,
    extract_spotify_track_id,
    fold_text,
    script_bucket,
    strip_benign_remaster_suffix,
    valid_mbid,
    version_qualifiers,
)
from .storage import (
    LocalCatalogStore,
    compute_catalog_fingerprint,
    ensure_not_inside_repo,
    ensure_safe_contained_path,
    sha256_file,
    validate_disjoint_roots,
)

# Secondary release-group types that are NOT primary studio albums/EPs (resolved by name from MB tables)
_NON_STUDIO_SECONDARY_TYPES = (
    "compilation",
    "soundtrack",
    "spokenword",
    "interview",
    "audiobook",
    "audio drama",
    "live",
    "remix",
    "dj-mix",
    "mixtape/street",
    "demo",
    "field recording",
)


def _load_history_json(history_path: Path) -> dict[str, Any]:
    if str(history_path).endswith(".gz"):
        with gzip.open(history_path, "rt", encoding="utf-8") as fh:
            return json.load(fh)
    return json.loads(history_path.read_text(encoding="utf-8"))


def _supported_observed_length(
    observations: list[tuple[int, str]],
) -> tuple[int, int | None, int | None, bool]:
    """Compute conservative supported observed length mirroring Listenome M2 `reconcile.ts` policy.

    Requirements:
    - Excludes plays marked `partial` and durations outside [30s, 1h].
    - Requires at least 3 observations matching the exact mode itself (`top_cnt >= 3`) AND
      a strict majority (`top_cnt * 2 > n`), AND mode not contradicted by a longer play
      (`top_ms >= 0.95 * max_ms`).
    - `has_full_play_evidence` is True ONLY when at least 3 observations matching the mode
      carry `completion == 'likely'` (verified full-play evidence). Where reliable full-play
      evidence is unavailable, ambiguous playback durations cannot establish exact recording identity.

    Returns `(eligible_count, supported_mode_ms_or_None, max_observed_ms_or_None, has_full_play_evidence)`.
    """
    eligible = [(ms, comp) for ms, comp in observations if comp != "partial" and 30_000 <= ms <= 3_600_000]
    if not eligible:
        return 0, None, None, False
    n = len(eligible)
    max_ms = max(ms for ms, _ in eligible)
    counts = Counter(ms for ms, _ in eligible)
    top_ms, top_cnt = counts.most_common(1)[0]
    if top_cnt >= 3 and top_cnt * 2 > n and top_ms >= 0.95 * max_ms:
        likely_mode_cnt = sum(1 for ms, comp in eligible if ms == top_ms and comp == "likely")
        return n, top_ms, max_ms, (likely_mode_cnt >= 3)
    return n, None, max_ms, False


def _qualifier_bucket(title: str, folded: str, unrem: str, vquals: frozenset[str]) -> str:
    if vquals:
        return "distinct_version_qualifier"
    if unrem and unrem != folded:
        return "remaster_suffix"
    return "plain"


def _provider_label(providers: set[str]) -> str:
    if not providers:
        return "none"
    if len(providers) == 1:
        return next(iter(providers))
    return "cross_provider"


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

    track_plays: Counter[str] = Counter()
    track_obs_ms_total: Counter[str] = Counter()
    track_est_ms_total: Counter[str] = Counter()
    track_unk_dur_plays: Counter[str] = Counter()
    rec_obs_durations: dict[str, list[tuple[int, str]]] = defaultdict(list)
    artist_owner_fallback: dict[str, str] = {}
    track_providers: dict[str, set[str]] = defaultdict(set)
    artist_providers: dict[str, set[str]] = defaultdict(set)
    album_providers: dict[str, set[str]] = defaultdict(set)
    rec_providers: dict[str, set[str]] = defaultdict(set)

    def _empty_totals() -> dict[str, int]:
        return {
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

    per_listener_totals: dict[int, dict[str, int]] = {idx + 1: _empty_totals() for idx in range(len(listeners))}

    for row in rows:
        # [atMs, trackIdx, ms, method, qualifies, completion, refs, evidence, alternateTrackIds]
        _at_ms, tidx, ms, method, qualifies, completion, refs, _ev, *_rest = row
        imp_idx = int(refs[0].split(":", 1)[0]) if refs else 0
        lid = imp_to_listener[imp_idx] if imp_to_listener else ""
        li = listener_idx_map.get(lid, 0)
        lt = per_listener_totals.setdefault(li, _empty_totals())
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
        albid = t["albumId"]
        rid = t["recordingId"]
        if aid not in artist_owner_fallback and lid:
            artist_owner_fallback[aid] = lid
        for ref in refs or ():
            r_imp = int(ref.split(":", 1)[0])
            if 0 <= r_imp < len(imp_to_provider):
                prov = imp_to_provider[r_imp]
                track_providers[tid].add(prov)
                artist_providers[aid].add(prov)
                album_providers[albid].add(prov)
                rec_providers[rid].add(prov)
        track_plays[tid] += 1
        if ms is None:
            track_unk_dur_plays[tid] += 1
        elif method:
            track_est_ms_total[tid] += int(ms)
        else:
            ms_int = int(ms)
            track_obs_ms_total[tid] += ms_int
            rec_obs_durations[rid].append((ms_int, str(completion or "unknown")))

    # Conservative supported duration summary per recording
    rec_dur_summary: dict[str, tuple[int, int | None, int | None, bool]] = {
        rid: _supported_observed_length(obs) for rid, obs in rec_obs_durations.items()
    }

    # Build artists table
    artist_rows = []
    artist_map: dict[str, dict[str, Any]] = {}
    for a in artists_raw:
        ids = a.get("identifiers") or {}
        lid = a.get("ownerId") or artist_owner_fallback.get(a["id"]) or ""
        name = a["name"]
        rec = {
            "local_artist_id": a["id"],
            "listener_id": lid,
            "listener_index": listener_idx_map.get(lid, 0),
            "provider_scope": _provider_label(artist_providers.get(a["id"], set())),
            "script_bucket": script_bucket(name),
            "artist_name": name,
            "artist_folded": fold_text(name),
            "artist_canonical_token": canonical_token(name),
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
        unrem = strip_benign_remaster_suffix(name)
        vquals = version_qualifiers(name)
        is_placeholder = (not folded) or (folded == "unknown album")
        rec = {
            "local_album_id": alb["id"],
            "local_artist_id": alb["artistId"],
            "listener_id": a_info.get("listener_id", ""),
            "listener_index": a_info.get("listener_index", 0),
            "provider_scope": _provider_label(album_providers.get(alb["id"], set())),
            "script_bucket": script_bucket(name),
            "qualifier_bucket": _qualifier_bucket(name, folded, unrem, vquals),
            "album_name": name,
            "album_folded": folded,
            "album_unremastered_folded": unrem,
            "album_version_qualifiers": "|".join(sorted(vquals)),
            "is_placeholder": is_placeholder,
            "source_album_mbid": valid_mbid(ids.get("musicbrainz")),
            "source_album_spotify_id": ids.get("spotify"),
        }
        album_rows.append(rec)
        album_map[alb["id"]] = rec

    # Build recordings table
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
        vquals = version_qualifiers(title)
        a_name = a_info.get("artist_name", "")
        n_obs, supported_ms, max_ms, has_full_play = rec_dur_summary.get(r["id"], (0, None, None, False))
        linked_albums = rec_to_albums.get(r["id"], [])
        named_albums = [aid for aid in linked_albums if not album_map.get(aid, {}).get("is_placeholder", True)]
        primary_album_id = (
            named_albums[0]
            if len(set(named_albums)) == 1
            else (linked_albums[0] if len(set(linked_albums)) == 1 else None)
        )
        recording_rows.append(
            {
                "local_recording_id": r["id"],
                "local_artist_id": r["artistId"],
                "primary_local_album_id": primary_album_id,
                "listener_id": a_info.get("listener_id", ""),
                "listener_index": a_info.get("listener_index", 0),
                "provider_scope": _provider_label(rec_providers.get(r["id"], set())),
                "script_bucket": script_bucket(f"{a_name} {title}"),
                "qualifier_bucket": _qualifier_bucket(title, folded, unrem, vquals),
                "recording_name": title,
                "recording_folded": folded,
                "recording_unremastered_folded": unrem,
                "recording_canonical_token": canonical_token(title),
                "recording_unremastered_canonical_token": canonical_token(unrem) if unrem != folded else "",
                "version_qualifiers": "|".join(sorted(vquals)),
                "combined_lookup": combined_canonical_lookup(a_name, title),
                "combined_lookup_unremastered": combined_canonical_lookup(a_name, unrem) if unrem != folded else "",
                "source_recording_mbid": valid_mbid(ids.get("musicbrainz")),
                "source_spotify_uri": ids.get("spotify"),
                "source_spotify_track_id": extract_spotify_track_id(ids.get("spotify")),
                "source_isrc": ids.get("isrc"),
                "source_duration_ms": r.get("durationMs"),
                "observed_dur_count": n_obs,
                "supported_observed_length_ms": supported_ms,
                "observed_max_ms": max_ms,
                "has_full_play_evidence": has_full_play,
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
                "provider_scope": _provider_label(track_providers.get(t["id"], set())),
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
        ("provider_scope", pa.string()),
        ("script_bucket", pa.string()),
        ("artist_name", pa.string()),
        ("artist_folded", pa.string()),
        ("artist_canonical_token", pa.string()),
        ("source_artist_mbid", pa.string()),
        ("source_artist_spotify_id", pa.string()),
    ])
    album_schema = pa.schema([
        ("local_album_id", pa.string()),
        ("local_artist_id", pa.string()),
        ("listener_id", pa.string()),
        ("listener_index", pa.int32()),
        ("provider_scope", pa.string()),
        ("script_bucket", pa.string()),
        ("qualifier_bucket", pa.string()),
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
        ("provider_scope", pa.string()),
        ("script_bucket", pa.string()),
        ("qualifier_bucket", pa.string()),
        ("recording_name", pa.string()),
        ("recording_folded", pa.string()),
        ("recording_unremastered_folded", pa.string()),
        ("recording_canonical_token", pa.string()),
        ("recording_unremastered_canonical_token", pa.string()),
        ("version_qualifiers", pa.string()),
        ("combined_lookup", pa.string()),
        ("combined_lookup_unremastered", pa.string()),
        ("source_recording_mbid", pa.string()),
        ("source_spotify_uri", pa.string()),
        ("source_spotify_track_id", pa.string()),
        ("source_isrc", pa.string()),
        ("source_duration_ms", pa.int64()),
        ("observed_dur_count", pa.int32()),
        ("supported_observed_length_ms", pa.int64()),
        ("observed_max_ms", pa.int64()),
        ("has_full_play_evidence", pa.bool_()),
        ("qualifying_plays", pa.int64()),
    ])
    track_schema = pa.schema([
        ("local_track_id", pa.string()),
        ("local_artist_id", pa.string()),
        ("local_album_id", pa.string()),
        ("local_recording_id", pa.string()),
        ("listener_id", pa.string()),
        ("listener_index", pa.int32()),
        ("provider_scope", pa.string()),
        ("track_name", pa.string()),
        ("track_folded", pa.string()),
        ("album_is_placeholder", pa.bool_()),
        ("qualifying_plays", pa.int64()),
        ("observed_ms_total", pa.int64()),
        ("estimated_ms_total", pa.int64()),
        ("unknown_duration_plays", pa.int64()),
    ])

    summary_rows = [{"listener_index": li, **vals} for li, vals in sorted(per_listener_totals.items())]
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
        for k in _empty_totals()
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
    """SQL expression matching Listenome's fold_text() normalization."""
    return (
        f"trim(regexp_replace("
        f"regexp_replace("
        f"regexp_replace(lower(nfc_normalize(COALESCE({col}, ''))), '[‘’ʼ′`]', '''', 'g'), "
        f"'[‐‑‒–—―−]', '-', 'g'), "
        f"'\\s+', ' ', 'g'))"
    )


def _sql_version_qualifiers(col: str) -> str:
    """Extract sorted pipe-delimited distinct musical version qualifiers in SQL.

    Strips internal whitespace (e.g. 'radio edit' -> 'radioedit', 'a cappella' -> 'acappella')
    to match Python `normalize.version_qualifiers()` identically.
    """
    return (
        f"array_to_string(list_sort(list_distinct(list_transform("
        f"regexp_extract_all(lower(COALESCE({col}, '')), "
        f"'\\b(live|remix|acoustic|unplugged|demo|instrumental|karaoke|a\\s*cappella|acapella|radio\\s+edit|dub|extended\\s+mix|club\\s+mix|reprise|commentary)\\b'), "
        f"lambda x: regexp_replace(x, '\\s+', '', 'g')"
        f"))), '|')"
    )


def _sql_comment_has_distinct_version(col: str) -> str:
    """Detect MusicBrainz recording disambiguation comments marking materially distinct versions.

    Used to prevent plain-title studio tracks from silently matching or collapsing with
    comment-tagged live performances, remixes, demos, acoustic versions, or alternate takes.
    """
    return (
        f"regexp_matches(lower(COALESCE({col}, '')), "
        f"'\\b(live|remix|acoustic|unplugged|demo|instrumental|karaoke|a\\s*cappella|acapella|"
        f"radio\\s+edit|dub|extended\\s+mix|club\\s+mix|reprise|commentary|"
        f"alternate\\s+take|outtake|rehearsal)\\b')"
    )


def _copy_table_to_parquet(con: duckdb.DuckDBPyConnection, sql_table: str, dest: Path) -> int:
    """Stream DuckDB table directly to ZSTD Parquet without materializing in Python memory."""
    if dest.is_symlink() or dest.parent.is_symlink():
        raise ValueError(f"Refusing symlinked Parquet output destination: {dest}")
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


def _run_resolution_pipeline(
    con: duckdb.DuckDBPyConnection,
    src_tables: dict[str, pa.Table],
    source_totals: dict[str, int],
) -> tuple[dict[str, float], dict[str, Any]]:
    """Execute staged candidate generation -> unified evidence evaluation -> assignment inside `work`."""
    con.execute("ATTACH ':memory:' AS work;")
    con.execute("USE cat;")

    # Register exact upstream MetaBrainz token normalization UDF for independent field verification
    con.create_function(
        "mb_canonical_token",
        lambda s: canonical_token(s) if s is not None else "",
        [str],
        str,
    )

    for name, tbl in src_tables.items():
        con.register(f"_arrow_{name}", tbl)
        con.execute(f"CREATE TABLE work.{name} AS SELECT * FROM _arrow_{name};")

    existing_schemas = {
        (r[0], r[1])
        for r in con.execute(
            "SELECT table_schema, table_name FROM information_schema.tables WHERE table_catalog = 'cat'"
        ).fetchall()
    }
    has_canonical = ("mb_canonical", "canonical_musicbrainz_data") in existing_schemas
    has_canon_rec_redir = ("mb_canonical", "canonical_recording_redirect") in existing_schemas
    has_canon_rel_redir = ("mb_canonical", "canonical_release_redirect") in existing_schemas
    has_canon_rel_rg_col = False
    if has_canon_rel_redir:
        crr_cols = {
            r[0]
            for r in con.execute(
                "SELECT column_name FROM information_schema.columns "
                "WHERE table_catalog = 'cat' AND table_schema = 'mb_canonical' AND table_name = 'canonical_release_redirect'"
            ).fetchall()
        }
        has_canon_rel_rg_col = "release_group_mbid" in crr_cols

    has_spotify_xwalk = ("ref", "spotify_crosswalks") in existing_schemas
    has_isrc = ("mb_core", "isrc") in existing_schemas
    has_artist_alias = ("mb_core", "artist_alias") in existing_schemas
    has_track_gid_redirect = ("mb_core", "track_gid_redirect") in existing_schemas
    has_release_status = ("mb_core", "release_status") in existing_schemas
    has_rg_sec_join = ("mb_core", "release_group_secondary_type_join") in existing_schemas
    has_rg_sec_type = ("mb_core", "release_group_secondary_type") in existing_schemas
    has_rg_prim = ("mb_core", "release_group_primary_type") in existing_schemas

    def _materialize_true_canon(src_tbl: str, mbid_col: str, dest_tbl: str) -> None:
        """Resolve true canonical family strictly from `mb_canonical` for a candidate MBID set.

        Upstream `canonical_recording_redirect` omits self-mappings for recordings that are
        already canonical representatives in `canonical_musicbrainz_data`. Combining both
        tables resolves canonical family membership without fabricating uncataloged families.
        """
        if not (has_canon_rec_redir or has_canonical):
            con.execute(
                f"""
                CREATE OR REPLACE TABLE work.{dest_tbl} (
                    recording_mbid VARCHAR,
                    canonical_recording_mbid VARCHAR,
                    canonical_release_mbid VARCHAR
                );
                """
            )
            return
        crr_join = (
            "LEFT JOIN mb_canonical.canonical_recording_redirect crr ON crr.recording_mbid = n.recording_mbid"
            if has_canon_rec_redir
            else ""
        )
        cmd_cte = (
            """
            , cmd_hits AS (
                SELECT recording_mbid, MIN(release_mbid) AS canonical_release_mbid
                FROM mb_canonical.canonical_musicbrainz_data
                WHERE recording_mbid IN (SELECT recording_mbid FROM needed)
                GROUP BY recording_mbid
            )
            """
            if has_canonical
            else ""
        )
        cmd_join = "LEFT JOIN cmd_hits cmd ON cmd.recording_mbid = n.recording_mbid" if has_canonical else ""
        if has_canon_rec_redir and has_canonical:
            canon_rec_expr_local = "COALESCE(crr.canonical_recording_mbid, CASE WHEN cmd.recording_mbid IS NOT NULL THEN n.recording_mbid ELSE NULL END)"
            canon_rel_expr_local = "COALESCE(crr.canonical_release_mbid, cmd.canonical_release_mbid)"
        elif has_canon_rec_redir:
            canon_rec_expr_local = "crr.canonical_recording_mbid"
            canon_rel_expr_local = "crr.canonical_release_mbid"
        else:
            canon_rec_expr_local = "CASE WHEN cmd.recording_mbid IS NOT NULL THEN n.recording_mbid ELSE NULL END"
            canon_rel_expr_local = "cmd.canonical_release_mbid"

        con.execute(
            f"""
            CREATE OR REPLACE TABLE work.{dest_tbl} AS
            WITH needed AS (
                SELECT DISTINCT {mbid_col} AS recording_mbid
                FROM work.{src_tbl}
                WHERE {mbid_col} IS NOT NULL
            )
            {cmd_cte}
            SELECT
                n.recording_mbid,
                {canon_rec_expr_local} AS canonical_recording_mbid,
                {canon_rel_expr_local} AS canonical_release_mbid
            FROM needed n
            {crr_join}
            {cmd_join};
            """
        )

    # =========================================================================
    # STAGE 0: PRE-RESOLVE IMPORTED RECORDING/TRACK MBIDS ONCE (LOW-MEMORY SEMI-JOIN)
    # Scans mb_core.recording and mb_core.track once against the distinct imported MBIDs
    # so Stages 1 and 3 never re-scan 100M-row track tables with LEFT JOIN COALESCE.
    # =========================================================================
    con.execute(
        """
        CREATE TABLE work.needed_src_rec_mbids AS
        SELECT DISTINCT source_recording_mbid AS mbid
        FROM work.src_recordings
        WHERE source_recording_mbid IS NOT NULL;

        CREATE TABLE work.src_mbid_rec_direct AS
        SELECT
            r.gid AS source_mbid,
            'recording' AS mbid_namespace,
            r.id AS recording_id,
            r.gid AS recording_mbid,
            CAST(NULL AS VARCHAR) AS editorial_redirect_from_mbid,
            r.name AS mb_recording_name,
            r.length AS catalog_duration_ms,
            r.artist_credit AS mb_artist_credit
        FROM mb_core.recording r
        WHERE r.gid IN (SELECT mbid FROM work.needed_src_rec_mbids);

        CREATE TABLE work.src_mbid_rec_redir_ids AS
        SELECT rgr.gid AS source_mbid, rgr.new_id
        FROM mb_core.recording_gid_redirect rgr
        WHERE rgr.gid IN (
            SELECT mbid FROM work.needed_src_rec_mbids
            WHERE mbid NOT IN (SELECT source_mbid FROM work.src_mbid_rec_direct)
        );

        CREATE TABLE work.src_mbid_rec_hits AS
        SELECT * FROM work.src_mbid_rec_direct
        UNION ALL
        SELECT
            rr.source_mbid,
            'recording_redirect' AS mbid_namespace,
            r.id AS recording_id,
            r.gid AS recording_mbid,
            rr.source_mbid AS editorial_redirect_from_mbid,
            r.name AS mb_recording_name,
            r.length AS catalog_duration_ms,
            r.artist_credit AS mb_artist_credit
        FROM work.src_mbid_rec_redir_ids rr
        JOIN mb_core.recording r ON r.id = rr.new_id;

        CREATE TABLE work.src_mbid_track_direct AS
        SELECT
            t.gid AS source_mbid,
            'release_track' AS mbid_namespace,
            t.gid AS resolved_track_mbid,
            CAST(NULL AS VARCHAR) AS editorial_redirect_from_mbid,
            t.name AS mb_track_name,
            t.length AS mb_track_length,
            t.recording AS recording_id,
            t.medium AS medium_id
        FROM mb_core.track t
        WHERE t.gid IN (
            SELECT mbid FROM work.needed_src_rec_mbids
            WHERE mbid NOT IN (SELECT source_mbid FROM work.src_mbid_rec_hits)
        );
        """
    )
    if has_track_gid_redirect:
        con.execute(
            """
            CREATE TABLE work.src_mbid_track_redir_ids AS
            SELECT tgr.gid AS source_mbid, tgr.new_id
            FROM mb_core.track_gid_redirect tgr
            WHERE tgr.gid IN (
                SELECT mbid FROM work.needed_src_rec_mbids
                WHERE mbid NOT IN (SELECT source_mbid FROM work.src_mbid_rec_hits)
                  AND mbid NOT IN (SELECT source_mbid FROM work.src_mbid_track_direct)
            );

            CREATE TABLE work.src_mbid_track_raw AS
            SELECT * FROM work.src_mbid_track_direct
            UNION ALL
            SELECT
                tr.source_mbid,
                'release_track_redirect' AS mbid_namespace,
                t.gid AS resolved_track_mbid,
                tr.source_mbid AS editorial_redirect_from_mbid,
                t.name AS mb_track_name,
                t.length AS mb_track_length,
                t.recording AS recording_id,
                t.medium AS medium_id
            FROM work.src_mbid_track_redir_ids tr
            JOIN mb_core.track t ON t.id = tr.new_id;
            """
        )
    else:
        con.execute("CREATE TABLE work.src_mbid_track_raw AS SELECT * FROM work.src_mbid_track_direct;")

    # Enrich the tiny (<=30k) track hit table with recording, medium, release, release_group once
    con.execute(
        """
        CREATE TABLE work.src_mbid_track_hits AS
        WITH recs AS (
            SELECT id, gid, name, length, artist_credit
            FROM mb_core.recording
            WHERE id IN (SELECT DISTINCT recording_id FROM work.src_mbid_track_raw)
        ),
        meds AS (
            SELECT id, release
            FROM mb_core.medium
            WHERE id IN (SELECT DISTINCT medium_id FROM work.src_mbid_track_raw)
        ),
        rels AS (
            SELECT id, name, release_group
            FROM mb_core.release
            WHERE id IN (SELECT DISTINCT release FROM meds)
        ),
        rgs AS (
            SELECT id, name
            FROM mb_core.release_group
            WHERE id IN (SELECT DISTINCT release_group FROM rels)
        )
        SELECT
            tr.source_mbid,
            tr.mbid_namespace,
            tr.resolved_track_mbid,
            tr.editorial_redirect_from_mbid,
            tr.mb_track_name,
            tr.mb_track_length,
            rec.id AS recording_id,
            rec.gid AS recording_mbid,
            rec.name AS mb_recording_name,
            COALESCE(rec.length, tr.mb_track_length) AS catalog_duration_ms,
            rec.artist_credit AS mb_artist_credit,
            med.release AS track_release_id,
            rel.name AS track_release_name,
            rel.release_group AS track_rg_id,
            rg.name AS track_rg_name
        FROM work.src_mbid_track_raw tr
        JOIN recs rec ON rec.id = tr.recording_id
        JOIN meds med ON med.id = tr.medium_id
        JOIN rels rel ON rel.id = med.release
        JOIN rgs rg ON rg.id = rel.release_group;
        """
    )

    # =========================================================================
    # STAGE 1: ARTIST RESOLUTION
    # Unified strong-identifier evaluation (MBID + Spotify crosswalk + homonym entity cross-check)
    # =========================================================================
    t_art = time.monotonic()
    alias_check_sql = (
        f"""
        OR EXISTS (
            SELECT 1 FROM mb_core.artist_alias aa
            WHERE aa.artist = COALESCE(a_dir.id, a_red.id)
              AND {_sql_fold('aa.name')} = sa.artist_folded
        )
        """
        if has_artist_alias
        else ""
    )

    # 1a. Evaluate direct artist MBID (exact & editorial GID redirect) WITH name/alias/credit check
    # AND homonym cross-check against title-consistent child album, recording, and release-track MBIDs.
    # Single stray homonym scrobbles do not veto an overwhelmingly corroborated artist (>=5 matching
    # child entities AND >=10x entity and play dominance), while genuinely wrong or mixed homonym
    # artist MBIDs still abstain as `conflicting`.
    con.execute(
        f"""
        CREATE TABLE work.artist_child_homonym_mbids AS
        WITH alb_plays AS (
            SELECT local_album_id, COALESCE(SUM(qualifying_plays), 0) AS plays
            FROM work.src_tracks
            GROUP BY local_album_id
        ),
        child_rel AS (
            SELECT
                alb.local_artist_id,
                'alb:' || alb.local_album_id AS child_entity_key,
                COALESCE(ap.plays, 0) AS child_plays,
                acn.artist AS child_artist_id,
                a.gid AS child_artist_mbid,
                a.name AS child_artist_name
            FROM work.src_albums alb
            JOIN work.src_artists sa ON sa.local_artist_id = alb.local_artist_id
            LEFT JOIN alb_plays ap ON ap.local_album_id = alb.local_album_id
            LEFT JOIN mb_core.release rel_dir ON alb.source_album_mbid = rel_dir.gid
            LEFT JOIN mb_core.release_gid_redirect rgr ON rel_dir.id IS NULL AND alb.source_album_mbid = rgr.gid
            LEFT JOIN mb_core.release rel_red ON rel_red.id = rgr.new_id
            JOIN mb_core.release_group rg ON rg.id = COALESCE(rel_dir.release_group, rel_red.release_group)
            JOIN mb_core.artist_credit ac ON ac.id = COALESCE(rel_dir.artist_credit, rel_red.artist_credit)
            JOIN mb_core.artist_credit_name acn ON acn.artist_credit = ac.id
            JOIN mb_core.artist a ON a.id = acn.artist
            WHERE alb.source_album_mbid IS NOT NULL
              AND (rel_dir.id IS NOT NULL OR rel_red.id IS NOT NULL)
              AND NOT alb.is_placeholder
              AND (
                  alb.album_folded = {_sql_fold('COALESCE(rel_dir.name, rel_red.name)')}
                  OR alb.album_folded = {_sql_fold('rg.name')}
              )
              AND sa.artist_folded <> ''
              AND sa.artist_folded = {_sql_fold('ac.name')}
        ),
        child_rec AS (
            SELECT
                sr.local_artist_id,
                'rec:' || sr.local_recording_id AS child_entity_key,
                COALESCE(sr.qualifying_plays, 0) AS child_plays,
                acn.artist AS child_artist_id,
                a.gid AS child_artist_mbid,
                a.name AS child_artist_name
            FROM work.src_recordings sr
            JOIN work.src_artists sa ON sa.local_artist_id = sr.local_artist_id
            JOIN work.src_mbid_rec_hits rh ON rh.source_mbid = sr.source_recording_mbid
            JOIN mb_core.artist_credit ac ON ac.id = rh.mb_artist_credit
            JOIN mb_core.artist_credit_name acn ON acn.artist_credit = ac.id
            JOIN mb_core.artist a ON a.id = acn.artist
            WHERE (
                  sr.recording_folded = {_sql_fold('rh.mb_recording_name')}
                  OR (
                      sr.recording_unremastered_folded <> ''
                      AND sr.recording_unremastered_folded = {_sql_fold('rh.mb_recording_name')}
                  )
              )
              AND sr.version_qualifiers = {_sql_version_qualifiers('rh.mb_recording_name')}
              AND sa.artist_folded <> ''
              AND sa.artist_folded = {_sql_fold('ac.name')}
        ),
        child_trk AS (
            SELECT
                sr.local_artist_id,
                'trk:' || sr.local_recording_id AS child_entity_key,
                COALESCE(sr.qualifying_plays, 0) AS child_plays,
                acn.artist AS child_artist_id,
                a.gid AS child_artist_mbid,
                a.name AS child_artist_name
            FROM work.src_recordings sr
            JOIN work.src_artists sa ON sa.local_artist_id = sr.local_artist_id
            JOIN work.src_mbid_track_hits th ON th.source_mbid = sr.source_recording_mbid
            JOIN mb_core.artist_credit ac ON ac.id = th.mb_artist_credit
            JOIN mb_core.artist_credit_name acn ON acn.artist_credit = ac.id
            JOIN mb_core.artist a ON a.id = acn.artist
            WHERE (
                  sr.recording_folded = {_sql_fold('th.mb_recording_name')}
                  OR sr.recording_folded = {_sql_fold('th.mb_track_name')}
                  OR (
                      sr.recording_unremastered_folded <> ''
                      AND (
                          sr.recording_unremastered_folded = {_sql_fold('th.mb_recording_name')}
                          OR sr.recording_unremastered_folded = {_sql_fold('th.mb_track_name')}
                      )
                  )
              )
              AND sr.version_qualifiers = {_sql_version_qualifiers('th.mb_recording_name')}
              AND sr.version_qualifiers = {_sql_version_qualifiers('th.mb_track_name')}
              AND sa.artist_folded <> ''
              AND sa.artist_folded = {_sql_fold('ac.name')}
        )
        SELECT DISTINCT local_artist_id, child_entity_key, child_plays, child_artist_id, child_artist_mbid, child_artist_name
        FROM (SELECT * FROM child_rel UNION ALL SELECT * FROM child_rec UNION ALL SELECT * FROM child_trk);

        CREATE TABLE work.artist_mbid_eval AS
        WITH base_mbid AS (
            SELECT
                sa.local_artist_id,
                sa.artist_folded,
                sa.artist_canonical_token,
                COALESCE(a_dir.id, a_red.id) AS artist_id,
                COALESCE(a_dir.gid, a_red.gid) AS artist_mbid,
                COALESCE(a_dir.name, a_red.name) AS mb_artist_name,
                COALESCE(a_dir.sort_name, a_red.sort_name) AS mb_sort_name,
                CASE WHEN a_red.id IS NOT NULL THEN sa.source_artist_mbid ELSE NULL END AS editorial_redirect_from_mbid,
                CASE
                    WHEN a_dir.id IS NOT NULL THEN 'mbid_exact'
                    WHEN a_red.id IS NOT NULL THEN 'mbid_redirect'
                END AS raw_method
            FROM work.src_artists sa
            LEFT JOIN mb_core.artist a_dir ON sa.source_artist_mbid = a_dir.gid
            LEFT JOIN mb_core.artist_gid_redirect agr ON a_dir.id IS NULL AND sa.source_artist_mbid = agr.gid
            LEFT JOIN mb_core.artist a_red ON a_red.id = agr.new_id
            WHERE a_dir.id IS NOT NULL OR a_red.id IS NOT NULL
        ),
        child_entity_votes AS (
            SELECT
                b.local_artist_id,
                ch.child_entity_key,
                MAX(ch.child_plays) AS child_plays,
                BOOL_OR(ch.child_artist_id = b.artist_id) AS matches_mb,
                BOOL_OR(ch.child_artist_id <> b.artist_id) AS differs_mb
            FROM base_mbid b
            JOIN work.artist_child_homonym_mbids ch ON ch.local_artist_id = b.local_artist_id
            GROUP BY b.local_artist_id, ch.child_entity_key
        ),
        child_summary AS (
            SELECT
                local_artist_id,
                COUNT(*) FILTER (WHERE matches_mb) AS matching_entities,
                COALESCE(SUM(child_plays) FILTER (WHERE matches_mb), 0) AS matching_plays,
                COUNT(*) FILTER (WHERE differs_mb AND NOT matches_mb) AS conflicting_entities,
                COALESCE(SUM(child_plays) FILTER (WHERE differs_mb AND NOT matches_mb), 0) AS conflicting_plays
            FROM child_entity_votes
            GROUP BY local_artist_id
        ),
        single_ac_match AS (
            SELECT DISTINCT b.local_artist_id
            FROM base_mbid b
            JOIN mb_core.artist_credit_name acn ON acn.artist = b.artist_id
            JOIN mb_core.artist_credit ac ON ac.id = acn.artist_credit AND ac.artist_count = 1
            WHERE b.artist_folded <> '' AND {_sql_fold('ac.name')} = b.artist_folded
        )
        SELECT
            b.local_artist_id,
            b.artist_id,
            b.artist_mbid,
            b.mb_artist_name,
            b.editorial_redirect_from_mbid,
            b.raw_method,
            (
                b.artist_folded = ''
                OR b.artist_folded = {_sql_fold('b.mb_artist_name')}
                OR b.artist_folded = {_sql_fold('b.mb_sort_name')}
                OR (b.artist_canonical_token <> '' AND b.artist_canonical_token = mb_canonical_token(b.mb_artist_name))
                OR (sam.local_artist_id IS NOT NULL)
                {alias_check_sql.replace('COALESCE(a_dir.id, a_red.id)', 'b.artist_id').replace('sa.artist_folded', 'b.artist_folded')}
            ) AS name_agrees,
            (
                COALESCE(cs.conflicting_entities, 0) > 0
                AND NOT (
                    COALESCE(cs.matching_entities, 0) >= 5
                    AND COALESCE(cs.matching_entities, 0) >= 10 * COALESCE(cs.conflicting_entities, 0)
                    AND COALESCE(cs.matching_plays, 0) >= 10 * COALESCE(cs.conflicting_plays, 0)
                )
            ) AS homonym_child_conflict
        FROM base_mbid b
        LEFT JOIN child_summary cs ON cs.local_artist_id = b.local_artist_id
        LEFT JOIN single_ac_match sam ON sam.local_artist_id = b.local_artist_id;
        """
    )

    # 1b. Provider crosswalk (Spotify artist ID or title/version-consistent single-artist Spotify track crosswalk)
    # Evaluated INDEPENDENTLY of artist_mbid_eval so conflicting MBID vs Spotify ID is caught!
    if has_spotify_xwalk:
        alias_xwalk_sql = (
            f"""
            OR EXISTS (
                SELECT 1 FROM mb_core.artist_alias aa
                WHERE aa.artist = a.id AND {_sql_fold('aa.name')} = sa.artist_folded
            )
            """
            if has_artist_alias
            else ""
        )
        con.execute(
            f"""
            CREATE TABLE work.artist_xwalk_eval AS
            WITH raw_x AS (
                SELECT DISTINCT
                    sa.local_artist_id,
                    a.id AS artist_id,
                    a.gid AS artist_mbid,
                    a.name AS mb_artist_name,
                    a.sort_name AS mb_sort_name,
                    'spotify_artist_crosswalk' AS method_kind,
                    TRUE AS track_meta_ok
                FROM work.src_artists sa
                JOIN ref.spotify_crosswalks sx
                    ON sx.entity_type = 'artist' AND sa.source_artist_spotify_id = sx.spotify_id
                JOIN mb_core.artist a ON a.id = sx.entity_id
                UNION ALL
                SELECT DISTINCT
                    sr.local_artist_id,
                    a.id AS artist_id,
                    a.gid AS artist_mbid,
                    a.name AS mb_artist_name,
                    a.sort_name AS mb_sort_name,
                    'spotify_track_artist_crosswalk' AS method_kind,
                    (
                        (
                            sr.recording_folded = {_sql_fold('rec.name')}
                            OR (
                                sr.recording_unremastered_folded <> ''
                                AND sr.recording_unremastered_folded = {_sql_fold('rec.name')}
                            )
                        )
                        AND sr.version_qualifiers = {_sql_version_qualifiers('rec.name')}
                    ) AS track_meta_ok
                FROM work.src_recordings sr
                JOIN ref.spotify_crosswalks sx
                    ON sx.entity_type = 'recording' AND sr.source_spotify_track_id = sx.spotify_id
                JOIN mb_core.recording rec ON rec.id = sx.entity_id
                JOIN mb_core.artist_credit ac ON ac.id = rec.artist_credit AND ac.artist_count = 1
                JOIN mb_core.artist_credit_name acn ON acn.artist_credit = ac.id
                JOIN mb_core.artist a ON a.id = acn.artist
            )
            SELECT
                r.local_artist_id,
                r.artist_id,
                r.artist_mbid,
                r.mb_artist_name,
                r.method_kind,
                r.track_meta_ok,
                (
                    sa.artist_folded = {_sql_fold('r.mb_artist_name')}
                    OR sa.artist_folded = {_sql_fold('r.mb_sort_name')}
                    OR (sa.artist_canonical_token <> '' AND sa.artist_canonical_token = mb_canonical_token(r.mb_artist_name))
                    {alias_xwalk_sql}
                ) AS name_agrees
            FROM raw_x r
            JOIN work.src_artists sa ON sa.local_artist_id = r.local_artist_id
            JOIN mb_core.artist a ON a.id = r.artist_id;
            """
        )
    else:
        con.execute(
            """
            CREATE TABLE work.artist_xwalk_eval (
                local_artist_id VARCHAR, artist_id INTEGER, artist_mbid VARCHAR,
                mb_artist_name VARCHAR, method_kind VARCHAR, track_meta_ok BOOLEAN, name_agrees BOOLEAN
            );
            """
        )

    # Reconcile all artist strong-identifier evidence (MBID + Spotify crosswalks)
    # Explicit artist-level Spotify IDs always participate. Recording-level track crosswalks
    # participate when BOTH track metadata AND artist name agree (catching same-name homonym
    # conflicts), OR when an artist has no artist-level ID, no agreeing Spotify track, and at
    # least half of its recordings carry a Spotify track pointing to a different artist name.
    # Isolated mismatched tracks on otherwise-valid artists are quarantined at the recording
    # level in Stage 3 (`rec_spotify_raw` -> `spotify_crosswalk_conflict`).
    if has_spotify_xwalk:
        con.execute(
            """
            CREATE TABLE work.artist_xwalk_mismatch_counts AS
            SELECT
                sr.local_artist_id,
                COUNT(DISTINCT sr.local_recording_id) AS bad_name_recs
            FROM work.src_recordings sr
            JOIN ref.spotify_crosswalks sx
                ON sx.entity_type = 'recording' AND sr.source_spotify_track_id = sx.spotify_id
            JOIN mb_core.recording rec ON rec.id = sx.entity_id
            JOIN mb_core.artist_credit ac ON ac.id = rec.artist_credit AND ac.artist_count = 1
            JOIN mb_core.artist_credit_name acn ON acn.artist_credit = ac.id
            JOIN work.artist_xwalk_eval ax
                ON ax.local_artist_id = sr.local_artist_id
               AND ax.artist_id = acn.artist
               AND ax.method_kind = 'spotify_track_artist_crosswalk'
               AND NOT ax.name_agrees
            GROUP BY sr.local_artist_id;
            """
        )
    else:
        con.execute(
            """
            CREATE TABLE work.artist_xwalk_mismatch_counts (
                local_artist_id VARCHAR, bad_name_recs BIGINT
            );
            """
        )

    con.execute(
        """
        CREATE TABLE work.artist_rec_counts AS
        SELECT local_artist_id, COUNT(*) AS total_recs
        FROM work.src_recordings
        GROUP BY local_artist_id;

        CREATE TABLE work.artist_strong_all AS
        SELECT
            local_artist_id,
            'mbid' AS id_source,
            artist_id,
            artist_mbid,
            editorial_redirect_from_mbid,
            mb_artist_name,
            raw_method AS match_method,
            (name_agrees AND NOT homonym_child_conflict) AS meta_ok,
            CASE
                WHEN NOT name_agrees THEN 'artist_mbid_name_conflict'
                WHEN homonym_child_conflict THEN 'artist_mbid_entity_credit_conflict'
                ELSE NULL
            END AS conflict_reason
        FROM work.artist_mbid_eval
        UNION ALL
        SELECT
            ax.local_artist_id,
            ax.method_kind AS id_source,
            ax.artist_id,
            ax.artist_mbid,
            CAST(NULL AS VARCHAR) AS editorial_redirect_from_mbid,
            ax.mb_artist_name,
            ax.method_kind AS match_method,
            (ax.name_agrees AND ax.track_meta_ok) AS meta_ok,
            CASE
                WHEN NOT ax.name_agrees THEN 'spotify_crosswalk_artist_conflict'
                WHEN NOT ax.track_meta_ok THEN 'spotify_track_title_mismatch'
                ELSE NULL
            END AS conflict_reason
        FROM work.artist_xwalk_eval ax
        LEFT JOIN work.artist_rec_counts arc ON arc.local_artist_id = ax.local_artist_id
        LEFT JOIN work.artist_xwalk_mismatch_counts amc ON amc.local_artist_id = ax.local_artist_id
        WHERE ax.method_kind = 'spotify_artist_crosswalk'
           OR (ax.track_meta_ok AND ax.name_agrees)
           OR (
               ax.method_kind = 'spotify_track_artist_crosswalk'
               AND NOT ax.name_agrees
               AND ax.local_artist_id NOT IN (SELECT local_artist_id FROM work.artist_mbid_eval)
               AND ax.local_artist_id NOT IN (
                   SELECT local_artist_id FROM work.artist_xwalk_eval
                   WHERE method_kind = 'spotify_artist_crosswalk'
                      OR (method_kind = 'spotify_track_artist_crosswalk' AND name_agrees AND track_meta_ok)
               )
               AND COALESCE(amc.bad_name_recs, 0) * 2 >= GREATEST(COALESCE(arc.total_recs, 1), 1)
           );

        CREATE TABLE work.artist_strong_grouped AS
        SELECT
            local_artist_id,
            COUNT(DISTINCT artist_id) AS distinct_artists,
            COUNT(DISTINCT id_source) AS distinct_sources,
            BOOL_OR(NOT meta_ok) AS has_meta_conflict,
            BOOL_OR(id_source = 'mbid') AS has_mbid,
            BOOL_OR(id_source = 'spotify_artist_crosswalk') AS has_sp_artist
        FROM work.artist_strong_all
        GROUP BY local_artist_id;

        CREATE TABLE work.artist_strong_verified AS
        WITH ranked AS (
            SELECT
                s.*,
                ROW_NUMBER() OVER (
                    PARTITION BY s.local_artist_id
                    ORDER BY
                        CASE s.id_source
                            WHEN 'mbid' THEN 0
                            WHEN 'spotify_artist_crosswalk' THEN 1
                            ELSE 2
                        END,
                        s.artist_mbid ASC
                ) AS rn
            FROM work.artist_strong_all s
            JOIN work.artist_strong_grouped g ON g.local_artist_id = s.local_artist_id
            WHERE g.distinct_artists = 1 AND NOT g.has_meta_conflict
        )
        SELECT
            local_artist_id,
            artist_id,
            artist_mbid,
            editorial_redirect_from_mbid,
            mb_artist_name,
            match_method,
            'verified' AS status,
            'high' AS confidence,
            'exact_artist' AS match_scope,
            CASE WHEN id_source = 'mbid' THEN 'mbid_name_verified' ELSE 'crosswalk_name_verified' END AS evidence_note
        FROM ranked
        WHERE rn = 1;

        -- Only treat true conflicts (never a mere title-mismatched track URI when artist itself has valid name & no artist ID conflict)
        CREATE TABLE work.artist_conflicts_all AS
        WITH conf_rows AS (
            SELECT
                s.local_artist_id,
                s.artist_mbid AS conflict_candidate_mbid,
                s.mb_artist_name AS conflict_candidate_name,
                CASE
                    WHEN g.distinct_artists > 1 AND (g.has_mbid OR g.has_sp_artist) THEN 'artist_strong_identifier_conflict'
                    WHEN g.distinct_artists > 1 THEN 'spotify_crosswalk_artist_conflict'
                    ELSE s.conflict_reason
                END AS conflict_reason,
                ROW_NUMBER() OVER (
                    PARTITION BY s.local_artist_id
                    ORDER BY
                        CASE WHEN s.id_source = 'mbid' THEN 0 ELSE 1 END,
                        CASE WHEN NOT s.meta_ok THEN 0 ELSE 1 END,
                        s.artist_mbid ASC
                ) AS rn
            FROM work.artist_strong_all s
            JOIN work.artist_strong_grouped g ON g.local_artist_id = s.local_artist_id
            WHERE s.local_artist_id NOT IN (SELECT local_artist_id FROM work.artist_strong_verified)
              AND (
                  g.distinct_artists > 1
                  OR s.conflict_reason IN (
                      'artist_mbid_name_conflict',
                      'artist_mbid_entity_credit_conflict',
                      'spotify_crosswalk_artist_conflict'
                  )
              )
        )
        SELECT local_artist_id, conflict_candidate_mbid, conflict_candidate_name, conflict_reason
        FROM conf_rows
        WHERE rn = 1;
        """
    )

    # 1c. Exact folded primary artist name candidates (EXCLUDING strong-ID verified & conflicts!)
    con.execute(
        f"""
        CREATE TABLE work.unresolved_artists_1 AS
        SELECT sa.*
        FROM work.src_artists sa
        WHERE sa.local_artist_id NOT IN (SELECT local_artist_id FROM work.artist_strong_verified)
          AND sa.local_artist_id NOT IN (SELECT local_artist_id FROM work.artist_conflicts_all)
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

        CREATE TABLE work.artist_name_unique AS
        SELECT local_artist_id, artist_id, artist_mbid, CAST(NULL AS VARCHAR) AS editorial_redirect_from_mbid,
               mb_artist_name, 'name_exact_unique' AS match_method, 'verified' AS status,
               'high' AS confidence, 'exact_artist' AS match_scope, 'unique_primary_name' AS evidence_note
        FROM work.artist_name_cands
        WHERE cand_count = 1;
        """
    )

    # 1d. Homonym corroboration via listener's own recordings & named albums (single-artist credits!)
    con.execute(
        f"""
        CREATE TABLE work.artist_homonym_cands AS
        SELECT * FROM work.artist_name_cands WHERE cand_count > 1;

        CREATE TABLE work.homonym_artist_titles AS
        WITH cand_ids AS (SELECT DISTINCT artist_id FROM work.artist_homonym_cands),
        cand_credits AS (
            SELECT DISTINCT acn.artist AS artist_id, acn.artist_credit
            FROM mb_core.artist_credit_name acn
            JOIN mb_core.artist_credit ac ON ac.id = acn.artist_credit
            WHERE acn.artist IN (SELECT artist_id FROM cand_ids)
              AND ac.artist_count = 1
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
                ROW_NUMBER() OVER (PARTITION BY local_artist_id ORDER BY total_hits DESC, rec_hits DESC, rg_hits DESC, artist_mbid ASC) AS rn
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
            CAST(NULL AS VARCHAR) AS editorial_redirect_from_mbid,
            r.mb_artist_name,
            'name_exact_corroborated' AS match_method,
            CASE WHEN r.total_hits >= 2 AND sb.second_hits = 0 THEN 'verified' ELSE 'probable' END AS status,
            CASE WHEN r.total_hits >= 2 AND sb.second_hits = 0 THEN 'high' ELSE 'medium' END AS confidence,
            'exact_artist' AS match_scope,
            'corroborating_hits=' || CAST(r.total_hits AS VARCHAR) || ';runner_up=' || CAST(sb.second_hits AS VARCHAR) AS evidence_note
        FROM ranked r
        JOIN second_best sb ON sb.local_artist_id = r.local_artist_id
        WHERE r.rn = 1
          AND r.total_hits >= 1
          AND (
              sb.second_hits = 0
              OR (r.total_hits >= 5 AND r.total_hits >= 5 * sb.second_hits)
          );
        """
    )

    # 1e. Artist alias exact match (status = 'probable')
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
            SELECT local_artist_id, artist_id, artist_mbid, CAST(NULL AS VARCHAR) AS editorial_redirect_from_mbid,
                   mb_artist_name, 'alias_exact_unique' AS match_method, 'probable' AS status,
                   'medium' AS confidence, 'exact_artist' AS match_scope, 'unique_alias' AS evidence_note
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
                editorial_redirect_from_mbid VARCHAR, mb_artist_name VARCHAR,
                match_method VARCHAR, status VARCHAR, confidence VARCHAR,
                match_scope VARCHAR, evidence_note VARCHAR
            );
            """
        )

    # 1f. Multi-artist credit match (preserves artist_credit_id & constituent artist MBIDs without splitting!)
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
            CAST(NULL AS VARCHAR) AS editorial_redirect_from_mbid,
            s.artist_credit_id,
            array_to_string(m.member_mbids, ',') AS member_artist_mbids,
            s.credit_name AS mb_artist_name,
            'artist_credit_exact' AS match_method,
            'probable' AS status,
            'medium' AS confidence,
            CASE WHEN s.artist_count = 1 THEN 'exact_artist' ELSE 'artist_credit' END AS match_scope,
            'unique_artist_credit' AS evidence_note
        FROM single_ac s
        JOIN ac_members m ON m.artist_credit_id = s.artist_credit_id;

        -- Final Artist Assignment (strictly 1 row per local_artist_id!)
        CREATE TABLE work.resolved_artists AS
        WITH assigned AS (
            SELECT local_artist_id, artist_id, artist_mbid, editorial_redirect_from_mbid,
                   CAST(NULL AS INTEGER) AS artist_credit_id, artist_mbid AS member_artist_mbids,
                   mb_artist_name, match_method, status, confidence, match_scope, evidence_note
            FROM work.artist_strong_verified
            UNION ALL
            SELECT local_artist_id, artist_id, artist_mbid, editorial_redirect_from_mbid,
                   CAST(NULL AS INTEGER), artist_mbid, mb_artist_name, match_method, status,
                   confidence, match_scope, evidence_note
            FROM work.artist_name_unique
            UNION ALL
            SELECT local_artist_id, artist_id, artist_mbid, editorial_redirect_from_mbid,
                   CAST(NULL AS INTEGER), artist_mbid, mb_artist_name, match_method, status,
                   confidence, match_scope, evidence_note
            FROM work.artist_homonym_resolved
            UNION ALL
            SELECT local_artist_id, artist_id, artist_mbid, editorial_redirect_from_mbid,
                   CAST(NULL AS INTEGER), artist_mbid, mb_artist_name, match_method, status,
                   confidence, match_scope, evidence_note
            FROM work.artist_alias_unique
            UNION ALL
            SELECT local_artist_id, artist_id, artist_mbid, editorial_redirect_from_mbid,
                   artist_credit_id, member_artist_mbids, mb_artist_name, match_method, status,
                   confidence, match_scope, evidence_note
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
        ambig AS (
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
            sa.provider_scope,
            sa.script_bucket,
            sa.artist_name AS source_artist_name,
            sa.source_artist_mbid,
            sa.source_artist_spotify_id,
            CASE
                WHEN cf.local_artist_id IS NOT NULL THEN 'conflicting'
                WHEN a.local_artist_id IS NOT NULL THEN a.status
                WHEN ab.local_artist_id IS NOT NULL THEN 'ambiguous'
                ELSE 'unresolved'
            END AS status,
            a.artist_id AS resolved_artist_id,
            a.artist_mbid AS resolved_artist_mbid,
            a.editorial_redirect_from_mbid,
            a.artist_credit_id AS resolved_artist_credit_id,
            a.member_artist_mbids,
            a.mb_artist_name AS resolved_artist_name,
            COALESCE(cf.conflict_reason, a.match_method, ab.reason, 'no_match') AS match_method,
            COALESCE(a.confidence, 'none') AS confidence,
            COALESCE(a.match_scope, 'none') AS match_scope,
            COALESCE(ab.cand_count, CASE WHEN a.local_artist_id IS NOT NULL THEN 1 ELSE 0 END) AS candidate_count,
            cf.conflict_candidate_mbid,
            cf.conflict_candidate_name,
            COALESCE(cf.conflict_reason, a.evidence_note) AS evidence_note
        FROM work.src_artists sa
        LEFT JOIN assigned a ON a.local_artist_id = sa.local_artist_id
        LEFT JOIN work.artist_conflicts_all cf ON cf.local_artist_id = sa.local_artist_id
        LEFT JOIN ambig ab ON ab.local_artist_id = sa.local_artist_id
            AND a.local_artist_id IS NULL AND cf.local_artist_id IS NULL;
        """
    )
    t_art_elapsed = round(time.monotonic() - t_art, 2)

    # =========================================================================
    # STAGE 2: NAMED ALBUM / RELEASE & RELEASE-GROUP RESOLUTION
    # Never lets name equality override a disagreeing resolved_artist_id,
    # never assigns solo artists to multi-artist collaboration credits as verified,
    # and enforces parent artist confidence ceiling.
    # =========================================================================
    t_alb = time.monotonic()
    canon_rel_join = (
        "LEFT JOIN mb_canonical.canonical_release_redirect crr ON crr.release_mbid = COALESCE(rel_dir.gid, rel_red.gid)"
        if has_canon_rel_redir
        else ""
    )
    canon_rel_expr = "crr.canonical_release_mbid" if has_canon_rel_redir else "CAST(NULL AS VARCHAR)"
    canon_rel_rg_expr = (
        "crr.release_group_mbid" if (has_canon_rel_redir and has_canon_rel_rg_col) else "CAST(NULL AS VARCHAR)"
    )
    status_join = (
        "LEFT JOIN mb_core.release_status rs ON rs.id = COALESCE(rel_dir.status, rel_red.status)"
        if has_release_status
        else ""
    )
    status_expr = "rs.name" if has_release_status else "CAST(NULL AS VARCHAR)"

    # 2a. Verify existing album/release MBIDs (conflicts BLOCK fallback!)
    con.execute(
        f"""
        CREATE TABLE work.album_mbid_eval AS
        WITH rel_lookup AS (
            SELECT
                alb.local_album_id,
                alb.local_artist_id,
                alb.album_folded,
                alb.album_unremastered_folded,
                alb.album_version_qualifiers,
                alb.is_placeholder,
                alb.source_album_mbid,
                ra.resolved_artist_id,
                ra.resolved_artist_credit_id,
                ra.status AS artist_status,
                sa.artist_folded AS source_artist_folded,
                COALESCE(rel_dir.id, rel_red.id) AS release_id,
                COALESCE(rel_dir.gid, rel_red.gid) AS release_mbid,
                CASE WHEN rel_red.id IS NOT NULL THEN alb.source_album_mbid ELSE NULL END AS editorial_redirect_from_mbid,
                COALESCE(rel_dir.name, rel_red.name) AS mb_release_name,
                COALESCE(rel_dir.artist_credit, rel_red.artist_credit) AS mb_artist_credit,
                COALESCE(rel_dir.release_group, rel_red.release_group) AS release_group_id,
                {status_expr} AS release_status,
                {canon_rel_expr} AS canonical_release_mbid,
                {canon_rel_rg_expr} AS canonical_release_group_mbid,
                CASE
                    WHEN rel_dir.id IS NOT NULL THEN 'mbid_release_exact'
                    WHEN rel_red.id IS NOT NULL THEN 'mbid_release_redirect'
                END AS raw_method
            FROM work.src_albums alb
            JOIN work.resolved_artists ra ON ra.local_artist_id = alb.local_artist_id
            JOIN work.src_artists sa ON sa.local_artist_id = alb.local_artist_id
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
            rl.editorial_redirect_from_mbid,
            CASE
                WHEN rl.canonical_release_group_mbid IS NOT NULL AND rl.canonical_release_group_mbid <> rg.gid
                THEN NULL
                ELSE rl.canonical_release_mbid
            END AS canonical_release_mbid,
            rl.release_group_id,
            rg.gid AS release_group_mbid,
            rg.name AS mb_release_group_name,
            rl.release_status,
            rl.raw_method,
            (
                rl.is_placeholder
                OR rl.album_folded = {_sql_fold('rl.mb_release_name')}
                OR rl.album_folded = {_sql_fold('rg.name')}
                OR (
                    rl.album_unremastered_folded <> ''
                    AND rl.album_version_qualifiers = {_sql_version_qualifiers('rg.name')}
                    AND (
                        rl.album_unremastered_folded = {_sql_fold('rl.mb_release_name')}
                        OR rl.album_unremastered_folded = {_sql_fold('rg.name')}
                    )
                )
            ) AS title_agrees,
            -- Strict artist & collaboration credit check: NEVER let name equality override a disagreeing artist ID!
            CASE
                WHEN rl.artist_status = 'conflicting' THEN FALSE
                WHEN rl.resolved_artist_credit_id IS NOT NULL THEN (rl.mb_artist_credit = rl.resolved_artist_credit_id)
                WHEN rl.resolved_artist_id IS NOT NULL THEN (
                    EXISTS (
                        SELECT 1 FROM rel_credits rc
                        WHERE rc.local_album_id = rl.local_album_id AND rc.artist = rl.resolved_artist_id
                    )
                    AND (ac.artist_count = 1 OR rl.source_artist_folded = {_sql_fold('ac.name')})
                )
                ELSE (rl.source_artist_folded = {_sql_fold('ac.name')})
            END AS artist_agrees
        FROM rel_lookup rl
        JOIN mb_core.release_group rg ON rg.id = rl.release_group_id
        JOIN mb_core.artist_credit ac ON ac.id = rl.mb_artist_credit;

        CREATE TABLE work.album_direct_verified AS
        SELECT
            local_album_id, release_id, release_mbid, editorial_redirect_from_mbid,
            canonical_release_mbid, release_group_id, release_group_mbid,
            mb_release_group_name, release_status, raw_method AS match_method,
            'verified' AS status, 'high' AS confidence, 'exact_release' AS match_scope,
            'verified_release_mbid' AS evidence_note
        FROM work.album_mbid_eval
        WHERE title_agrees AND artist_agrees;

        CREATE TABLE work.album_direct_conflict AS
        SELECT
            local_album_id,
            release_mbid AS conflict_candidate_mbid,
            mb_release_group_name AS conflict_candidate_name,
            CASE
                WHEN NOT artist_agrees AND NOT title_agrees THEN 'release_mbid_artist_and_title_conflict'
                WHEN NOT artist_agrees THEN 'release_mbid_artist_conflict'
                ELSE 'release_mbid_title_conflict'
            END AS conflict_reason
        FROM work.album_mbid_eval
        WHERE NOT (title_agrees AND artist_agrees);
        """
    )

    # 2b. Artist + Release-Group / Release title matching (single-artist credits for solo artists,
    # exact credit match for multi-artist credits; parent artist confidence ceiling enforced!)
    con.execute(
        f"""
        CREATE TABLE work.unresolved_albums_1 AS
        SELECT
            alb.*,
            ra.resolved_artist_id,
            ra.resolved_artist_credit_id,
            ra.status AS artist_status
        FROM work.src_albums alb
        JOIN work.resolved_artists ra ON ra.local_artist_id = alb.local_artist_id
        WHERE NOT alb.is_placeholder
          AND alb.local_album_id NOT IN (SELECT local_album_id FROM work.album_mbid_eval)
          AND (ra.resolved_artist_id IS NOT NULL OR ra.resolved_artist_credit_id IS NOT NULL)
          AND ra.status IN ('verified', 'probable');

        CREATE TABLE work.cand_artist_rgs AS
        WITH solo_artists AS (
            SELECT DISTINCT resolved_artist_id AS artist_id
            FROM work.unresolved_albums_1
            WHERE resolved_artist_id IS NOT NULL
        ),
        solo_credits AS (
            SELECT DISTINCT acn.artist AS artist_id, acn.artist_credit
            FROM mb_core.artist_credit_name acn
            JOIN mb_core.artist_credit ac ON ac.id = acn.artist_credit
            WHERE acn.artist IN (SELECT artist_id FROM solo_artists)
              AND ac.artist_count = 1
        ),
        collab_credits AS (
            SELECT DISTINCT resolved_artist_credit_id AS artist_credit
            FROM work.unresolved_albums_1
            WHERE resolved_artist_credit_id IS NOT NULL
        )
        SELECT DISTINCT
            sc.artist_id,
            CAST(NULL AS INTEGER) AS match_artist_credit_id,
            rg.id AS release_group_id,
            rg.gid AS release_group_mbid,
            rg.name AS rg_name,
            {_sql_fold('rg.name')} AS rg_folded,
            rg.type AS primary_type_id
        FROM solo_credits sc
        JOIN mb_core.release_group rg ON rg.artist_credit = sc.artist_credit
        UNION ALL
        SELECT DISTINCT
            CAST(NULL AS INTEGER) AS artist_id,
            cc.artist_credit AS match_artist_credit_id,
            rg.id AS release_group_id,
            rg.gid AS release_group_mbid,
            rg.name AS rg_name,
            {_sql_fold('rg.name')} AS rg_folded,
            rg.type AS primary_type_id
        FROM collab_credits cc
        JOIN mb_core.release_group rg ON rg.artist_credit = cc.artist_credit;

        CREATE TABLE work.album_rg_exact_cands AS
        SELECT
            ua.local_album_id,
            ua.artist_status,
            c.release_group_id,
            c.release_group_mbid,
            c.rg_name,
            c.primary_type_id,
            COUNT(*) OVER (PARTITION BY ua.local_album_id) AS cand_count
        FROM work.unresolved_albums_1 ua
        JOIN work.cand_artist_rgs c
            ON c.rg_folded = ua.album_folded
           AND (
               (ua.resolved_artist_id IS NOT NULL AND c.artist_id = ua.resolved_artist_id)
               OR (ua.resolved_artist_credit_id IS NOT NULL AND c.match_artist_credit_id = ua.resolved_artist_credit_id)
           );

        CREATE TABLE work.album_rg_unique AS
        SELECT
            local_album_id, CAST(NULL AS INTEGER) AS release_id, CAST(NULL AS VARCHAR) AS release_mbid,
            CAST(NULL AS VARCHAR) AS editorial_redirect_from_mbid, CAST(NULL AS VARCHAR) AS canonical_release_mbid,
            release_group_id, release_group_mbid, rg_name AS mb_release_group_name,
            CAST(NULL AS VARCHAR) AS release_status, 'artist_and_rg_exact_unique' AS match_method,
            CASE WHEN artist_status = 'verified' THEN 'verified' ELSE 'probable' END AS status,
            CASE WHEN artist_status = 'verified' THEN 'high' ELSE 'medium' END AS confidence,
            'release_group' AS match_scope,
            CASE WHEN artist_status = 'verified' THEN 'unique_rg_title' ELSE 'unique_rg_title_probable_artist' END AS evidence_note
        FROM work.album_rg_exact_cands
        WHERE cand_count = 1;

        -- Multi-RG disambiguation (e.g. Album vs Single) via track overlap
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
                m.local_album_id, m.artist_status, m.release_group_id, m.release_group_mbid, m.rg_name, m.primary_type_id,
                COUNT(DISTINCT rt.track_folded) AS matched_tracks,
                (SELECT COUNT(*) FROM album_tracks at2 WHERE at2.local_album_id = m.local_album_id) AS total_tracks
            FROM multi m
            LEFT JOIN album_tracks at1 ON at1.local_album_id = m.local_album_id
            LEFT JOIN rg_tracks rt ON rt.release_group_id = m.release_group_id AND rt.track_folded = at1.track_folded
            GROUP BY m.local_album_id, m.artist_status, m.release_group_id, m.release_group_mbid, m.rg_name, m.primary_type_id
        ),
        ranked AS (
            SELECT *,
                ROW_NUMBER() OVER (
                    PARTITION BY local_album_id
                    ORDER BY matched_tracks DESC, CASE WHEN primary_type_id = 1 THEN 0 ELSE 1 END, release_group_mbid ASC
                ) AS rn
            FROM scored
        ),
        second_t AS (
            SELECT local_album_id, MAX(CASE WHEN rn = 2 THEN matched_tracks ELSE 0 END) AS second_tracks
            FROM ranked GROUP BY local_album_id
        )
        SELECT
            r.local_album_id, CAST(NULL AS INTEGER) AS release_id, CAST(NULL AS VARCHAR) AS release_mbid,
            CAST(NULL AS VARCHAR) AS editorial_redirect_from_mbid, CAST(NULL AS VARCHAR) AS canonical_release_mbid,
            r.release_group_id, r.release_group_mbid, r.rg_name AS mb_release_group_name,
            CAST(NULL AS VARCHAR) AS release_status, 'artist_and_rg_track_corroborated' AS match_method,
            CASE WHEN r.matched_tracks >= 2 AND r.artist_status = 'verified' THEN 'verified' ELSE 'probable' END AS status,
            CASE WHEN r.matched_tracks >= 2 AND r.artist_status = 'verified' THEN 'high' ELSE 'medium' END AS confidence,
            'release_group' AS match_scope,
            'matched_tracks=' || CAST(r.matched_tracks AS VARCHAR) || '/' || CAST(r.total_tracks AS VARCHAR) AS evidence_note
        FROM ranked r
        JOIN second_t s ON s.local_album_id = r.local_album_id
        WHERE r.rn = 1 AND r.matched_tracks > s.second_tracks AND r.matched_tracks >= 1;

        -- 2c. Exact Release title mapping to a single RG (single-artist credits for solo artists!)
        CREATE TABLE work.unresolved_albums_2 AS
        SELECT * FROM work.unresolved_albums_1
        WHERE local_album_id NOT IN (SELECT local_album_id FROM work.album_rg_exact_cands);

        CREATE TABLE work.album_rel_title_cands AS
        WITH solo_artists AS (
            SELECT DISTINCT resolved_artist_id AS artist_id
            FROM work.unresolved_albums_2
            WHERE resolved_artist_id IS NOT NULL
        ),
        solo_credits AS (
            SELECT DISTINCT acn.artist AS artist_id, acn.artist_credit
            FROM mb_core.artist_credit_name acn
            JOIN mb_core.artist_credit ac ON ac.id = acn.artist_credit
            WHERE acn.artist IN (SELECT artist_id FROM solo_artists)
              AND ac.artist_count = 1
        ),
        collab_credits AS (
            SELECT DISTINCT resolved_artist_credit_id AS artist_credit
            FROM work.unresolved_albums_2
            WHERE resolved_artist_credit_id IS NOT NULL
        ),
        rel_hits AS (
            SELECT DISTINCT
                sc.artist_id, CAST(NULL AS INTEGER) AS match_artist_credit_id,
                rel.release_group AS release_group_id, rg.gid AS release_group_mbid,
                rg.name AS rg_name, {_sql_fold('rel.name')} AS rel_folded
            FROM solo_credits sc
            JOIN mb_core.release rel ON rel.artist_credit = sc.artist_credit
            JOIN mb_core.release_group rg ON rg.id = rel.release_group
            UNION ALL
            SELECT DISTINCT
                CAST(NULL AS INTEGER), cc.artist_credit,
                rel.release_group, rg.gid, rg.name, {_sql_fold('rel.name')}
            FROM collab_credits cc
            JOIN mb_core.release rel ON rel.artist_credit = cc.artist_credit
            JOIN mb_core.release_group rg ON rg.id = rel.release_group
        )
        SELECT
            ua.local_album_id, ua.artist_status, h.release_group_id, h.release_group_mbid, h.rg_name,
            COUNT(*) OVER (PARTITION BY ua.local_album_id) AS cand_count
        FROM work.unresolved_albums_2 ua
        JOIN rel_hits h
            ON h.rel_folded = ua.album_folded
           AND (
               (ua.resolved_artist_id IS NOT NULL AND h.artist_id = ua.resolved_artist_id)
               OR (ua.resolved_artist_credit_id IS NOT NULL AND h.match_artist_credit_id = ua.resolved_artist_credit_id)
           );

        CREATE TABLE work.album_rel_title_unique AS
        SELECT
            local_album_id, CAST(NULL AS INTEGER) AS release_id, CAST(NULL AS VARCHAR) AS release_mbid,
            CAST(NULL AS VARCHAR) AS editorial_redirect_from_mbid, CAST(NULL AS VARCHAR) AS canonical_release_mbid,
            release_group_id, release_group_mbid, rg_name AS mb_release_group_name,
            CAST(NULL AS VARCHAR) AS release_status, 'artist_and_release_exact_unique' AS match_method,
            CASE WHEN artist_status = 'verified' THEN 'verified' ELSE 'probable' END AS status,
            CASE WHEN artist_status = 'verified' THEN 'high' ELSE 'medium' END AS confidence,
            'release_group' AS match_scope,
            'unique_release_title_to_rg' AS evidence_note
        FROM work.album_rel_title_cands
        WHERE cand_count = 1;

        -- 2d. Benign remaster/edition suffix stripped (status = 'probable')
        CREATE TABLE work.unresolved_albums_3 AS
        SELECT * FROM work.unresolved_albums_2
        WHERE local_album_id NOT IN (SELECT local_album_id FROM work.album_rel_title_cands)
          AND album_unremastered_folded <> ''
          AND album_unremastered_folded <> album_folded;

        CREATE TABLE work.album_rg_unrem_unique AS
        WITH cands AS (
            SELECT
                ua.local_album_id, c.release_group_id, c.release_group_mbid, c.rg_name,
                COUNT(*) OVER (PARTITION BY ua.local_album_id) AS cand_count
            FROM work.unresolved_albums_3 ua
            JOIN work.cand_artist_rgs c
                ON c.rg_folded = ua.album_unremastered_folded
               AND ua.album_version_qualifiers = {_sql_version_qualifiers('c.rg_name')}
               AND (
                   (ua.resolved_artist_id IS NOT NULL AND c.artist_id = ua.resolved_artist_id)
                   OR (ua.resolved_artist_credit_id IS NOT NULL AND c.match_artist_credit_id = ua.resolved_artist_credit_id)
               )
        )
        SELECT
            local_album_id, CAST(NULL AS INTEGER) AS release_id, CAST(NULL AS VARCHAR) AS release_mbid,
            CAST(NULL AS VARCHAR) AS editorial_redirect_from_mbid, CAST(NULL AS VARCHAR) AS canonical_release_mbid,
            release_group_id, release_group_mbid, rg_name AS mb_release_group_name,
            CAST(NULL AS VARCHAR) AS release_status, 'artist_and_rg_unremastered' AS match_method,
            'probable' AS status, 'medium' AS confidence, 'release_group' AS match_scope,
            'benign_edition_suffix_stripped' AS evidence_note
        FROM cands WHERE cand_count = 1;

        -- Final Album Assignment (strictly 1 row per local_album_id!)
        CREATE TABLE work.resolved_albums AS
        WITH assigned AS (
            SELECT * FROM work.album_direct_verified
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
        )
        SELECT
            alb.local_album_id,
            alb.local_artist_id,
            alb.listener_id,
            alb.listener_index,
            alb.provider_scope,
            alb.script_bucket,
            alb.qualifier_bucket,
            alb.album_name AS source_album_name,
            alb.is_placeholder,
            alb.source_album_mbid,
            CASE
                WHEN cf.local_album_id IS NOT NULL THEN 'conflicting'
                WHEN alb.is_placeholder AND a.local_album_id IS NULL THEN 'missing_source_album'
                WHEN a.local_album_id IS NOT NULL THEN a.status
                WHEN ab.local_album_id IS NOT NULL THEN 'ambiguous'
                ELSE 'unresolved'
            END AS status,
            a.release_id AS resolved_release_id,
            a.release_mbid AS resolved_release_mbid,
            a.editorial_redirect_from_mbid,
            a.canonical_release_mbid,
            a.release_group_id AS resolved_release_group_id,
            a.release_group_mbid AS resolved_release_group_mbid,
            a.mb_release_group_name AS resolved_release_group_name,
            a.release_status,
            CASE
                WHEN cf.local_album_id IS NOT NULL THEN cf.conflict_reason
                WHEN alb.is_placeholder AND a.local_album_id IS NULL THEN 'missing_source_album'
                WHEN a.local_album_id IS NOT NULL THEN a.match_method
                WHEN ab.local_album_id IS NOT NULL THEN ab.reason
                ELSE 'no_match'
            END AS match_method,
            COALESCE(a.confidence, 'none') AS confidence,
            COALESCE(a.match_scope, 'none') AS match_scope,
            COALESCE(ab.cand_count, CASE WHEN a.local_album_id IS NOT NULL THEN 1 ELSE 0 END) AS candidate_count,
            cf.conflict_candidate_mbid,
            cf.conflict_candidate_name,
            COALESCE(cf.conflict_reason, a.evidence_note) AS evidence_note
        FROM work.src_albums alb
        LEFT JOIN assigned a ON a.local_album_id = alb.local_album_id
        LEFT JOIN work.album_direct_conflict cf ON cf.local_album_id = alb.local_album_id
        LEFT JOIN ambig ab ON ab.local_album_id = alb.local_album_id
            AND a.local_album_id IS NULL AND cf.local_album_id IS NULL;
        """
    )
    t_alb_elapsed = round(time.monotonic() - t_alb, 2)

    # =========================================================================
    # STAGE 3: RECORDING / TRACK RESOLUTION
    # - Explicitly classifies imported MBID namespaces (recording vs release_track).
    # - Resolves release-track MBIDs via explicit track -> recording & release relationships
    #   with artist, title, version, duration, and release/album context validation.
    # - Uses true canonical family membership (`canonical_recording_redirect` + canonical
    #   representative self-membership in `canonical_musicbrainz_data`).
    # - Enforces strict hierarchical identity levels: release-group evidence never promotes
    #   to `exact_recording`; multi-candidate canonical collapse guards against video,
    #   version-divergent disambiguation comments, and >15s catalog duration spread.
    # =========================================================================
    t_rec = time.monotonic()

    # 3a-0. Explicit imported recording MBID namespace provenance (preserving raw source_recording_mbid!)
    con.execute(
        """
        CREATE TABLE work.rec_mbid_namespace AS
        SELECT
            sr.local_recording_id,
            CASE
                WHEN sr.source_recording_mbid IS NULL THEN NULL
                WHEN rh.source_mbid IS NOT NULL THEN rh.mbid_namespace
                WHEN th.source_mbid IS NOT NULL THEN th.mbid_namespace
                ELSE 'unknown'
            END AS source_recording_mbid_namespace
        FROM work.src_recordings sr
        LEFT JOIN work.src_mbid_rec_hits rh ON rh.source_mbid = sr.source_recording_mbid
        LEFT JOIN work.src_mbid_track_hits th ON rh.source_mbid IS NULL AND th.source_mbid = sr.source_recording_mbid;
        """
    )

    # 3a-i. Direct Recording MBID (recording / recording_redirect namespace only)
    con.execute(
        """
        CREATE TABLE work.rec_mbid_lookup AS
        SELECT
            sr.local_recording_id,
            sr.recording_folded,
            sr.recording_unremastered_folded,
            sr.version_qualifiers AS src_vqual,
            sr.supported_observed_length_ms,
            sr.source_recording_mbid,
            ra.resolved_artist_id,
            ra.resolved_artist_credit_id,
            ra.status AS artist_status,
            sa.artist_folded AS source_artist_folded,
            rh.recording_id,
            rh.recording_mbid,
            rh.editorial_redirect_from_mbid,
            rh.mb_recording_name,
            rh.catalog_duration_ms,
            rh.mb_artist_credit,
            CASE
                WHEN rh.mbid_namespace = 'recording' THEN 'mbid_recording_exact'
                ELSE 'mbid_recording_redirect'
            END AS raw_method
        FROM work.src_recordings sr
        JOIN work.resolved_artists ra ON ra.local_artist_id = sr.local_artist_id
        JOIN work.src_artists sa ON sa.local_artist_id = sr.local_artist_id
        JOIN work.src_mbid_rec_hits rh ON rh.source_mbid = sr.source_recording_mbid;
        """
    )
    _materialize_true_canon("rec_mbid_lookup", "recording_mbid", "canon_rec_mbid")
    con.execute(
        f"""
        CREATE TABLE work.rec_mbid_raw AS
        WITH rec_credits AS (
            SELECT DISTINCT rl.local_recording_id, acn.artist
            FROM work.rec_mbid_lookup rl
            JOIN mb_core.artist_credit_name acn ON acn.artist_credit = rl.mb_artist_credit
        ),
        evaluated AS (
            SELECT
                rl.local_recording_id,
                'mbid' AS id_source,
                rl.recording_id,
                rl.recording_mbid,
                rl.editorial_redirect_from_mbid,
                CAST(NULL AS VARCHAR) AS resolved_track_mbid,
                tc.canonical_recording_mbid,
                tc.canonical_release_mbid,
                rl.mb_recording_name,
                rl.catalog_duration_ms,
                rl.raw_method,
                rl.artist_status,
                CAST(NULL AS VARCHAR) AS track_release_context,
                CASE
                    WHEN rl.artist_status = 'conflicting' THEN FALSE
                    WHEN rl.resolved_artist_credit_id IS NOT NULL THEN (rl.mb_artist_credit = rl.resolved_artist_credit_id)
                    WHEN rl.resolved_artist_id IS NOT NULL THEN EXISTS (
                        SELECT 1 FROM rec_credits rc
                        WHERE rc.local_recording_id = rl.local_recording_id AND rc.artist = rl.resolved_artist_id
                    )
                    ELSE (rl.source_artist_folded = {_sql_fold('ac.name')})
                END AS artist_agrees,
                (
                    rl.recording_folded = {_sql_fold('rl.mb_recording_name')}
                    OR (
                        rl.recording_unremastered_folded <> ''
                        AND rl.recording_unremastered_folded = {_sql_fold('rl.mb_recording_name')}
                    )
                ) AS title_agrees,
                (rl.src_vqual = {_sql_version_qualifiers('rl.mb_recording_name')}) AS version_agrees,
                (
                    rl.supported_observed_length_ms IS NULL
                    OR rl.catalog_duration_ms IS NULL
                    OR ABS(rl.supported_observed_length_ms - rl.catalog_duration_ms) <= 15000
                ) AS duration_agrees,
                (rl.supported_observed_length_ms IS NOT NULL AND rl.catalog_duration_ms IS NOT NULL) AS duration_checked
            FROM work.rec_mbid_lookup rl
            JOIN mb_core.artist_credit ac ON ac.id = rl.mb_artist_credit
            LEFT JOIN work.canon_rec_mbid tc ON tc.recording_mbid = rl.recording_mbid
        )
        SELECT
            local_recording_id,
            id_source,
            recording_id,
            recording_mbid,
            editorial_redirect_from_mbid,
            resolved_track_mbid,
            canonical_recording_mbid,
            canonical_release_mbid,
            mb_recording_name,
            catalog_duration_ms,
            raw_method,
            artist_status,
            track_release_context,
            (artist_agrees AND title_agrees AND version_agrees AND duration_agrees) AS metadata_agrees,
            CASE
                WHEN NOT artist_agrees THEN 'recording_mbid_artist_conflict'
                WHEN NOT version_agrees THEN 'recording_mbid_version_conflict'
                WHEN NOT title_agrees THEN 'recording_mbid_title_conflict'
                WHEN NOT duration_agrees THEN 'recording_mbid_duration_conflict'
                ELSE NULL
            END AS conflict_reason,
            duration_checked
        FROM evaluated;
        """
    )

    # 3a-ii. Release-Track MBID (release_track / release_track_redirect namespace)
    # Uses pre-resolved `work.src_mbid_track_hits` (low-memory single scan) with full
    # artist, title, version, duration, and release-context checks.
    con.execute(
        """
        CREATE TABLE work.rec_track_mbid_lookup AS
        SELECT
            sr.local_recording_id,
            sr.recording_folded,
            sr.recording_unremastered_folded,
            sr.recording_canonical_token,
            sr.recording_unremastered_canonical_token,
            sr.version_qualifiers AS src_vqual,
            sr.supported_observed_length_ms,
            sr.source_recording_mbid,
            sr.primary_local_album_id,
            ra.resolved_artist_id,
            ra.resolved_artist_credit_id,
            ra.status AS artist_status,
            sa.artist_folded AS source_artist_folded,
            ralb.status AS album_status,
            ralb.resolved_release_id,
            ralb.resolved_release_group_id,
            salb.is_placeholder AS album_is_placeholder,
            salb.album_folded AS source_album_folded,
            salb.album_unremastered_folded AS source_album_unremastered_folded,
            th.resolved_track_mbid,
            th.editorial_redirect_from_mbid,
            CASE WHEN th.mbid_namespace = 'release_track' THEN 'exact' ELSE 'redirect' END AS trk_lookup_kind,
            th.mb_track_name,
            th.mb_track_length,
            th.recording_id,
            th.recording_mbid,
            th.mb_recording_name,
            th.catalog_duration_ms,
            th.mb_artist_credit,
            th.track_release_id,
            th.track_release_name,
            th.track_rg_id,
            th.track_rg_name
        FROM work.src_recordings sr
        JOIN work.rec_mbid_namespace ns ON ns.local_recording_id = sr.local_recording_id
        JOIN work.resolved_artists ra ON ra.local_artist_id = sr.local_artist_id
        JOIN work.src_artists sa ON sa.local_artist_id = sr.local_artist_id
        LEFT JOIN work.resolved_albums ralb ON ralb.local_album_id = sr.primary_local_album_id
        LEFT JOIN work.src_albums salb ON salb.local_album_id = sr.primary_local_album_id
        JOIN work.src_mbid_track_hits th ON th.source_mbid = sr.source_recording_mbid
        WHERE ns.source_recording_mbid_namespace IN ('release_track', 'release_track_redirect');
        """
    )
    _materialize_true_canon("rec_track_mbid_lookup", "recording_mbid", "canon_rec_track_mbid")
    con.execute(
        f"""
        CREATE TABLE work.rec_track_mbid_eval AS
        WITH rec_credits AS (
            SELECT DISTINCT tl.local_recording_id, acn.artist
            FROM work.rec_track_mbid_lookup tl
            JOIN mb_core.artist_credit_name acn ON acn.artist_credit = tl.mb_artist_credit
        ),
        evaluated AS (
            SELECT
                tl.local_recording_id,
                tl.recording_id,
                tl.recording_mbid,
                tl.editorial_redirect_from_mbid,
                tl.resolved_track_mbid,
                tc.canonical_recording_mbid,
                tc.canonical_release_mbid,
                tl.mb_recording_name,
                tl.catalog_duration_ms,
                tl.trk_lookup_kind,
                tl.artist_status,
                CASE
                    WHEN tl.album_status = 'verified' AND tl.resolved_release_id IS NOT NULL AND tl.track_release_id = tl.resolved_release_id
                        THEN 'exact_release_match'
                    WHEN tl.resolved_release_id IS NULL AND tl.resolved_release_group_id IS NOT NULL AND tl.track_rg_id = tl.resolved_release_group_id
                        THEN 'release_group_match_no_exact_rel'
                    WHEN tl.album_status = 'verified' AND tl.resolved_release_id IS NOT NULL AND tl.track_release_id <> tl.resolved_release_id AND tl.track_rg_id = tl.resolved_release_group_id
                        THEN 'release_group_match_diff_exact_rel'
                    WHEN tl.resolved_release_id IS NULL AND tl.resolved_release_group_id IS NULL
                         AND NOT COALESCE(tl.album_is_placeholder, TRUE)
                         AND (
                             tl.source_album_folded = {_sql_fold('tl.track_release_name')}
                             OR tl.source_album_folded = {_sql_fold('tl.track_rg_name')}
                             OR (
                                 tl.source_album_unremastered_folded <> ''
                                 AND (
                                     tl.source_album_unremastered_folded = {_sql_fold('tl.track_release_name')}
                                     OR tl.source_album_unremastered_folded = {_sql_fold('tl.track_rg_name')}
                                 )
                             )
                         )
                        THEN 'named_album_title_match'
                    WHEN tl.primary_local_album_id IS NULL OR COALESCE(tl.album_is_placeholder, TRUE)
                        THEN 'placeholder_album'
                    ELSE 'different_named_album'
                END AS track_release_context,
                CASE
                    WHEN tl.artist_status = 'conflicting' THEN FALSE
                    WHEN tl.resolved_artist_credit_id IS NOT NULL THEN (tl.mb_artist_credit = tl.resolved_artist_credit_id)
                    WHEN tl.resolved_artist_id IS NOT NULL THEN EXISTS (
                        SELECT 1 FROM rec_credits rc
                        WHERE rc.local_recording_id = tl.local_recording_id AND rc.artist = tl.resolved_artist_id
                    )
                    ELSE (tl.source_artist_folded = {_sql_fold('ac.name')})
                END AS artist_agrees,
                (
                    tl.recording_folded = {_sql_fold('tl.mb_recording_name')}
                    OR tl.recording_folded = {_sql_fold('tl.mb_track_name')}
                    OR (
                        tl.recording_unremastered_folded <> ''
                        AND (
                            tl.recording_unremastered_folded = {_sql_fold('tl.mb_recording_name')}
                            OR tl.recording_unremastered_folded = {_sql_fold('tl.mb_track_name')}
                        )
                    )
                    OR (
                        tl.recording_canonical_token <> ''
                        AND (
                            tl.recording_canonical_token = mb_canonical_token(tl.mb_recording_name)
                            OR tl.recording_canonical_token = mb_canonical_token(tl.mb_track_name)
                        )
                    )
                ) AS title_agrees,
                (
                    tl.src_vqual = {_sql_version_qualifiers('tl.mb_recording_name')}
                    AND tl.src_vqual = {_sql_version_qualifiers('tl.mb_track_name')}
                ) AS version_agrees,
                (
                    tl.supported_observed_length_ms IS NULL
                    OR tl.catalog_duration_ms IS NULL
                    OR ABS(tl.supported_observed_length_ms - tl.catalog_duration_ms) <= 15000
                ) AS duration_agrees,
                (tl.supported_observed_length_ms IS NOT NULL AND tl.catalog_duration_ms IS NOT NULL) AS duration_checked
            FROM work.rec_track_mbid_lookup tl
            JOIN mb_core.artist_credit ac ON ac.id = tl.mb_artist_credit
            LEFT JOIN work.canon_rec_track_mbid tc ON tc.recording_mbid = tl.recording_mbid
        )
        SELECT
            local_recording_id,
            'mbid_track' AS id_source,
            recording_id,
            recording_mbid,
            editorial_redirect_from_mbid,
            resolved_track_mbid,
            canonical_recording_mbid,
            canonical_release_mbid,
            mb_recording_name,
            catalog_duration_ms,
            CASE
                WHEN track_release_context = 'exact_release_match' AND trk_lookup_kind = 'exact' THEN 'mbid_track_exact'
                WHEN track_release_context = 'exact_release_match' THEN 'mbid_track_redirect'
                WHEN track_release_context = 'release_group_match_no_exact_rel' THEN 'mbid_track_rg_exact'
                WHEN track_release_context = 'named_album_title_match' THEN 'mbid_track_album_title_exact'
                WHEN track_release_context = 'placeholder_album' THEN 'mbid_track_placeholder_canonical'
                ELSE 'mbid_track_canonical_family'
            END AS raw_method,
            artist_status,
            track_release_context,
            (artist_agrees AND title_agrees AND version_agrees AND duration_agrees) AS metadata_agrees,
            CASE
                WHEN NOT artist_agrees THEN 'track_mbid_artist_conflict'
                WHEN NOT version_agrees THEN 'track_mbid_version_conflict'
                WHEN NOT title_agrees THEN 'track_mbid_title_conflict'
                WHEN NOT duration_agrees THEN 'track_mbid_duration_conflict'
                ELSE NULL
            END AS conflict_reason,
            duration_checked
        FROM evaluated;

        -- Case A (failed metadata) + Case B (exact-eligible album/release-corroborated track MBIDs)
        -- participate directly in strong-ID reconciliation.
        CREATE TABLE work.rec_track_strong_in AS
        SELECT * FROM work.rec_track_mbid_eval
        WHERE (NOT metadata_agrees)
           OR track_release_context IN (
               'exact_release_match',
               'release_group_match_no_exact_rel',
               'named_album_title_match'
           );

        -- Case C (validated release-track MBIDs from a different release/album or without album context):
        -- do NOT over-claim exact recording alone; reconcile against Spotify/ISRC & exact-release,
        -- and provide family-level coverage when uncontradicted!
        CREATE TABLE work.rec_track_family_evidence AS
        SELECT * FROM work.rec_track_mbid_eval
        WHERE metadata_agrees
          AND track_release_context IN (
              'release_group_match_diff_exact_rel',
              'different_named_album',
              'placeholder_album'
          );
        """
    )

    # 3b. Spotify URL Crosswalk (evaluated INDEPENDENTLY for ALL recordings carrying Spotify URI!)
    if has_spotify_xwalk:
        con.execute(
            """
            CREATE TABLE work.rec_spotify_hits AS
            SELECT DISTINCT
                sr.local_recording_id,
                sr.recording_folded,
                sr.recording_unremastered_folded,
                sr.version_qualifiers AS src_vqual,
                ra.resolved_artist_id,
                ra.resolved_artist_credit_id,
                ra.status AS artist_status,
                sa.artist_folded AS source_artist_folded,
                rec.id AS recording_id,
                rec.gid AS recording_mbid,
                rec.name AS mb_recording_name,
                rec.length AS catalog_duration_ms,
                rec.artist_credit AS mb_artist_credit
            FROM work.src_recordings sr
            JOIN work.resolved_artists ra ON ra.local_artist_id = sr.local_artist_id
            JOIN work.src_artists sa ON sa.local_artist_id = sr.local_artist_id
            JOIN ref.spotify_crosswalks sx
                ON sx.entity_type = 'recording' AND sr.source_spotify_track_id = sx.spotify_id
            JOIN mb_core.recording rec ON rec.id = sx.entity_id
            WHERE sr.source_spotify_track_id IS NOT NULL;
            """
        )
        _materialize_true_canon("rec_spotify_hits", "recording_mbid", "canon_rec_spotify")
        con.execute(
            f"""
            CREATE TABLE work.rec_spotify_raw AS
            WITH credits AS (
                SELECT DISTINCT h.local_recording_id, h.recording_id, acn.artist
                FROM work.rec_spotify_hits h
                JOIN mb_core.artist_credit_name acn ON acn.artist_credit = h.mb_artist_credit
            ),
            evaluated AS (
                SELECT
                    h.*,
                    tc.canonical_recording_mbid,
                    tc.canonical_release_mbid,
                    CASE
                        WHEN h.artist_status = 'conflicting' THEN FALSE
                        WHEN h.resolved_artist_credit_id IS NOT NULL THEN (h.mb_artist_credit = h.resolved_artist_credit_id)
                        WHEN h.resolved_artist_id IS NOT NULL THEN EXISTS (
                            SELECT 1 FROM credits c
                            WHERE c.local_recording_id = h.local_recording_id
                              AND c.recording_id = h.recording_id
                              AND c.artist = h.resolved_artist_id
                        )
                        ELSE (h.source_artist_folded = {_sql_fold('ac.name')})
                    END AS artist_agrees,
                    (
                        h.recording_folded = {_sql_fold('h.mb_recording_name')}
                        OR (
                            h.recording_unremastered_folded <> ''
                            AND h.recording_unremastered_folded = {_sql_fold('h.mb_recording_name')}
                        )
                    ) AS title_agrees,
                    (h.src_vqual = {_sql_version_qualifiers('h.mb_recording_name')}) AS version_agrees
                FROM work.rec_spotify_hits h
                JOIN mb_core.artist_credit ac ON ac.id = h.mb_artist_credit
                LEFT JOIN work.canon_rec_spotify tc ON tc.recording_mbid = h.recording_mbid
            )
            SELECT
                local_recording_id,
                'spotify' AS id_source,
                recording_id,
                recording_mbid,
                CAST(NULL AS VARCHAR) AS editorial_redirect_from_mbid,
                CAST(NULL AS VARCHAR) AS resolved_track_mbid,
                canonical_recording_mbid,
                canonical_release_mbid,
                mb_recording_name,
                catalog_duration_ms,
                'spotify_url_crosswalk' AS raw_method,
                artist_status,
                CAST(NULL AS VARCHAR) AS track_release_context,
                (artist_agrees AND title_agrees AND version_agrees) AS metadata_agrees,
                CASE
                    WHEN NOT (artist_agrees AND title_agrees AND version_agrees) THEN 'spotify_crosswalk_conflict'
                    ELSE NULL
                END AS conflict_reason,
                FALSE AS duration_checked
            FROM evaluated;
            """
        )
    else:
        con.execute(
            """
            CREATE TABLE work.rec_spotify_raw (
                local_recording_id VARCHAR, id_source VARCHAR, recording_id INTEGER,
                recording_mbid VARCHAR, editorial_redirect_from_mbid VARCHAR,
                resolved_track_mbid VARCHAR, canonical_recording_mbid VARCHAR,
                canonical_release_mbid VARCHAR, mb_recording_name VARCHAR,
                catalog_duration_ms INTEGER, raw_method VARCHAR, artist_status VARCHAR,
                track_release_context VARCHAR, metadata_agrees BOOLEAN,
                conflict_reason VARCHAR, duration_checked BOOLEAN
            );
            """
        )

    # 3c. ISRC Crosswalk (evaluated INDEPENDENTLY for ALL recordings carrying source_isrc!)
    if has_isrc:
        con.execute(
            """
            CREATE TABLE work.rec_isrc_hits AS
            SELECT DISTINCT
                sr.local_recording_id,
                sr.recording_folded,
                sr.recording_unremastered_folded,
                sr.version_qualifiers AS src_vqual,
                ra.resolved_artist_id,
                ra.resolved_artist_credit_id,
                ra.status AS artist_status,
                sa.artist_folded AS source_artist_folded,
                rec.id AS recording_id,
                rec.gid AS recording_mbid,
                rec.name AS mb_recording_name,
                rec.length AS catalog_duration_ms,
                rec.artist_credit AS mb_artist_credit
            FROM work.src_recordings sr
            JOIN work.resolved_artists ra ON ra.local_artist_id = sr.local_artist_id
            JOIN work.src_artists sa ON sa.local_artist_id = sr.local_artist_id
            JOIN mb_core.isrc i ON upper(trim(sr.source_isrc)) = upper(i.isrc)
            JOIN mb_core.recording rec ON rec.id = i.recording
            WHERE sr.source_isrc IS NOT NULL;
            """
        )
        _materialize_true_canon("rec_isrc_hits", "recording_mbid", "canon_rec_isrc")
        con.execute(
            f"""
            CREATE TABLE work.rec_isrc_raw AS
            WITH credits AS (
                SELECT DISTINCT h.local_recording_id, h.recording_id, acn.artist
                FROM work.rec_isrc_hits h
                JOIN mb_core.artist_credit_name acn ON acn.artist_credit = h.mb_artist_credit
            ),
            evaluated AS (
                SELECT
                    h.*,
                    tc.canonical_recording_mbid,
                    tc.canonical_release_mbid,
                    CASE
                        WHEN h.artist_status = 'conflicting' THEN FALSE
                        WHEN h.resolved_artist_credit_id IS NOT NULL THEN (h.mb_artist_credit = h.resolved_artist_credit_id)
                        WHEN h.resolved_artist_id IS NOT NULL THEN EXISTS (
                            SELECT 1 FROM credits c
                            WHERE c.local_recording_id = h.local_recording_id
                              AND c.recording_id = h.recording_id
                              AND c.artist = h.resolved_artist_id
                        )
                        ELSE (h.source_artist_folded = {_sql_fold('ac.name')})
                    END AS artist_agrees,
                    (
                        h.recording_folded = {_sql_fold('h.mb_recording_name')}
                        OR (
                            h.recording_unremastered_folded <> ''
                            AND h.recording_unremastered_folded = {_sql_fold('h.mb_recording_name')}
                        )
                    ) AS title_agrees,
                    (h.src_vqual = {_sql_version_qualifiers('h.mb_recording_name')}) AS version_agrees
                FROM work.rec_isrc_hits h
                JOIN mb_core.artist_credit ac ON ac.id = h.mb_artist_credit
                LEFT JOIN work.canon_rec_isrc tc ON tc.recording_mbid = h.recording_mbid
            )
            SELECT
                local_recording_id,
                'isrc' AS id_source,
                recording_id,
                recording_mbid,
                CAST(NULL AS VARCHAR) AS editorial_redirect_from_mbid,
                CAST(NULL AS VARCHAR) AS resolved_track_mbid,
                canonical_recording_mbid,
                canonical_release_mbid,
                mb_recording_name,
                catalog_duration_ms,
                'isrc_exact' AS raw_method,
                artist_status,
                CAST(NULL AS VARCHAR) AS track_release_context,
                (artist_agrees AND title_agrees AND version_agrees) AS metadata_agrees,
                CASE
                    WHEN NOT (artist_agrees AND title_agrees AND version_agrees) THEN 'isrc_metadata_conflict'
                    ELSE NULL
                END AS conflict_reason,
                FALSE AS duration_checked
            FROM evaluated;
            """
        )
    else:
        con.execute(
            """
            CREATE TABLE work.rec_isrc_raw (
                local_recording_id VARCHAR, id_source VARCHAR, recording_id INTEGER,
                recording_mbid VARCHAR, editorial_redirect_from_mbid VARCHAR,
                resolved_track_mbid VARCHAR, canonical_recording_mbid VARCHAR,
                canonical_release_mbid VARCHAR, mb_recording_name VARCHAR,
                catalog_duration_ms INTEGER, raw_method VARCHAR, artist_status VARCHAR,
                track_release_context VARCHAR, metadata_agrees BOOLEAN,
                conflict_reason VARCHAR, duration_checked BOOLEAN
            );
            """
        )

    # Unified Strong-Identifier Reconciliation (collects ALL strong IDs before any verified assignment!)
    con.execute(
        """
        CREATE TABLE work.rec_strong_all AS
        SELECT * FROM work.rec_mbid_raw
        UNION ALL
        SELECT * FROM work.rec_track_strong_in
        UNION ALL
        SELECT * FROM work.rec_spotify_raw
        UNION ALL
        SELECT * FROM work.rec_isrc_raw;

        CREATE TABLE work.rec_strong_summary AS
        SELECT
            local_recording_id,
            COUNT(DISTINCT id_source) AS distinct_sources,
            COUNT(DISTINCT recording_id) AS distinct_recs,
            BOOL_OR(NOT metadata_agrees) AS any_meta_conflict,
            BOOL_OR(duration_checked) AS any_dur_checked,
            COUNT(DISTINCT canonical_recording_mbid) FILTER (WHERE canonical_recording_mbid IS NOT NULL) AS distinct_canons,
            COUNT(*) FILTER (WHERE canonical_recording_mbid IS NULL) AS null_canons,
            MIN(id_source) AS only_source
        FROM work.rec_strong_all
        GROUP BY local_recording_id;

        -- Verified / Probable exact recording from strong identifiers:
        -- ALL strong ID sources agree on ONE recording AND all metadata checks pass.
        -- Release-track MBIDs on an exact verified release (or corroborated by Spotify/ISRC)
        -- earn `verified`; release-track MBIDs matched only via release group or album title
        -- (without Spotify/ISRC corroboration) stay `probable`.
        CREATE TABLE work.rec_strong_verified AS
        WITH ranked AS (
            SELECT
                s.*,
                g.distinct_sources,
                g.any_dur_checked,
                ROW_NUMBER() OVER (
                    PARTITION BY s.local_recording_id
                    ORDER BY
                        CASE s.id_source
                            WHEN 'mbid' THEN 0
                            WHEN 'mbid_track' THEN 1
                            WHEN 'spotify' THEN 2
                            ELSE 3
                        END,
                        s.recording_mbid ASC
                ) AS rn
            FROM work.rec_strong_all s
            JOIN work.rec_strong_summary g ON g.local_recording_id = s.local_recording_id
            WHERE g.distinct_recs = 1 AND NOT g.any_meta_conflict
        )
        SELECT
            local_recording_id,
            recording_id,
            recording_mbid,
            editorial_redirect_from_mbid,
            resolved_track_mbid,
            canonical_recording_mbid,
            canonical_release_mbid,
            mb_recording_name,
            catalog_duration_ms,
            raw_method AS match_method,
            CASE
                WHEN id_source = 'mbid_track' AND distinct_sources = 1
                     AND (track_release_context <> 'exact_release_match' OR artist_status <> 'verified')
                THEN 'probable'
                ELSE 'verified'
            END AS status,
            CASE
                WHEN id_source = 'mbid_track' AND distinct_sources = 1
                     AND (track_release_context <> 'exact_release_match' OR artist_status <> 'verified')
                THEN 'medium'
                ELSE 'high'
            END AS confidence,
            'exact_recording' AS match_scope,
            FALSE AS used_duration_for_matching,
            any_dur_checked AS duration_gated_matching,
            CASE
                WHEN distinct_sources > 1 THEN 'corroborated_strong_ids=' || CAST(distinct_sources AS VARCHAR)
                WHEN id_source = 'mbid_track' THEN 'track_ns_' || track_release_context
                ELSE 'verified_' || id_source
            END AS evidence_note
        FROM ranked
        WHERE rn = 1;

        -- Reconcile Case C (different-album / diff-edition / placeholder release-track MBIDs)
        -- against strong Spotify/ISRC verified matches:
        -- - Same recording_id -> corroborated exact recording
        -- - Different recording_id in same canonical family -> probable canonical_recording
        -- - Different canonical family (or missing) -> conflicting!
        CREATE TABLE work.rec_track_strong_reconcile_conflicts AS
        SELECT
            sv.local_recording_id,
            tf.recording_mbid AS conflict_candidate_mbid,
            tf.mb_recording_name AS conflict_candidate_name,
            'track_mbid_strong_id_conflict' AS conflict_reason
        FROM work.rec_strong_verified sv
        JOIN work.rec_track_family_evidence tf ON tf.local_recording_id = sv.local_recording_id
        WHERE sv.recording_id <> tf.recording_id
          AND (
              sv.canonical_recording_mbid IS NULL
              OR tf.canonical_recording_mbid IS NULL
              OR sv.canonical_recording_mbid <> tf.canonical_recording_mbid
          );

        CREATE TABLE work.rec_strong_verified_final AS
        SELECT
            sv.local_recording_id,
            CASE
                WHEN tf.local_recording_id IS NOT NULL AND sv.recording_id <> tf.recording_id THEN NULL
                ELSE sv.recording_id
            END AS recording_id,
            CASE
                WHEN tf.local_recording_id IS NOT NULL AND sv.recording_id <> tf.recording_id THEN NULL
                ELSE sv.recording_mbid
            END AS recording_mbid,
            COALESCE(sv.editorial_redirect_from_mbid, tf.editorial_redirect_from_mbid) AS editorial_redirect_from_mbid,
            COALESCE(sv.resolved_track_mbid, tf.resolved_track_mbid) AS resolved_track_mbid,
            sv.canonical_recording_mbid,
            sv.canonical_release_mbid,
            sv.mb_recording_name,
            CASE
                WHEN tf.local_recording_id IS NOT NULL AND sv.recording_id <> tf.recording_id THEN NULL
                ELSE sv.catalog_duration_ms
            END AS catalog_duration_ms,
            CASE
                WHEN tf.local_recording_id IS NOT NULL AND sv.recording_id <> tf.recording_id THEN 'mbid_track_edition_family'
                ELSE sv.match_method
            END AS match_method,
            CASE
                WHEN tf.local_recording_id IS NOT NULL AND sv.recording_id <> tf.recording_id THEN 'probable'
                ELSE sv.status
            END AS status,
            CASE
                WHEN tf.local_recording_id IS NOT NULL AND sv.recording_id <> tf.recording_id THEN 'medium'
                ELSE sv.confidence
            END AS confidence,
            CASE
                WHEN tf.local_recording_id IS NOT NULL AND sv.recording_id <> tf.recording_id THEN 'canonical_recording'
                ELSE sv.match_scope
            END AS match_scope,
            sv.used_duration_for_matching,
            (sv.duration_gated_matching OR COALESCE(tf.duration_checked, FALSE)) AS duration_gated_matching,
            CASE
                WHEN tf.local_recording_id IS NOT NULL AND sv.recording_id = tf.recording_id
                    THEN 'corroborated_track_mbid_and_' || sv.match_method
                WHEN tf.local_recording_id IS NOT NULL AND sv.recording_id <> tf.recording_id
                    THEN 'edition_family_track_mbid_and_' || sv.match_method
                ELSE sv.evidence_note
            END AS evidence_note
        FROM work.rec_strong_verified sv
        LEFT JOIN work.rec_track_family_evidence tf ON tf.local_recording_id = sv.local_recording_id
        WHERE sv.local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_track_strong_reconcile_conflicts);

        -- Probable canonical group: SINGLE strong ID source (e.g. ISRC) with multiple valid recordings
        -- that ALL map completely (zero NULLs!) to ONE canonical recording family!
        CREATE TABLE work.rec_strong_canonical AS
        WITH ranked AS (
            SELECT
                s.*,
                g.distinct_recs,
                g.any_dur_checked,
                ROW_NUMBER() OVER (PARTITION BY s.local_recording_id ORDER BY s.recording_mbid ASC) AS rn
            FROM work.rec_strong_all s
            JOIN work.rec_strong_summary g ON g.local_recording_id = s.local_recording_id
            WHERE g.distinct_sources = 1
              AND g.distinct_recs > 1
              AND NOT g.any_meta_conflict
              AND g.distinct_canons = 1
              AND g.null_canons = 0
        )
        SELECT
            local_recording_id,
            CAST(NULL AS INTEGER) AS recording_id,
            CAST(NULL AS VARCHAR) AS recording_mbid,
            CAST(NULL AS VARCHAR) AS editorial_redirect_from_mbid,
            CAST(NULL AS VARCHAR) AS resolved_track_mbid,
            canonical_recording_mbid,
            canonical_release_mbid,
            mb_recording_name,
            CAST(NULL AS INTEGER) AS catalog_duration_ms,
            CASE WHEN id_source = 'isrc' THEN 'isrc_canonical_group' ELSE 'spotify_canonical_group' END AS match_method,
            'probable' AS status,
            'medium' AS confidence,
            'canonical_recording' AS match_scope,
            FALSE AS used_duration_for_matching,
            any_dur_checked AS duration_gated_matching,
            id_source || '_candidates=' || CAST(distinct_recs AS VARCHAR) AS evidence_note
        FROM ranked
        WHERE rn = 1;

        -- Conflicting strong identifiers:
        -- 1) Multiple strong-ID sources disagree on target recording_id, OR
        -- 2) Any strong-ID source fails artist/title/version/duration metadata agreement!
        CREATE TABLE work.rec_conflicts_all AS
        WITH ranked AS (
            SELECT
                s.local_recording_id,
                s.recording_mbid AS conflict_candidate_mbid,
                s.mb_recording_name AS conflict_candidate_name,
                CASE
                    WHEN g.distinct_sources > 1 AND g.distinct_recs > 1 THEN 'strong_identifier_conflict'
                    ELSE s.conflict_reason
                END AS conflict_reason,
                ROW_NUMBER() OVER (
                    PARTITION BY s.local_recording_id
                    ORDER BY
                        CASE WHEN NOT s.metadata_agrees THEN 0 ELSE 1 END,
                        CASE WHEN s.id_source = 'mbid' THEN 0 WHEN s.id_source = 'mbid_track' THEN 1 WHEN s.id_source = 'spotify' THEN 2 ELSE 3 END,
                        s.recording_mbid ASC
                ) AS rn
            FROM work.rec_strong_all s
            JOIN work.rec_strong_summary g ON g.local_recording_id = s.local_recording_id
            WHERE (g.distinct_sources > 1 AND g.distinct_recs > 1)
               OR g.any_meta_conflict
        )
        SELECT local_recording_id, conflict_candidate_mbid, conflict_candidate_name, conflict_reason
        FROM ranked
        WHERE rn = 1;

        -- Ambiguous single-source strong IDs (e.g. multi-ISRC without complete canonical family agreement)
        CREATE TABLE work.rec_strong_ambig AS
        SELECT
            g.local_recording_id,
            g.distinct_recs AS cand_count,
            g.only_source || '_multiple_recordings' AS reason
        FROM work.rec_strong_summary g
        WHERE g.local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_strong_verified)
          AND g.local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_strong_canonical)
          AND g.local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_conflicts_all);

        -- Remaining unresolved recordings eligible for exact-release / RG / artist / canonical stages
        -- (NEVER includes strong-ID conflicts or strong-ID ambiguities!)
        CREATE TABLE work.unresolved_recs_1 AS
        SELECT
            sr.*,
            ra.resolved_artist_id,
            ra.resolved_artist_mbid,
            ra.resolved_artist_credit_id,
            ra.status AS artist_status,
            ra.source_artist_name,
            sa.artist_folded AS source_artist_folded,
            sa.artist_canonical_token AS source_artist_canonical_token,
            ralb.resolved_release_group_id,
            ralb.resolved_release_id,
            ralb.status AS album_status
        FROM work.src_recordings sr
        JOIN work.resolved_artists ra ON ra.local_artist_id = sr.local_artist_id
        JOIN work.src_artists sa ON sa.local_artist_id = sr.local_artist_id
        LEFT JOIN work.resolved_albums ralb ON ralb.local_album_id = sr.primary_local_album_id
        WHERE sr.local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_strong_all)
          AND ra.status <> 'conflicting';
        """
    )

    # 3d. EXACT-RELEASE FIRST, then RELEASE-GROUP track matching
    # Enforces:
    # - Excludes video recordings (`COALESCE(rec.video, FALSE) = FALSE`)
    # - Mandatory recording-level artist-credit compatibility
    # - BOTH recording AND track version-qualifier agreement
    # - True canonical family agreement (zero NULLs!) + <=15s catalog duration spread + no
    #   version-divergent comment conflict before collapsing multi-candidate ambiguity
    # - Release-group track matches stay strictly at `canonical_recording` family level
    #   (never promoted to `exact_recording` without exact-level evidence!)
    con.execute(
        f"""
        -- 3d-i: Exact verified release track list (when resolved_release_id is known!)
        CREATE TABLE work.rec_exact_rel_raw_matches AS
        WITH needed_rels AS (
            SELECT DISTINCT resolved_release_id AS rel_id
            FROM work.unresolved_recs_1
            WHERE resolved_release_id IS NOT NULL AND album_status = 'verified'
        ),
        rel_recs AS (
            SELECT DISTINCT
                m.release AS rel_id,
                rec.id AS recording_id,
                rec.gid AS recording_mbid,
                rec.name AS mb_recording_name,
                rec.length AS catalog_duration_ms,
                rec.comment AS mb_recording_comment,
                rec.artist_credit AS rec_ac_id,
                {_sql_fold('t.name')} AS track_folded,
                {_sql_fold('rec.name')} AS rec_folded,
                {_sql_version_qualifiers('rec.name')} AS rec_vqual,
                {_sql_version_qualifiers('t.name')} AS trk_vqual
            FROM mb_core.medium m
            JOIN mb_core.track t ON t.medium = m.id
            JOIN mb_core.recording rec ON rec.id = t.recording
            WHERE m.release IN (SELECT rel_id FROM needed_rels)
              AND NOT COALESCE(rec.video, FALSE)
        ),
        ac_artists AS (
            SELECT DISTINCT acn.artist_credit, acn.artist
            FROM mb_core.artist_credit_name acn
            WHERE acn.artist_credit IN (SELECT DISTINCT rec_ac_id FROM rel_recs)
        )
        SELECT
            ur.local_recording_id,
            ur.artist_status,
            ur.album_status,
            ur.has_full_play_evidence,
            ur.version_qualifiers AS src_vqual,
            rr.recording_id,
            rr.recording_mbid,
            rr.mb_recording_name,
            rr.catalog_duration_ms,
            {_sql_comment_has_distinct_version('rr.mb_recording_comment')} AS comment_has_distinct_ver,
            (rec_ac.artist_count = 1 OR ur.resolved_artist_credit_id = rr.rec_ac_id OR ur.source_artist_folded = {_sql_fold('rec_ac.name')}) AS exact_credit_match,
            CASE
                WHEN ur.supported_observed_length_ms IS NOT NULL AND rr.catalog_duration_ms IS NOT NULL
                THEN ABS(ur.supported_observed_length_ms - rr.catalog_duration_ms)
                ELSE NULL
            END AS dur_diff_ms,
            (ur.version_qualifiers = rr.rec_vqual AND ur.version_qualifiers = rr.trk_vqual) AS version_ok,
            CASE
                WHEN ur.resolved_artist_credit_id IS NOT NULL THEN
                    (rr.rec_ac_id = ur.resolved_artist_credit_id)
                WHEN ur.resolved_artist_id IS NOT NULL THEN
                    EXISTS (SELECT 1 FROM ac_artists a WHERE a.artist_credit = rr.rec_ac_id AND a.artist = ur.resolved_artist_id)
                ELSE
                    (ur.source_artist_folded = {_sql_fold('rec_ac.name')})
            END AS rec_artist_ok
        FROM work.unresolved_recs_1 ur
        JOIN rel_recs rr
            ON rr.rel_id = ur.resolved_release_id
           AND (rr.track_folded = ur.recording_folded OR rr.rec_folded = ur.recording_folded)
        JOIN mb_core.artist_credit rec_ac ON rec_ac.id = rr.rec_ac_id;
        """
    )
    _materialize_true_canon("rec_exact_rel_raw_matches", "recording_mbid", "canon_exact_rel")
    con.execute(
        """
        CREATE TABLE work.rec_exact_rel_cands AS
        SELECT
            m.local_recording_id,
            m.artist_status,
            m.album_status,
            m.has_full_play_evidence,
            m.src_vqual,
            m.recording_id,
            m.recording_mbid,
            tc.canonical_recording_mbid,
            tc.canonical_release_mbid,
            m.mb_recording_name,
            m.catalog_duration_ms,
            m.comment_has_distinct_ver,
            m.exact_credit_match,
            m.dur_diff_ms,
            COUNT(DISTINCT m.recording_id) OVER (PARTITION BY m.local_recording_id) AS distinct_rec_cnt,
            COUNT(DISTINCT tc.canonical_recording_mbid) FILTER (WHERE tc.canonical_recording_mbid IS NOT NULL)
                OVER (PARTITION BY m.local_recording_id) AS distinct_canon_cnt,
            COUNT(*) FILTER (WHERE tc.canonical_recording_mbid IS NULL)
                OVER (PARTITION BY m.local_recording_id) AS null_canon_cnt,
            (
                MAX(m.catalog_duration_ms) OVER (PARTITION BY m.local_recording_id)
                - MIN(m.catalog_duration_ms) OVER (PARTITION BY m.local_recording_id)
            ) AS catalog_dur_spread_ms,
            BOOL_OR(m.src_vqual = '' AND m.comment_has_distinct_ver)
                OVER (PARTITION BY m.local_recording_id) AS any_plain_distinct_comment
        FROM work.rec_exact_rel_raw_matches m
        LEFT JOIN work.canon_exact_rel tc ON tc.recording_mbid = m.recording_mbid
        WHERE m.version_ok AND m.rec_artist_ok;

        CREATE TABLE work.rec_exact_rel_rejected AS
        SELECT DISTINCT m.local_recording_id, m.recording_id
        FROM work.rec_exact_rel_raw_matches m
        WHERE (NOT m.version_ok OR NOT m.rec_artist_ok)
          AND NOT EXISTS (
              SELECT 1 FROM work.rec_exact_rel_cands c
              WHERE c.local_recording_id = m.local_recording_id
                AND c.recording_id = m.recording_id
          );

        CREATE TABLE work.rec_exact_rel_resolved AS
        WITH ranked AS (
            SELECT *,
                ROW_NUMBER() OVER (
                    PARTITION BY local_recording_id
                    ORDER BY
                        CASE WHEN has_full_play_evidence AND dur_diff_ms IS NOT NULL AND dur_diff_ms <= 4000 THEN 0 ELSE 1 END,
                        COALESCE(dur_diff_ms, 999999999),
                        recording_mbid ASC
                ) AS rn,
                SUM(CASE WHEN has_full_play_evidence AND dur_diff_ms IS NOT NULL AND dur_diff_ms <= 4000 THEN 1 ELSE 0 END)
                    OVER (PARTITION BY local_recording_id) AS dur_exact_cnt,
                SUM(CASE WHEN has_full_play_evidence AND dur_diff_ms IS NOT NULL AND dur_diff_ms <= 15000 THEN 1 ELSE 0 END)
                    OVER (PARTITION BY local_recording_id) AS dur_close_cnt
            FROM work.rec_exact_rel_cands
        )
        SELECT
            local_recording_id,
            CASE WHEN distinct_rec_cnt = 1 OR (dur_exact_cnt = 1 AND dur_close_cnt = 1) THEN recording_id ELSE NULL END AS recording_id,
            CASE WHEN distinct_rec_cnt = 1 OR (dur_exact_cnt = 1 AND dur_close_cnt = 1) THEN recording_mbid ELSE NULL END AS recording_mbid,
            CAST(NULL AS VARCHAR) AS editorial_redirect_from_mbid,
            CAST(NULL AS VARCHAR) AS resolved_track_mbid,
            canonical_recording_mbid,
            canonical_release_mbid,
            mb_recording_name,
            CASE WHEN distinct_rec_cnt = 1 OR (dur_exact_cnt = 1 AND dur_close_cnt = 1) THEN catalog_duration_ms ELSE NULL END AS catalog_duration_ms,
            CASE
                WHEN distinct_rec_cnt = 1 THEN 'artist_exact_release_track'
                WHEN dur_exact_cnt = 1 AND dur_close_cnt = 1 THEN 'artist_exact_release_track_duration'
                ELSE 'artist_exact_release_track_canonical'
            END AS match_method,
            CASE
                WHEN distinct_rec_cnt = 1 AND artist_status = 'verified' AND album_status = 'verified' AND exact_credit_match
                THEN 'verified'
                ELSE 'probable'
            END AS status,
            CASE
                WHEN distinct_rec_cnt = 1 AND artist_status = 'verified' AND album_status = 'verified' AND exact_credit_match
                THEN 'high'
                ELSE 'medium'
            END AS confidence,
            CASE WHEN distinct_rec_cnt = 1 OR (dur_exact_cnt = 1 AND dur_close_cnt = 1) THEN 'exact_recording' ELSE 'canonical_recording' END AS match_scope,
            (distinct_rec_cnt > 1 AND dur_exact_cnt = 1 AND dur_close_cnt = 1) AS used_duration_for_matching,
            (distinct_rec_cnt > 1 AND dur_exact_cnt = 1 AND dur_close_cnt = 1) AS duration_gated_matching,
            'exact_rel_candidates=' || CAST(distinct_rec_cnt AS VARCHAR) AS evidence_note
        FROM ranked
        WHERE rn = 1
          AND (
              distinct_rec_cnt = 1
              OR (dur_exact_cnt = 1 AND dur_close_cnt = 1)
              OR (
                  distinct_canon_cnt = 1
                  AND null_canon_cnt = 0
                  AND NOT any_plain_distinct_comment
                  AND (catalog_dur_spread_ms IS NULL OR catalog_dur_spread_ms <= 15000)
              )
          );

        -- Reconcile exact-release track matches against Case C release-track MBIDs
        -- (when a recording carries a release-track MBID pointing to a different release):
        -- - Same recording_id -> corroborated verified exact recording
        -- - Different recording_id in same canonical family:
        --     * different_named_album (compilation/single track MBID vs played album release) ->
        --       downgrade exact-release track to `probable exact_recording`
        --     * release_group_match_diff_exact_rel (two editions of same album disagree) ->
        --       assign `probable canonical_recording`
        -- - Different canonical family (or missing) -> conflicting!
        CREATE TABLE work.rec_track_exact_rel_conflicts AS
        SELECT
            er.local_recording_id,
            tf.recording_mbid AS conflict_candidate_mbid,
            tf.mb_recording_name AS conflict_candidate_name,
            'track_mbid_release_conflict' AS conflict_reason
        FROM work.rec_exact_rel_resolved er
        JOIN work.rec_track_family_evidence tf ON tf.local_recording_id = er.local_recording_id
        WHERE (er.recording_id IS NULL OR er.recording_id <> tf.recording_id)
          AND (
              er.canonical_recording_mbid IS NULL
              OR tf.canonical_recording_mbid IS NULL
              OR er.canonical_recording_mbid <> tf.canonical_recording_mbid
          );

        CREATE TABLE work.rec_exact_rel_final AS
        SELECT
            er.local_recording_id,
            CASE
                WHEN tf.local_recording_id IS NOT NULL
                     AND er.recording_id IS NOT NULL
                     AND er.recording_id <> tf.recording_id
                     AND tf.track_release_context = 'release_group_match_diff_exact_rel'
                THEN NULL
                ELSE er.recording_id
            END AS recording_id,
            CASE
                WHEN tf.local_recording_id IS NOT NULL
                     AND er.recording_id IS NOT NULL
                     AND er.recording_id <> tf.recording_id
                     AND tf.track_release_context = 'release_group_match_diff_exact_rel'
                THEN NULL
                ELSE er.recording_mbid
            END AS recording_mbid,
            COALESCE(er.editorial_redirect_from_mbid, tf.editorial_redirect_from_mbid) AS editorial_redirect_from_mbid,
            COALESCE(er.resolved_track_mbid, tf.resolved_track_mbid) AS resolved_track_mbid,
            er.canonical_recording_mbid,
            er.canonical_release_mbid,
            er.mb_recording_name,
            CASE
                WHEN tf.local_recording_id IS NOT NULL
                     AND er.recording_id IS NOT NULL
                     AND er.recording_id <> tf.recording_id
                     AND tf.track_release_context = 'release_group_match_diff_exact_rel'
                THEN NULL
                ELSE er.catalog_duration_ms
            END AS catalog_duration_ms,
            CASE
                WHEN tf.local_recording_id IS NOT NULL
                     AND er.recording_id IS NOT NULL
                     AND er.recording_id <> tf.recording_id
                     AND tf.track_release_context = 'release_group_match_diff_exact_rel'
                THEN 'mbid_track_rg_edition_family'
                ELSE er.match_method
            END AS match_method,
            CASE
                WHEN tf.local_recording_id IS NOT NULL
                     AND er.recording_id IS NOT NULL
                     AND er.recording_id <> tf.recording_id
                THEN 'probable'
                ELSE er.status
            END AS status,
            CASE
                WHEN tf.local_recording_id IS NOT NULL
                     AND er.recording_id IS NOT NULL
                     AND er.recording_id <> tf.recording_id
                THEN 'medium'
                ELSE er.confidence
            END AS confidence,
            CASE
                WHEN tf.local_recording_id IS NOT NULL
                     AND er.recording_id IS NOT NULL
                     AND er.recording_id <> tf.recording_id
                     AND tf.track_release_context = 'release_group_match_diff_exact_rel'
                THEN 'canonical_recording'
                ELSE er.match_scope
            END AS match_scope,
            er.used_duration_for_matching,
            (er.duration_gated_matching OR COALESCE(tf.duration_checked, FALSE)) AS duration_gated_matching,
            CASE
                WHEN tf.local_recording_id IS NOT NULL AND er.recording_id = tf.recording_id
                    THEN 'corroborated_exact_release_and_track_mbid'
                WHEN tf.local_recording_id IS NOT NULL
                     AND er.recording_id IS NOT NULL
                     AND er.recording_id <> tf.recording_id
                     AND tf.track_release_context = 'release_group_match_diff_exact_rel'
                    THEN 'rg_edition_disagreement_same_family'
                WHEN tf.local_recording_id IS NOT NULL
                     AND er.recording_id IS NOT NULL
                     AND er.recording_id <> tf.recording_id
                    THEN 'exact_release_track_diff_album_track_mbid_same_family'
                ELSE er.evidence_note
            END AS evidence_note
        FROM work.rec_exact_rel_resolved er
        LEFT JOIN work.rec_track_family_evidence tf ON tf.local_recording_id = er.local_recording_id
        WHERE er.local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_track_exact_rel_conflicts);

        -- Case C fallback: validated release-track MBIDs without Spotify/ISRC or exact-release match
        -- resolve strictly to `probable canonical_recording` (never over-claiming exact recording!).
        CREATE TABLE work.rec_track_family_fallback AS
        SELECT
            tf.local_recording_id,
            CAST(NULL AS INTEGER) AS recording_id,
            CAST(NULL AS VARCHAR) AS recording_mbid,
            tf.editorial_redirect_from_mbid,
            tf.resolved_track_mbid,
            tf.canonical_recording_mbid,
            tf.canonical_release_mbid,
            tf.mb_recording_name,
            CAST(NULL AS INTEGER) AS catalog_duration_ms,
            tf.raw_method AS match_method,
            'probable' AS status,
            'medium' AS confidence,
            'canonical_recording' AS match_scope,
            FALSE AS used_duration_for_matching,
            tf.duration_checked AS duration_gated_matching,
            'track_ns_' || tf.track_release_context AS evidence_note
        FROM work.rec_track_family_evidence tf
        WHERE tf.canonical_recording_mbid IS NOT NULL
          AND tf.local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_strong_all)
          AND tf.local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_exact_rel_resolved)
          AND tf.local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_track_strong_reconcile_conflicts)
          AND tf.local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_track_exact_rel_conflicts);

        -- Unified conflict table across strong IDs and release-track reconciliation
        CREATE TABLE work.rec_conflicts_final AS
        SELECT * FROM work.rec_conflicts_all
        UNION ALL
        SELECT * FROM work.rec_track_strong_reconcile_conflicts
        UNION ALL
        SELECT * FROM work.rec_track_exact_rel_conflicts;
        """
    )

    # 3d-ii: Release-group track list (only for recs NOT matched on exact release and NOT carrying
    # a Case C release-track MBID).
    # HIERARCHICAL CALIBRATION: Release-group evidence NEVER promotes to `exact_recording`;
    # it assigns `canonical_recording` (family level) when canonical family is known and consistent.
    con.execute(
        f"""
        CREATE TABLE work.rec_rg_track_raw_matches AS
        WITH needed_rgs AS (
            SELECT DISTINCT resolved_release_group_id AS rg_id
            FROM work.unresolved_recs_1
            WHERE resolved_release_group_id IS NOT NULL
              AND album_status IN ('verified', 'probable')
              AND local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_exact_rel_resolved)
              AND local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_exact_rel_cands)
              AND local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_track_family_evidence)
        ),
        rg_recs AS (
            SELECT DISTINCT
                rel.release_group AS rg_id,
                rec.id AS recording_id,
                rec.gid AS recording_mbid,
                rec.name AS mb_recording_name,
                rec.length AS catalog_duration_ms,
                rec.comment AS mb_recording_comment,
                rec.artist_credit AS rec_ac_id,
                {_sql_fold('t.name')} AS track_folded,
                {_sql_fold('rec.name')} AS rec_folded,
                {_sql_version_qualifiers('rec.name')} AS rec_vqual,
                {_sql_version_qualifiers('t.name')} AS trk_vqual
            FROM mb_core.release rel
            JOIN mb_core.medium m ON m.release = rel.id
            JOIN mb_core.track t ON t.medium = m.id
            JOIN mb_core.recording rec ON rec.id = t.recording
            WHERE rel.release_group IN (SELECT rg_id FROM needed_rgs)
              AND NOT COALESCE(rec.video, FALSE)
        ),
        ac_artists AS (
            SELECT DISTINCT acn.artist_credit, acn.artist
            FROM mb_core.artist_credit_name acn
            WHERE acn.artist_credit IN (SELECT DISTINCT rec_ac_id FROM rg_recs)
        )
        SELECT
            ur.local_recording_id,
            ur.artist_status,
            ur.album_status,
            ur.has_full_play_evidence,
            ur.version_qualifiers AS src_vqual,
            rr.recording_id,
            rr.recording_mbid,
            rr.mb_recording_name,
            rr.catalog_duration_ms,
            {_sql_comment_has_distinct_version('rr.mb_recording_comment')} AS comment_has_distinct_ver,
            (rec_ac.artist_count = 1 OR ur.resolved_artist_credit_id = rr.rec_ac_id OR ur.source_artist_folded = {_sql_fold('rec_ac.name')}) AS exact_credit_match,
            CASE
                WHEN ur.supported_observed_length_ms IS NOT NULL AND rr.catalog_duration_ms IS NOT NULL
                THEN ABS(ur.supported_observed_length_ms - rr.catalog_duration_ms)
                ELSE NULL
            END AS dur_diff_ms,
            (
                ur.version_qualifiers = rr.rec_vqual
                AND ur.version_qualifiers = rr.trk_vqual
                AND NOT (ur.version_qualifiers = '' AND {_sql_comment_has_distinct_version('rr.mb_recording_comment')})
            ) AS version_ok,
            CASE
                WHEN ur.resolved_artist_credit_id IS NOT NULL THEN
                    (rr.rec_ac_id = ur.resolved_artist_credit_id)
                WHEN ur.resolved_artist_id IS NOT NULL THEN
                    EXISTS (SELECT 1 FROM ac_artists a WHERE a.artist_credit = rr.rec_ac_id AND a.artist = ur.resolved_artist_id)
                ELSE
                    (ur.source_artist_folded = {_sql_fold('rec_ac.name')})
            END AS rec_artist_ok
        FROM work.unresolved_recs_1 ur
        JOIN rg_recs rr
            ON rr.rg_id = ur.resolved_release_group_id
           AND (rr.track_folded = ur.recording_folded OR rr.rec_folded = ur.recording_folded)
        JOIN mb_core.artist_credit rec_ac ON rec_ac.id = rr.rec_ac_id
        WHERE ur.local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_exact_rel_resolved)
          AND ur.local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_exact_rel_cands)
          AND ur.local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_track_family_evidence);
        """
    )
    _materialize_true_canon("rec_rg_track_raw_matches", "recording_mbid", "canon_rg_track")
    con.execute(
        """
        CREATE TABLE work.rec_rg_track_cands AS
        SELECT
            m.local_recording_id,
            m.artist_status,
            m.album_status,
            m.has_full_play_evidence,
            m.recording_id,
            m.recording_mbid,
            tc.canonical_recording_mbid,
            tc.canonical_release_mbid,
            m.mb_recording_name,
            m.catalog_duration_ms,
            m.exact_credit_match,
            m.dur_diff_ms,
            COUNT(DISTINCT m.recording_id) OVER (PARTITION BY m.local_recording_id) AS distinct_rec_cnt,
            COUNT(DISTINCT tc.canonical_recording_mbid) FILTER (WHERE tc.canonical_recording_mbid IS NOT NULL)
                OVER (PARTITION BY m.local_recording_id) AS distinct_canon_cnt,
            COUNT(*) FILTER (WHERE tc.canonical_recording_mbid IS NULL)
                OVER (PARTITION BY m.local_recording_id) AS null_canon_cnt,
            (
                MAX(m.catalog_duration_ms) OVER (PARTITION BY m.local_recording_id)
                - MIN(m.catalog_duration_ms) OVER (PARTITION BY m.local_recording_id)
            ) AS catalog_dur_spread_ms
        FROM work.rec_rg_track_raw_matches m
        LEFT JOIN work.canon_rg_track tc ON tc.recording_mbid = m.recording_mbid
        WHERE m.version_ok
          AND m.rec_artist_ok
          AND NOT EXISTS (
              SELECT 1 FROM work.rec_exact_rel_rejected rej
              WHERE rej.local_recording_id = m.local_recording_id
                AND rej.recording_id = m.recording_id
          );

        CREATE TABLE work.rec_rg_track_rejected AS
        SELECT DISTINCT m.local_recording_id, m.recording_id
        FROM work.rec_rg_track_raw_matches m
        WHERE (NOT m.version_ok OR NOT m.rec_artist_ok)
          AND NOT EXISTS (
              SELECT 1 FROM work.rec_rg_track_cands c
              WHERE c.local_recording_id = m.local_recording_id
                AND c.recording_id = m.recording_id
          );

        CREATE TABLE work.rec_rejected_candidates AS
        SELECT local_recording_id, recording_id FROM work.rec_exact_rel_rejected
        UNION
        SELECT local_recording_id, recording_id FROM work.rec_rg_track_rejected;

        -- Local recordings whose ONLY title-matching tracks on their verified exact release or RG
        -- were rejected for incompatible version qualifiers or incompatible artist credits.
        CREATE TABLE work.rec_rejected_local_ids AS
        SELECT DISTINCT local_recording_id
        FROM work.rec_rejected_candidates
        WHERE local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_exact_rel_cands)
          AND local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_rg_track_cands);

        -- Release-group track resolution: stays strictly at `canonical_recording` family level!
        -- Never promotes release-group evidence to `exact_recording`.
        CREATE TABLE work.rec_rg_track_resolved AS
        WITH ranked AS (
            SELECT *,
                ROW_NUMBER() OVER (
                    PARTITION BY local_recording_id
                    ORDER BY
                        CASE WHEN has_full_play_evidence AND dur_diff_ms IS NOT NULL AND dur_diff_ms <= 4000 THEN 0 ELSE 1 END,
                        COALESCE(dur_diff_ms, 999999999),
                        recording_mbid ASC
                ) AS rn,
                SUM(CASE WHEN has_full_play_evidence AND dur_diff_ms IS NOT NULL AND dur_diff_ms <= 4000 THEN 1 ELSE 0 END)
                    OVER (PARTITION BY local_recording_id) AS dur_exact_cnt,
                SUM(CASE WHEN has_full_play_evidence AND dur_diff_ms IS NOT NULL AND dur_diff_ms <= 15000 THEN 1 ELSE 0 END)
                    OVER (PARTITION BY local_recording_id) AS dur_close_cnt
            FROM work.rec_rg_track_cands
        )
        SELECT
            local_recording_id,
            CAST(NULL AS INTEGER) AS recording_id,
            CAST(NULL AS VARCHAR) AS recording_mbid,
            CAST(NULL AS VARCHAR) AS editorial_redirect_from_mbid,
            CAST(NULL AS VARCHAR) AS resolved_track_mbid,
            canonical_recording_mbid,
            canonical_release_mbid,
            mb_recording_name,
            CASE WHEN distinct_rec_cnt = 1 THEN catalog_duration_ms ELSE NULL END AS catalog_duration_ms,
            CASE
                WHEN distinct_rec_cnt = 1 THEN 'artist_rg_track_family'
                WHEN dur_exact_cnt = 1 AND dur_close_cnt = 1 THEN 'artist_rg_track_duration_family'
                ELSE 'artist_rg_track_canonical'
            END AS match_method,
            CASE
                WHEN distinct_rec_cnt = 1 AND artist_status = 'verified' AND album_status = 'verified' AND exact_credit_match
                THEN 'verified'
                ELSE 'probable'
            END AS status,
            CASE
                WHEN distinct_rec_cnt = 1 AND artist_status = 'verified' AND album_status = 'verified' AND exact_credit_match
                THEN 'high'
                ELSE 'medium'
            END AS confidence,
            'canonical_recording' AS match_scope,
            (distinct_rec_cnt > 1 AND dur_exact_cnt = 1 AND dur_close_cnt = 1) AS used_duration_for_matching,
            (distinct_rec_cnt > 1 AND dur_exact_cnt = 1 AND dur_close_cnt = 1) AS duration_gated_matching,
            'rg_candidates=' || CAST(distinct_rec_cnt AS VARCHAR) AS evidence_note
        FROM ranked
        WHERE rn = 1
          AND canonical_recording_mbid IS NOT NULL
          AND (
              distinct_rec_cnt = 1
              OR (dur_exact_cnt = 1 AND dur_close_cnt = 1)
              OR (
                  distinct_canon_cnt = 1
                  AND null_canon_cnt = 0
                  AND (catalog_dur_spread_ms IS NULL OR catalog_dur_spread_ms <= 15000)
              )
          );
        """
    )

    # 3e. Artist + Exact Folded Recording Name (single-artist credits for solo artists,
    # exact credit match for collaborations; excludes videos and version-divergent comments!)
    con.execute(
        f"""
        CREATE TABLE work.unresolved_recs_2 AS
        SELECT * FROM work.unresolved_recs_1
        WHERE local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_exact_rel_cands)
          AND local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_rg_track_cands)
          AND local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_rejected_local_ids)
          AND local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_track_family_evidence);

        CREATE TABLE work.rec_artist_title_raw AS
        WITH solo_artists AS (
            SELECT DISTINCT resolved_artist_id AS artist_id
            FROM work.unresolved_recs_2
            WHERE resolved_artist_id IS NOT NULL AND artist_status IN ('verified', 'probable')
        ),
        solo_credits AS (
            SELECT DISTINCT acn.artist AS artist_id, acn.artist_credit
            FROM mb_core.artist_credit_name acn
            JOIN mb_core.artist_credit ac ON ac.id = acn.artist_credit
            WHERE acn.artist IN (SELECT artist_id FROM solo_artists)
              AND ac.artist_count = 1
        ),
        collab_credits AS (
            SELECT DISTINCT resolved_artist_credit_id AS artist_credit
            FROM work.unresolved_recs_2
            WHERE resolved_artist_credit_id IS NOT NULL AND artist_status IN ('verified', 'probable')
        ),
        mb_recs AS (
            SELECT
                sc.artist_id,
                CAST(NULL AS INTEGER) AS match_artist_credit_id,
                rec.id AS recording_id,
                rec.gid AS recording_mbid,
                rec.name AS mb_recording_name,
                rec.length AS catalog_duration_ms,
                rec.comment AS mb_recording_comment,
                {_sql_fold('rec.name')} AS rec_folded,
                {_sql_version_qualifiers('rec.name')} AS rec_vqual
            FROM solo_credits sc
            JOIN mb_core.recording rec ON rec.artist_credit = sc.artist_credit
            WHERE NOT COALESCE(rec.video, FALSE)
            UNION ALL
            SELECT
                CAST(NULL AS INTEGER),
                cc.artist_credit,
                rec.id,
                rec.gid,
                rec.name,
                rec.length,
                rec.comment,
                {_sql_fold('rec.name')},
                {_sql_version_qualifiers('rec.name')}
            FROM collab_credits cc
            JOIN mb_core.recording rec ON rec.artist_credit = cc.artist_credit
            WHERE NOT COALESCE(rec.video, FALSE)
        )
        SELECT
            ur.local_recording_id,
            ur.artist_status,
            ur.has_full_play_evidence,
            mr.recording_id,
            mr.recording_mbid,
            mr.mb_recording_name,
            mr.catalog_duration_ms,
            CASE
                WHEN ur.supported_observed_length_ms IS NOT NULL AND mr.catalog_duration_ms IS NOT NULL
                THEN ABS(ur.supported_observed_length_ms - mr.catalog_duration_ms)
                ELSE NULL
            END AS dur_diff_ms
        FROM work.unresolved_recs_2 ur
        JOIN mb_recs mr
            ON mr.rec_folded = ur.recording_folded
           AND mr.rec_vqual = ur.version_qualifiers
           AND NOT (ur.version_qualifiers = '' AND {_sql_comment_has_distinct_version('mr.mb_recording_comment')})
           AND (
               (ur.resolved_artist_id IS NOT NULL AND mr.artist_id = ur.resolved_artist_id)
               OR (ur.resolved_artist_credit_id IS NOT NULL AND mr.match_artist_credit_id = ur.resolved_artist_credit_id)
           )
        WHERE ur.recording_folded <> '';
        """
    )
    _materialize_true_canon("rec_artist_title_raw", "recording_mbid", "canon_artist_title")
    con.execute(
        """
        CREATE TABLE work.rec_artist_title_cands AS
        SELECT
            r.local_recording_id,
            r.artist_status,
            r.has_full_play_evidence,
            r.recording_id,
            r.recording_mbid,
            tc.canonical_recording_mbid,
            tc.canonical_release_mbid,
            r.mb_recording_name,
            r.catalog_duration_ms,
            r.dur_diff_ms,
            COUNT(DISTINCT r.recording_id) OVER (PARTITION BY r.local_recording_id) AS distinct_rec_cnt,
            COUNT(DISTINCT tc.canonical_recording_mbid) FILTER (WHERE tc.canonical_recording_mbid IS NOT NULL)
                OVER (PARTITION BY r.local_recording_id) AS distinct_canon_cnt,
            COUNT(*) FILTER (WHERE tc.canonical_recording_mbid IS NULL)
                OVER (PARTITION BY r.local_recording_id) AS null_canon_cnt,
            (
                MAX(r.catalog_duration_ms) OVER (PARTITION BY r.local_recording_id)
                - MIN(r.catalog_duration_ms) OVER (PARTITION BY r.local_recording_id)
            ) AS catalog_dur_spread_ms
        FROM work.rec_artist_title_raw r
        LEFT JOIN work.canon_artist_title tc ON tc.recording_mbid = r.recording_mbid;

        -- Unique artist+title match without exact release/ID stays `probable exact_recording`.
        -- Duration disambiguation across candidates in DIFFERENT canonical families (or unmapped)
        -- yields `probable exact_recording`; when all candidates share ONE canonical family,
        -- assign `probable canonical_recording` rather than over-claiming an exact master!
        CREATE TABLE work.rec_artist_title_resolved AS
        WITH ranked AS (
            SELECT *,
                ROW_NUMBER() OVER (
                    PARTITION BY local_recording_id
                    ORDER BY
                        CASE WHEN has_full_play_evidence AND dur_diff_ms IS NOT NULL AND dur_diff_ms <= 4000 THEN 0 ELSE 1 END,
                        COALESCE(dur_diff_ms, 999999999),
                        recording_mbid ASC
                ) AS rn,
                SUM(CASE WHEN has_full_play_evidence AND dur_diff_ms IS NOT NULL AND dur_diff_ms <= 4000 THEN 1 ELSE 0 END)
                    OVER (PARTITION BY local_recording_id) AS dur_exact_cnt,
                SUM(CASE WHEN has_full_play_evidence AND dur_diff_ms IS NOT NULL AND dur_diff_ms <= 15000 THEN 1 ELSE 0 END)
                    OVER (PARTITION BY local_recording_id) AS dur_close_cnt
            FROM work.rec_artist_title_cands
        ),
        decided AS (
            SELECT *,
                (
                    distinct_rec_cnt = 1
                    OR (
                        dur_exact_cnt = 1 AND dur_close_cnt = 1
                        AND NOT (distinct_canon_cnt = 1 AND null_canon_cnt = 0)
                    )
                ) AS emit_exact
            FROM ranked
            WHERE rn = 1
              AND (
                  distinct_rec_cnt = 1
                  OR (dur_exact_cnt = 1 AND dur_close_cnt = 1)
                  OR (
                      distinct_canon_cnt = 1
                      AND null_canon_cnt = 0
                      AND (catalog_dur_spread_ms IS NULL OR catalog_dur_spread_ms <= 15000)
                  )
              )
        )
        SELECT
            local_recording_id,
            CASE WHEN emit_exact THEN recording_id ELSE NULL END AS recording_id,
            CASE WHEN emit_exact THEN recording_mbid ELSE NULL END AS recording_mbid,
            CAST(NULL AS VARCHAR) AS editorial_redirect_from_mbid,
            CAST(NULL AS VARCHAR) AS resolved_track_mbid,
            canonical_recording_mbid,
            canonical_release_mbid,
            mb_recording_name,
            CASE WHEN emit_exact THEN catalog_duration_ms ELSE NULL END AS catalog_duration_ms,
            CASE
                WHEN distinct_rec_cnt = 1 THEN 'artist_recording_exact_unique'
                WHEN emit_exact THEN 'artist_recording_duration_disambiguated'
                ELSE 'artist_recording_canonical_unique'
            END AS match_method,
            'probable' AS status,
            'medium' AS confidence,
            CASE WHEN emit_exact THEN 'exact_recording' ELSE 'canonical_recording' END AS match_scope,
            (distinct_rec_cnt > 1 AND emit_exact) AS used_duration_for_matching,
            (distinct_rec_cnt > 1 AND emit_exact) AS duration_gated_matching,
            'candidates=' || CAST(distinct_rec_cnt AS VARCHAR) AS evidence_note
        FROM decided;
        """
    )

    # 3f. Canonical Data Lookup AS CANDIDATE GENERATION with INDEPENDENT validation of BOTH
    # canonical CSV columns AND underlying MusicBrainz core recording metadata!
    if has_canonical:
        con.execute(
            f"""
            CREATE TABLE work.unresolved_recs_3 AS
            SELECT * FROM work.unresolved_recs_2
            WHERE local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_artist_title_cands)
              AND local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_rejected_local_ids);

            CREATE TABLE work.rec_canonical_lookup AS
            WITH raw_hits AS (
                SELECT
                    ur.local_recording_id,
                    rec.id AS core_recording_id,
                    c.recording_mbid AS canonical_recording_mbid,
                    c.release_mbid AS canonical_release_mbid,
                    c.artist_credit_name AS canon_artist_name,
                    c.recording_name AS canon_recording_name,
                    rec.name AS core_recording_name,
                    rec.comment AS core_recording_comment,
                    rec.video AS core_video,
                    rec.artist_credit AS core_artist_credit_id,
                    rec_ac.name AS core_artist_credit_name,
                    rec_ac.artist_count AS core_artist_count,
                    rec.length AS catalog_duration_ms,
                    ur.source_artist_folded,
                    ur.source_artist_canonical_token,
                    ur.recording_canonical_token,
                    ur.recording_unremastered_canonical_token,
                    ur.resolved_artist_id,
                    ur.resolved_artist_mbid,
                    ur.resolved_artist_credit_id,
                    c.artist_mbids,
                    ur.supported_observed_length_ms,
                    ur.observed_dur_count,
                    ur.observed_max_ms,
                    ur.version_qualifiers AS src_vqual,
                    {_sql_version_qualifiers('c.recording_name')} AS canon_vqual,
                    {_sql_version_qualifiers('rec.name')} AS core_vqual,
                    'exact' AS lookup_kind
                FROM work.unresolved_recs_3 ur
                JOIN mb_canonical.canonical_musicbrainz_data c
                    ON c.combined_lookup = ur.combined_lookup
                JOIN mb_core.recording rec ON rec.gid = c.recording_mbid
                JOIN mb_core.artist_credit rec_ac ON rec_ac.id = rec.artist_credit
                WHERE ur.combined_lookup <> ''
                UNION ALL
                SELECT
                    ur.local_recording_id,
                    rec.id AS core_recording_id,
                    c.recording_mbid AS canonical_recording_mbid,
                    c.release_mbid AS canonical_release_mbid,
                    c.artist_credit_name AS canon_artist_name,
                    c.recording_name AS canon_recording_name,
                    rec.name AS core_recording_name,
                    rec.comment AS core_recording_comment,
                    rec.video AS core_video,
                    rec.artist_credit AS core_artist_credit_id,
                    rec_ac.name AS core_artist_credit_name,
                    rec_ac.artist_count AS core_artist_count,
                    rec.length AS catalog_duration_ms,
                    ur.source_artist_folded,
                    ur.source_artist_canonical_token,
                    ur.recording_canonical_token,
                    ur.recording_unremastered_canonical_token,
                    ur.resolved_artist_id,
                    ur.resolved_artist_mbid,
                    ur.resolved_artist_credit_id,
                    c.artist_mbids,
                    ur.supported_observed_length_ms,
                    ur.observed_dur_count,
                    ur.observed_max_ms,
                    ur.version_qualifiers AS src_vqual,
                    {_sql_version_qualifiers('c.recording_name')} AS canon_vqual,
                    {_sql_version_qualifiers('rec.name')} AS core_vqual,
                    'unremastered' AS lookup_kind
                FROM work.unresolved_recs_3 ur
                JOIN mb_canonical.canonical_musicbrainz_data c
                    ON c.combined_lookup = ur.combined_lookup_unremastered
                JOIN mb_core.recording rec ON rec.gid = c.recording_mbid
                JOIN mb_core.artist_credit rec_ac ON rec_ac.id = rec.artist_credit
                WHERE ur.combined_lookup_unremastered <> ''
                  AND ur.resolved_artist_mbid IS NOT NULL
            ),
            core_ac_artists AS (
                SELECT DISTINCT acn.artist_credit, acn.artist
                FROM mb_core.artist_credit_name acn
                WHERE acn.artist_credit IN (SELECT DISTINCT core_artist_credit_id FROM raw_hits)
            ),
            verified_fields AS (
                SELECT *,
                    (
                        (supported_observed_length_ms IS NOT NULL AND catalog_duration_ms IS NOT NULL)
                        OR (observed_dur_count >= 2 AND observed_max_ms IS NOT NULL AND catalog_duration_ms IS NOT NULL)
                    ) AS duration_checked
                FROM raw_hits h
                WHERE
                    -- Never match music videos or restore a previously rejected recording
                    NOT COALESCE(h.core_video, FALSE)
                    AND NOT (h.src_vqual = '' AND {_sql_comment_has_distinct_version('h.core_recording_comment')})
                    AND NOT EXISTS (
                        SELECT 1 FROM work.rec_rejected_candidates rej
                        WHERE rej.local_recording_id = h.local_recording_id
                          AND rej.recording_id = h.core_recording_id
                    )
                    -- 1. INDEPENDENT CANONICAL CSV ARTIST VERIFICATION (prevents boundary collisions!)
                    AND (
                        (h.resolved_artist_mbid IS NOT NULL AND strpos(COALESCE(h.artist_mbids, ''), h.resolved_artist_mbid) > 0)
                        OR (h.resolved_artist_mbid IS NULL AND h.source_artist_canonical_token <> '' AND h.source_artist_canonical_token = mb_canonical_token(h.canon_artist_name))
                    )
                    -- 2. INDEPENDENT UNDERLYING MB_CORE RECORDING ARTIST-CREDIT VERIFICATION
                    AND (
                        CASE
                            WHEN h.resolved_artist_credit_id IS NOT NULL THEN
                                (h.core_artist_credit_id = h.resolved_artist_credit_id)
                            WHEN h.resolved_artist_id IS NOT NULL THEN (
                                EXISTS (
                                    SELECT 1 FROM core_ac_artists a
                                    WHERE a.artist_credit = h.core_artist_credit_id
                                      AND a.artist = h.resolved_artist_id
                                )
                                AND (
                                    h.core_artist_count = 1
                                    OR h.source_artist_canonical_token = mb_canonical_token(h.core_artist_credit_name)
                                )
                            )
                            ELSE (
                                h.source_artist_canonical_token <> ''
                                AND h.source_artist_canonical_token = mb_canonical_token(h.core_artist_credit_name)
                            )
                        END
                    )
                    -- 3. INDEPENDENT RECORDING FIELD VERIFICATION ON BOTH CANONICAL CSV AND MB_CORE RECORDING
                    AND (
                        (
                            h.lookup_kind = 'exact'
                            AND h.recording_canonical_token <> ''
                            AND h.recording_canonical_token = mb_canonical_token(h.canon_recording_name)
                            AND h.recording_canonical_token = mb_canonical_token(h.core_recording_name)
                        )
                        OR (
                            h.lookup_kind = 'unremastered'
                            AND h.recording_unremastered_canonical_token <> ''
                            AND h.recording_unremastered_canonical_token = mb_canonical_token(h.canon_recording_name)
                            AND (
                                h.recording_unremastered_canonical_token = mb_canonical_token(h.core_recording_name)
                                OR h.recording_canonical_token = mb_canonical_token(h.core_recording_name)
                            )
                        )
                    )
                    -- 4. Never merge distinct version qualifiers (validate BOTH canonical CSV and mb_core.recording!)
                    AND h.src_vqual = h.canon_vqual
                    AND h.src_vqual = h.core_vqual
                    -- 5. Conservative duration compatibility guard
                    AND (
                        h.supported_observed_length_ms IS NULL
                        OR h.catalog_duration_ms IS NULL
                        OR ABS(h.supported_observed_length_ms - h.catalog_duration_ms) <= 15000
                    )
                    AND (
                        h.observed_dur_count < 2
                        OR h.observed_max_ms IS NULL
                        OR h.catalog_duration_ms IS NULL
                        OR h.observed_max_ms <= h.catalog_duration_ms + 20000
                    )
            ),
            ranked AS (
                SELECT *,
                    COUNT(DISTINCT canonical_recording_mbid) OVER (PARTITION BY local_recording_id) AS cnt,
                    ROW_NUMBER() OVER (
                        PARTITION BY local_recording_id
                        ORDER BY CASE WHEN lookup_kind = 'exact' THEN 0 ELSE 1 END, canonical_recording_mbid
                    ) AS rn
                FROM verified_fields
            )
            SELECT
                local_recording_id,
                core_recording_id AS recording_id,
                CAST(NULL AS VARCHAR) AS recording_mbid,
                CAST(NULL AS VARCHAR) AS editorial_redirect_from_mbid,
                CAST(NULL AS VARCHAR) AS resolved_track_mbid,
                canonical_recording_mbid,
                canonical_release_mbid,
                core_recording_name AS mb_recording_name,
                catalog_duration_ms,
                CASE WHEN lookup_kind = 'exact' THEN 'canonical_data_lookup' ELSE 'canonical_data_unremastered' END AS match_method,
                'probable' AS status,
                'medium' AS confidence,
                'canonical_recording' AS match_scope,
                FALSE AS used_duration_for_matching,
                duration_checked AS duration_gated_matching,
                CASE WHEN lookup_kind = 'exact' THEN 'canonical_fields_verified' ELSE 'canonical_unremastered_verified' END AS evidence_note
            FROM ranked
            WHERE cnt = 1 AND rn = 1;
            """
        )
    else:
        con.execute(
            """
            CREATE TABLE work.rec_canonical_lookup (
                local_recording_id VARCHAR, recording_id INTEGER, recording_mbid VARCHAR,
                editorial_redirect_from_mbid VARCHAR, resolved_track_mbid VARCHAR,
                canonical_recording_mbid VARCHAR, canonical_release_mbid VARCHAR,
                mb_recording_name VARCHAR, catalog_duration_ms INTEGER,
                match_method VARCHAR, status VARCHAR, confidence VARCHAR, match_scope VARCHAR,
                used_duration_for_matching BOOLEAN, duration_gated_matching BOOLEAN, evidence_note VARCHAR
            );
            """
        )

    # Final Recording Assignment (strictly 1 row per local_recording_id!)
    con.execute(
        """
        CREATE TABLE work.resolved_recordings_base AS
        WITH assigned AS (
            SELECT * FROM work.rec_strong_verified_final
            UNION ALL SELECT * FROM work.rec_strong_canonical
            UNION ALL SELECT * FROM work.rec_exact_rel_final
            UNION ALL SELECT * FROM work.rec_track_family_fallback
            UNION ALL SELECT * FROM work.rec_rg_track_resolved
            UNION ALL SELECT * FROM work.rec_artist_title_resolved
            UNION ALL SELECT * FROM work.rec_canonical_lookup
        ),
        ambig_raw AS (
            SELECT local_recording_id, cand_count, reason FROM work.rec_strong_ambig
            UNION ALL
            SELECT local_recording_id, COUNT(DISTINCT recording_id) AS cand_count, 'multiple_recordings_in_exact_release' AS reason
            FROM work.rec_exact_rel_cands
            WHERE local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_exact_rel_resolved)
            GROUP BY local_recording_id
            UNION ALL
            SELECT local_recording_id, COUNT(DISTINCT recording_id),
                   CASE WHEN COUNT(DISTINCT recording_id) = 1 THEN 'rg_track_no_canonical_family' ELSE 'multiple_recordings_in_rg' END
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
        )
        SELECT
            sr.local_recording_id,
            sr.local_artist_id,
            sr.primary_local_album_id,
            sr.listener_id,
            sr.listener_index,
            sr.provider_scope,
            sr.script_bucket,
            sr.qualifier_bucket,
            sr.recording_name AS source_recording_name,
            sr.source_recording_mbid,
            ns.source_recording_mbid_namespace,
            sr.source_spotify_uri,
            sr.source_isrc,
            sr.observed_dur_count,
            sr.supported_observed_length_ms,
            sr.observed_max_ms,
            sr.has_full_play_evidence,
            sr.qualifying_plays,
            CASE
                WHEN cf.local_recording_id IS NOT NULL THEN 'conflicting'
                WHEN a.local_recording_id IS NOT NULL THEN a.status
                WHEN ab.local_recording_id IS NOT NULL THEN 'ambiguous'
                ELSE 'unresolved'
            END AS status,
            a.recording_id AS resolved_recording_id,
            a.recording_mbid AS resolved_recording_mbid,
            a.editorial_redirect_from_mbid,
            a.resolved_track_mbid,
            a.canonical_recording_mbid,
            a.canonical_release_mbid,
            a.mb_recording_name AS resolved_recording_name,
            a.catalog_duration_ms,
            COALESCE(cf.conflict_reason, a.match_method, ab.reason, 'no_match') AS match_method,
            COALESCE(a.confidence, 'none') AS confidence,
            COALESCE(a.match_scope, 'none') AS match_scope,
            COALESCE(a.used_duration_for_matching, FALSE) AS used_duration_for_matching,
            COALESCE(a.duration_gated_matching, FALSE) AS duration_gated_matching,
            COALESCE(ab.cand_count, CASE WHEN a.local_recording_id IS NOT NULL THEN 1 ELSE 0 END) AS candidate_count,
            cf.conflict_candidate_mbid,
            cf.conflict_candidate_name,
            COALESCE(cf.conflict_reason, a.evidence_note) AS evidence_note
        FROM work.src_recordings sr
        LEFT JOIN work.rec_mbid_namespace ns ON ns.local_recording_id = sr.local_recording_id
        LEFT JOIN assigned a ON a.local_recording_id = sr.local_recording_id
        LEFT JOIN work.rec_conflicts_final cf ON cf.local_recording_id = sr.local_recording_id
        LEFT JOIN ambig ab ON ab.local_recording_id = sr.local_recording_id
            AND a.local_recording_id IS NULL AND cf.local_recording_id IS NULL;
        """
    )

    # =========================================================================
    # STAGE 4: MISSING-ALBUM RELEASE-GROUP MULTIPLICITY ANALYSIS (NON-DESTRUCTIVE!)
    # =========================================================================
    if has_release_status:
        sec_names_sql = ", ".join(f"'{s}'" for s in _NON_STUDIO_SECONDARY_TYPES)
        sec_join = (
            f"""
            LEFT JOIN (
                SELECT j.release_group,
                       BOOL_OR(lower(st.name) IN ({sec_names_sql})) AS is_secondary_non_studio
                FROM mb_core.release_group_secondary_type_join j
                JOIN mb_core.release_group_secondary_type st ON st.id = j.secondary_type
                GROUP BY j.release_group
            ) rgsec ON rgsec.release_group = rg.id
            """
            if (has_rg_sec_join and has_rg_sec_type)
            else ""
        )
        sec_cond = "AND NOT COALESCE(rgsec.is_secondary_non_studio, FALSE)" if (has_rg_sec_join and has_rg_sec_type) else ""
        prim_join = "LEFT JOIN mb_core.release_group_primary_type rgpt ON rgpt.id = rg.type" if has_rg_prim else ""
        prim_cond = "rgpt.name IN ('Album', 'EP')" if has_rg_prim else "FALSE"

        con.execute(
            f"""
            CREATE TABLE work.rec_rg_appearances AS
            WITH resolved_rec_ids AS (
                SELECT DISTINCT resolved_recording_id AS rec_id
                FROM work.resolved_recordings_base
                WHERE resolved_recording_id IS NOT NULL AND status IN ('verified', 'probable')
            ),
            rec_rgs AS (
                SELECT DISTINCT
                    t.recording AS rec_id,
                    rg.id AS rg_id,
                    rg.gid AS rg_mbid,
                    rg.name AS rg_name,
                    rs.name AS release_status_name,
                    ({prim_cond} {sec_cond}) AS is_studio_album_or_ep
                FROM mb_core.track t
                JOIN mb_core.medium m ON m.id = t.medium
                JOIN mb_core.release rel ON rel.id = m.release
                JOIN mb_core.release_group rg ON rg.id = rel.release_group
                LEFT JOIN mb_core.release_status rs ON rs.id = rel.status
                {prim_join}
                {sec_join}
                WHERE t.recording IN (SELECT rec_id FROM resolved_rec_ids)
            )
            SELECT
                rec_id,
                COUNT(DISTINCT CASE WHEN release_status_name = 'Official' THEN rg_id END) AS official_rg_count,
                COUNT(DISTINCT CASE WHEN release_status_name IS NULL THEN rg_id END) AS unknown_status_rg_count,
                COUNT(DISTINCT CASE WHEN release_status_name IS NOT NULL AND release_status_name <> 'Official' THEN rg_id END) AS non_official_rg_count,
                COUNT(DISTINCT CASE WHEN release_status_name = 'Official' AND is_studio_album_or_ep THEN rg_id END) AS studio_album_rg_count,
                CASE
                    WHEN COUNT(DISTINCT CASE WHEN release_status_name = 'Official' THEN rg_id END) = 1
                     AND COUNT(DISTINCT CASE WHEN release_status_name IS NULL THEN rg_id END) = 0
                    THEN MIN(CASE WHEN release_status_name = 'Official' THEN rg_mbid END)
                    ELSE NULL
                END AS inferred_sole_official_rg_mbid,
                CASE
                    WHEN COUNT(DISTINCT CASE WHEN release_status_name = 'Official' THEN rg_id END) = 1
                     AND COUNT(DISTINCT CASE WHEN release_status_name IS NULL THEN rg_id END) = 0
                    THEN MIN(CASE WHEN release_status_name = 'Official' THEN rg_name END)
                    ELSE NULL
                END AS inferred_sole_official_rg_name
            FROM rec_rgs
            GROUP BY rec_id;

            CREATE TABLE work.resolved_recordings AS
            SELECT
                b.*,
                COALESCE(app.official_rg_count, 0) AS official_release_group_count,
                COALESCE(app.unknown_status_rg_count, 0) AS unknown_status_release_group_count,
                COALESCE(app.non_official_rg_count, 0) AS non_official_release_group_count,
                COALESCE(app.studio_album_rg_count, 0) AS studio_album_rg_count,
                app.inferred_sole_official_rg_mbid AS inferred_release_group_mbid,
                app.inferred_sole_official_rg_name AS inferred_release_group_name,
                CASE
                    WHEN b.status NOT IN ('verified', 'probable') THEN 'unresolved_recording'
                    WHEN COALESCE(app.official_rg_count, 0) = 0 AND COALESCE(app.unknown_status_rg_count, 0) > 0 THEN 'only_unknown_status_releases'
                    WHEN COALESCE(app.official_rg_count, 0) = 0 AND COALESCE(app.non_official_rg_count, 0) > 0 THEN 'only_non_official_releases'
                    WHEN COALESCE(app.official_rg_count, 0) = 0 THEN 'no_release_group_found'
                    WHEN app.official_rg_count = 1 AND COALESCE(app.unknown_status_rg_count, 0) = 0 THEN 'single_official_release_group'
                    WHEN app.official_rg_count = 1 AND COALESCE(app.unknown_status_rg_count, 0) > 0 THEN 'single_official_plus_unknown_status'
                    WHEN app.studio_album_rg_count = 1 THEN 'single_studio_album_plus_other_releases'
                    WHEN app.studio_album_rg_count > 1 THEN 'multiple_studio_albums'
                    ELSE 'multiple_non_album_releases'
                END AS album_multiplicity_class
            FROM work.resolved_recordings_base b
            LEFT JOIN work.rec_rg_appearances app ON app.rec_id = b.resolved_recording_id;
            """
        )
    else:
        con.execute(
            """
            CREATE TABLE work.resolved_recordings AS
            SELECT
                b.*,
                CAST(0 AS BIGINT) AS official_release_group_count,
                CAST(0 AS BIGINT) AS unknown_status_release_group_count,
                CAST(0 AS BIGINT) AS non_official_release_group_count,
                CAST(0 AS BIGINT) AS studio_album_rg_count,
                CAST(NULL AS VARCHAR) AS inferred_release_group_mbid,
                CAST(NULL AS VARCHAR) AS inferred_release_group_name,
                CASE
                    WHEN b.status NOT IN ('verified', 'probable') THEN 'unresolved_recording'
                    ELSE 'status_unavailable'
                END AS album_multiplicity_class
            FROM work.resolved_recordings_base b;
            """
        )

    # =========================================================================
    # STAGE 5: UNIFIED TRACK RESOLUTION & AMBIGUOUS/CONFLICT CANDIDATES LOG
    # =========================================================================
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
            st.provider_scope,
            st.track_name AS source_track_name,
            st.album_is_placeholder,
            st.qualifying_plays,
            st.observed_ms_total,
            st.estimated_ms_total,
            st.unknown_duration_plays,
            ra.status AS artist_status,
            ra.resolved_artist_mbid,
            ra.resolved_artist_credit_id,
            ra.resolved_artist_name,
            ra.match_method AS artist_match_method,
            ralb.status AS album_status,
            ralb.resolved_release_mbid,
            ralb.resolved_release_group_mbid,
            ralb.match_scope AS album_match_scope,
            rr.status AS recording_status,
            rr.source_recording_mbid_namespace,
            rr.resolved_recording_mbid,
            rr.resolved_track_mbid,
            rr.canonical_recording_mbid,
            rr.canonical_release_mbid,
            rr.catalog_duration_ms,
            rr.match_method AS recording_match_method,
            rr.confidence AS recording_confidence,
            rr.match_scope AS recording_match_scope,
            rr.used_duration_for_matching,
            rr.duration_gated_matching,
            rr.official_release_group_count,
            rr.unknown_status_release_group_count,
            rr.studio_album_rg_count,
            rr.inferred_release_group_mbid,
            rr.album_multiplicity_class,
            CASE
                WHEN NOT st.album_is_placeholder THEN 'source_provided'
                WHEN rr.status NOT IN ('verified', 'probable') THEN 'unresolved'
                WHEN rr.album_multiplicity_class = 'status_unavailable' THEN 'status_unavailable'
                WHEN rr.album_multiplicity_class = 'single_official_release_group' THEN 'inferred_single_release_group_hypothesis'
                ELSE 'ambiguous_or_unverified_release_group_unassigned'
            END AS missing_album_attribution_status
        FROM work.src_tracks st
        JOIN work.resolved_artists ra ON ra.local_artist_id = st.local_artist_id
        JOIN work.resolved_albums ralb ON ralb.local_album_id = st.local_album_id
        JOIN work.resolved_recordings rr ON rr.local_recording_id = st.local_recording_id;

        CREATE TABLE work.ambiguous_candidates AS
        WITH art_ambig AS (
            SELECT
                'artist' AS entity_type,
                local_artist_id AS local_entity_id,
                'ambiguous' AS candidate_kind,
                artist_mbid AS candidate_mbid,
                mb_artist_name AS candidate_name,
                disambiguation AS candidate_detail,
                total_hits AS corroboration_score,
                ROW_NUMBER() OVER (PARTITION BY local_artist_id ORDER BY total_hits DESC, artist_mbid) AS rank_num
            FROM work.homonym_scores
            WHERE local_artist_id NOT IN (SELECT local_artist_id FROM work.artist_homonym_resolved)
        ),
        art_conf AS (
            SELECT
                'artist' AS entity_type,
                local_artist_id AS local_entity_id,
                'conflicting' AS candidate_kind,
                conflict_candidate_mbid AS candidate_mbid,
                conflict_candidate_name AS candidate_name,
                conflict_reason AS candidate_detail,
                CAST(0 AS BIGINT) AS corroboration_score,
                CAST(1 AS BIGINT) AS rank_num
            FROM work.artist_conflicts_all
        ),
        alb_ambig AS (
            SELECT
                'album' AS entity_type,
                local_album_id AS local_entity_id,
                'ambiguous' AS candidate_kind,
                release_group_mbid AS candidate_mbid,
                rg_name AS candidate_name,
                'rg_primary_type=' || COALESCE(CAST(primary_type_id AS VARCHAR), 'null') AS candidate_detail,
                CAST(0 AS BIGINT) AS corroboration_score,
                ROW_NUMBER() OVER (PARTITION BY local_album_id ORDER BY release_group_mbid) AS rank_num
            FROM work.album_rg_exact_cands
            WHERE cand_count > 1 AND local_album_id NOT IN (SELECT local_album_id FROM work.album_rg_multi_resolved)
        ),
        alb_conf AS (
            SELECT
                'album' AS entity_type,
                local_album_id AS local_entity_id,
                'conflicting' AS candidate_kind,
                conflict_candidate_mbid AS candidate_mbid,
                conflict_candidate_name AS candidate_name,
                conflict_reason AS candidate_detail,
                CAST(0 AS BIGINT) AS corroboration_score,
                CAST(1 AS BIGINT) AS rank_num
            FROM work.album_direct_conflict
        ),
        rec_ambig_union AS (
            SELECT local_recording_id, recording_mbid, mb_recording_name, catalog_duration_ms, dur_diff_ms
            FROM work.rec_exact_rel_cands
            WHERE local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_exact_rel_resolved)
            UNION
            SELECT local_recording_id, recording_mbid, mb_recording_name, catalog_duration_ms, dur_diff_ms
            FROM work.rec_rg_track_cands
            WHERE local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_rg_track_resolved)
            UNION
            SELECT local_recording_id, recording_mbid, mb_recording_name, catalog_duration_ms, dur_diff_ms
            FROM work.rec_artist_title_cands
            WHERE local_recording_id NOT IN (SELECT local_recording_id FROM work.rec_artist_title_resolved)
        ),
        rec_ambig AS (
            SELECT
                'recording' AS entity_type,
                local_recording_id AS local_entity_id,
                'ambiguous' AS candidate_kind,
                recording_mbid AS candidate_mbid,
                mb_recording_name AS candidate_name,
                'catalog_ms=' || COALESCE(CAST(catalog_duration_ms AS VARCHAR), 'null')
                    || ';dur_diff_ms=' || COALESCE(CAST(dur_diff_ms AS VARCHAR), 'null') AS candidate_detail,
                CAST(0 AS BIGINT) AS corroboration_score,
                ROW_NUMBER() OVER (PARTITION BY local_recording_id ORDER BY COALESCE(dur_diff_ms, 999999999), recording_mbid) AS rank_num
            FROM rec_ambig_union
        ),
        rec_conf_raw AS (
            SELECT
                s.local_recording_id AS local_entity_id,
                s.recording_mbid AS candidate_mbid,
                s.mb_recording_name AS candidate_name,
                s.id_source || ':' || COALESCE(s.conflict_reason, c.conflict_reason) AS candidate_detail
            FROM work.rec_strong_all s
            JOIN work.rec_conflicts_all c ON c.local_recording_id = s.local_recording_id
            UNION ALL
            SELECT
                c.local_recording_id AS local_entity_id,
                c.conflict_candidate_mbid AS candidate_mbid,
                c.conflict_candidate_name AS candidate_name,
                'mbid_track:' || c.conflict_reason AS candidate_detail
            FROM work.rec_track_strong_reconcile_conflicts c
            UNION ALL
            SELECT
                c.local_recording_id AS local_entity_id,
                c.conflict_candidate_mbid AS candidate_mbid,
                c.conflict_candidate_name AS candidate_name,
                'mbid_track:' || c.conflict_reason AS candidate_detail
            FROM work.rec_track_exact_rel_conflicts c
        ),
        rec_conf AS (
            SELECT
                'recording' AS entity_type,
                local_entity_id,
                'conflicting' AS candidate_kind,
                candidate_mbid,
                candidate_name,
                candidate_detail,
                CAST(0 AS BIGINT) AS corroboration_score,
                ROW_NUMBER() OVER (PARTITION BY local_entity_id ORDER BY candidate_detail, candidate_mbid) AS rank_num
            FROM rec_conf_raw
        )
        SELECT * FROM art_ambig WHERE rank_num <= 10
        UNION ALL SELECT * FROM art_conf
        UNION ALL SELECT * FROM alb_ambig WHERE rank_num <= 10
        UNION ALL SELECT * FROM alb_conf
        UNION ALL SELECT * FROM rec_ambig WHERE rank_num <= 10
        UNION ALL SELECT * FROM rec_conf WHERE rank_num <= 10;
        """
    )
    t_rec_elapsed = round(time.monotonic() - t_rec, 2)

    conservation = _verify_resolution_invariants(con, source_totals)
    timings = {
        "artists": t_art_elapsed,
        "albums": t_alb_elapsed,
        "recordings_and_tracks": t_rec_elapsed,
    }
    return timings, conservation


def resolve_history_in_memory(
    store: LocalCatalogStore,
    snapshot_id: str,
    history: dict[str, Any],
    *,
    private_root: Path,
    limits: DuckDBLimits | None = None,
) -> dict[str, list[dict[str, Any]]]:
    """Run the full resolution pipeline on an in-memory history dict (used by masked-ID benchmarks)."""
    db_path = store.root / "duckdb" / snapshot_id / "catalog.duckdb"
    src_tables, source_totals = _extract_source_tables(history)
    with open_private_duckdb(db_path, private_root, store.root, limits=limits) as (con, _spill):
        _run_resolution_pipeline(con, src_tables, source_totals)

        def _rows(tbl: str) -> list[dict[str, Any]]:
            cur = con.execute(f"SELECT * FROM work.{tbl}")
            cols = [d[0] for d in cur.description]
            return [dict(zip(cols, row)) for row in cur.fetchall()]

        return {
            "artists": _rows("resolved_artists"),
            "albums": _rows("resolved_albums"),
            "recordings": _rows("resolved_recordings"),
        }


def resolve_listening_history(
    store: LocalCatalogStore,
    snapshot_id: str,
    history_path: str | Path,
    out_dir: str | Path,
    *,
    private_root: str | Path | None = None,
    limits: DuckDBLimits | None = None,
    expected_listener_ids: Sequence[str] | None = None,
    allow_multiple_listeners: bool = True,
) -> dict[str, Any]:
    """Run deterministic, local, provider-independent entity resolution via DuckDB."""
    t0 = time.monotonic()
    history_raw = Path(history_path).expanduser()
    if history_raw.is_symlink() or history_raw.parent.is_symlink() or not history_raw.is_file():
        raise FileNotFoundError(f"Source history file missing or symlinked: {history_raw}")
    history_p = history_raw.resolve()

    out_raw = Path(out_dir).expanduser()
    if out_raw.is_symlink():
        raise ValueError(f"Resolution output directory must not be a symlink: {out_raw}")

    priv_raw = Path(private_root).expanduser() if private_root is not None else out_raw.parent
    if priv_raw.is_symlink():
        raise ValueError(f"Private root must not be a symlink: {priv_raw}")
    priv_root = priv_raw.resolve()

    # Validate physical disjointness and strict containment of out_dir inside priv_root BEFORE any mkdir/chmod!
    validate_disjoint_roots(store.root, priv_root)
    out_p = ensure_safe_contained_path(priv_root, out_raw, label="resolution output directory", allow_root=True)
    validate_disjoint_roots(store.root, out_p)
    ensure_not_inside_repo(priv_root)
    ensure_not_inside_repo(out_p)

    db_path = store.root / "duckdb" / snapshot_id / "catalog.duckdb"
    if not db_path.is_file() or db_path.is_symlink():
        raise FileNotFoundError(f"DuckDB catalog not found at {db_path}. Run `build-db` first.")

    history = _load_history_json(history_p)
    validate_history_listener_scope(
        history,
        expected_listener_ids=expected_listener_ids,
        allow_multiple_listeners=allow_multiple_listeners,
    )

    # Compute and verify catalog fingerprint (source hashes, extraction version, Parquet digests)
    catalog_fingerprint = compute_catalog_fingerprint(store, snapshot_id, verify_parquet_digests=True)
    snap_manifest_path = store.manifest_path(snapshot_id, "snapshot_manifest.json")
    snap_manifest_sha = sha256_file(snap_manifest_path) if snap_manifest_path.is_file() else None
    source_history_sha = sha256_file(history_p)

    src_tables, source_totals = _extract_source_tables(history)

    gen_id, staging_dir = begin_staging_generation(out_p, private_root=priv_root)
    try:
        with open_private_duckdb(db_path, priv_root, store.root, limits=limits) as (con, _spill_dir):
            timings, conservation = _run_resolution_pipeline(con, src_tables, source_totals)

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
        timings["total"] = round(time.monotonic() - t0, 2)

        return finalize_generation(
            out_p,
            gen_id,
            staging_dir,
            snapshot_id=snapshot_id,
            catalog_fingerprint=catalog_fingerprint,
            snapshot_manifest_sha256=snap_manifest_sha,
            source_history_path=history_p,
            source_history_sha256=source_history_sha,
            output_filenames=[fname for _, fname in exports],
            row_counts=counts,
            conservation=conservation,
            private_root=priv_root,
            extra={
                "artist_status": art_summary,
                "album_status": alb_summary,
                "recording_status": rec_summary,
                "timings_seconds": timings,
                "peak_rss_mib": peak_rss_mib,
            },
        )
    except BaseException:
        abort_staging_generation(staging_dir)
        raise
