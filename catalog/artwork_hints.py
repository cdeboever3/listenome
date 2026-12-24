"""Export local-only artwork resolution hints from DuckDB catalog + verified resolved albums.

Safety, provenance, and licensing guarantees:
- Strictly enforces physical private-root containment, rejects symlinks on output and ancestors,
  and refuses to overwrite repository files, source listening histories, manifests, or generations.
- Verifies catalog fingerprint and generation integrity before exporting.
- Exports ONLY `status = 'verified'` named album matches (strictly excludes placeholder albums,
  `conflicting`, `ambiguous`, `probable`, `unresolved`, and `missing_source_album`).
- Preserves exact release MBID, release group MBID, resolution status, confidence, match method,
  snapshot ID, catalog fingerprint, and supplementary CC-BY-NC-SA-3.0 CAA metadata provenance.
- Explicitly flags `caaApprovalVerifiedLocally: false` and `optInOnly: true` (scripts/enrich-artwork.ts
  does NOT auto-activate exported hints by default while artwork cache/refresh items remain deferred).
"""

from __future__ import annotations

import os
import re
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from . import ARTWORK_HINTS_SCHEMA_VERSION
from .config import LICENSE_TIERS
from .duckdb_runtime import DuckDBLimits, open_private_duckdb
from .generations import load_verified_generation
from .storage import (
    LocalCatalogStore,
    atomic_write_json,
    compute_catalog_fingerprint,
    ensure_not_inside_repo,
    ensure_safe_contained_path,
    ensure_safe_private_output_file,
    validate_disjoint_roots,
)

# Mirrors the exact comment exclusion guard in scripts/artwork-enrichment.ts
_UNSUITABLE_COMMENT_RE = re.compile(
    r"\b(?:promotional|promo|booklet|liner notes|back cover|disc face|disc label|uncropped"
    r"|(?:photo|photograph|scan) of (?:the )?(?:cd|disc|vinyl|record|cassette)\b)\b",
    re.IGNORECASE,
)


def _is_suitable_comment(comment: str | None) -> bool:
    if not comment:
        return True
    return _UNSUITABLE_COMMENT_RE.search(comment) is None


