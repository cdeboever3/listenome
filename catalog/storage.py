"""Local-first, S3-ready storage abstraction with strict boundary, symlink, and fingerprint enforcement."""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol, Sequence

REPO_ROOT = Path(__file__).resolve().parent.parent

# S3 synchronization and remote catalog access are explicitly disabled and deferred for M4.9C
# pending post-M4.9C security review (including manifest snapshot-prefix enforcement and IAM scoping)
# and AWS account provisioning.
S3_SYNC_ENABLED = False

_PROTECTED_PRIVATE_FILENAMES: frozenset[str] = frozenset(
    {
        "history.listenome.gz",
        "accounts.json",
        "diagnostics.json",
        "current-generation.json",
        "resolution-manifest.json",
        "snapshot_manifest.json",
        "table_inventory.json",
        "license_manifest.json",
        "latest.json",
        "latest-acquired.json",
    }
)


def _abs_lexical_path(path: str | Path) -> Path:
    """Return absolute path with `.`/`..` collapsed lexically WITHOUT resolving symlinks."""
    raw = os.path.expanduser(str(path))
    return Path(os.path.abspath(raw))


def reject_symlinks_to_boundary(path: str | Path, boundary: Path, *, label: str = "path") -> None:
    """Reject if `path` or any ancestor component down to `boundary` is a symlink.

    Never resolves `path` before inspecting components, so symlink escapes inside `boundary`
    (or symlinks at `path` itself) are rejected before any mkdir/chmod/open/replace call.
    """
    if boundary.is_symlink():
        raise ValueError(f"Unsafe symlink boundary rejected: {boundary}")
    boundary_real = boundary.resolve()
    cur = _abs_lexical_path(path)
    while True:
        if cur.is_symlink():
            raise ValueError(f"Unsafe symlink in {label} rejected: {cur}")
        if cur.exists():
            try:
                if cur.resolve() == boundary_real:
                    break
            except OSError:
                pass
        if cur.parent == cur:
            break
        cur = cur.parent


def ensure_not_inside_repo(path: str | Path) -> None:
    """Ensure a catalog or private storage path is outside the Git repository."""
    abs_p = _abs_lexical_path(path)
    repo_real = REPO_ROOT.resolve()
    for candidate in (abs_p, abs_p.resolve()):
        if candidate == repo_real or candidate.is_relative_to(repo_real):
            raise ValueError(
                f"Storage path {candidate} must be outside the Git repository ({repo_real})."
            )


def ensure_safe_contained_path(
    root: Path,
    target: str | Path,
    *,
    label: str = "path",
    allow_root: bool = False,
) -> Path:
    """Validate that `target` has no symlinks below `root`, stays physically inside `root`,
    and is outside the Git repository.
    """
    if root.is_symlink():
        raise ValueError(f"Root directory must not be a symlink: {root}")
    root_real = root.resolve()
    abs_t = _abs_lexical_path(target)

    # Walk upward from abs_t to root_real WITHOUT resolving symlinks first
    cur = abs_t
    while True:
        if cur.is_symlink():
            raise ValueError(f"Unsafe symlink in {label} rejected: {cur}")
        if cur.exists():
            try:
                if cur.resolve() == root_real:
                    break
            except OSError:
                pass
        if cur.parent == cur:
            break
        cur = cur.parent

    resolved = abs_t.resolve()
    if resolved == root_real:
        if not allow_root:
            raise ValueError(f"{label} ({resolved}) must be a subpath inside {root_real}")
    elif not resolved.is_relative_to(root_real):
        raise ValueError(
            f"{label} ({resolved}) must be physically contained inside {root_real}."
        )
    ensure_not_inside_repo(resolved)
    return resolved


def ensure_safe_private_output_file(
    private_root: Path,
    target: str | Path,
    *,
    label: str = "output file",
    forbidden_paths: Sequence[Path] = (),
) -> Path:
    """Validate a private derived output file path before creating parent dirs or writing.

    Guarantees:
    - Rejects symlinks on target and every ancestor component back to `private_root`.
    - Enforces physical containment inside `private_root` and outside `REPO_ROOT`.
    - Refuses overwriting source listening histories, ledgers, manifests, or existing generation files.
    """
    resolved = ensure_safe_contained_path(private_root, target, label=label, allow_root=False)
    if resolved.exists() and resolved.is_dir():
        raise ValueError(f"Refusing to overwrite directory as {label}: {resolved}")

    priv_real = private_root.resolve()
    rel = resolved.relative_to(priv_real)
    if "generations" in rel.parts:
        raise ValueError(
            f"Refusing to write {label} inside immutable generations directory: {resolved}"
        )
    if resolved.name in _PROTECTED_PRIVATE_FILENAMES or (
        resolved.name.startswith("ledger-") and resolved.name.endswith(".ndjson.gz")
    ):
        raise ValueError(
            f"Refusing to overwrite protected source or manifest file ({resolved.name}): {resolved}"
        )

    for fp in forbidden_paths:
        if fp is not None:
            fp_real = Path(fp).expanduser().resolve()
            if resolved == fp_real:
                raise ValueError(f"Refusing to overwrite protected source file: {resolved}")
    return resolved


