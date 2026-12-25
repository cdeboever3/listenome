# Listenome Reference Music Catalog & M4.9C Execution Plan

This document specifies the local-first MusicBrainz reference catalog lifecycle, safety boundaries,
explicitly deferred capabilities, and the operational runbook for **M4.9C** real-data processing.

---

## 1. Selected Snapshot & Verified Acquisition State

- **Snapshot ID**: `mb-20261216-002810__canon-20261217-080002`
- **State**: `validated` in `manifests/latest.json`. The 147 tables contain 411,359,149 rows. The validated snapshot occupies 22.42 GiB including archives.
- **Inclusion profile**: `core: true`, `derived: true`, `caa: true`, `canonical: true`
- **Public catalog root**: `../listenome-catalog/` (physically disjoint from `../listenome-private/` and outside Git)

| Source Archive | License Tier | Compressed Size | SHA-256 Verified | Schema / Replication Seq |
| --- | --- | ---: | :---: | --- |
| `mbdump.tar.bz2` | `cc0` (CC0-1.0) | 7,858,252,559 B (7.32 GiB) | Yes | `SCHEMA_SEQUENCE=31`, `REPLICATION_SEQUENCE=191282` |
| `mbdump-derived.tar.bz2` | `supplementary_cc_by_nc_sa` (CC-BY-NC-SA-3.0) | 538,114,798 B (0.50 GiB) | Yes | `SCHEMA_SEQUENCE=31`, `REPLICATION_SEQUENCE=191282` |
| `mbdump-cover-art-archive.tar.bz2` | `supplementary_cc_by_nc_sa` (CC-BY-NC-SA-3.0) | 173,892,516 B (0.16 GiB) | Yes | `SCHEMA_SEQUENCE=31`, `REPLICATION_SEQUENCE=191282` |
| `musicbrainz-canonical-dump-20261217-080002.tar.zst` | `cc0` (CC0-1.0) | 2,444,061,073 B (2.28 GiB) | Yes | Canonical CSV bundle |
| **Total** | Separated by prefix & DuckDB schema | **11,014,320,946 B (10.26 GiB)** | **4 / 4** | Compatible |

---

## 2. M4.9C execution record and runbook

**Gate 2 passed for the owner only** on 2026-12-24 at `13f0f5c`. The isolated reproductions rejected case aliases of the repository, catalog and protected source, preserved the hard-linked partial victim, and withheld incompatible recording credits and live versions. A credit including the artist remained probable. The first complete synthetic build and repeat build agreed across DuckDB, snapshot and latest manifests. On the real snapshot the same three stores agreed with a full digest recomputation, fingerprint `8a223a98041c717bec8d287a1050007cfb1cf3ff8ab50d83294a0d05b033835d`.

Archive verification passed. The prepared owner records matched the canonical owner selection row by row after remapping references. Source hashes, entity cardinality, qualifying plays, observed and estimated time and unknown-duration counts reconciled. Resolution and evaluation completed with the limits below. For an existing validated snapshot and matching prepared history, skip extraction, database build and preparation.

Keep the remaining five listeners on hold. The private report in `../listenome-private/owner-evaluation/report.md` covers the benchmarks, review and resource measurements. A release track identifier can occupy the imported recording identifier field. Check its namespace and the linked recording, release, version and credit before treating it as evidence. An exact recording disagreement can still share a canonical family. Read the evaluation JSON's `precision_pct` fields as concordance among attempts against held-out imported identifiers. Provider eligibility differs across runs. Use local evidence only for private review, even where the generated sample suggests web lookup.

### Pre-flight Requirements

- **Disk headroom**: Maintain at least **30 GiB** free disk space throughout every step (`MIN_FREE_DISK_GIB = 30.0`, enforced automatically before download and extraction). Check current space with `df -h .`.
  - Expected footprint during M4.9C: ~10.3 GiB compressed snapshots + ~12–18 GiB ZSTD Parquet tables + ~0.5–1.5 GiB `catalog.duckdb` + up to 8 GiB bounded transient DuckDB spill = ~30–38 GiB peak total (~247+ GiB remaining headroom).
- **Resource caps**: Pass explicit DuckDB limits on every command:
  - `--memory-limit 4GB` (adjust to `6GB` only if host RAM permits)
  - `--max-temp-size 8GB` (bounds spill inside `../listenome-catalog/.duckdb-tmp/` for build and owner-only `0700` `../listenome-private/.duckdb-tmp/` for private queries)
  - `--threads 4` (prevents excessive per-thread hash-table memory amplification)
- **Private spill hygiene**: Run `python3 -m catalog cleanup-tmp` before and after runs if any previous run terminated abnormally.

