"""Snapshot discovery, resumable download with Range validation & recovery, SHA-256 verification."""

from __future__ import annotations

import email.utils
import json
import re
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from . import PIPELINE_SCHEMA_VERSION
from .config import (
    FULLEXPORT_ARCHIVES,
    LICENSE_TIERS,
    MB_CANONICAL_BASE_URL,
    MB_FULLEXPORT_BASE_URL,
    MIN_FREE_DISK_GIB,
    USER_AGENT,
)
from .storage import (
    LocalCatalogStore,
    atomic_write_json,
    ensure_safe_subpath,
    free_disk_gib,
    sha256_file,
)

_CANONICAL_DIR_RE = re.compile(r'href="(musicbrainz-canonical-dump-\d{8}-\d{6}/)"')
_CONTENT_RANGE_RE = re.compile(r"^bytes\s+(\d+)-(\d+)/(\d+|\*)$")


def _http_get_text(url: str, timeout: int = 30) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8").strip()


def _http_head_meta(url: str, timeout: int = 30) -> tuple[int | None, float | None]:
    """Return (content_length, last_modified_epoch) from an HTTP HEAD request."""
    req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        length = resp.headers.get("Content-Length")
        size = int(length) if length and length.isdigit() else None
        lm_raw = resp.headers.get("Last-Modified")
        lm_ts: float | None = None
        if lm_raw:
            try:
                dt = email.utils.parsedate_to_datetime(lm_raw)
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                lm_ts = dt.timestamp()
            except Exception:
                lm_ts = None
        return size, lm_ts


def _http_head_size(url: str, timeout: int = 30) -> int | None:
    size, _ = _http_head_meta(url, timeout=timeout)
    return size


def discover_latest_fullexport() -> str:
    """Return latest MusicBrainz fullexport snapshot version (e.g. '20261216-002810')."""
    latest = _http_get_text(f"{MB_FULLEXPORT_BASE_URL}/LATEST")
    if not re.match(r"^\d{8}-\d{6}$", latest):
        raise ValueError(f"Unexpected LATEST fullexport version: {latest!r}")
    return latest


def discover_latest_canonical() -> str:
    """Return latest MusicBrainz canonical dump directory name by Last-Modified, size, and name."""
    html = _http_get_text(f"{MB_CANONICAL_BASE_URL}/")
    dirs = sorted({m.group(1).rstrip("/") for m in _CANONICAL_DIR_RE.finditer(html)})
    if not dirs:
        raise ValueError("No canonical dump directories found at MetaBrainz endpoint")
    candidates = dirs[-3:] if len(dirs) > 1 else dirs
    best = candidates[-1]
    best_key: tuple[float, int, str] = (-1.0, -1, "")
    for d in candidates:
        size, lm_ts = _http_head_meta(f"{MB_CANONICAL_BASE_URL}/{d}/{d}.tar.zst")
        key = (lm_ts if lm_ts is not None else 0.0, size or 0, d)
        if key > best_key:
            best_key = key
            best = d
    return best


def parse_sha256sums(text: str) -> dict[str, str]:
    """Parse standard sha256sum output ('<hex>  <filename>' or '<hex> *<filename>' or bare '<hex>')."""
    checksums: dict[str, str] = {}
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        parts = line.split(None, 1)
        if len(parts) == 2 and re.match(r"^[0-9a-fA-F]{64}$", parts[0]):
            digest, fname = parts[0].lower(), parts[1].lstrip("*").strip()
            checksums[fname] = digest
        elif len(parts) == 1 and re.match(r"^[0-9a-fA-F]{64}$", parts[0]):
            checksums[""] = parts[0].lower()
    return checksums


def extract_canonical_sha256(text: str, archive_name: str) -> str | None:
    """Extract canonical dump SHA-256 whether bare or paired with filename."""
    parsed = parse_sha256sums(text)
    return parsed.get(archive_name) or parsed.get("")


def _validate_content_range(
    header: str | None, expected_start: int, expected_total: int | None
) -> tuple[int, int, int | None]:
    """Validate HTTP 206 Content-Range header against requested resume offset and total size."""
    if not header:
        raise ValueError("Missing Content-Range header on HTTP 206 response")
    m = _CONTENT_RANGE_RE.match(header.strip())
    if not m:
        raise ValueError(f"Malformed Content-Range header: {header!r}")
    start, end = int(m.group(1)), int(m.group(2))
    total = None if m.group(3) == "*" else int(m.group(3))
    if start != expected_start or end < start:
        raise ValueError(
            f"Unexpected Content-Range bounds {start}-{end} for requested offset {expected_start}"
        )
    if expected_total is not None and total is not None and total != expected_total:
        raise ValueError(
            f"Content-Range total {total} disagrees with expected total {expected_total}"
        )
    if total is not None and end >= total:
        raise ValueError(f"Content-Range end {end} >= total {total}")
    return start, end, total


