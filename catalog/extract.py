"""Streaming extraction of verified MusicBrainz PG COPY (.tar.bz2) and Canonical (.tar.zst) dumps to Parquet.

Security and integrity guarantees:
- Enforces free disk safety floor before extraction.
- Verifies SHA-256 digests, profile archive completeness, and safe non-symlink paths before reading.
- Requires supported MusicBrainz SCHEMA_SEQUENCE on all official relational dumps and matching
  REPLICATION_SEQUENCE across relational archives in the same snapshot.
- Verifies complete required table membership per archive and rejects unclassified canonical CSVs.
- Marks incomplete, interrupted, or selective extractions explicitly as `extraction_complete=False`
  (`state='extracted_partial'`) so they can never be promoted as complete validated catalogs.
- Preserves PostgreSQL CSV NULL semantics (unquoted empty is NULL; quoted "", "NULL", "\\N" are strings)
  consistently across Arrow fast-path and Python RFC-4180 fallback.
- Never masks parsing errors with bzip2 cleanup exit codes.
"""

from __future__ import annotations

import bz2
import io
import json
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, BinaryIO, Iterator

import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.csv as pcsv
import pyarrow.parquet as pq
import zstandard as zstd

from . import PIPELINE_SCHEMA_VERSION
from .config import (
    EXTRACTION_SCHEMA_VERSION,
    MIN_FREE_DISK_GIB,
    SUPPORTED_MB_SCHEMA_SEQUENCES,
)
from .download import infer_inclusion_profile, verify_snapshot_checksums
from .schema import (
    CANONICAL_EXPECTED_TABLES,
    CANONICAL_OPTIONAL_COLUMNS,
    CANONICAL_REQUIRED_COLUMNS,
    MB_TABLES,
    TableSpec,
    tables_for_archive,
)
from .storage import (
    LocalCatalogStore,
    atomic_write_json,
    directory_size_bytes,
    ensure_safe_subpath,
    free_disk_gib,
    sha256_file,
)

_PG_ESCAPE_RE = re.compile(r"\\([\\tnrbfv])")
_PG_ESCAPE_MAP = {
    "\\": "\\",
    "t": "\t",
    "n": "\n",
    "r": "\r",
    "b": "\b",
    "f": "\f",
    "v": "\v",
}


def expected_tables_for_profile(inclusion_profile: dict[str, bool]) -> set[str]:
    """Return the exact set of table names required for a complete extraction under `inclusion_profile`."""
    expected: set[str] = set()
    if inclusion_profile.get("core", True):
        expected.update(spec.name for spec in tables_for_archive("mbdump.tar.bz2").values())
    if inclusion_profile.get("derived"):
        expected.update(spec.name for spec in tables_for_archive("mbdump-derived.tar.bz2").values())
    if inclusion_profile.get("caa"):
        expected.update(spec.name for spec in tables_for_archive("mbdump-cover-art-archive.tar.bz2").values())
    if inclusion_profile.get("canonical"):
        expected.update(CANONICAL_EXPECTED_TABLES.keys())
    return expected


def unescape_pg_copy_string(value: str) -> str:
    """Decode PostgreSQL COPY text-format backslash escapes."""
    if "\\" not in value:
        return value
    return _PG_ESCAPE_RE.sub(lambda m: _PG_ESCAPE_MAP[m.group(1)], value)


def _unescape_string_array(arr: pa.Array) -> pa.Array:
    """Fast-path unescape for Arrow string arrays: zero Python work if no backslash present."""
    if len(arr) == 0:
        return arr
    has_bs = pc.any(pc.match_substring(arr, "\\")).as_py()
    if not has_bs:
        return arr
    py_vals = arr.to_pylist()
    cleaned = [unescape_pg_copy_string(v) if (v is not None and "\\" in v) else v for v in py_vals]
    return pa.array(cleaned, type=pa.string())


def _unescape_batch(batch: pa.RecordBatch) -> pa.RecordBatch:
    arrays = []
    changed = False
    for i, field in enumerate(batch.schema):
        col = batch.column(i)
        if pa.types.is_string(field.type):
            new_col = _unescape_string_array(col)
            if new_col is not col:
                changed = True
            arrays.append(new_col)
        else:
            arrays.append(col)
    return pa.RecordBatch.from_arrays(arrays, schema=batch.schema) if changed else batch