def atomic_write_json(path: Path, data: Any, *, mode: int = 0o644) -> None:
    """Write JSON atomically via temp file + rename, rejecting symlink targets or parents."""
    if path.is_symlink():
        raise ValueError(f"Refusing to write JSON to symlink path: {path}")
    if path.parent.is_symlink():
        raise ValueError(f"Refusing to write JSON inside symlinked directory: {path.parent}")
    if path.exists() and path.is_dir():
        raise ValueError(f"Refusing to overwrite directory with JSON file: {path}")

    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=2, sort_keys=True)
            fh.write("\n")
        os.chmod(tmp_path, mode)
        if path.is_symlink():
            raise ValueError(f"Refusing to replace symlink path: {path}")
        tmp_path.replace(path)
    finally:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)


def sha256_file(path: Path, chunk_size: int = 4 * 1024 * 1024) -> str:
    """Stream SHA-256 digest of a regular non-symlink file."""
    if path.is_symlink():
        raise ValueError(f"Refusing to hash symlink file: {path}")
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(chunk_size)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def directory_size_bytes(path: Path) -> int:
    """Return total byte size of all regular files under a directory (does not follow symlinks)."""
    if not path.exists() or path.is_symlink():
        return 0
    if path.is_file():
        return path.stat().st_size
    total = 0
    for root, _, files in os.walk(path, followlinks=False):
        root_p = Path(root)
        for name in files:
            p = root_p / name
            if p.is_symlink():
                continue
            try:
                total += p.stat().st_size
            except OSError:
                pass
    return total


def free_disk_gib(path: Path) -> float:
    """Return available disk space in GiB for the filesystem hosting path."""
    target = path
    while not target.exists() and target.parent != target:
        target = target.parent
    usage = shutil.disk_usage(target)
    return usage.free / (1024**3)


def validate_disjoint_roots(catalog_dir: Path, private_dir: Path) -> tuple[Path, Path]:
    """Enforce that public catalog and private listening roots are physically disjoint and not symlinks."""
    c_raw = Path(catalog_dir).expanduser()
    p_raw = Path(private_dir).expanduser()
    if c_raw.is_symlink():
        raise ValueError(f"Catalog root must not be a symlink: {c_raw}")
    if p_raw.is_symlink():
        raise ValueError(f"Private root must not be a symlink: {p_raw}")

    c_real = c_raw.resolve()
    p_real = p_raw.resolve()

    if c_real == p_real or c_real.is_relative_to(p_real) or p_real.is_relative_to(c_real):
        raise ValueError(
            f"Public catalog root ({c_real}) and private root ({p_real}) must be physically disjoint."
        )
    return c_real, p_real


def ensure_safe_subpath(root: Path, relative_path: str | Path) -> Path:
    """Resolve `relative_path` under `root`, rejecting absolute paths, traversal, and symlinks."""
    rel = Path(relative_path)
    if rel.is_absolute() or ".." in rel.parts:
        raise ValueError(f"Unsafe relative path rejected: {relative_path!r}")
    if root.is_symlink():
        raise ValueError(f"Catalog root must not be a symlink: {root}")
    root_real = root.resolve()
    candidate = root_real / rel

    # Walk every component below root_real and reject any symlink
    cur = root_real
    for part in rel.parts:
        cur = cur / part
        if cur.is_symlink():
            raise ValueError(f"Unsafe symlink inside root rejected: {cur}")

    resolved = candidate.resolve()
    if not resolved.is_relative_to(root_real):
        raise ValueError(f"Path escapes root: {relative_path!r}")
    return resolved