### Ordered Execution Steps

1. **Re-verify snapshot archives & headers (read-only, ~10s)**:
   ```bash
   python3 -m catalog verify \
     --snapshot-id mb-20261216-002810__canon-20261217-080002 \
     --check-headers
   ```
2. **Stream verified archives to license-separated ZSTD Parquet (resumable, ~15–35 min)**:
   ```bash
   python3 -m catalog extract \
     --snapshot-id mb-20261216-002810__canon-20261217-080002
   ```
   - **Monitoring**: Watch per-table progress lines and verify `df -h /` stays well above 30 GiB free.
   - **Restart behavior**: Each table is written via atomic temp-file rename and recorded with its `parquet_sha256`, `source_archive_sha256`, and `extraction_schema_version` in `table_inventory.json`. An interrupted run leaves `extraction_complete: false` (`state: extracted_partial`) and re-running the exact same `extract` command safely skips already-verified tables without re-extracting them.
3. **Build & validate DuckDB catalog (~2–5 min)**:
   ```bash
   python3 -m catalog --memory-limit 4GB --max-temp-size 8GB --threads 4 build-db \
     --snapshot-id mb-20261216-002810__canon-20261217-080002
   ```
   - Verifies `extraction_complete == true`, complete table inventory for `inclusion_profile`, and every Parquet SHA-256 digest.
   - Computes deterministic `catalog_fingerprint`, stores it in `ref.catalog_info`, `snapshot_manifest.json`, and advances `manifests/latest.json` (`state: validated`) strictly after `CHECKPOINT` + atomic rename succeed.
4. **Prepare & resolve owner-only listening history first (Gate 2 — do NOT run until Gate 2 is approved)**:
   - The default `../listenome-private/history.listenome.gz` contains 6 listeners. The CLI `resolve` command refuses to process multi-listener histories unless `--all-listeners` is explicitly passed.
   - Prepare the reproducible owner-only input (read-only against canonical `history.listenome.gz`):
     ```bash
     python3 -m catalog prepare-listener-history \
       --listener-id owner \
       --output ../listenome-private/owner-evaluation/owner-history.listenome.gz \
       --manifest ../listenome-private/owner-evaluation/owner-history-manifest.json
     ```
   - Resolve the owner-only history into dedicated private output paths (after Gate 2 approval):
     ```bash
     python3 -m catalog --memory-limit 4GB --max-temp-size 8GB --threads 4 resolve \
       --snapshot-id mb-20261216-002810__canon-20261217-080002 \
       --history ../listenome-private/owner-evaluation/owner-history.listenome.gz \
       --out-dir ../listenome-private/owner-evaluation/catalog-resolution \
       --listener-id owner
     ```
   - Writes exclusively into an owner-only (`0700`/`0600`) staging directory under `../listenome-private/owner-evaluation/catalog-resolution/generations/`.
   - Verifies strict 1-to-1 entity cardinality, exact listener scope (`owner` only), and exact analytical conservation before atomically publishing `current-generation.json` bound to `catalog_fingerprint`, `source_history_sha256`, and all Parquet output digests.
   - Records `peak_rss_mib` and stage timings in `resolution-manifest.json`.
5. **Run independent evaluation & generate private stratified manual audit sample (owner-only, after Gate 2 approval)**:
   ```bash
   python3 -m catalog --memory-limit 4GB --max-temp-size 8GB --threads 4 evaluate \
     --snapshot-id mb-20261216-002810__canon-20261217-080002 \
     --history ../listenome-private/owner-evaluation/owner-history.listenome.gz \
     --resolution-dir ../listenome-private/owner-evaluation/catalog-resolution \
     --listener-id owner
   ```
   - Verifies `catalog_fingerprint`, listener scope, and generation output digests before reading.
   - Outputs strictly aggregate, anonymized metrics to `../listenome-private/owner-evaluation/catalog-resolution/evaluation-report.json` and writes the private `0600` stratified audit sample (`artists`, `albums`, `recordings`) to `../listenome-private/owner-evaluation/catalog-resolution/manual-validation-sample.json`.
   - Full multi-listener execution (`--all-listeners` against `../listenome-private/history.listenome.gz`) remains gated behind owner-only review sign-off.
6. **Inspect status and storage footprint**:
   ```bash
   python3 -m catalog status --snapshot-id mb-20261216-002810__canon-20261217-080002
   ```

### Actionable Failure Diagnostics

