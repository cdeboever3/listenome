"""Local-first, S3-ready storage abstraction with strict boundary, symlink, and allowlist enforcement."""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

REPO_ROOT = Path(__file__).resolve().parent.parent


def atomic_write_json(path: Path, data: Any, *, mode: int = 0o644) -> None:
    """Write JSON atomically via temp file + rename."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=2, sort_keys=True)
            fh.write("\n")
        os.chmod(tmp_path, mode)
        tmp_path.replace(path)
    finally:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)


def sha256_file(path: Path, chunk_size: int = 4 * 1024 * 1024) -> str:
    """Stream SHA-256 digest of a file."""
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


def _reject_symlink_chain(path: Path, *, stop_at: Path | None = None) -> None:
    """Reject if `path` or any component down to `stop_at` is a symlink."""
    cur = path
    stop_real = stop_at.resolve() if stop_at is not None else None
    while True:
        if cur.is_symlink():
            raise ValueError(f"Unsafe symlink path rejected: {cur}")
        if stop_real is not None and cur.exists() and cur.resolve() == stop_real:
            break
        if cur.parent == cur:
            break
        cur = cur.parent
        if stop_at is None:
            break


def ensure_not_inside_repo(path: Path) -> None:
    """Ensure a catalog or private storage root is outside the Git repository."""
    resolved = path.resolve()
    repo_real = REPO_ROOT.resolve()
    if resolved == repo_real or resolved.is_relative_to(repo_real):
        raise ValueError(
            f"Storage path {resolved} must be outside the Git repository ({repo_real})."
        )


def validate_disjoint_roots(catalog_dir: Path, private_dir: Path) -> tuple[Path, Path]:
    """Enforce that public catalog and private listening roots are physically disjoint and not symlinks."""
    if catalog_dir.is_symlink():
        raise ValueError(f"Catalog root must not be a symlink: {catalog_dir}")
    if private_dir.is_symlink():
        raise ValueError(f"Private root must not be a symlink: {private_dir}")

    c_real = catalog_dir.resolve()
    p_real = private_dir.resolve()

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
    root_real = root.resolve()
    candidate = root_real / rel

    # Walk every component below root_real and reject any symlink
    cur = root_real
    for part in rel.parts:
        cur = cur / part
        if cur.is_symlink():
            raise ValueError(f"Unsafe symlink inside catalog root rejected: {cur}")

    resolved = candidate.resolve()
    if not resolved.is_relative_to(root_real):
        raise ValueError(f"Path escapes catalog root: {relative_path!r}")
    return resolved


@dataclass(frozen=True)
class SyncObject:
    """Deterministic descriptor for a validated public catalog object ready for S3 sync."""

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
        return ensure_safe_subpath(self.root, Path("parquet") / snapshot_id / license_tier / group / f"{table}.parquet")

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

    def read_latest_snapshot_id(self, *, allow_acquired_fallback: bool = False) -> str | None:
        latest = self.latest_manifest_path()
        if latest.exists():
            data = json.loads(latest.read_text(encoding="utf-8"))
            sid = data.get("snapshot_id")
            if sid:
                return sid
        if allow_acquired_fallback:
            acq = self.latest_acquired_path()
            if acq.exists():
                data = json.loads(acq.read_text(encoding="utf-8"))
                return data.get("snapshot_id")
        return None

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
    """S3-backed CatalogStore URI layout and allowlist-validated synchronization planner.

    No AWS credentials are required to construct URIs or generate deterministic sync plans.
    Synchronization plans are built EXCLUSIVELY from validated manifests and registered public
    table inventories, rejecting symlinks, path traversal, and unexpected/unregistered files.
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
        """Build a deterministic allowlisted list of validated public catalog artifacts for S3.

        Security & licensing guarantees:
        - Rejects any symlink or path escaping `local_store.root`.
        - Rejects any unexpected/unregistered file or symlink anywhere under `parquet/<snapshot_id>/`.
        - Uses explicit registered `table_inventory.json` entries (never directory scanning).
        - For CC0-only plans, emits a tier-filtered `table_inventory.cc0.json` excluding supplementary entries.
        - Orders `manifests/latest.json` strictly LAST and only if it references `snapshot_id`.
        """
        manifest_file = local_store.manifest_path(snapshot_id, "snapshot_manifest.json")
        inventory_file = local_store.manifest_path(snapshot_id, "table_inventory.json")
        license_file = local_store.manifest_path(snapshot_id, "license_manifest.json")

        if not manifest_file.exists():
            raise FileNotFoundError(f"Missing snapshot manifest: {manifest_file}")
        if not inventory_file.exists():
            raise FileNotFoundError(f"Missing table inventory: {inventory_file}")

        manifest_data = json.loads(manifest_file.read_text(encoding="utf-8"))
        inventory_data = json.loads(inventory_file.read_text(encoding="utf-8"))
        if manifest_data.get("snapshot_id") != snapshot_id:
            raise ValueError(f"Snapshot manifest ID mismatch for {snapshot_id}")
        if inventory_data.get("snapshot_id") != snapshot_id:
            raise ValueError(f"Table inventory ID mismatch for {snapshot_id}")

        allowed_tiers = {"cc0"} | ({"supplementary_cc_by_nc_sa"} if include_supplementary else set())
        all_registered_parquet: set[Path] = set()
        parquet_objects: list[SyncObject] = []

        for tname, meta in sorted(inventory_data.get("tables", {}).items()):
            tier = meta.get("license_tier")
            if tier not in ("cc0", "supplementary_cc_by_nc_sa"):
                raise ValueError(f"Unrecognized license tier {tier!r} for table {tname!r}")
            rel_pq = meta.get("relative_parquet_path")
            if not rel_pq:
                raise ValueError(f"Missing relative_parquet_path for table {tname!r}")
            local_pq = ensure_safe_subpath(local_store.root, rel_pq)
            expected_prefix = (local_store.root / "parquet" / snapshot_id / tier).resolve()
            if not local_pq.is_relative_to(expected_prefix):
                raise ValueError(
                    f"Registered table {tname!r} path {local_pq} is outside expected tier prefix {expected_prefix}"
                )
            all_registered_parquet.add(local_pq)

            if tier not in allowed_tiers:
                continue
            if not local_pq.is_file():
                raise FileNotFoundError(f"Registered Parquet table missing: {local_pq}")

            actual_sha = sha256_file(local_pq) if verify_digests else meta.get("parquet_sha256")
            recorded_sha = meta.get("parquet_sha256")
            if verify_digests and recorded_sha and actual_sha != recorded_sha:
                raise ValueError(
                    f"Parquet digest mismatch for {tname!r}: expected {recorded_sha}, got {actual_sha}"
                )

            parquet_objects.append(
                SyncObject(
                    local_path=local_pq,
                    s3_key=self._key(rel_pq),
                    size_bytes=local_pq.stat().st_size,
                    content_type="application/vnd.apache.parquet",
                    license_tier=tier,
                    artifact_kind="parquet",
                    sha256=actual_sha,
                )
            )

        # Reject ANY unexpected or unregistered file or symlink anywhere in parquet/<snapshot_id>/
        parquet_root = ensure_safe_subpath(local_store.root, Path("parquet") / snapshot_id)
        if parquet_root.exists():
            for dirpath, dirnames, filenames in os.walk(parquet_root, followlinks=False):
                dp = Path(dirpath)
                for dname in dirnames:
                    cand_dir = dp / dname
                    if cand_dir.is_symlink():
                        raise ValueError(f"Unexpected symlink directory in public parquet tree: {cand_dir}")
                for fname in filenames:
                    cand_file = dp / fname
                    if cand_file.is_symlink():
                        raise ValueError(f"Unexpected symlink file in public parquet tree: {cand_file}")
                    if cand_file.resolve() not in all_registered_parquet:
                        raise ValueError(
                            f"Unexpected unregistered file in public parquet tree: {cand_file}. "
                            "Refusing to construct S3 sync plan."
                        )

        # Snapshot archives (optional, strictly allowlisted from snapshot_manifest.json)
        snapshot_objects: list[SyncObject] = []
        if include_snapshots:
            for src_name, src in sorted(manifest_data.get("sources", {}).items()):
                for file_info in src.get("files", []):
                    rel_path = file_info.get("relative_path")
                    tier = file_info.get("license_tier")
                    if not rel_path or tier not in ("cc0", "supplementary_cc_by_nc_sa"):
                        raise ValueError(f"Invalid snapshot file entry in source {src_name!r}")
                    if tier not in allowed_tiers:
                        continue
                    local_p = ensure_safe_subpath(local_store.root, rel_path)
                    if not local_p.is_file():
                        raise FileNotFoundError(f"Registered snapshot archive missing: {local_p}")
                    expected_sha = file_info.get("sha256")
                    actual_sha = sha256_file(local_p) if verify_digests else expected_sha
                    if verify_digests and expected_sha and actual_sha != expected_sha:
                        raise ValueError(f"Snapshot archive digest mismatch for {rel_path}")
                    snapshot_objects.append(
                        SyncObject(
                            local_path=local_p,
                            s3_key=self._key(rel_path),
                            size_bytes=local_p.stat().st_size,
                            content_type="application/octet-stream",
                            license_tier=tier,
                            artifact_kind="snapshot",
                            sha256=actual_sha,
                        )
                    )

        # Versioned manifests (tier-specific inventory for CC0-only plans!)
        manifest_objects: list[SyncObject] = []
        if include_supplementary:
            manifest_pairs = [
                ("snapshot_manifest.json", manifest_file),
                ("table_inventory.json", inventory_file),
            ]
        else:
            cc0_inv_file = local_store.manifest_path(snapshot_id, "table_inventory.cc0.json")
            cc0_inv_payload = {
                "pipeline_schema_version": inventory_data.get("pipeline_schema_version"),
                "extraction_schema_version": inventory_data.get("extraction_schema_version"),
                "snapshot_id": snapshot_id,
                "license_filter": "cc0",
                "tables": {
                    k: v
                    for k, v in inventory_data.get("tables", {}).items()
                    if v.get("license_tier") == "cc0"
                },
                "updated_at_utc": inventory_data.get("updated_at_utc"),
            }
            atomic_write_json(cc0_inv_file, cc0_inv_payload)
            manifest_pairs = [
                ("snapshot_manifest.json", manifest_file),
                ("table_inventory.cc0.json", cc0_inv_file),
            ]
        if license_file.exists():
            manifest_pairs.append(("license_manifest.json", license_file))

        for mname, mpath in sorted(manifest_pairs):
            ensure_safe_subpath(local_store.root, mpath.relative_to(local_store.root))
            manifest_objects.append(
                SyncObject(
                    local_path=mpath,
                    s3_key=self._key("manifests", "snapshots", snapshot_id, mname),
                    size_bytes=mpath.stat().st_size,
                    content_type="application/json",
                    license_tier="metadata",
                    artifact_kind="manifest",
                    sha256=sha256_file(mpath) if verify_digests else None,
                )
            )

        # Order: data objects first (sorted), then versioned manifests (sorted), then latest.json LAST!
        ordered: list[SyncObject] = (
            sorted(snapshot_objects, key=lambda o: o.s3_key)
            + sorted(parquet_objects, key=lambda o: o.s3_key)
            + sorted(manifest_objects, key=lambda o: o.s3_key)
        )

        if publish_latest_pointer:
            latest = local_store.latest_manifest_path()
            if latest.exists():
                latest_data = json.loads(latest.read_text(encoding="utf-8"))
                if latest_data.get("snapshot_id") == snapshot_id and latest_data.get("state") == "validated":
                    ordered.append(
                        SyncObject(
                            local_path=latest,
                            s3_key=self._key("manifests", "latest.json"),
                            size_bytes=latest.stat().st_size,
                            content_type="application/json",
                            license_tier="metadata",
                            artifact_kind="latest_pointer",
                            sha256=sha256_file(latest) if verify_digests else None,
                        )
                    )

        return ordered

    def execute_sync(
        self,
        objects: list[SyncObject],
        *,
        dry_run: bool = True,
    ) -> dict[str, Any]:
        """Synchronize planned objects to S3 in exact order (latest pointer strictly last).

        Defaults to dry_run=True (zero AWS calls).
        """
        summary: dict[str, Any] = {
            "bucket": self.bucket,
            "prefix": self.prefix,
            "dry_run": dry_run,
            "object_count": len(objects),
            "total_bytes": sum(o.size_bytes for o in objects),
            "by_license_tier": {},
            "by_artifact_kind": {},
            "publish_order_last_key": objects[-1].s3_key if objects else None,
        }
        for obj in objects:
            summary["by_license_tier"][obj.license_tier] = (
                summary["by_license_tier"].get(obj.license_tier, 0) + obj.size_bytes
            )
            summary["by_artifact_kind"][obj.artifact_kind] = (
                summary["by_artifact_kind"].get(obj.artifact_kind, 0) + 1
            )
        if dry_run:
            return summary

        import boto3  # Imported lazily so local workflows have zero AWS dependency

        client = boto3.client("s3")
        uploaded = 0
        for obj in objects:
            extra_args: dict[str, Any] = {
                "ContentType": obj.content_type,
                "Metadata": {
                    "license-tier": obj.license_tier,
                    "artifact-kind": obj.artifact_kind,
                },
            }
            if obj.sha256:
                extra_args["Metadata"]["sha256"] = obj.sha256
            client.upload_file(str(obj.local_path), self.bucket, obj.s3_key, ExtraArgs=extra_args)
            uploaded += 1
        summary["uploaded"] = uploaded
        return summary