def _guard_parquet_dest(dest_path: Path) -> None:
    if dest_path.is_symlink() or dest_path.parent.is_symlink():
        raise ValueError(f"Refusing symlinked Parquet extraction destination: {dest_path}")


def stream_pg_copy_to_parquet(
    stream: BinaryIO,
    spec: TableSpec,
    dest_path: Path,
    *,
    member_size: int | None = None,
    block_size: int = 16 * 1024 * 1024,
) -> dict[str, Any]:
    """Stream a PostgreSQL COPY TSV fileobj directly into a ZSTD-compressed Parquet file."""
    t0 = time.monotonic()
    _guard_parquet_dest(dest_path)
    schema = spec.arrow_schema()
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    _guard_parquet_dest(dest_path)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{dest_path.name}.", dir=dest_path.parent)
    os.close(fd)
    tmp_path = Path(tmp_name)

    row_count = 0
    try:
        if member_size == 0:
            empty_table = pa.Table.from_arrays(
                [pa.array([], type=f.type) for f in schema], schema=schema
            )
            pq.write_table(empty_table, tmp_path, compression="zstd", compression_level=3)
        else:
            reader = pcsv.open_csv(
                stream,
                read_options=pcsv.ReadOptions(
                    column_names=schema.names,
                    autogenerate_column_names=False,
                    block_size=block_size,
                    use_threads=True,
                ),
                parse_options=pcsv.ParseOptions(
                    delimiter="\t",
                    quote_char=False,
                    escape_char=False,
                ),
                convert_options=pcsv.ConvertOptions(
                    column_types=schema,
                    null_values=[r"\N"],
                    strings_can_be_null=True,
                    true_values=["t"],
                    false_values=["f"],
                ),
            )
            with pq.ParquetWriter(tmp_path, schema, compression="zstd", compression_level=3) as writer:
                while True:
                    try:
                        batch = reader.read_next_batch()
                    except StopIteration:
                        break
                    if batch.num_rows == 0:
                        continue
                    batch = _unescape_batch(batch)
                    writer.write_batch(batch)
                    row_count += batch.num_rows
        _guard_parquet_dest(dest_path)
        tmp_path.replace(dest_path)
    finally:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)

    return {
        "table": spec.name,
        "parquet_name": spec.parquet_name,
        "archive": spec.archive,
        "license_tier": spec.license_tier,
        "parquet_group": spec.parquet_group,
        "domain": spec.domain,
        "rows": row_count,
        "parquet_bytes": dest_path.stat().st_size,
        "parquet_sha256": sha256_file(dest_path),
        "extraction_schema_version": EXTRACTION_SCHEMA_VERSION,
        "relative_parquet_path": None,  # filled by caller
        "elapsed_seconds": round(time.monotonic() - t0, 2),
        "columns": [{"name": c, "type": t} for c, t in spec.columns],
    }


_CANONICAL_COLUMN_TYPES: dict[str, pa.DataType] = {
    "id": pa.int64(),
    "artist_credit_id": pa.int64(),
    "artist_mbids": pa.string(),
    "artist_credit_name": pa.string(),
    "release_mbid": pa.string(),
    "release_name": pa.string(),
    "release_group_mbid": pa.string(),
    "recording_mbid": pa.string(),
    "recording_name": pa.string(),
    "combined_lookup": pa.string(),
    "score": pa.int64(),
    "year": pa.int32(),
    "canonical_recording_mbid": pa.string(),
    "canonical_release_mbid": pa.string(),
}


def _validate_canonical_headers(table_name: str, columns: list[str]) -> None:
    if table_name not in CANONICAL_EXPECTED_TABLES:
        raise ValueError(f"Unclassified canonical CSV table rejected: {table_name!r}")
    col_set = set(columns)
    required = CANONICAL_REQUIRED_COLUMNS[table_name]
    missing = sorted(required - col_set)
    if missing:
        raise ValueError(
            f"Canonical CSV {table_name!r} missing required columns: {missing} (found: {columns})"
        )
    allowed = required | CANONICAL_OPTIONAL_COLUMNS.get(table_name, frozenset())
    unexpected = sorted(col_set - allowed)
    if unexpected:
        raise ValueError(
            f"Canonical CSV {table_name!r} has unexpected unclassified columns: {unexpected}"
        )


