"""Controlled DuckDB runtime with private owner-only spill containment and resource limits."""

from __future__ import annotations

import contextlib
import os
import shutil
import tempfile
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator

import duckdb

from .storage import ensure_not_inside_repo, validate_disjoint_roots

DEFAULT_MEMORY_LIMIT = "4GB"
DEFAULT_MAX_TEMP_SIZE = "8GB"


@dataclass(frozen=True)
class DuckDBLimits:
    """Explicit resource limits for DuckDB catalog and resolution queries."""

    memory_limit: str = DEFAULT_MEMORY_LIMIT
    max_temp_directory_size: str = DEFAULT_MAX_TEMP_SIZE
    threads: int | None = None


def _sql_str(val: str) -> str:
    return "'" + val.replace("'", "''") + "'"


def cleanup_stale_temp_dirs(root: Path, *, max_age_seconds: float = 0.0) -> int:
    """Remove leftover DuckDB temporary run directories under `<root>/.duckdb-tmp/`."""
    tmp_parent = root / ".duckdb-tmp"
    if not tmp_parent.exists() or tmp_parent.is_symlink():
        return 0
    import time

    now = time.time()
    removed = 0
    for child in list(tmp_parent.iterdir()):
        if not child.name.startswith("run-"):
            continue
        try:
            age = now - child.stat().st_mtime
            if age >= max_age_seconds:
                shutil.rmtree(child, ignore_errors=True)
                removed += 1
        except OSError:
            pass
    return removed


@contextlib.contextmanager
def open_private_duckdb(
    catalog_db_path: Path,
    private_root: Path,
    catalog_root: Path,
    *,
    limits: DuckDBLimits | None = None,
    cleanup: bool = True,
) -> Iterator[tuple[duckdb.DuckDBPyConnection, Path]]:
    """Open an in-memory DuckDB connection with public catalog attached READ_ONLY and
    spill files strictly confined to an owner-only (0700) directory inside `private_root`.
    """
    validate_disjoint_roots(catalog_root, private_root)
    ensure_not_inside_repo(private_root)

    cfg = limits or DuckDBLimits()
    tmp_base = private_root / ".duckdb-tmp"
    tmp_base.mkdir(parents=True, exist_ok=True)
    os.chmod(tmp_base, 0o700)
    if tmp_base.is_symlink():
        raise ValueError(f"Refusing symlinked DuckDB temp base: {tmp_base}")

    run_tmp = tmp_base / f"run-{uuid.uuid4().hex[:12]}"
    run_tmp.mkdir(mode=0o700, parents=False, exist_ok=False)
    os.chmod(run_tmp, 0o700)

    old_umask = os.umask(0o077)
    con: duckdb.DuckDBPyConnection | None = None
    try:
        con = duckdb.connect(":memory:")
        con.execute(f"SET temp_directory = {_sql_str(str(run_tmp))};")
        con.execute(f"SET memory_limit = {_sql_str(cfg.memory_limit)};")
        con.execute(f"SET max_temp_directory_size = {_sql_str(cfg.max_temp_directory_size)};")
        if cfg.threads is not None and cfg.threads > 0:
            con.execute(f"SET threads = {int(cfg.threads)};")
        con.execute(f"ATTACH {_sql_str(str(catalog_db_path))} AS cat (READ_ONLY);")
        yield con, run_tmp
    finally:
        os.umask(old_umask)
        if con is not None:
            try:
                con.close()
            except Exception:
                pass
        if cleanup:
            shutil.rmtree(run_tmp, ignore_errors=True)


@contextlib.contextmanager
def open_public_duckdb_builder(
    target_db_path: Path,
    catalog_root: Path,
    *,
    limits: DuckDBLimits | None = None,
) -> Iterator[tuple[duckdb.DuckDBPyConnection, Path]]:
    """Open a temporary DuckDB file inside `catalog_root` with bounded spill directory."""
    cfg = limits or DuckDBLimits()
    tmp_base = catalog_root / ".duckdb-tmp"
    tmp_base.mkdir(parents=True, exist_ok=True)
    run_tmp = tmp_base / f"build-{uuid.uuid4().hex[:12]}"
    run_tmp.mkdir(mode=0o700, parents=False, exist_ok=False)

    target_db_path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".catalog.", suffix=".duckdb", dir=target_db_path.parent)
    os.close(fd)
    tmp_db = Path(tmp_name)
    tmp_db.unlink(missing_ok=True)

    con: duckdb.DuckDBPyConnection | None = None
    try:
        con = duckdb.connect(str(tmp_db))
        con.execute(f"SET temp_directory = {_sql_str(str(run_tmp))};")
        con.execute(f"SET memory_limit = {_sql_str(cfg.memory_limit)};")
        con.execute(f"SET max_temp_directory_size = {_sql_str(cfg.max_temp_directory_size)};")
        if cfg.threads is not None and cfg.threads > 0:
            con.execute(f"SET threads = {int(cfg.threads)};")
        yield con, tmp_db
    finally:
        if con is not None:
            try:
                con.close()
            except Exception:
                pass
        shutil.rmtree(run_tmp, ignore_errors=True)
        if tmp_db.exists():
            tmp_db.unlink(missing_ok=True)
