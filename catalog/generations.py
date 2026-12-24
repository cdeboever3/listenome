"""Atomic, digest-bound resolution generation publishing and validation."""

from __future__ import annotations

import json
import os
import shutil
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from . import PIPELINE_SCHEMA_VERSION, RESOLUTION_SCHEMA_VERSION
from .storage import (
    atomic_write_json,
    ensure_not_inside_repo,
    ensure_safe_contained_path,
    ensure_safe_subpath,
    reject_symlinks_to_boundary,
    sha256_file,
)


def _validate_resolution_dir(resolution_dir: Path, private_root: Path | None) -> Path:
    if private_root is not None:
        return ensure_safe_contained_path(
            private_root,
            resolution_dir,
            label="resolution directory",
            allow_root=True,
        )
    if resolution_dir.is_symlink():
        raise ValueError(f"Resolution directory must not be a symlink: {resolution_dir}")
    resolved = resolution_dir.resolve()
    ensure_not_inside_repo(resolved)
    return resolved


def begin_staging_generation(
    resolution_dir: Path,
    *,
    private_root: Path | None = None,
) -> tuple[str, Path]:
    """Create a fresh owner-only staging directory for an atomic resolution generation.

    Validates `resolution_dir` and `generations/` (and all ancestors back to `private_root`)
    for symlinks and physical containment BEFORE any mkdir, chmod, or file creation.
    """
    res_real = _validate_resolution_dir(resolution_dir, private_root)
    boundary = private_root.resolve() if private_root is not None else res_real

    # Validate resolution_dir and generations/ BEFORE mkdir/chmod!
    gens_raw = resolution_dir / "generations"
    reject_symlinks_to_boundary(resolution_dir, boundary, label="resolution directory")
    reject_symlinks_to_boundary(gens_raw, boundary, label="generations directory")
    if gens_raw.exists() and not gens_raw.is_dir():
        raise ValueError(f"Expected generations directory, found non-directory: {gens_raw}")

    res_real.mkdir(parents=True, exist_ok=True)
    os.chmod(res_real, 0o700)

    gens_root = ensure_safe_contained_path(res_real, res_real / "generations", label="generations directory")
    gens_root.mkdir(parents=True, exist_ok=True)
    os.chmod(gens_root, 0o700)
    reject_symlinks_to_boundary(gens_root, boundary, label="generations directory")

    ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    gen_id = f"gen-{ts}-{uuid.uuid4().hex[:8]}"
    staging = ensure_safe_contained_path(gens_root, gens_root / f".staging-{gen_id}", label="staging generation dir")
    staging.mkdir(mode=0o700, parents=False, exist_ok=False)
    os.chmod(staging, 0o700)
    return gen_id, staging