def _iter_rfc4180_rows(text: str) -> Iterator[list[tuple[str, bool]]]:
    """Quote-aware RFC 4180 / PostgreSQL CSV parser yielding `(value, was_quoted)` per field.

    Distinguishes unquoted empty (`("", False)` -> SQL NULL) from quoted empty (`("", True)` -> `""`)
    and handles arbitrary multiline quoted fields and doubled quotes `""`.
    """
    n = len(text)
    i = 0
    while i < n:
        row: list[tuple[str, bool]] = []
        while True:
            if i < n and text[i] == '"':
                i += 1
                chars: list[str] = []
                closed = False
                while i < n:
                    ch = text[i]
                    if ch == '"':
                        if i + 1 < n and text[i + 1] == '"':
                            chars.append('"')
                            i += 2
                        else:
                            i += 1
                            closed = True
                            break
                    else:
                        chars.append(ch)
                        i += 1
                if not closed:
                    raise ValueError("Unterminated quoted field in CSV")
                row.append(("".join(chars), True))
                if i < n and text[i] == ",":
                    i += 1
                    continue
                if i < n and text[i] == "\r":
                    i += 1
                if i < n and text[i] == "\n":
                    i += 1
                break
            else:
                start = i
                while i < n and text[i] not in (",\r\n"):
                    i += 1
                val = text[start:i]
                row.append((val, False))
                if i < n and text[i] == ",":
                    i += 1
                    continue
                if i < n and text[i] == "\r":
                    i += 1
                if i < n and text[i] == "\n":
                    i += 1
                break
        if row == [("", False)] and i >= n:
            break
        yield row


def _stream_csv_python_fallback(
    raw_bytes: bytes,
    table_name: str,
    dest_tmp: Path,
    *,
    batch_rows: int = 50_000,
) -> tuple[int, list[dict[str, str]]]:
    """Quote-preserving RFC 4180 / PostgreSQL CSV fallback matching PyArrow NULL semantics exactly."""
    text = raw_bytes.decode("utf-8")
    row_iter = _iter_rfc4180_rows(text)
    header_row = next(row_iter, None)
    if not header_row:
        raise ValueError(f"Empty canonical CSV for {table_name!r}")
    header = [val for val, _ in header_row]
    _validate_canonical_headers(table_name, header)

    fields = [pa.field(name, _CANONICAL_COLUMN_TYPES.get(name, pa.string())) for name in header]
    schema = pa.schema(fields)
    int_cols = {i for i, f in enumerate(schema) if pa.types.is_integer(f.type)}

    row_count = 0
    buf: list[list[Any]] = [[] for _ in header]

    def flush(writer: pq.ParquetWriter) -> None:
        nonlocal row_count
        if not buf[0]:
            return
        arrays = [pa.array(buf[i], type=schema.field(i).type) for i in range(len(header))]
        writer.write_batch(pa.RecordBatch.from_arrays(arrays, schema=schema))
        row_count += len(buf[0])
        for col_list in buf:
            col_list.clear()

    with pq.ParquetWriter(dest_tmp, schema, compression="zstd", compression_level=3) as writer:
        for row in row_iter:
            if len(row) != len(header):
                raise ValueError(
                    f"Malformed row in {table_name!r}: expected {len(header)} cols, got {len(row)}"
                )
            for i, (val, was_quoted) in enumerate(row):
                if i in int_cols:
                    buf[i].append(None if val == "" else int(val))
                else:
                    # PostgreSQL FORMAT CSV: unquoted empty -> NULL, quoted "" -> empty string ""
                    buf[i].append(None if (val == "" and not was_quoted) else val)
            if len(buf[0]) >= batch_rows:
                flush(writer)
        flush(writer)

    return row_count, [{"name": f.name, "type": str(f.type)} for f in schema]


