"""Narrowly scoped, reproducible listener-subset preparation for Listenome v2 history snapshots.

Safety and fidelity guarantees:
- Reads the canonical multi-listener `history.listenome.gz` strictly read-only and never modifies it.
- Preserves exact source identifiers, attribution (`rules`), timestamps (`atMs`), qualifying plays,
  durations (`ms`, `method`, `completion`), `evidence`, `alternateTrackIds`, `coverage`, and `diagnostics`.
- Remaps compact `imports` and `tracks` indices deterministically so `src/data/snapshot.ts:restore()`
  produces identical `CanonicalEvent` records for the selected listener(s).
- Enforces physical private-root containment, symlink/case-alias/hard-link protection, and owner-only
  (`0700`/`0600`) output permissions.
- Emits strictly aggregate provenance metadata without private entity names or listener display names.
"""

from __future__ import annotations

import gzip
import json
import os
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Sequence

from .storage import (
    atomic_write_json,
    ensure_not_inside_repo,
    ensure_safe_private_output_file,
    sha256_file,
    validate_disjoint_roots,
)


def validate_history_listener_scope(
    history: dict[str, Any],
    *,
    expected_listener_ids: Sequence[str] | None = None,
    allow_multiple_listeners: bool = True,
) -> list[str]:
    """Validate that `history` contains only permitted listener IDs before resolution or evaluation.

    Returns the ordered list of listener IDs present in `history`.
    Raises ValueError if:
    - `expected_listener_ids` is set and does not match the exact set of listener IDs in `history`.
    - `allow_multiple_listeners` is False and `history` contains more than 1 listener.
    """
    listeners = history.get("listeners") or []
    present_ids = [str(l["id"]) for l in listeners if isinstance(l, dict) and l.get("id")]

    if expected_listener_ids is not None:
        expected_set = {str(lid).strip() for lid in expected_listener_ids if str(lid).strip()}
        if not expected_set:
            raise ValueError("expected_listener_ids must contain at least one non-empty listener ID.")
        present_set = set(present_ids)
        if present_set != expected_set:
            unexpected = sorted(present_set - expected_set)
            missing = sorted(expected_set - present_set)
            raise ValueError(
                f"History listener scope mismatch: expected listener ID(s) {sorted(expected_set)}, "
                f"but input contains {len(present_ids)} listener(s) "
                f"(unexpected={unexpected}, missing={missing})."
            )

    if not allow_multiple_listeners and len(present_ids) > 1:
        raise ValueError(
            f"Refusing to process multi-listener history ({len(present_ids)} listeners) without explicit scope. "
            "Prepare a single-listener input with `python3 -m catalog prepare-listener-history --listener-id <id> --output <path>` "
            "and pass `--history <path> --listener-id <id>`, or pass `--all-listeners` when multi-listener execution is explicitly approved."
        )
    return present_ids


def _compute_listener_totals(
    history: dict[str, Any], selected_listener_ids: set[str]
) -> dict[str, int]:
    accounts = {a["id"]: a for a in history.get("accounts", [])}
    imports = history.get("imports", [])
    imp_to_lid = [accounts[imp["accountId"]]["listenerId"] for imp in imports]

    totals = {
        "total_events": 0,
        "qualifying_plays": 0,
        "identified_qualifying_plays": 0,
        "unidentified_qualifying_plays": 0,
        "observed_ms_total": 0,
        "estimated_ms_total": 0,
        "unknown_duration_plays": 0,
    }
    for row in history.get("rows", []):
        _at_ms, tidx, ms, method, qualifies, _completion, refs, _ev, *_rest = row
        imp_idx = int(refs[0].split(":", 1)[0]) if refs else 0
        lid = imp_to_lid[imp_idx] if imp_to_lid else ""
        if lid not in selected_listener_ids:
            continue
        totals["total_events"] += 1
        if not qualifies:
            continue
        totals["qualifying_plays"] += 1
        if tidx != -1:
            totals["identified_qualifying_plays"] += 1
        else:
            totals["unidentified_qualifying_plays"] += 1
        if ms is None:
            totals["unknown_duration_plays"] += 1
        elif method:
            totals["estimated_ms_total"] += int(ms)
        else:
            totals["observed_ms_total"] += int(ms)
    return totals


