"""Command-line interface for the Listenome reference music catalog pipeline."""

from __future__ import annotations

import argparse
import json
from typing import Sequence

from .config import CatalogPaths
from .download import (
    download_snapshot,
    inspect_remote_snapshots,
    reconcile_legacy_snapshot_manifest,
    verify_snapshot_checksums,
)
from .duckdb_catalog import build_duckdb_catalog
from .duckdb_runtime import DuckDBLimits, cleanup_stale_temp_dirs
from .extract import extract_snapshot
from .storage import LocalCatalogStore, directory_size_bytes, free_disk_gib


def _print_json(data: object) -> None:
    print(json.dumps(data, indent=2, sort_keys=False))


def _resolve_snapshot_id(
    store: LocalCatalogStore,
    requested: str | None,
    *,
    allow_acquired_fallback: bool = False,
    prefer_acquired: bool = False,
) -> str:
    sid = requested or store.read_latest_snapshot_id(
        allow_acquired_fallback=allow_acquired_fallback,
        prefer_acquired=prefer_acquired,
    )
    if not sid:
        raise SystemExit("No catalog snapshot found. Run `python3 -m catalog download` first.")
    return sid


def _limits_from_args(args: argparse.Namespace) -> DuckDBLimits:
    return DuckDBLimits(
        memory_limit=getattr(args, "memory_limit", None) or "4GB",
        max_temp_directory_size=getattr(args, "max_temp_size", None) or "8GB",
        threads=getattr(args, "threads", None),
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python3 -m catalog",
        description="Listenome MusicBrainz reference catalog and entity harmonization CLI.",
    )
    parser.add_argument("--catalog-dir", help="Public catalog root directory (default: ../listenome-catalog)")
    parser.add_argument("--private-dir", help="Private sibling directory (default: ../listenome-private)")
    parser.add_argument("--memory-limit", default="4GB", help="DuckDB memory limit (default: 4GB)")
    parser.add_argument("--max-temp-size", default="8GB", help="DuckDB max spill directory size (default: 8GB)")
    parser.add_argument("--threads", type=int, help="DuckDB worker threads (default: DuckDB auto)")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("inspect-remote", help="Inspect latest MetaBrainz snapshot versions and sizes (no download)")

    p_dl = sub.add_parser("download", help="Download and SHA-256 verify official MetaBrainz snapshots")
    p_dl.add_argument("--fullexport-version", help="Specific MusicBrainz fullexport version (default: LATEST)")
    p_dl.add_argument("--canonical-version", help="Specific MusicBrainz canonical dump version (default: latest)")
    p_dl.add_argument("--skip-derived", action="store_true", help="Skip mbdump-derived.tar.bz2")
    p_dl.add_argument("--skip-caa", action="store_true", help="Skip mbdump-cover-art-archive.tar.bz2")
    p_dl.add_argument("--skip-canonical", action="store_true", help="Skip canonical_data dump")

    p_rec = sub.add_parser(
        "reconcile-manifest",
        help="Reconcile a legacy pre-M4.9A acquisition manifest with the validated snapshot lifecycle without redownloading",
    )
    p_rec.add_argument("--snapshot-id", required=True, help="Explicit snapshot ID to reconcile")

    p_ver = sub.add_parser("verify", help="Verify SHA-256 checksums, profile completeness, and schema headers")
    p_ver.add_argument("--snapshot-id", help="Snapshot ID (default: latest acquired or validated)")
    p_ver.add_argument("--check-headers", action="store_true", help="Also verify SCHEMA_SEQUENCE and REPLICATION_SEQUENCE headers")

    p_ext = sub.add_parser("extract", help="Stream verified snapshots to license-separated ZSTD Parquet")
    p_ext.add_argument("--snapshot-id", help="Snapshot ID (default: latest acquired or validated)")
    p_ext.add_argument("--force", action="store_true", help="Re-extract tables even if Parquet already exists")
    p_ext.add_argument("--tables", help="Comma-separated subset of tables to extract (marks snapshot extracted_partial)")

    p_db = sub.add_parser("build-db", help="Build DuckDB analytical and entity-resolution catalog database")
    p_db.add_argument("--snapshot-id", help="Snapshot ID (default: latest acquired or validated)")
    p_db.add_argument("--no-indexes", action="store_true", help="Skip materialized lookup tables")
    p_db.add_argument("--s3-bucket", help="[Disabled/deferred for M4.9C] Remote S3 Parquet views")
    p_db.add_argument("--s3-prefix", default="listenome-catalog", help="S3 key prefix")

    p_ref = sub.add_parser("refresh", help="Run full versioned snapshot refresh: download -> extract -> build-db")
    p_ref.add_argument("--fullexport-version", help="Specific fullexport version")
    p_ref.add_argument("--canonical-version", help="Specific canonical version")
    p_ref.add_argument("--force", action="store_true", help="Force re-extraction")

    p_st = sub.add_parser("status", help="Show local catalog snapshots, storage usage, and disk headroom")
    p_st.add_argument("--snapshot-id", help="Snapshot ID (default: latest)")

    p_cl = sub.add_parser("cleanup-tmp", help="Clean up stale private/public DuckDB temp spill directories")
    p_cl.add_argument("--max-age-seconds", type=float, default=0.0, help="Only remove temp dirs older than N seconds")

    p_s3 = sub.add_parser("sync-s3", help="[Disabled/deferred for M4.9C] S3 synchronization of public catalog artifacts")
    p_s3.add_argument("--snapshot-id", help="Snapshot ID")
    p_s3.add_argument("--bucket", required=True, help="Target S3 bucket name")
    p_s3.add_argument("--prefix", default="listenome-catalog", help="Target S3 key prefix")
    p_s3.add_argument("--include-snapshots", action="store_true")
    p_s3.add_argument("--cc0-only", action="store_true")
    p_s3.add_argument("--execute", action="store_true")

    p_prep = sub.add_parser(
        "prepare-listener-history",
        help="Prepare a reproducible single- or subset-listener .listenome.gz without modifying source history",
    )
    p_prep.add_argument("--source-history", help="Path to canonical history.listenome.gz (default: <private-dir>/history.listenome.gz)")
    p_prep.add_argument("--listener-id", action="append", required=True, help="Listener ID to include (repeatable, e.g. --listener-id owner)")
    p_prep.add_argument("--output", required=True, help="Destination private .listenome.gz path inside <private-dir>")
    p_prep.add_argument("--manifest", help="Optional aggregate preparation manifest JSON path inside <private-dir>")

    p_res = sub.add_parser("resolve", help="Run local provider-independent entity resolution on private histories")
    p_res.add_argument("--snapshot-id", help="Snapshot ID (default: latest validated)")
    p_res.add_argument("--history", help="Path to history.listenome.gz (default: <private-dir>/history.listenome.gz)")
    p_res.add_argument("--out-dir", help="Output directory (default: <private-dir>/catalog-resolution)")
    p_res.add_argument("--listener-id", action="append", help="Require input history to contain ONLY these listener ID(s) (repeatable)")
    p_res.add_argument("--all-listeners", action="store_true", help="Explicitly permit resolving a multi-listener history file")

    p_eval = sub.add_parser("evaluate", help="Evaluate enrichment coverage, concordance, duration & album analysis")
    p_eval.add_argument("--snapshot-id", help="Snapshot ID (default: latest validated)")
    p_eval.add_argument("--history", help="Path to history.listenome.gz")
    p_eval.add_argument("--resolution-dir", help="Directory containing resolution generations")
    p_eval.add_argument("--listener-id", action="append", help="Require input history to contain ONLY these listener ID(s) (repeatable)")
    p_eval.add_argument("--all-listeners", action="store_true", help="Explicitly permit evaluating a multi-listener history file")

    p_art = sub.add_parser("export-artwork-hints", help="Export local artwork hints JSON (opt-in experimental)")
    p_art.add_argument("--snapshot-id", help="Snapshot ID (default: latest validated)")
    p_art.add_argument("--history", help="Path to history.listenome.gz for generation verification")
    p_art.add_argument("--resolution-dir", help="Directory containing resolution generations")
    p_art.add_argument("--output", help="Destination JSON path (default: <private-dir>/catalog-resolution/artwork-hints.json)")

    sub.add_parser("musical-context", help="Build relationship and song-to-album evidence for Compare (offline)")

    p_sim = sub.add_parser("similarity", help="Plan the optional ListenBrainz similarity dataset (offline unless approved)")
    p_sim.add_argument("--status", action="store_true", help="Show acquisition progress and the published dataset (offline)")
    p_sim.add_argument("--calibrate", action="store_true", help="Compare popularity adjustments on public facts (offline)")
    p_sim.add_argument("--coverage", action="store_true", help="Measure coverage of the prepared libraries, printing aggregates (offline)")
    p_sim.add_argument("--artists", type=int, default=20_000, help="Public artists to include, by public popularity")
    p_sim.add_argument("--online", action="store_true", help="Request the reviewed plan from ListenBrainz")
    p_sim.add_argument("--approve", default="", help="Digest of the reviewed plan")
    p_sim.add_argument("--limit", type=int, help="Stop after this many requests and resume later")

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    paths = CatalogPaths.from_args(args.catalog_dir, args.private_dir)
    store = LocalCatalogStore(paths.catalog_dir)
    limits = _limits_from_args(args)

    if args.command == "inspect-remote":
        _print_json(inspect_remote_snapshots())
        return 0

    if args.command == "download":
        manifest = download_snapshot(
            store,
            fullexport_version=args.fullexport_version,
            canonical_version=args.canonical_version,
            include_derived=not args.skip_derived,
            include_caa=not args.skip_caa,
            include_canonical=not args.skip_canonical,
        )
        _print_json(manifest)
        return 0

    if args.command == "reconcile-manifest":
        res = reconcile_legacy_snapshot_manifest(store, args.snapshot_id)
        _print_json(res)
        return 0

    if args.command == "verify":
        sid = _resolve_snapshot_id(store, args.snapshot_id, allow_acquired_fallback=True, prefer_acquired=True)
        res = verify_snapshot_checksums(store, sid, verify_schema_headers=args.check_headers)
        _print_json(res)
        return 0 if res["all_verified"] else 1

    if args.command == "extract":
        sid = _resolve_snapshot_id(store, args.snapshot_id, allow_acquired_fallback=True, prefer_acquired=True)
        only = {t.strip() for t in args.tables.split(",") if t.strip()} if args.tables else None
        res = extract_snapshot(store, sid, force=args.force, only_tables=only, require_all_targets=(only is None))
        _print_json(res)
        return 0

    if args.command == "build-db":
        if args.s3_bucket:
            raise SystemExit(
                "Remote S3 catalog construction (--s3-bucket) is disabled and deferred for M4.9C."
            )
        sid = _resolve_snapshot_id(store, args.snapshot_id, allow_acquired_fallback=True, prefer_acquired=True)
        res = build_duckdb_catalog(
            store, sid, materialize_indexes=not args.no_indexes, limits=limits
        )
        _print_json(res)
        return 0

    if args.command == "refresh":
        manifest = download_snapshot(
            store,
            fullexport_version=args.fullexport_version,
            canonical_version=args.canonical_version,
        )
        sid = manifest["snapshot_id"]
        ext = extract_snapshot(store, sid, force=args.force)
        db = build_duckdb_catalog(store, sid, limits=limits)
        _print_json({"snapshot_id": sid, "download": manifest, "extract": ext, "duckdb": db})
        return 0

    if args.command == "status":
        sid = store.read_latest_snapshot_id()
        acq_sid = store.read_latest_snapshot_id(allow_acquired_fallback=True, prefer_acquired=True)
        target_sid = args.snapshot_id or sid or acq_sid
        data = {
            "catalog_dir": str(paths.catalog_dir),
            "latest_validated_snapshot_id": sid,
            "latest_acquired_snapshot_id": acq_sid,
            "free_disk_gib": round(free_disk_gib(paths.catalog_dir), 2),
            "snapshots_bytes": directory_size_bytes(paths.snapshots_dir),
            "parquet_bytes": directory_size_bytes(paths.parquet_dir),
            "duckdb_bytes": directory_size_bytes(paths.duckdb_dir),
        }
        if target_sid:
            data["active_snapshot_parquet_cc0_bytes"] = directory_size_bytes(
                paths.snapshot_parquet_dir(target_sid) / "cc0"
            )
            data["active_snapshot_parquet_supplementary_bytes"] = directory_size_bytes(
                paths.snapshot_parquet_dir(target_sid) / "supplementary_cc_by_nc_sa"
            )
            data["active_snapshot_duckdb_exists"] = paths.snapshot_duckdb_path(target_sid).exists()
        _print_json(data)
        return 0

    if args.command == "cleanup-tmp":
        removed_priv = cleanup_stale_temp_dirs(paths.private_dir, max_age_seconds=args.max_age_seconds)
        removed_pub = cleanup_stale_temp_dirs(paths.catalog_dir, max_age_seconds=args.max_age_seconds)
        _print_json({"removed_private_temp_dirs": removed_priv, "removed_public_temp_dirs": removed_pub})
        return 0

    if args.command == "sync-s3":
        raise SystemExit(
            "S3 synchronization (`sync-s3`) is disabled and deferred for M4.9C pending AWS provisioning "
            "and post-M4.9C security review."
        )

    if args.command == "prepare-listener-history":
        from .history_subset import prepare_listener_history

        src_history = args.source_history or str(paths.private_dir / "history.listenome.gz")
        res = prepare_listener_history(
            src_history,
            args.output,
            listener_ids=args.listener_id,
            private_root=paths.private_dir,
            catalog_root=paths.catalog_dir,
            manifest_path=args.manifest,
        )
        _print_json(res)
        return 0

    if args.command == "resolve":
        from .resolve import resolve_listening_history

        sid = _resolve_snapshot_id(store, args.snapshot_id)
        history_path = args.history or str(paths.private_dir / "history.listenome.gz")
        out_dir = args.out_dir or str(paths.resolution_dir)
        res = resolve_listening_history(
            store,
            sid,
            history_path,
            out_dir,
            private_root=paths.private_dir,
            limits=limits,
            expected_listener_ids=args.listener_id,
            allow_multiple_listeners=bool(args.all_listeners),
        )
        _print_json(res)
        return 0

    if args.command == "evaluate":
        from .evaluate import evaluate_enrichment

        sid = _resolve_snapshot_id(store, args.snapshot_id)
        history_path = args.history or str(paths.private_dir / "history.listenome.gz")
        res_dir = args.resolution_dir or str(paths.resolution_dir)
        res = evaluate_enrichment(
            store,
            sid,
            history_path,
            res_dir,
            private_root=paths.private_dir,
            limits=limits,
            expected_listener_ids=args.listener_id,
            allow_multiple_listeners=bool(args.all_listeners),
        )
        _print_json(res)
        return 0

    if args.command == "export-artwork-hints":
        from .artwork_hints import export_artwork_hints

        sid = _resolve_snapshot_id(store, args.snapshot_id)
        history_path = args.history or str(paths.private_dir / "history.listenome.gz")
        res_dir = args.resolution_dir or str(paths.resolution_dir)
        out_file = args.output or str(paths.resolution_dir / "artwork-hints.json")
        res = export_artwork_hints(
            store,
            sid,
            res_dir,
            out_file,
            history_path=history_path,
            private_root=paths.private_dir,
            limits=limits,
        )
        _print_json(res)
        return 0

    if args.command == "musical-context":
        from .compare import build_context

        if paths.catalog_dir.parent != paths.private_dir.parent:
            raise SystemExit("Musical context uses the sibling listenome-catalog and listenome-private directories")
        _print_json(build_context(paths.private_dir.parent))
        return 0

    if args.command == "similarity":
        from .similarity import acquire, make_plan, status

        if args.status:
            _print_json(status(store))
        elif args.calibrate:
            from .similarity_eval import calibrate

            _print_json(calibrate(store))
        elif args.coverage:
            from .similarity_eval import coverage

            if paths.catalog_dir.parent != paths.private_dir.parent:
                raise SystemExit("Coverage uses the sibling listenome-catalog and listenome-private directories")
            _print_json(coverage(paths.private_dir.parent))
        elif args.online:
            _print_json(acquire(store, args.approve, args.artists, args.limit, log=lambda text: print(text, flush=True)))
        else:
            _print_json(make_plan(store, args.artists)[0])
        return 0

    raise SystemExit(f"Unknown command: {args.command}")