def stream_csv_to_parquet(
    stream: BinaryIO,
    table_name: str,
    archive_name: str,
    dest_path: Path,
    *,
    license_tier: str = "cc0",
    parquet_group: str = "canonical",
    block_size: int = 32 * 1024 * 1024,
) -> dict[str, Any]:
    """Stream a PostgreSQL FORMAT CSV HEADER dump directly into ZSTD Parquet.

    Preserves literal "NULL", "\\N", and quoted "" values, maps unquoted empty to NULL,
    enables multiline quoted fields, and validates table name and headers against upstream schemas.
    """
    if table_name not in CANONICAL_EXPECTED_TABLES:
        raise ValueError(f"Unclassified canonical CSV table rejected: {table_name!r}")

    t0 = time.monotonic()
    _guard_parquet_dest(dest_path)
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    _guard_parquet_dest(dest_path)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{dest_path.name}.", dir=dest_path.parent)
    os.close(fd)
    tmp_path = Path(tmp_name)

    row_count = 0
    schema_cols: list[dict[str, str]] = []
    buffered: bytes | None = None
    try:
        try:
            if block_size < 1024 * 1024:
                buffered = stream.read()
                src_stream: BinaryIO = io.BytesIO(buffered)
            else:
                src_stream = stream

            reader = pcsv.open_csv(
                src_stream,
                read_options=pcsv.ReadOptions(block_size=block_size, use_threads=True),
                parse_options=pcsv.ParseOptions(
                    delimiter=",",
                    quote_char='"',
                    double_quote=True,
                    newlines_in_values=True,
                ),
                convert_options=pcsv.ConvertOptions(
                    column_types=_CANONICAL_COLUMN_TYPES,
                    strings_can_be_null=True,
                    quoted_strings_can_be_null=False,
                    null_values=[""],
                ),
            )
            schema = reader.schema
            _validate_canonical_headers(table_name, list(schema.names))
            schema_cols = [{"name": f.name, "type": str(f.type)} for f in schema]
            with pq.ParquetWriter(tmp_path, schema, compression="zstd", compression_level=3) as writer:
                while True:
                    try:
                        batch = reader.read_next_batch()
                    except StopIteration:
                        break
                    if batch.num_rows == 0:
                        continue
                    writer.write_batch(batch)
                    row_count += batch.num_rows
        except pa.ArrowInvalid:
            if buffered is None:
                raise
            row_count, schema_cols = _stream_csv_python_fallback(buffered, table_name, tmp_path)

        _guard_parquet_dest(dest_path)
        tmp_path.replace(dest_path)
    finally:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)

    return {
        "table": table_name,
        "parquet_name": table_name,
        "archive": archive_name,
        "license_tier": license_tier,
        "parquet_group": parquet_group,
        "domain": "canonical",
        "rows": row_count,
        "parquet_bytes": dest_path.stat().st_size,
        "parquet_sha256": sha256_file(dest_path),
        "extraction_schema_version": EXTRACTION_SCHEMA_VERSION,
        "relative_parquet_path": None,
        "elapsed_seconds": round(time.monotonic() - t0, 2),
        "columns": schema_cols,
    }