def subset_history_by_listeners(
    history: dict[str, Any],
    listener_ids: Sequence[str],
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Extract an exact Listenome v2 snapshot containing only `listener_ids`.

    Preserves all source identifiers, attribution rules, coverage intervals, timestamps,
    qualifying plays, durations, evidence flags, and alternateTrackIds.
    """
    if history.get("version") != 2:
        raise ValueError(f"Unsupported Listenome history snapshot version: {history.get('version')!r}")

    requested = [str(lid).strip() for lid in listener_ids if str(lid).strip()]
    if not requested:
        raise ValueError("At least one --listener-id must be specified.")
    selected_lids = set(requested)

    all_listeners = history.get("listeners") or []
    known_lids = {str(l["id"]) for l in all_listeners}
    missing_lids = sorted(selected_lids - known_lids)
    if missing_lids:
        raise ValueError(f"Requested listener ID(s) not found in source history: {missing_lids}")

    kept_listeners = [l for l in all_listeners if str(l["id"]) in selected_lids]
    all_accounts = history.get("accounts") or []
    kept_accounts = [a for a in all_accounts if str(a["listenerId"]) in selected_lids]
    selected_account_ids = {str(a["id"]) for a in kept_accounts}

    all_imports = history.get("imports") or []
    imp_to_account = [str(imp["accountId"]) for imp in all_imports]
    account_to_lid = {str(a["id"]): str(a["listenerId"]) for a in all_accounts}

    kept_imports: list[dict[str, Any]] = []
    imp_idx_map: dict[int, int] = {}
    for old_idx, imp in enumerate(all_imports):
        if str(imp["accountId"]) in selected_account_ids:
            imp_idx_map[old_idx] = len(kept_imports)
            kept_imports.append(imp)

    kept_coverage = [
        c for c in (history.get("coverage") or []) if str(c.get("accountId")) in selected_account_ids
    ]
    kept_rules = [
        r for r in (history.get("rules") or []) if str(r.get("listenerId")) in selected_lids
    ]

    all_tracks = history.get("tracks") or []
    track_id_to_old_idx = {str(t["id"]): idx for idx, t in enumerate(all_tracks)}

    # First pass over rows: keep only rows belonging exclusively to selected_lids
    selected_rows_raw: list[tuple[list[Any], list[str]]] = []
    referenced_track_indices: set[int] = set()
    referenced_track_ids: set[str] = set()
    for row in history.get("rows") or []:
        refs = row[6]
        if not refs:
            raise ValueError("Encountered event row without observation references.")
        ref_lids = {account_to_lid[imp_to_account[int(ref.split(":", 1)[0])]] for ref in refs}
        if ref_lids & selected_lids:
            if not (ref_lids <= selected_lids):
                raise ValueError(f"Row references mixed listeners: {sorted(ref_lids)}")
            new_refs: list[str] = []
            for ref in refs:
                old_i_str, loc = ref.split(":", 1)
                new_i = imp_idx_map[int(old_i_str)]
                new_refs.append(f"{new_i}:{loc}")
            tidx = int(row[1])
            if tidx != -1:
                referenced_track_indices.add(tidx)
                referenced_track_ids.add(str(all_tracks[tidx]["id"]))
            if len(row) > 8 and row[8]:
                for alt_tid in row[8]:
                    referenced_track_ids.add(str(alt_tid))
                    if str(alt_tid) in track_id_to_old_idx:
                        referenced_track_indices.add(track_id_to_old_idx[str(alt_tid)])
            selected_rows_raw.append((row, new_refs))

    # Also keep entities referenced by kept attribution rules
    rule_artist_ids = {str(r["artistId"]) for r in kept_rules if r.get("artistId")}
    rule_album_ids = {str(r["albumId"]) for r in kept_rules if r.get("albumId")}
    rule_track_ids = {str(r["trackId"]) for r in kept_rules if r.get("trackId")}
    referenced_track_ids.update(rule_track_ids)

    all_artists = history.get("artists") or []
    all_albums = history.get("albums") or []
    all_recordings = history.get("recordings") or []

    # Determine kept artists: owned by selected_lids OR referenced by kept tracks/rules
    referenced_artist_ids = set(rule_artist_ids)
    referenced_album_ids = set(rule_album_ids)
    referenced_recording_ids: set[str] = set()
    for tidx in referenced_track_indices:
        t = all_tracks[tidx]
        referenced_artist_ids.add(str(t["artistId"]))
        referenced_album_ids.add(str(t["albumId"]))
        referenced_recording_ids.add(str(t["recordingId"]))

    kept_artists: list[dict[str, Any]] = []
    kept_artist_ids: set[str] = set()
    for a in all_artists:
        aid = str(a["id"])
        owner_id = a.get("ownerId")
        if (owner_id is not None and str(owner_id) in selected_lids) or aid in referenced_artist_ids:
            if owner_id is not None and str(owner_id) not in selected_lids:
                raise ValueError(
                    f"Entity isolation violation: artist {aid!r} owned by unselected listener {owner_id!r} "
                    "was referenced by selected listener."
                )
            kept_artists.append(a)
            kept_artist_ids.add(aid)

    kept_albums = [
        alb
        for alb in all_albums
        if str(alb["artistId"]) in kept_artist_ids or str(alb["id"]) in referenced_album_ids
    ]
    kept_album_ids = {str(alb["id"]) for alb in kept_albums}

    kept_recordings = [
        rec
        for rec in all_recordings
        if str(rec["artistId"]) in kept_artist_ids or str(rec["id"]) in referenced_recording_ids
    ]
    kept_recording_ids = {str(rec["id"]) for rec in kept_recordings}

    kept_tracks: list[dict[str, Any]] = []
    track_idx_map: dict[int, int] = {}
    for old_idx, t in enumerate(all_tracks):
        tid = str(t["id"])
        if str(t["artistId"]) in kept_artist_ids or old_idx in referenced_track_indices or tid in referenced_track_ids:
            if str(t["artistId"]) not in kept_artist_ids:
                raise ValueError(f"Track {tid!r} references missing artist {t['artistId']!r}")
            if str(t["albumId"]) not in kept_album_ids:
                raise ValueError(f"Track {tid!r} references missing album {t['albumId']!r}")
            if str(t["recordingId"]) not in kept_recording_ids:
                raise ValueError(f"Track {tid!r} references missing recording {t['recordingId']!r}")
            track_idx_map[old_idx] = len(kept_tracks)
            kept_tracks.append(t)

    kept_rows: list[list[Any]] = []
    for row, new_refs in selected_rows_raw:
        old_tidx = int(row[1])
        new_tidx = -1 if old_tidx == -1 else track_idx_map[old_tidx]
        new_row = list(row)
        new_row[1] = new_tidx
        new_row[6] = new_refs
        kept_rows.append(new_row)

    subset: dict[str, Any] = {
        "version": 2,
        "listeners": kept_listeners,
        "accounts": kept_accounts,
        "imports": kept_imports,
        "coverage": kept_coverage,
        "artists": kept_artists,
        "albums": kept_albums,
        "recordings": kept_recordings,
        "tracks": kept_tracks,
        "rules": kept_rules,
        "rows": kept_rows,
    }
    if isinstance(history.get("diagnostics"), dict):
        subset["diagnostics"] = {
            k: v for k, v in history["diagnostics"].items() if str(k) in selected_lids
        }

    # Exact conservation check against source history
    src_totals = _compute_listener_totals(history, selected_lids)
    out_totals = _compute_listener_totals(subset, selected_lids)
    if src_totals != out_totals:
        raise RuntimeError(
            f"Listener subset conservation mismatch: source={src_totals}, subset={out_totals}"
        )

    summary = {
        "selected_listener_ids": [str(l["id"]) for l in kept_listeners],
        "source_listener_count": len(all_listeners),
        "subset_listener_count": len(kept_listeners),
        "accounts": len(kept_accounts),
        "imports": len(kept_imports),
        "coverage_intervals": len(kept_coverage),
        "attribution_rules": len(kept_rules),
        "artists": len(kept_artists),
        "albums": len(kept_albums),
        "recordings": len(kept_recordings),
        "tracks": len(kept_tracks),
        **out_totals,
        "conservation_verified": True,
    }
    return subset, summary


def prepare_listener_history(
    source_history_path: str | Path,
    output_path: str | Path,
    *,
    listener_ids: Sequence[str],
    private_root: str | Path,
    catalog_root: str | Path | None = None,
    manifest_path: str | Path | None = None,
) -> dict[str, Any]:
    """Read `source_history_path` strictly read-only and atomically write a listener-scoped `.listenome.gz`."""
    src_raw = Path(source_history_path).expanduser()
    if src_raw.is_symlink() or src_raw.parent.is_symlink() or not src_raw.is_file():
        raise FileNotFoundError(f"Source history file missing or unsafe: {src_raw}")
    src_p = src_raw.resolve()

    priv_raw = Path(private_root).expanduser()
    if priv_raw.is_symlink():
        raise ValueError(f"Private root must not be a symlink: {priv_raw}")
    priv_root = priv_raw.resolve()
    ensure_not_inside_repo(priv_root)
    if catalog_root is not None:
        validate_disjoint_roots(Path(catalog_root), priv_root)

    out_p = ensure_safe_private_output_file(
        priv_root,
        output_path,
        label="listener history output",
        forbidden_paths=[src_p],
    )
    manifest_p: Path | None = None
    if manifest_path is not None:
        manifest_p = ensure_safe_private_output_file(
            priv_root,
            manifest_path,
            label="listener history manifest",
            forbidden_paths=[src_p, out_p],
        )

    source_sha_before = sha256_file(src_p)
    if str(src_p).endswith(".gz"):
        with gzip.open(src_p, "rt", encoding="utf-8") as fh:
            history = json.load(fh)
    else:
        history = json.loads(src_p.read_text(encoding="utf-8"))

    subset, summary = subset_history_by_listeners(history, listener_ids)

    out_p.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(out_p.parent, 0o700)

    fd, tmp_name = tempfile.mkstemp(prefix=f".{out_p.name}.", dir=out_p.parent)
    tmp_path = Path(tmp_name)
    try:
        os.close(fd)
        os.chmod(tmp_path, 0o600)
        if str(out_p).endswith(".gz"):
            # Deterministic gzip mtime=0 for reproducible digest given identical source input
            with tmp_path.open("wb") as raw_fh:
                with gzip.GzipFile(filename="", mode="wb", fileobj=raw_fh, mtime=0) as gz_fh:
                    encoded = json.dumps(subset, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
                    gz_fh.write(encoded)
        else:
            tmp_path.write_text(
                json.dumps(subset, separators=(",", ":"), ensure_ascii=False), encoding="utf-8"
            )
        os.chmod(tmp_path, 0o600)
        tmp_path.replace(out_p)
    finally:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)

    source_sha_after = sha256_file(src_p)
    if source_sha_after != source_sha_before:
        raise RuntimeError("Canonical source history digest changed unexpectedly!")

    output_sha = sha256_file(out_p)
    result: dict[str, Any] = {
        "prepared_at_utc": datetime.now(timezone.utc).isoformat(),
        "source_history_path": str(src_p),
        "source_history_sha256": source_sha_before,
        "source_history_unchanged": True,
        "output_history_path": str(out_p),
        "output_history_sha256": output_sha,
        "output_size_bytes": out_p.stat().st_size,
        **summary,
    }
    if manifest_p is not None:
        manifest_p.parent.mkdir(parents=True, exist_ok=True)
        os.chmod(manifest_p.parent, 0o700)
        atomic_write_json(manifest_p, result, mode=0o600)
        result["manifest_path"] = str(manifest_p)
    return result