def _quarantine_corrupt_part(part: Path, reason: str) -> Path:
    """Move a corrupt partial file aside so fresh retry cannot get stuck."""
    ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    quarantined = part.with_name(f"{part.name}.corrupt.{ts}")
    idx = 1
    while quarantined.exists():
        quarantined = part.with_name(f"{part.name}.corrupt.{ts}.{idx}")
        idx += 1
    part.replace(quarantined)
    print(f"[download] Quarantined corrupt partial {part.name} -> {quarantined.name} ({reason})", flush=True)
    return quarantined


def download_file_resumable(
    url: str,
    dest: Path,
    *,
    expected_sha256: str | None = None,
    chunk_size: int = 4 * 1024 * 1024,
    progress_every_mb: int = 100,
    max_retries: int = 2,
    retry_backoff_seconds: float = 2.0,
) -> dict[str, Any]:
    """Download a file with HTTP Range validation, corrupt-partial quarantine, retry, and SHA-256 verification.

    Never discards or overwrites an already-verified destination file.
    """
    dest.parent.mkdir(parents=True, exist_ok=True)
    t0 = time.monotonic()

    if dest.exists():
        if dest.is_symlink():
            raise ValueError(f"Refusing symlinked destination archive: {dest}")
        actual_sha = sha256_file(dest)
        if expected_sha256 and actual_sha != expected_sha256.lower():
            raise ValueError(
                f"Existing finalized file checksum mismatch for {dest.name}: "
                f"expected {expected_sha256}, got {actual_sha}"
            )
        return {
            "filename": dest.name,
            "url": url,
            "size_bytes": dest.stat().st_size,
            "sha256": actual_sha,
            "verified": bool(expected_sha256),
            "reused_existing": True,
            "elapsed_seconds": round(time.monotonic() - t0, 2),
        }

    part = dest.with_name(dest.name + ".part")
    quarantined_files: list[str] = []
    last_error: Exception | None = None

    for attempt in range(max_retries + 1):
        try:
            existing_bytes = part.stat().st_size if part.exists() else 0
            total_size = _http_head_size(url)

            if total_size is not None and existing_bytes > total_size:
                quarantined_files.append(_quarantine_corrupt_part(part, "oversize partial").name)
                existing_bytes = 0

            # If existing partial already reached expected total_size, verify it first;
            # if corrupt, quarantine it and fall through to a fresh GET!
            if total_size is not None and existing_bytes == total_size and existing_bytes > 0:
                actual_sha = sha256_file(part)
                if not expected_sha256 or actual_sha == expected_sha256.lower():
                    part.replace(dest)
                    return {
                        "filename": dest.name,
                        "url": url,
                        "size_bytes": dest.stat().st_size,
                        "sha256": actual_sha,
                        "verified": bool(expected_sha256),
                        "reused_existing": False,
                        "quarantined_partials": quarantined_files,
                        "attempts": attempt + 1,
                        "elapsed_seconds": round(time.monotonic() - t0, 2),
                    }
                quarantined_files.append(_quarantine_corrupt_part(part, "complete partial checksum mismatch").name)
                existing_bytes = 0

            if total_size is None or existing_bytes < total_size:
                headers = {"User-Agent": USER_AGENT}
                if existing_bytes > 0:
                    headers["Range"] = f"bytes={existing_bytes}-"
                req = urllib.request.Request(url, headers=headers)
                with urllib.request.urlopen(req, timeout=120) as resp:
                    status = getattr(resp, "status", 200)
                    expected_write_end: int | None = total_size
                    if existing_bytes > 0:
                        if status == 206:
                            cr_start, cr_end, cr_total = _validate_content_range(
                                resp.headers.get("Content-Range"), existing_bytes, total_size
                            )
                            if cr_total is not None:
                                total_size = cr_total
                            expected_write_end = cr_end + 1
                            mode = "ab"
                        elif status == 200:
                            # Server ignored Range; restart cleanly
                            existing_bytes = 0
                            mode = "wb"
                        else:
                            raise ValueError(f"Unexpected HTTP status {status} on ranged download")
                    else:
                        if status not in (200, 206):
                            raise ValueError(f"Unexpected HTTP status {status} on download")
                        cl = resp.headers.get("Content-Length")
                        if total_size is None and cl and cl.isdigit():
                            total_size = int(cl)
                            expected_write_end = total_size
                        mode = "wb"

                    written = existing_bytes
                    next_report = (
                        ((written // (progress_every_mb * 1024 * 1024)) + 1)
                        * progress_every_mb
                        * 1024
                        * 1024
                    )
                    with part.open(mode) as fh:
                        while True:
                            chunk = resp.read(chunk_size)
                            if not chunk:
                                break
                            fh.write(chunk)
                            written += len(chunk)
                            if written >= next_report:
                                pct = f" ({100.0 * written / total_size:.1f}%)" if total_size else ""
                                mb = written / (1024 * 1024)
                                elapsed = max(0.01, time.monotonic() - t0)
                                rate = (written - existing_bytes) / (1024 * 1024) / elapsed
                                print(
                                    f"[download] {dest.name}: {mb:.0f} MiB{pct} @ {rate:.1f} MiB/s",
                                    flush=True,
                                )
                                next_report += progress_every_mb * 1024 * 1024

                    if expected_write_end is not None and written < expected_write_end:
                        raise ValueError(
                            f"Truncated transfer for {dest.name}: received {written} of {expected_write_end} bytes"
                        )
                    if total_size is not None and written > total_size:
                        quarantined_files.append(_quarantine_corrupt_part(part, "overlong response").name)
                        raise ValueError(
                            f"Overlong transfer for {dest.name}: received {written} > expected {total_size} bytes"
                        )

            actual_sha = sha256_file(part)
            if expected_sha256 and actual_sha != expected_sha256.lower():
                quarantined_files.append(_quarantine_corrupt_part(part, "post-download checksum mismatch").name)
                raise ValueError(
                    f"SHA-256 verification failed for {dest.name}: "
                    f"expected {expected_sha256}, got {actual_sha}"
                )
            part.replace(dest)
            return {
                "filename": dest.name,
                "url": url,
                "size_bytes": dest.stat().st_size,
                "sha256": actual_sha,
                "verified": bool(expected_sha256),
                "reused_existing": False,
                "quarantined_partials": quarantined_files,
                "attempts": attempt + 1,
                "elapsed_seconds": round(time.monotonic() - t0, 2),
            }
        except Exception as exc:
            last_error = exc
            if attempt < max_retries:
                if retry_backoff_seconds > 0:
                    time.sleep(retry_backoff_seconds * (attempt + 1))
                continue
            break

    raise RuntimeError(f"Download failed for {dest.name} after {max_retries + 1} attempts: {last_error}") from last_error


def _archive_license_tier(filename: str) -> str:
    if filename == "mbdump.tar.bz2" or filename.startswith("musicbrainz-canonical-dump-"):
        return "cc0"
    return "supplementary_cc_by_nc_sa"


def build_snapshot_id(
    fullexport_version: str,
    canonical_version: str,
    *,
    include_derived: bool = True,
    include_caa: bool = True,
    include_canonical: bool = True,
) -> str:
    """Create a clean, sortable versioned snapshot identifier reflecting inclusion profile."""
    canon_ts = canonical_version.replace("musicbrainz-canonical-dump-", "") if include_canonical else "none"
    base = f"mb-{fullexport_version}__canon-{canon_ts}"
    if include_derived and include_caa and include_canonical:
        return base
    flags = ["core"]
    if include_derived:
        flags.append("derived")
    if include_caa:
        flags.append("caa")
    if include_canonical:
        flags.append("canonical")
    return f"{base}__profile-{'-'.join(flags)}"


def inspect_remote_snapshots() -> dict[str, Any]:
    """Inspect latest official MetaBrainz snapshot versions and download sizes without downloading."""
    mb_ver = discover_latest_fullexport()
    canon_ver = discover_latest_canonical()
    mb_base = f"{MB_FULLEXPORT_BASE_URL}/{mb_ver}"
    canon_base = f"{MB_CANONICAL_BASE_URL}/{canon_ver}"
    mb_sums = parse_sha256sums(_http_get_text(f"{mb_base}/SHA256SUMS"))
    canon_archive = f"{canon_ver}.tar.zst"
    canon_sha = extract_canonical_sha256(_http_get_text(f"{canon_base}/{canon_archive}.sha256"), canon_archive)

    mb_files = []
    total_bytes = 0
    for fname in FULLEXPORT_ARCHIVES:
        url = f"{mb_base}/{fname}"
        size = _http_head_size(url) or 0
        total_bytes += size
        mb_files.append(
            {
                "filename": fname,
                "url": url,
                "size_bytes": size,
                "sha256": mb_sums.get(fname),
                "license_tier": _archive_license_tier(fname),
            }
        )

    canon_url = f"{canon_base}/{canon_archive}"
    canon_size = _http_head_size(canon_url) or 0
    total_bytes += canon_size

    return {
        "snapshot_id": build_snapshot_id(mb_ver, canon_ver),
        "fullexport": {"version": mb_ver, "base_url": mb_base, "files": mb_files},
        "canonical": {
            "version": canon_ver,
            "base_url": canon_base,
            "files": [
                {
                    "filename": canon_archive,
                    "url": canon_url,
                    "size_bytes": canon_size,
                    "sha256": canon_sha,
                    "license_tier": "cc0",
                }
            ],
        },
        "total_compressed_bytes": total_bytes,
        "total_compressed_gib": round(total_bytes / (1024**3), 2),
    }


def download_snapshot(
    store: LocalCatalogStore,
    *,
    fullexport_version: str | None = None,
    canonical_version: str | None = None,
    include_derived: bool = True,
    include_caa: bool = True,
    include_canonical: bool = True,
    min_free_disk_gib: float = MIN_FREE_DISK_GIB,
) -> dict[str, Any]:
    """Download and verify a versioned snapshot into immutable source directories.

    Records state='acquired' and updates `latest-acquired.json` without advancing `latest.json`
    (which advances only after extraction and DuckDB catalog validation succeed).
    """
    free_gib = free_disk_gib(store.root)
    if free_gib < min_free_disk_gib:
        raise RuntimeError(
            f"Insufficient free disk space: {free_gib:.1f} GiB available, "
            f"minimum safety floor is {min_free_disk_gib:.1f} GiB"
        )

    mb_ver = fullexport_version or discover_latest_fullexport()
    canon_ver = canonical_version or (discover_latest_canonical() if include_canonical else "none")
    snapshot_id = build_snapshot_id(
        mb_ver,
        canon_ver,
        include_derived=include_derived,
        include_caa=include_caa,
        include_canonical=include_canonical,
    )

    mb_base = f"{MB_FULLEXPORT_BASE_URL}/{mb_ver}"
    mb_sums_text = _http_get_text(f"{mb_base}/SHA256SUMS")
    mb_sums = parse_sha256sums(mb_sums_text)

    mb_dir = ensure_safe_subpath(store.root, Path("snapshots") / "musicbrainz-fullexport" / mb_ver)
    mb_dir.mkdir(parents=True, exist_ok=True)
    (mb_dir / "SHA256SUMS").write_text(mb_sums_text + "\n", encoding="utf-8")

    wanted_mb = ["mbdump.tar.bz2"]
    if include_derived:
        wanted_mb.append("mbdump-derived.tar.bz2")
    if include_caa:
        wanted_mb.append("mbdump-cover-art-archive.tar.bz2")

    mb_records = []
    for fname in wanted_mb:
        expected = mb_sums.get(fname)
        if not expected:
            raise ValueError(f"Checksum for {fname} missing in {mb_base}/SHA256SUMS")
        dest = mb_dir / fname
        print(f"[snapshot] Ensuring {fname} (expected sha256={expected[:12]}...)", flush=True)
        rec = download_file_resumable(f"{mb_base}/{fname}", dest, expected_sha256=expected)
        rec["relative_path"] = dest.relative_to(store.root).as_posix()
        rec["license_tier"] = _archive_license_tier(fname)
        mb_records.append(rec)

    sources: dict[str, Any] = {
        "musicbrainz_fullexport": {
            "version": mb_ver,
            "base_url": mb_base,
            "checksum_file_url": f"{mb_base}/SHA256SUMS",
            "files": mb_records,
        }
    }

    if include_canonical:
        canon_base = f"{MB_CANONICAL_BASE_URL}/{canon_ver}"
        canon_archive = f"{canon_ver}.tar.zst"
        canon_sha_url = f"{canon_base}/{canon_archive}.sha256"
        canon_sha_text = _http_get_text(canon_sha_url)
        canon_sha = extract_canonical_sha256(canon_sha_text, canon_archive)
        if not canon_sha:
            raise ValueError(f"Could not parse SHA-256 from {canon_sha_url}: {canon_sha_text!r}")

        canon_dir = ensure_safe_subpath(store.root, Path("snapshots") / "musicbrainz-canonical" / canon_ver)
        canon_dir.mkdir(parents=True, exist_ok=True)
        (canon_dir / f"{canon_archive}.sha256").write_text(canon_sha_text + "\n", encoding="utf-8")

        dest = canon_dir / canon_archive
        print(f"[snapshot] Ensuring {canon_archive} (expected sha256={canon_sha[:12]}...)", flush=True)
        rec = download_file_resumable(f"{canon_base}/{canon_archive}", dest, expected_sha256=canon_sha)
        rec["relative_path"] = dest.relative_to(store.root).as_posix()
        rec["license_tier"] = "cc0"
        sources["musicbrainz_canonical"] = {
            "version": canon_ver,
            "base_url": canon_base,
            "checksum_file_url": canon_sha_url,
            "files": [rec],
        }

    now = datetime.now(timezone.utc).isoformat()
    snapshot_manifest = {
        "pipeline_schema_version": PIPELINE_SCHEMA_VERSION,
        "snapshot_id": snapshot_id,
        "state": "acquired",
        "inclusion_profile": {
            "core": True,
            "derived": include_derived,
            "caa": include_caa,
            "canonical": include_canonical,
        },
        "acquired_at_utc": now,
        "sources": sources,
        "archive_metadata": {},
        "total_snapshot_bytes": sum(f["size_bytes"] for s in sources.values() for f in s["files"]),
        "free_disk_gib_after_download": round(free_disk_gib(store.root), 2),
    }
    atomic_write_json(store.manifest_path(snapshot_id, "snapshot_manifest.json"), snapshot_manifest)

    license_manifest = {
        "pipeline_schema_version": PIPELINE_SCHEMA_VERSION,
        "snapshot_id": snapshot_id,
        "recorded_at_utc": now,
        "tiers": LICENSE_TIERS,
        "separation_policy": {
            "parquet_cc0_prefix": f"parquet/{snapshot_id}/cc0/",
            "parquet_supplementary_prefix": f"parquet/{snapshot_id}/supplementary_cc_by_nc_sa/",
            "duckdb_cc0_schemas": ["mb_core", "mb_canonical"],
            "duckdb_supplementary_schemas": ["mb_derived", "mb_caa"],
            "artwork_images_included": False,
        },
        "archive_copying_texts": {},
    }
    atomic_write_json(store.manifest_path(snapshot_id, "license_manifest.json"), license_manifest)
    store.write_latest_acquired_snapshot_id(snapshot_id, {"acquired_at_utc": now})
    return snapshot_manifest


def verify_snapshot_checksums(store: LocalCatalogStore, snapshot_id: str) -> dict[str, Any]:
    """Re-verify SHA-256 digests and safe paths for all immutable source archives in a snapshot."""
    manifest_path = store.manifest_path(snapshot_id, "snapshot_manifest.json")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("snapshot_id") != snapshot_id:
        raise ValueError(f"Snapshot manifest ID mismatch: expected {snapshot_id!r}")

    sources = manifest.get("sources")
    if not isinstance(sources, dict) or not sources:
        return {
            "snapshot_id": snapshot_id,
            "all_verified": False,
            "reason": "empty_sources",
            "files": [],
        }

    results = []
    all_ok = True
    for src_name, src in sources.items():
        files = src.get("files") if isinstance(src, dict) else None
        if not isinstance(files, list) or not files:
            all_ok = False
            results.append({"source": src_name, "file": None, "ok": False, "reason": "no_files_declared"})
            continue
        for file_info in files:
            rel_path = file_info.get("relative_path")
            expected = file_info.get("sha256")
            fname = file_info.get("filename")
            if not rel_path or not expected or not re.match(r"^[0-9a-fA-F]{64}$", str(expected)):
                all_ok = False
                results.append({"source": src_name, "file": fname, "ok": False, "reason": "invalid_manifest_entry"})
                continue
            try:
                path = ensure_safe_subpath(store.root, rel_path)
            except ValueError as exc:
                all_ok = False
                results.append({"source": src_name, "file": fname, "ok": False, "reason": str(exc)})
                continue
            if not path.is_file():
                results.append({"source": src_name, "file": fname, "ok": False, "reason": "missing"})
                all_ok = False
                continue
            actual = sha256_file(path)
            ok = actual == str(expected).lower()
            if not ok:
                all_ok = False
            results.append({
                "source": src_name,
                "file": fname,
                "ok": ok,
                "expected": str(expected).lower(),
                "actual": actual,
                "size_bytes": path.stat().st_size,
            })

    if not results:
        all_ok = False
    return {"snapshot_id": snapshot_id, "all_verified": all_ok, "files": results}