def finalize_generation(
    resolution_dir: Path,
    gen_id: str,
    staging_dir: Path,
    *,
    snapshot_id: str,
    catalog_fingerprint: str,
    snapshot_manifest_sha256: str | None,
    source_history_path: Path,
    source_history_sha256: str,
    output_filenames: list[str],
    row_counts: dict[str, int],
    conservation: dict[str, Any],
    private_root: Path | None = None,
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Compute output digests, write manifest inside staging dir, atomically publish generation & pointer."""
    res_real = _validate_resolution_dir(resolution_dir, private_root)
    gens_root = ensure_safe_contained_path(res_real, res_real / "generations", label="generations directory")
    ensure_safe_contained_path(gens_root, staging_dir, label="staging directory")

    output_files: dict[str, dict[str, Any]] = {}
    for fname in output_filenames:
        fpath = ensure_safe_subpath(staging_dir, fname)
        if not fpath.is_file() or fpath.is_symlink():
            raise FileNotFoundError(f"Expected staged output file missing or unsafe: {fpath}")
        os.chmod(fpath, 0o600)
        stem = fpath.stem
        output_files[fname] = {
            "sha256": sha256_file(fpath),
            "size_bytes": fpath.stat().st_size,
            "rows": int(row_counts.get(stem, 0)),
        }

    now = datetime.now(timezone.utc).isoformat()
    manifest: dict[str, Any] = {
        "pipeline_schema_version": PIPELINE_SCHEMA_VERSION,
        "resolution_schema_version": RESOLUTION_SCHEMA_VERSION,
        "generation_id": gen_id,
        "snapshot_id": snapshot_id,
        "catalog_fingerprint": catalog_fingerprint,
        "snapshot_manifest_sha256": snapshot_manifest_sha256,
        "source_history_sha256": source_history_sha256,
        "source_history_size_bytes": source_history_path.stat().st_size,
        "resolved_at_utc": now,
        "conservation": conservation,
        "output_counts": row_counts,
        "output_files": output_files,
    }
    if extra:
        manifest.update(extra)

    atomic_write_json(ensure_safe_subpath(staging_dir, "resolution-manifest.json"), manifest, mode=0o600)

    final_dir = ensure_safe_contained_path(gens_root, gens_root / gen_id, label="final generation dir")
    if final_dir.exists() or final_dir.is_symlink():
        raise ValueError(f"Final generation path already exists or is unsafe: {final_dir}")
    staging_dir.replace(final_dir)
    os.chmod(final_dir, 0o700)

    pointer_path = ensure_safe_subpath(res_real, "current-generation.json")
    pointer = {
        "resolution_schema_version": RESOLUTION_SCHEMA_VERSION,
        "generation_id": gen_id,
        "snapshot_id": snapshot_id,
        "catalog_fingerprint": catalog_fingerprint,
        "source_history_sha256": source_history_sha256,
        "relative_generation_dir": f"generations/{gen_id}",
        "published_at_utc": now,
    }
    atomic_write_json(pointer_path, pointer, mode=0o600)
    return manifest


def abort_staging_generation(staging_dir: Path) -> None:
    """Clean up an uncommitted staging directory after an error or invariant violation."""
    if staging_dir.exists() and not staging_dir.is_symlink():
        shutil.rmtree(staging_dir, ignore_errors=True)


def load_verified_generation(
    resolution_dir: Path,
    *,
    expected_snapshot_id: str,
    expected_catalog_fingerprint: str | None = None,
    expected_history_path: Path | None = None,
    private_root: Path | None = None,
    require_history_match: bool = True,
    verify_output_digests: bool = True,
) -> tuple[Path, dict[str, Any]]:
    """Locate and cryptographically validate the active resolution generation.

    Rejects:
    - missing pointer or manifest
    - symlinked or out-of-root resolution/generation directories
    - snapshot_id mismatch
    - catalog_fingerprint mismatch (mutated manifest, inventory, or catalog Parquets)
    - resolution_schema_version mismatch
    - missing or modified source history file (when require_history_match=True)
    - missing or tampered Parquet output files
    """
    res_root = _validate_resolution_dir(resolution_dir, private_root)
    pointer_path = ensure_safe_subpath(res_root, "current-generation.json")
    if not pointer_path.is_file():
        raise FileNotFoundError(
            f"No published resolution generation found at {pointer_path}. Run `python3 -m catalog resolve` first."
        )
    pointer = json.loads(pointer_path.read_text(encoding="utf-8"))
    rel_gen_dir = pointer.get("relative_generation_dir")
    if not rel_gen_dir:
        raise ValueError("Invalid current-generation.json: missing relative_generation_dir")

    gen_dir = ensure_safe_subpath(res_root, rel_gen_dir)
    if not gen_dir.is_dir():
        raise FileNotFoundError(f"Resolution generation directory missing: {gen_dir}")

    manifest_path = ensure_safe_subpath(gen_dir, "resolution-manifest.json")
    if not manifest_path.is_file():
        raise FileNotFoundError(f"Resolution manifest missing: {manifest_path}")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    if manifest.get("resolution_schema_version") != RESOLUTION_SCHEMA_VERSION:
        raise ValueError(
            f"Resolution schema version mismatch: found {manifest.get('resolution_schema_version')!r}, "
            f"expected {RESOLUTION_SCHEMA_VERSION}"
        )

    if manifest.get("snapshot_id") != expected_snapshot_id:
        raise ValueError(
            f"Resolution snapshot mismatch: generation was built against {manifest.get('snapshot_id')!r}, "
            f"but requested snapshot is {expected_snapshot_id!r}."
        )

    if expected_catalog_fingerprint is not None:
        recorded_fp = manifest.get("catalog_fingerprint")
        if not recorded_fp or recorded_fp != expected_catalog_fingerprint:
            raise ValueError(
                f"Catalog fingerprint mismatch: generation was built against {str(recorded_fp)[:12]!r}, "
                f"but active catalog fingerprint is {expected_catalog_fingerprint[:12]!r}. "
                "Re-run `python3 -m catalog resolve` against the current validated catalog."
            )

    if require_history_match:
        if expected_history_path is None:
            raise ValueError("Source history path is required for generation verification.")
        hist_p = Path(expected_history_path)
        if hist_p.is_symlink() or not hist_p.is_file():
            raise FileNotFoundError(f"Source history file missing or unsafe: {hist_p}")
        actual_hist_sha = sha256_file(hist_p)
        expected_hist_sha = manifest.get("source_history_sha256")
        if actual_hist_sha != expected_hist_sha:
            raise ValueError(
                f"Source history digest mismatch: {hist_p} has sha256={actual_hist_sha[:12]}..., "
                f"but resolution generation was built from sha256={str(expected_hist_sha)[:12]}...."
            )

    if verify_output_digests:
        output_files = manifest.get("output_files")
        if not isinstance(output_files, dict) or not output_files:
            raise ValueError("Resolution manifest declares no output_files")
        for fname, info in output_files.items():
            fpath = ensure_safe_subpath(gen_dir, fname)
            if not fpath.is_file():
                raise FileNotFoundError(f"Resolution output file missing: {fpath}")
            expected_sha = info.get("sha256")
            actual_sha = sha256_file(fpath)
            if actual_sha != expected_sha:
                raise ValueError(
                    f"Resolution output digest mismatch for {fname}: expected {expected_sha}, got {actual_sha}"
                )

    return gen_dir, manifest