def compute_catalog_fingerprint(
    local_store: LocalCatalogStore,
    snapshot_id: str,
    *,
    verify_parquet_digests: bool = True,
) -> str:
    """Compute a deterministic cryptographic fingerprint for a catalog snapshot.

    Incorporates:
    - snapshot_id
    - canonical snapshot_manifest.json contents (source hashes, inclusion_profile, metadata,
      excluding volatile `catalog_fingerprint` / `validated_at_utc` self-reference keys)
    - extraction_schema_version and extraction_complete flag
    - sorted table inventory entries with verified Parquet SHA-256 digests and row counts
    """
    inv_path = local_store.manifest_path(snapshot_id, "table_inventory.json")
    if not inv_path.is_file():
        raise FileNotFoundError(f"Missing table inventory for catalog fingerprint: {inv_path}")
    inventory = json.loads(inv_path.read_text(encoding="utf-8"))
    if inventory.get("snapshot_id") != snapshot_id:
        raise ValueError(f"Table inventory snapshot_id mismatch for {snapshot_id}")

    manifest_path = local_store.manifest_path(snapshot_id, "snapshot_manifest.json")
    manifest_canonical: dict[str, Any] | None = None
    if manifest_path.is_file():
        raw_manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        if raw_manifest.get("snapshot_id") != snapshot_id:
            raise ValueError(f"Snapshot manifest snapshot_id mismatch for {snapshot_id}")
        manifest_canonical = {
            k: v
            for k, v in raw_manifest.items()
            if k not in ("catalog_fingerprint", "validated_at_utc")
        }

    tables_fp: list[dict[str, Any]] = []
    for tname, meta in sorted(inventory.get("tables", {}).items()):
        rel_pq = meta.get("relative_parquet_path")
        recorded_sha = meta.get("parquet_sha256")
        if not rel_pq or not recorded_sha:
            raise ValueError(f"Incomplete inventory entry for table {tname!r}")
        local_pq = ensure_safe_subpath(local_store.root, rel_pq)
        if not local_pq.is_file():
            raise FileNotFoundError(f"Registered Parquet table missing: {local_pq}")
        actual_sha = sha256_file(local_pq) if verify_parquet_digests else str(recorded_sha).lower()
        if verify_parquet_digests and actual_sha != str(recorded_sha).lower():
            raise ValueError(
                f"Parquet digest mismatch for {tname!r}: expected {recorded_sha}, got {actual_sha}"
            )
        tables_fp.append(
            {
                "table": tname,
                "rows": int(meta.get("rows", 0)),
                "license_tier": meta.get("license_tier"),
                "relative_parquet_path": rel_pq,
                "parquet_sha256": actual_sha,
                "source_archive_sha256": meta.get("source_archive_sha256"),
                "extraction_schema_version": meta.get("extraction_schema_version"),
            }
        )

    payload = {
        "snapshot_id": snapshot_id,
        "extraction_schema_version": inventory.get("extraction_schema_version"),
        "extraction_complete": inventory.get("extraction_complete"),
        "manifest": manifest_canonical,
        "tables": tables_fp,
    }
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


@dataclass(frozen=True)
class SyncObject:
    """Deterministic descriptor for a validated public catalog object ready for future S3 sync."""

    local_path: Path
    s3_key: str
    size_bytes: int
    content_type: str
    license_tier: str
    artifact_kind: str
    sha256: str | None = None


class CatalogStore(Protocol):
    """Abstract storage interface supporting local filesystem and future S3 prefixes."""

    def parquet_uri(self, snapshot_id: str, license_tier: str, group: str, table: str) -> str: ...
    def manifest_uri(self, snapshot_id: str, filename: str) -> str: ...
    def snapshot_uri(self, source_name: str, source_version: str, filename: str) -> str: ...