| Failure Symptom | Likely Cause | Recovery Action |
| --- | --- | --- |
| `Insufficient free disk space` | Available disk fell below `30.0 GiB` | Free space or remove older unused snapshot directories; never delete active verified archives. |
| `Out of Memory Error` / `max_temp_directory_size` exceeded | Large join spilled past DuckDB cap | Run `python3 -m catalog cleanup-tmp`, reduce `--threads 2`, or increase `--max-temp-size 12GB` while confirming >= 30 GiB free headroom. |
| `Missing required SCHEMA_SEQUENCE` or `Unsupported MusicBrainz SCHEMA_SEQUENCE` | Upstream schema changed or archive corrupted | Inspect archive headers via `verify --check-headers`; update `catalog/schema.py` and `SUPPORTED_MB_SCHEMA_SEQUENCES` before extracting. |
| `Refusing to validate incomplete or partial extraction` | `extract` was interrupted or invoked with `--tables` | Re-run full `python3 -m catalog extract --snapshot-id <id>` (resumes automatically) before `build-db`. |
| `Catalog fingerprint mismatch` during `evaluate` | Manifest, inventory, or Parquet changed after `resolve` | Re-run `python3 -m catalog resolve --snapshot-id <id>` to publish a fresh generation bound to the current catalog. |
| `Unsafe symlink ... rejected` | Symlink present in target or ancestor path | Remove the symlink and use physical disjoint paths under `../listenome-catalog/` and `../listenome-private/`. |

---

## 3. Snapshot exploration

Read-only DuckDB counts below use the validated MusicBrainz snapshot. Counts describe catalog metadata, with uneven coverage and overlapping roles. They do not establish listenership or popularity.

| Catalog observation | Count |
|---|---:|
| Artists / artist credits / multi-artist credits | 3,072,060 / 4,017,789 / 2,187,181 |
| Releases / groups / recordings / works | 6,022,216 / 4,719,421 / 41,427,998 / 2,938,858 |
| Artists with area / begin area | 1,526,506 / 508,601 |
| Artists with begin / end year | 615,213 / 158,590 |
| Member-of-band / collaboration links | 669,540 / 9,490 |
| Recordings linked to works by performance / with producer | 7,983,010 / 1,833,606 |
| Works with composer / writer / lyricist | 2,085,402 / 548,878 / 870,016 |
| Genre / community tag vocabulary | 2,232 / 247,910 |
| Artists with positive genre votes / tags | 224,089 / 277,092 |
| Groups with positive genre votes / tags | 1,642,293 / 1,682,500 |
| Recordings with positive genre votes / tags | 2,065,312 / 2,398,757 |
| Cover Art Archive rows / releases / groups with front metadata (last two counts) | 7,801,031 / 4,008,066 / 3,266,404 |

Begin area and lifespan fields can refer to birth or formation. They are imperfect proxies for origin and activity. Credit co-occurrence and explicit collaborations describe different relationships. Cover metadata alone provides no offline image files.

## 4. Explicitly Disabled or Deferred Functionality

The following capabilities remain intentionally disabled or deferred beyond M4.9C:

1. **S3 synchronization and remote catalog access (`sync-s3`, `build-db --s3-bucket`)**:
   - Explicitly disabled (`S3_SYNC_ENABLED = False`; CLI and `S3CatalogStore.plan_sync` / `execute_sync` raise clear errors).
   - **Outstanding findings to address before enabling post-M4.9C**: enforce strict `snapshots/` prefix containment for all manifest-declared archive entries in `plan_sync`, validate IAM least-privilege policies, verify remote manifest integrity, and test against provisioned AWS credentials.
2. **Live artwork provider requests & direct thumbnail retrieval optimization**:
   - No live MusicBrainz or Cover Art Archive requests are triggered by M4.9.
   - `scripts/enrich-artwork.ts` does **not** auto-load `artwork-hints.json` by default (explicit `--catalog-hints <path>` opt-in required), preventing unsafe hints from activating while artwork cache/refresh items remain deferred.
   - **Outstanding artwork cache/refresh issues documented from audit (`art-check.mjs`)**:
     - During `--refresh-artwork`, an existing `previous.releaseGroupMbid` takes precedence over an updated `hint.releaseGroupMbid`, causing `hint.releaseGroupMbid === group` to fail and fall back to live MusicBrainz API lookup instead of refreshing from the local hint.
     - On transient HTTP `503` failures during Cover Art Archive fetch under a local hint, `enrichAlbum` returns `reason: 'provider-error'` without recording the local hint's snapshot/evidence provenance.
3. **Production canonical identity migration**:
   - Existing Listenome canonical histories (`history.listenome.gz`), entity IDs, play totals, and M2 duration semantics are preserved completely unchanged.
4. **Additional databases, distributed infrastructure, user-facing UI features, and M5**:
   - Deferred to future milestones per `docs/product.md` and `docs/roadmap.md`.