def export_artwork_hints(
    store: LocalCatalogStore,
    snapshot_id: str,
    resolution_dir: str | Path,
    output_path: str | Path,
    *,
    history_path: str | Path | None = None,
    private_root: str | Path | None = None,
    limits: DuckDBLimits | None = None,
) -> dict[str, Any]:
    """Build local-only artwork-hints.json keyed by Listenome canonical album ID."""
    t0 = time.monotonic()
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

    hist_p: Path | None = None
    forbidden: list[Path] = []
    if history_path is not None:
        hist_raw = Path(history_path).expanduser()
        if hist_raw.is_symlink() or hist_raw.parent.is_symlink() or not hist_raw.is_file():
            raise FileNotFoundError(f"Source history file missing or unsafe: {hist_raw}")
        hist_p = hist_raw.resolve()
        forbidden.append(hist_p)

    # Validate output_path BEFORE any mkdir, chmod, or write!
    # Blocks symlinks, repo writes, escaping private_root, overwriting history/manifests/generations.
    out_p = ensure_safe_private_output_file(
        priv_root,
        output_path,
        label="artwork hints output",
        forbidden_paths=forbidden,
    )
    validate_disjoint_roots(store.root, out_p.parent)

    db_path = store.root / "duckdb" / snapshot_id / "catalog.duckdb"
    if not db_path.is_file() or db_path.is_symlink():
        raise FileNotFoundError(f"Catalog DuckDB not found at {db_path}")

    catalog_fingerprint = compute_catalog_fingerprint(store, snapshot_id, verify_parquet_digests=True)
    gen_dir, gen_manifest = load_verified_generation(
        res_p,
        expected_snapshot_id=snapshot_id,
        expected_catalog_fingerprint=catalog_fingerprint,
        expected_history_path=hist_p,
        private_root=priv_root,
        require_history_match=(hist_p is not None),
        verify_output_digests=True,
    )
    resolved_albums_pq = gen_dir / "resolved_albums.parquet"
    resolved_artists_pq = gen_dir / "resolved_artists.parquet"

    with open_private_duckdb(db_path, priv_root, store.root, limits=limits) as (con, _spill_dir):
        con.execute("ATTACH ':memory:' AS ah;")
        con.execute("USE cat;")
        con.execute(
            f"CREATE VIEW ah.resolved_albums AS SELECT * FROM read_parquet('{str(resolved_albums_pq).replace(chr(39), chr(39)*2)}');"
        )
        con.execute(
            f"CREATE VIEW ah.resolved_artists AS SELECT * FROM read_parquet('{str(resolved_artists_pq).replace(chr(39), chr(39)*2)}');"
        )

        existing = {
            (r[0], r[1])
            for r in con.execute(
                "SELECT table_schema, table_name FROM information_schema.tables WHERE table_catalog = 'cat'"
            ).fetchall()
        }
        has_caa = ("ref", "caa_front_covers") in existing
        has_rel_dates = ("ref", "release_first_dates_cc0") in existing

        # STRICTLY export verified NAMED album matches only (never placeholders, conflicting, ambiguous, or probable!)
        verified_albums = con.execute(
            """
            SELECT
                ralb.local_album_id,
                ralb.source_album_name,
                ra.source_artist_name,
                ralb.source_album_mbid,
                ra.source_artist_mbid,
                ralb.resolved_release_mbid,
                ralb.resolved_release_group_id,
                ralb.resolved_release_group_mbid,
                ralb.release_status,
                ralb.match_method,
                ralb.confidence,
                ralb.match_scope,
                ralb.status
            FROM ah.resolved_albums ralb
            JOIN ah.resolved_artists ra ON ra.local_artist_id = ralb.local_artist_id
            WHERE ralb.status = 'verified'
              AND NOT ralb.is_placeholder
              AND ralb.conflict_candidate_mbid IS NULL
              AND ralb.resolved_release_group_mbid IS NOT NULL
              AND ralb.confidence = 'high'
            ORDER BY ralb.local_album_id;
            """
        ).fetchall()

        excluded_counts = dict(
            con.execute(
                """
                SELECT
                    CASE WHEN is_placeholder THEN 'placeholder_excluded' ELSE status END AS reason,
                    COUNT(*)
                FROM ah.resolved_albums
                WHERE status <> 'verified' OR is_placeholder
                GROUP BY 1;
                """
            ).fetchall()
        )

        rg_caa: dict[int, list[dict[str, Any]]] = {}
        if has_caa and verified_albums:
            date_join = (
                "LEFT JOIN ref.release_first_dates_cc0 d ON d.release_id = c.release_id"
                if has_rel_dates
                else ""
            )
            date_cols = (
                "COALESCE(d.first_year, 9999) AS fy, COALESCE(d.first_month, 99) AS fm, COALESCE(d.first_day, 99) AS fd"
                if has_rel_dates
                else "9999 AS fy, 99 AS fm, 99 AS fd"
            )
            caa_rows = con.execute(
                f"""
                WITH target_rgs AS (
                    SELECT DISTINCT resolved_release_group_id AS rg_id
                    FROM ah.resolved_albums
                    WHERE status = 'verified' AND NOT is_placeholder AND resolved_release_group_id IS NOT NULL
                )
                SELECT
                    c.release_group_id,
                    c.release_mbid,
                    c.release_status,
                    c.is_rg_representative,
                    c.has_front,
                    c.has_non_front,
                    c.comment,
                    c.thumb_250_filesize,
                    c.no_edits_pending,
                    {date_cols}
                FROM ref.caa_front_covers c
                {date_join}
                WHERE c.release_group_id IN (SELECT rg_id FROM target_rgs)
                  AND c.has_front = TRUE
                  AND c.has_non_front = FALSE
                  AND c.no_edits_pending = TRUE
                ORDER BY
                    c.release_group_id,
                    CASE WHEN c.is_rg_representative THEN 0 ELSE 1 END,
                    fy, fm, fd, c.release_mbid;
                """
            ).fetchall()
            for r in caa_rows:
                rg_id, rel_mbid, rel_status, is_rep, _hf, _hnf, comment, thumb_sz, _nep, fy, fm, fd = r
                if not _is_suitable_comment(comment):
                    continue
                if rel_status != "Official":
                    continue
                rg_caa.setdefault(int(rg_id), []).append(
                    {
                        "releaseMbid": rel_mbid,
                        "isRepresentative": bool(is_rep),
                        "firstYear": None if fy == 9999 else int(fy),
                        "hasThumb250": thumb_sz is None or int(thumb_sz) > 0,
                    }
                )

    albums_map: dict[str, Any] = {}
    with_caa_front = 0
    confirmed_no_caa_front = 0

    for row in verified_albums:
        (
            local_album_id,
            title,
            artist,
            src_alb_mbid,
            src_art_mbid,
            res_rel_mbid,
            res_rg_id,
            res_rg_mbid,
            rel_status,
            method,
            _confidence,
            match_scope,
            res_status,
        ) = row

        caa_candidates = rg_caa.get(int(res_rg_id), []) if has_caa else []
        rep_rel = next((c["releaseMbid"] for c in caa_candidates if c["isRepresentative"]), None)
        exact_rel_has_front = bool(
            res_rel_mbid and any(c["releaseMbid"] == res_rel_mbid for c in caa_candidates)
        )

        official_rel_mbids: list[str] = []
        seen: set[str] = set()
        for c in caa_candidates:
            rm = c["releaseMbid"]
            if rm not in seen:
                seen.add(rm)
                official_rel_mbids.append(rm)
                if len(official_rel_mbids) >= 5:
                    break

        has_local_front = len(official_rel_mbids) > 0 or exact_rel_has_front
        if has_caa:
            if has_local_front:
                with_caa_front += 1
            else:
                confirmed_no_caa_front += 1

        art_confidence = "canonical-id" if match_scope == "exact_release" else "exact-title-and-credit"

        entry: dict[str, Any] = {
            "identity": {
                "title": title,
                "artist": artist,
                **({"release": src_alb_mbid} if src_alb_mbid else {}),
                **({"artistMbid": src_art_mbid} if src_art_mbid else {}),
            },
            "snapshotId": snapshot_id,
            "resolutionStatus": res_status,
            "confidence": art_confidence,
            "matchMethod": method,
            "matchScope": match_scope,
            "releaseGroupMbid": res_rg_mbid,
            **({"releaseMbid": res_rel_mbid} if res_rel_mbid else {}),
            "releaseStatus": rel_status,
        }
        if has_caa:
            entry["caa"] = {
                "snapshotId": snapshot_id,
                "checkedAgainstLocalDump": True,
                "approvalVerifiedLocally": False,
                "metadataLicenseSpdx": LICENSE_TIERS["supplementary_cc_by_nc_sa"]["spdx"],
                "metadataLicenseUrl": LICENSE_TIERS["supplementary_cc_by_nc_sa"]["url"],
                "hasOfficialFront": has_local_front,
                "exactReleaseHasOfficialFront": exact_rel_has_front,
                **({"representativeOfficialReleaseMbid": rep_rel} if rep_rel else {}),
                "officialFrontReleaseMbids": official_rel_mbids,
            }
        albums_map[local_album_id] = entry

    payload = {
        "version": ARTWORK_HINTS_SCHEMA_VERSION,
        "snapshotId": snapshot_id,
        "catalogFingerprint": catalog_fingerprint,
        "generationId": gen_manifest["generation_id"],
        "sourceHistorySha256": gen_manifest["source_history_sha256"],
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "optInOnly": True,
        "caaMetadataIncluded": has_caa,
        "licensing": {
            "coreEntityMetadata": LICENSE_TIERS["cc0"]["spdx"],
            "caaDumpMetadata": LICENSE_TIERS["supplementary_cc_by_nc_sa"]["spdx"] if has_caa else None,
            "artworkImagesNotice": (
                "Cover art images are not included and remain copyrighted by their respective rights holders."
            ),
        },
        "albums": albums_map,
    }
    out_p.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(out_p.parent, 0o700)
    atomic_write_json(out_p, payload, mode=0o600)

    return {
        "snapshot_id": snapshot_id,
        "catalog_fingerprint": catalog_fingerprint,
        "output_path": str(out_p),
        "hinted_albums": len(albums_map),
        "excluded_by_status": excluded_counts,
        "caa_metadata_included": has_caa,
        "albums_with_local_official_front": with_caa_front,
        "albums_confirmed_no_official_front": confirmed_no_caa_front,
        "elapsed_seconds": round(time.monotonic() - t0, 2),
    }