def _open_bz2_stream(archive_path: Path):
    """Stream bz2 decompression via external bzip2 process (offloads CPU core) or stdlib bz2."""
    bzip2_bin = shutil.which("pbzip2") or shutil.which("lbzip2") or shutil.which("bzip2")
    if bzip2_bin:
        proc = subprocess.Popen(
            [bzip2_bin, "-dc", str(archive_path)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            bufsize=4 * 1024 * 1024,
        )
        return proc.stdout, proc
    return bz2.open(archive_path, "rb"), None


def _load_inventory(store: LocalCatalogStore, snapshot_id: str) -> dict[str, Any]:
    inv_path = store.manifest_path(snapshot_id, "table_inventory.json")
    if inv_path.exists():
        return json.loads(inv_path.read_text(encoding="utf-8"))
    return {
        "pipeline_schema_version": PIPELINE_SCHEMA_VERSION,
        "extraction_schema_version": EXTRACTION_SCHEMA_VERSION,
        "snapshot_id": snapshot_id,
        "extraction_complete": False,
        "tables": {},
        "archive_metadata": {},
        "updated_at_utc": None,
    }


def _save_inventory(store: LocalCatalogStore, snapshot_id: str, inventory: dict[str, Any]) -> None:
    inventory["extraction_schema_version"] = EXTRACTION_SCHEMA_VERSION
    inventory["updated_at_utc"] = datetime.now(timezone.utc).isoformat()
    atomic_write_json(store.manifest_path(snapshot_id, "table_inventory.json"), inventory)


def _cached_table_valid(
    dest: Path,
    inv_entry: dict[str, Any] | None,
    archive_sha256: str,
) -> bool:
    """Return True only if extracted Parquet exists and matches current archive digest & schema version."""
    if not inv_entry or not dest.is_file() or dest.is_symlink():
        return False
    if inv_entry.get("source_archive_sha256") != archive_sha256:
        return False
    if inv_entry.get("extraction_schema_version") != EXTRACTION_SCHEMA_VERSION:
        return False
    recorded_pq_sha = inv_entry.get("parquet_sha256")
    if not recorded_pq_sha:
        return False
    return sha256_file(dest) == recorded_pq_sha


def _validate_schema_sequence(archive_name: str, raw_seq: str | None) -> int:
    if raw_seq is None or not str(raw_seq).strip():
        raise ValueError(
            f"Missing required SCHEMA_SEQUENCE declaration in official relational dump {archive_name}"
        )
    text = str(raw_seq).strip()
    if not text.isdigit():
        raise ValueError(f"Invalid SCHEMA_SEQUENCE in {archive_name}: {raw_seq!r}")
    seq = int(text)
    if seq not in SUPPORTED_MB_SCHEMA_SEQUENCES:
        raise ValueError(
            f"Unsupported MusicBrainz SCHEMA_SEQUENCE={seq} in {archive_name}; "
            f"supported sequences are {sorted(SUPPORTED_MB_SCHEMA_SEQUENCES)}"
        )
    return seq


def extract_mb_tar_bz2(
    store: LocalCatalogStore,
    snapshot_id: str,
    archive_path: Path,
    archive_name: str,
    archive_sha256: str,
    inventory: dict[str, Any],
    *,
    force: bool = False,
    only_tables: set[str] | None = None,
    require_all_targets: bool = True,
) -> dict[str, Any]:
    """Stream one verified MusicBrainz .tar.bz2 dump directly to Parquet in a single pass."""
    target_map = tables_for_archive(archive_name)
    if only_tables is not None:
        target_map = {k: v for k, v in target_map.items() if v.name in only_tables}
        if not target_map:
            return {"archive": archive_name, "extracted": 0, "skipped": 0, "seen_tables": []}

    prev_meta = inventory.get("archive_metadata", {}).get(archive_name, {})
    if (
        not force
        and prev_meta.get("source_archive_sha256") == archive_sha256
        and prev_meta.get("extraction_schema_version") == EXTRACTION_SCHEMA_VERSION
        and "SCHEMA_SEQUENCE" in prev_meta
    ):
        _validate_schema_sequence(archive_name, prev_meta.get("SCHEMA_SEQUENCE"))
        remaining = []
        for member_name, spec in target_map.items():
            dest = store.parquet_path(snapshot_id, spec.license_tier, spec.parquet_group, spec.parquet_name)
            if not _cached_table_valid(dest, inventory["tables"].get(spec.name), archive_sha256):
                remaining.append(member_name)
        if not remaining:
            print(f"[extract] Skipping {archive_name}: all {len(target_map)} tables verified up to date", flush=True)
            return {
                "archive": archive_name,
                "extracted": 0,
                "skipped": len(target_map),
                "seen_tables": sorted(spec.name for spec in target_map.values()),
            }

    print(f"[extract] Streaming {archive_name} ({archive_path.stat().st_size / (1024**2):.1f} MiB)...", flush=True)
    t_archive = time.monotonic()
    meta: dict[str, Any] = dict(prev_meta)
    # Clear stale SCHEMA_SEQUENCE so the archive currently being read MUST declare it!
    meta.pop("SCHEMA_SEQUENCE", None)
    meta.pop("schema_sequence_int", None)

    extracted = 0
    skipped = 0
    seen_targets: set[str] = set()
    raw_stream, proc = _open_bz2_stream(archive_path)
    primary_exc: BaseException | None = None
    try:
        with tarfile.open(fileobj=raw_stream, mode="r|") as tf:
            for member in tf:
                if not member.isfile():
                    continue
                name = member.name.lstrip("./")
                if name in ("TIMESTAMP", "SCHEMA_SEQUENCE", "REPLICATION_SEQUENCE", "COPYING", "README"):
                    fobj = tf.extractfile(member)
                    if fobj is not None:
                        text = fobj.read(65536).decode("utf-8", errors="replace").strip()
                        meta[name] = text
                        if name == "SCHEMA_SEQUENCE":
                            meta["schema_sequence_int"] = _validate_schema_sequence(archive_name, text)
                    continue
                spec = target_map.get(name)
                if spec is None:
                    continue
                seen_targets.add(spec.name)
                dest = store.parquet_path(snapshot_id, spec.license_tier, spec.parquet_group, spec.parquet_name)
                if not force and _cached_table_valid(dest, inventory["tables"].get(spec.name), archive_sha256):
                    skipped += 1
                    continue
                fobj = tf.extractfile(member)
                if fobj is None:
                    continue
                rec = stream_pg_copy_to_parquet(fobj, spec, dest, member_size=member.size)
                rec["relative_parquet_path"] = dest.relative_to(store.root).as_posix()
                rec["source_archive_sha256"] = archive_sha256
                inventory["tables"][spec.name] = rec
                extracted += 1
                if rec["rows"] >= 100_000 or extracted % 20 == 0:
                    print(
                        f"  [{archive_name}] {spec.name}: {rec['rows']:,} rows -> "
                        f"{rec['parquet_bytes'] / (1024**2):.1f} MiB ({rec['elapsed_seconds']}s)",
                        flush=True,
                    )
                _save_inventory(store, snapshot_id, inventory)
    except BaseException as exc:
        primary_exc = exc
        raise
    finally:
        if raw_stream is not None:
            try:
                raw_stream.close()
            except Exception:
                pass
        if proc is not None:
            if primary_exc is not None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
            else:
                stderr_out = proc.stderr.read().decode("utf-8", errors="replace") if proc.stderr else ""
                rc = proc.wait()
                if rc != 0:
                    raise RuntimeError(f"bzip2 decompression failed for {archive_name} (rc={rc}): {stderr_out}")

    # Mandatory supported SCHEMA_SEQUENCE on all official MusicBrainz relational dumps!
    meta["schema_sequence_int"] = _validate_schema_sequence(archive_name, meta.get("SCHEMA_SEQUENCE"))

    # Verify all required/requested tables for this archive were actually present!
    if require_all_targets or only_tables is not None:
        expected_names = {spec.name for spec in target_map.values()}
        missing = sorted(expected_names - seen_targets)
        if missing:
            raise ValueError(
                f"Archive {archive_name} is missing {len(missing)} required table(s): {missing[:10]}"
            )

    meta["source_archive_sha256"] = archive_sha256
    meta["extraction_schema_version"] = EXTRACTION_SCHEMA_VERSION
    meta["extracted_elapsed_seconds"] = round(time.monotonic() - t_archive, 2)
    inventory["archive_metadata"][archive_name] = meta
    _save_inventory(store, snapshot_id, inventory)
    return {
        "archive": archive_name,
        "extracted": extracted,
        "skipped": skipped,
        "seen_tables": sorted(seen_targets),
        "metadata": meta,
    }


def extract_canonical_tar_zst(
    store: LocalCatalogStore,
    snapshot_id: str,
    archive_path: Path,
    archive_name: str,
    archive_sha256: str,
    inventory: dict[str, Any],
    *,
    force: bool = False,
    only_tables: set[str] | None = None,
    require_all_expected: bool = True,
) -> dict[str, Any]:
    """Stream verified MusicBrainz Canonical Data Dump (.tar.zst) CSVs directly to Parquet."""
    wanted_canon = (
        {t for t in CANONICAL_EXPECTED_TABLES if t in only_tables}
        if only_tables is not None
        else set(CANONICAL_EXPECTED_TABLES)
    )
    if not wanted_canon:
        return {"archive": archive_name, "extracted": 0, "skipped": 0, "seen_tables": []}

    prev_meta = inventory.get("archive_metadata", {}).get(archive_name, {})
    if (
        not force
        and prev_meta.get("source_archive_sha256") == archive_sha256
        and prev_meta.get("extraction_schema_version") == EXTRACTION_SCHEMA_VERSION
    ):
        all_ok = all(
            _cached_table_valid(
                store.parquet_path(snapshot_id, CANONICAL_EXPECTED_TABLES[tname], "canonical", tname),
                inventory["tables"].get(tname),
                archive_sha256,
            )
            for tname in wanted_canon
        )
        if all_ok:
            print(f"[extract] Skipping {archive_name}: all canonical tables verified up to date", flush=True)
            return {
                "archive": archive_name,
                "extracted": 0,
                "skipped": len(wanted_canon),
                "seen_tables": sorted(wanted_canon),
            }

    print(f"[extract] Streaming {archive_name} ({archive_path.stat().st_size / (1024**2):.1f} MiB)...", flush=True)
    t_archive = time.monotonic()
    meta: dict[str, Any] = dict(prev_meta)
    extracted = 0
    skipped = 0
    seen_tables: set[str] = set()

    dctx = zstd.ZstdDecompressor()
    with archive_path.open("rb") as raw_fh:
        with dctx.stream_reader(raw_fh, read_size=4 * 1024 * 1024) as zstream:
            with tarfile.open(fileobj=zstream, mode="r|") as tf:
                for member in tf:
                    if not member.isfile():
                        continue
                    name = member.name.lstrip("./")
                    base = Path(name).name
                    if base in ("TIMESTAMP", "COPYING", "README", "LICENSE"):
                        fobj = tf.extractfile(member)
                        if fobj is not None:
                            meta[base] = fobj.read(65536).decode("utf-8", errors="replace").strip()
                        continue
                    if not base.endswith(".csv"):
                        continue
                    table_name = Path(base).stem
                    if table_name not in CANONICAL_EXPECTED_TABLES:
                        raise ValueError(
                            f"Unclassified CSV {base!r} in canonical archive {archive_name}. "
                            "Explicitly classify its schema and license before extraction."
                        )
                    if table_name not in wanted_canon:
                        continue
                    seen_tables.add(table_name)
                    license_tier = CANONICAL_EXPECTED_TABLES[table_name]
                    dest = store.parquet_path(snapshot_id, license_tier, "canonical", table_name)
                    if not force and _cached_table_valid(dest, inventory["tables"].get(table_name), archive_sha256):
                        skipped += 1
                        continue
                    fobj = tf.extractfile(member)
                    if fobj is None:
                        continue
                    rec = stream_csv_to_parquet(
                        fobj,
                        table_name,
                        archive_name,
                        dest,
                        license_tier=license_tier,
                        parquet_group="canonical",
                    )
                    rec["relative_parquet_path"] = dest.relative_to(store.root).as_posix()
                    rec["source_archive_sha256"] = archive_sha256
                    inventory["tables"][table_name] = rec
                    extracted += 1
                    print(
                        f"  [{archive_name}] {table_name}: {rec['rows']:,} rows -> "
                        f"{rec['parquet_bytes'] / (1024**2):.1f} MiB ({rec['elapsed_seconds']}s)",
                        flush=True,
                    )
                    _save_inventory(store, snapshot_id, inventory)

    if require_all_expected or only_tables is not None:
        missing = sorted(wanted_canon - seen_tables)
        if missing:
            raise ValueError(f"Canonical archive {archive_name} missing required tables: {missing}")

    meta["source_archive_sha256"] = archive_sha256
    meta["extraction_schema_version"] = EXTRACTION_SCHEMA_VERSION
    meta["extracted_elapsed_seconds"] = round(time.monotonic() - t_archive, 2)
    inventory["archive_metadata"][archive_name] = meta
    _save_inventory(store, snapshot_id, inventory)
    return {
        "archive": archive_name,
        "extracted": extracted,
        "skipped": skipped,
        "seen_tables": sorted(seen_tables),
        "metadata": meta,
    }


def extract_snapshot(
    store: LocalCatalogStore,
    snapshot_id: str,
    *,
    force: bool = False,
    only_tables: set[str] | None = None,
    min_free_disk_gib: float = MIN_FREE_DISK_GIB,
    require_all_targets: bool = True,
) -> dict[str, Any]:
    """Verify and extract all archives belonging to a snapshot into versioned Parquet tables."""
    t0 = time.monotonic()

    free_gib = free_disk_gib(store.root)
    if free_gib < min_free_disk_gib:
        raise RuntimeError(
            f"Insufficient free disk space before extraction: {free_gib:.1f} GiB available, "
            f"minimum safety floor is {min_free_disk_gib:.1f} GiB"
        )

    if only_tables is not None:
        known_tables = set(MB_TABLES.keys()) | set(CANONICAL_EXPECTED_TABLES.keys())
        unknown = sorted(set(only_tables) - known_tables)
        if unknown:
            raise ValueError(f"Requested unknown table(s) for extraction: {unknown}")

    # Mandatory preflight SHA-256 and profile-archive completeness verification
    verification = verify_snapshot_checksums(store, snapshot_id)
    if not verification["all_verified"]:
        failed = [f for f in verification["files"] if not f.get("ok")]
        raise ValueError(
            f"Snapshot {snapshot_id} failed pre-extraction checksum verification: {failed or verification.get('reason')}"
        )

    manifest_path = store.manifest_path(snapshot_id, "snapshot_manifest.json")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    inclusion_profile = infer_inclusion_profile(manifest)
    inventory = _load_inventory(store, snapshot_id)

    # Mark incomplete at start so an interrupted extraction can never appear complete
    inventory["extraction_complete"] = False
    _save_inventory(store, snapshot_id, inventory)

    results = []
    seen_all_tables: set[str] = set()
    rep_sequences: set[str] = set()

    for _src_name, src in manifest.get("sources", {}).items():
        for file_info in src.get("files", []):
            archive_path = ensure_safe_subpath(store.root, file_info["relative_path"])
            archive_name = file_info["filename"]
            archive_sha = str(file_info["sha256"]).lower()
            if archive_name.endswith(".tar.bz2"):
                res = extract_mb_tar_bz2(
                    store,
                    snapshot_id,
                    archive_path,
                    archive_name,
                    archive_sha,
                    inventory,
                    force=force,
                    only_tables=only_tables,
                    require_all_targets=require_all_targets,
                )
                meta = inventory.get("archive_metadata", {}).get(archive_name, {})
                if "REPLICATION_SEQUENCE" in meta:
                    rep_sequences.add(str(meta["REPLICATION_SEQUENCE"]).strip())
            elif archive_name.endswith(".tar.zst"):
                res = extract_canonical_tar_zst(
                    store,
                    snapshot_id,
                    archive_path,
                    archive_name,
                    archive_sha,
                    inventory,
                    force=force,
                    only_tables=only_tables,
                    require_all_expected=require_all_targets,
                )
            else:
                raise ValueError(f"Unsupported archive format in manifest: {archive_name!r}")
            seen_all_tables.update(res.get("seen_tables", []))
            results.append(res)

    if len(rep_sequences) > 1:
        raise ValueError(
            f"Mismatched MusicBrainz REPLICATION_SEQUENCE across archives in {snapshot_id}: {sorted(rep_sequences)}"
        )

    if only_tables is not None:
        missing_requested = sorted(set(only_tables) - seen_all_tables)
        if missing_requested:
            raise ValueError(
                f"Requested table(s) were not found in snapshot {snapshot_id}: {missing_requested}"
            )

    expected_full_tables = expected_tables_for_profile(inclusion_profile)
    is_complete = (
        only_tables is None
        and require_all_targets
        and expected_full_tables <= set(inventory["tables"].keys())
    )
    inventory["extraction_complete"] = is_complete
    inventory["inclusion_profile"] = inclusion_profile
    _save_inventory(store, snapshot_id, inventory)

    state = "extracted" if is_complete else "extracted_partial"
    manifest["inclusion_profile"] = inclusion_profile
    manifest["archive_metadata"] = inventory.get("archive_metadata", {})
    manifest["extraction_complete"] = is_complete
    manifest["state"] = state
    manifest["extracted_at_utc"] = datetime.now(timezone.utc).isoformat()
    atomic_write_json(manifest_path, manifest)

    lic_path = store.manifest_path(snapshot_id, "license_manifest.json")
    if lic_path.exists():
        lic_data = json.loads(lic_path.read_text(encoding="utf-8"))
        lic_data["archive_copying_texts"] = {
            k: v.get("COPYING", "")[:1000]
            for k, v in inventory.get("archive_metadata", {}).items()
            if "COPYING" in v
        }
        atomic_write_json(lic_path, lic_data)

    parquet_dir = store.root / "parquet" / snapshot_id
    return {
        "snapshot_id": snapshot_id,
        "state": state,
        "extraction_complete": is_complete,
        "table_count": len(inventory["tables"]),
        "total_rows": sum(t["rows"] for t in inventory["tables"].values()),
        "cc0_parquet_bytes": directory_size_bytes(parquet_dir / "cc0"),
        "supplementary_parquet_bytes": directory_size_bytes(parquet_dir / "supplementary_cc_by_nc_sa"),
        "total_parquet_bytes": directory_size_bytes(parquet_dir),
        "free_disk_gib": round(free_disk_gib(store.root), 2),
        "elapsed_seconds": round(time.monotonic() - t0, 2),
        "archives": results,
    }