class LocalCatalogStore:
    """Local filesystem implementation of CatalogStore."""

    def __init__(self, root: Path) -> None:
        raw = Path(root).expanduser()
        if raw.is_symlink():
            raise ValueError(f"Catalog root must not be a symlink: {raw}")
        self.root = raw.resolve()

    def parquet_path(self, snapshot_id: str, license_tier: str, group: str, table: str) -> Path:
        return ensure_safe_subpath(
            self.root, Path("parquet") / snapshot_id / license_tier / group / f"{table}.parquet"
        )

    def parquet_uri(self, snapshot_id: str, license_tier: str, group: str, table: str) -> str:
        return str(self.parquet_path(snapshot_id, license_tier, group, table))

    def manifest_path(self, snapshot_id: str, filename: str) -> Path:
        return ensure_safe_subpath(self.root, Path("manifests") / "snapshots" / snapshot_id / filename)

    def manifest_uri(self, snapshot_id: str, filename: str) -> str:
        return str(self.manifest_path(snapshot_id, filename))

    def snapshot_path(self, source_name: str, source_version: str, filename: str) -> Path:
        return ensure_safe_subpath(self.root, Path("snapshots") / source_name / source_version / filename)

    def snapshot_uri(self, source_name: str, source_version: str, filename: str) -> str:
        return str(self.snapshot_path(source_name, source_version, filename))

    def latest_manifest_path(self) -> Path:
        return ensure_safe_subpath(self.root, Path("manifests") / "latest.json")

    def latest_acquired_path(self) -> Path:
        return ensure_safe_subpath(self.root, Path("manifests") / "latest-acquired.json")

    def read_latest_snapshot_id(
        self,
        *,
        allow_acquired_fallback: bool = False,
        prefer_acquired: bool = False,
    ) -> str | None:
        """Read active snapshot pointer.

        - `manifests/latest.json` is strictly trusted ONLY when `state == 'validated'`.
        - When `prefer_acquired=True` or `allow_acquired_fallback=True` and `latest-acquired.json`
          is newer than `latest.json` (e.g. a newly downloaded snapshot awaiting verify/extract/build-db),
          returns the acquired snapshot ID without mutating `latest.json`.
        """
        latest = self.latest_manifest_path()
        val_sid: str | None = None
        val_mtime: float = -1.0
        if latest.is_file():
            data = json.loads(latest.read_text(encoding="utf-8"))
            if data.get("state") == "validated" and data.get("snapshot_id"):
                val_sid = str(data["snapshot_id"])
                val_mtime = latest.stat().st_mtime

        acq = self.latest_acquired_path()
        acq_sid: str | None = None
        acq_mtime: float = -1.0
        if acq.is_file():
            data = json.loads(acq.read_text(encoding="utf-8"))
            if data.get("snapshot_id"):
                acq_sid = str(data["snapshot_id"])
                acq_mtime = acq.stat().st_mtime

        if prefer_acquired:
            if acq_sid and (val_sid is None or acq_mtime >= val_mtime):
                return acq_sid
            return val_sid

        if allow_acquired_fallback:
            if acq_sid and (val_sid is None or (acq_sid != val_sid and acq_mtime >= val_mtime)):
                return acq_sid
            return val_sid

        return val_sid

    def write_latest_snapshot_id(self, snapshot_id: str, extra: dict[str, Any] | None = None) -> None:
        payload: dict[str, Any] = {"snapshot_id": snapshot_id, "state": "validated"}
        if extra:
            payload.update(extra)
        atomic_write_json(self.latest_manifest_path(), payload)

    def write_latest_acquired_snapshot_id(self, snapshot_id: str, extra: dict[str, Any] | None = None) -> None:
        payload: dict[str, Any] = {"snapshot_id": snapshot_id, "state": "acquired"}
        if extra:
            payload.update(extra)
        atomic_write_json(self.latest_acquired_path(), payload)


class S3CatalogStore:
    """S3-backed CatalogStore URI layout.

    S3 synchronization and remote catalog execution are explicitly disabled and deferred for M4.9C
    pending post-M4.9C security review (snapshot-prefix allowlisting, IAM scoping, and remote manifest
    verification) and AWS account provisioning.
    """

    def __init__(self, bucket: str, prefix: str = "listenome-catalog") -> None:
        self.bucket = bucket.strip().strip("/")
        self.prefix = prefix.strip().strip("/")

    def _key(self, *parts: str) -> str:
        clean = [p.strip("/") for p in parts if p.strip("/")]
        if self.prefix:
            return "/".join([self.prefix, *clean])
        return "/".join(clean)

    def _uri(self, key: str) -> str:
        return f"s3://{self.bucket}/{key}"

    def parquet_uri(self, snapshot_id: str, license_tier: str, group: str, table: str) -> str:
        return self._uri(self._key("parquet", snapshot_id, license_tier, group, f"{table}.parquet"))

    def manifest_uri(self, snapshot_id: str, filename: str) -> str:
        return self._uri(self._key("manifests", "snapshots", snapshot_id, filename))

    def snapshot_uri(self, source_name: str, source_version: str, filename: str) -> str:
        return self._uri(self._key("snapshots", source_name, source_version, filename))

    def plan_sync(
        self,
        local_store: LocalCatalogStore,
        snapshot_id: str,
        *,
        include_snapshots: bool = False,
        include_supplementary: bool = True,
        verify_digests: bool = True,
        publish_latest_pointer: bool = True,
    ) -> list[SyncObject]:
        raise RuntimeError(
            "S3 synchronization is disabled and deferred for M4.9C pending AWS provisioning and "
            "post-M4.9C security hardening (including strict snapshots/ prefix containment for manifest entries)."
        )

    def execute_sync(
        self,
        objects: list[SyncObject],
        *,
        dry_run: bool = True,
    ) -> dict[str, Any]:
        raise RuntimeError(
            "S3 synchronization is disabled and deferred for M4.9C pending AWS provisioning and "
            "post-M4.9C security hardening."
        )
