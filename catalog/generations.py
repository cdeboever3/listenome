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
from .storage import atomic_write_json, ensure_safe_subpath, sha256_file


def begin_staging_generation(resolution_dir: Path) -> tuple[str, Path]:
    """Create a fresh owner-only staging directory for an atomic resolution generation."""
    resolution_dir.mkdir(parents=True, exist_ok=True)
    os.chmod(resolution_dir, 0o700)
    gens_root = resolution_dir / "generations"
    gens_root.mkdir(parents=True, exist_ok=True)
    os.chmod(gens_root, 0o700)
    ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    gen_id = f"gen-{ts}-{uuid.uuid4().hex[:8]}"
    staging = gens_root / f".staging-{gen_id}"
    staging.mkdir(mode=0o700, parents=False, exist_ok=False)
    os.chmod(staging, 0o700)
    return gen_id, staging


def finalize_generation(
    resolution_dir: Path,
    gen_id: str,
    staging_dir: Path,
    *,
    snapshot_id: str,
    snapshot_manifest_sha256: str | None,
    source_history_path: Path,
    source_history_sha256: str,
    output_filenames: list[str],
    row_counts: dict[str, int],
    conservation: dict[str, Any],
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Compute output digests, write manifest inside staging dir, atomically publish generation & pointer."""
    output_files: dict[str, dict[str, Any]] = {}
    for fname in output_filenames:
        fpath = staging_dir / fname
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

    atomic_write_json(staging_dir / "resolution-manifest.json", manifest, mode=0o600)

    final_dir = resolution_dir / "generations" / gen_id
    staging_dir.replace(final_dir)
    os.chmod(final_dir, 0o700)

    pointer = {
        "resolution_schema_version": RESOLUTION_SCHEMA_VERSION,
        "generation_id": gen_id,
        "snapshot_id": snapshot_id,
        "source_history_sha256": source_history_sha256,
        "relative_generation_dir": f"generations/{gen_id}",
        "published_at_utc": now,
    }
    atomic_write_json(resolution_dir / "current-generation.json", pointer, mode=0o600)
    return manifest


def abort_staging_generation(staging_dir: Path) -> None:
    """Clean up an uncommitted staging directory after an error or invariant violation."""
    if staging_dir.exists() and not staging_dir.is_symlink():
        shutil.rmtree(staging_dir, ignore_errors=True)


def load_verified_generation(
    resolution_dir: Path,
    *,
    expected_snapshot_id: str,
    expected_history_path: Path | None = None,
    require_history_match: bool = True,
    verify_output_digests: bool = True,
) -> tuple[Path, dict[str, Any]]:
    """Locate and cryptographically validate the active resolution generation.

    Rejects:
    - missing pointer or manifest
    - symlinked or out-of-root generation directories
    - snapshot_id mismatch
    - resolution_schema_version mismatch
    - missing or modified source history file (when require_history_match=True)
    - missing or tampered Parquet output files
    """
    res_root = resolution_dir.resolve()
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
