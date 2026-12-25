# Listenome Reference Music Catalog & M4.9 Closure Record

This document specifies the local-first MusicBrainz reference catalog lifecycle, safety and licensing boundaries, empirical M4.9C multi-listener evaluation findings, minimal M5 consumption interfaces, reproducibility/refresh procedures, and explicitly deferred capabilities.

---

## 1. Completed M4.9 Capabilities & Validated Snapshot

- **Snapshot ID**: `mb-20261216-002810__canon-20261217-080002`
- **Catalog Fingerprint**: `8a223a98041c717bec8d287a1050007cfb1cf3ff8ab50d83294a0d05b033835d`
- **State**: `validated` in `../listenome-catalog/manifests/latest.json` (147 tables, 411,359,149 rows; 22.42 GiB total on disk across compressed archives, license-separated ZSTD Parquet, and `catalog.duckdb`).
- **Inclusion profile**: `core: true`, `derived: true`, `caa: true`, `canonical: true`
- **Physical boundary**: Public catalog in `../listenome-catalog/` (disjoint from owner-only `0700`/`0600` `../listenome-private/`, both strictly outside Git).

| Source Archive | License Tier | Compressed Size | SHA-256 Verified | Schema / Replication Seq |
| --- | --- | ---: | :---: | --- |
| `mbdump.tar.bz2` | `cc0` (CC0-1.0) | 7,858,252,559 B (7.32 GiB) | Yes | `SCHEMA_SEQUENCE=31`, `REPLICATION_SEQUENCE=191282` |
| `mbdump-derived.tar.bz2` | `supplementary_cc_by_nc_sa` (CC-BY-NC-SA-3.0) | 538,114,798 B (0.50 GiB) | Yes | `SCHEMA_SEQUENCE=31`, `REPLICATION_SEQUENCE=191282` |
| `mbdump-cover-art-archive.tar.bz2` | `supplementary_cc_by_nc_sa` (CC-BY-NC-SA-3.0) | 173,892,516 B (0.16 GiB) | Yes | `SCHEMA_SEQUENCE=31`, `REPLICATION_SEQUENCE=191282` |
| `musicbrainz-canonical-dump-20261217-080002.tar.zst` | `cc0` (CC0-1.0) | 2,444,061,073 B (2.28 GiB) | Yes | Canonical CSV bundle |
| **Total** | Separated by prefix & DuckDB schema | **11,014,320,946 B (10.26 GiB)** | **4 / 4** | Compatible |

### Delivered pipeline capabilities (M4.9A–M4.9C)

- **Acquisition, extraction, and validation**: SHA-256 verified downloads, `SCHEMA_SEQUENCE` / `REPLICATION_SEQUENCE` header checks, resumable atomic streaming to license-separated ZSTD Parquet (`cc0/` vs `supplementary_cc_by_nc_sa/`), deterministic `catalog_fingerprint`, and read-only DuckDB views/materialized lookup tables (`ref.*`).
- **Calibrated provider-independent entity resolution (resolution schema v3)**:
  - Preserves original `history.listenome.gz`, listener-scoped local IDs, play counts, and M2 duration semantics completely untouched.
  - Classifies imported `source_recording_mbid` namespaces (`recording`, `recording_redirect`, `release_track`, `release_track_redirect`, `unknown`) and resolves release-track identifiers via explicit `track -> recording / medium / release / release_group` joins with artist, title, version, duration, and release-context guards.
  - Separates individual artists from multi-artist credits, exact releases from release groups, and exact recordings from canonical recording families (`canonical_recording_redirect` + `canonical_musicbrainz_data`), guarding multi-candidate family collapse against music videos, version-divergent disambiguation comments, and `>15s` catalog duration spread.
  - Publishes atomic, digest-bound generations (`current-generation.json` -> immutable `generations/<id>/`) verified against `resolution_schema_version`, `snapshot_id`, `catalog_fingerprint`, `source_history_sha256`, and every Parquet SHA-256 digest.
- **Independent evaluation & conservation verification**: Enforces 1-to-1 entity cardinality, exact play and duration conservation, separated identifier-free vs provider-assisted masked-ID concordance benchmarks, ungated duration concordance, missing-album multiplicity classification, cross-listener harmonization metrics, and private `0600` stratified manual audit samples.

---

## 2. Empirical Evaluation Summary (Owner Calibration & All Six Listeners)

### 2.1 Owner-only calibration (Gate 2 -> resolution schema v3)

- **Preserved baselines**: The validated catalog (`8a223a98041c...`), baseline owner evaluation (`../listenome-private/owner-evaluation/`), calibrated owner evaluation (`../listenome-private/owner-evaluation-calibrated/`), and canonical `history.listenome.gz` were preserved byte-for-byte unchanged.
- **Calibration impact on owner (multi-provider Spotify + Last.fm, 376,410 qualifying plays)**:
  - On 25,638 played release-track MBIDs, family-or-exact coverage rose from 76.5% to **90.6%** while 648 contradictory track MBIDs were quarantined as `conflicting`.
  - Paired identifier-free masked-ID concordance: exact-recording concordance rose from 46.09% (476 disagreements) to **86.60%** (13 disagreements, 0 verified disagreements); canonical-family recovery rose from 43.20% to **64.60%** at **96.98%** concordance (provider-assisted: **81.89%** recovery at **96.67%** concordance, vs 53.85% exact concordance due to cross-provider edition drift).
  - Artist conflicting plays dropped **44.6%** (20,332 -> 11,257 plays).
  - Expanded blinded held-out manual review (n = 71 across 9 strata, local catalog evidence only): **66 / 71** supported or appropriately abstained, 4 indeterminate, 1 suspect family, **0 confirmed wrong exact/artist assignments**.

### 2.2 Six-listener local batch evaluation (aggregate results)

All six authorized local histories (500,490 canonical events; 495,569 qualifying plays: 493,692 identified, 1,877 unidentified; 21,960 local artists; 37,366 local albums; 128,691 local recordings; 133,216 local tracks) were processed independently per listener and as a combined six-listener generation (`../listenome-private/catalog-resolution/`, schema v3). Private per-listener and pairwise diagnostics live in `../listenome-private/multi-listener-evaluation/report.md`.

- **Conservation & determinism**: Every individual listener generation and the combined generation passed source-history SHA-256 verification, 1-to-1 entity cardinality, exact play conservation, exact observed/estimated/unknown-duration conservation, owner-only `0700`/`0600` permissions, and zero leftover spill. Comparing all six independent per-listener runs against the combined generation yielded **0 entity diffs** across all four Parquet tables, confirming strict listener isolation.
- **Resource bounds (`--memory-limit 4GB --max-temp-size 8GB --threads 4`)**:
  - Single-listener Spotify-standard `resolve`: 32.9–34.7s wall time, 3,164–3,951 MiB peak RSS, 1.39–1.42 GiB peak spill; `evaluate`: 10.0–10.3s, 655–781 MiB RSS, 0 GiB spill.
  - Combined six-listener `resolve`: **77.24s**, **3,446.8 MiB peak RSS**, **1.78 GiB peak spill**, **31.2 MiB** Parquet output; combined `evaluate` (including masked-ID benchmarks): **116.98s**, **3,819.3 MiB peak RSS**, **1.71 GiB peak spill**.

| Scope / Provider Profile | Played Artists V+P (Ent / Ident Plays) | Played Recs Family-or-Exact (Ent / Ident Plays) | Played Recs Verified Only (Ident Plays) | Named Albums RG V+P (Named Plays) | Placeholder Single-Official-RG Hypothesis (Placeholder Plays) |
| --- | --- | --- | --- | --- | --- |
| Owner (Spotify std+ext + Last.fm; 14.6 yr; IDs + albums) | 87.6% / **95.6%** (93.2% ver) | 69.1% / **76.0%** (50.7% ver) | 50.7% | 50.6% / **75.5%** (73.7% ver) | 25.4% (of 7.7% placeholder plays) |
| Five Spotify-standard listeners (1–2 yr; 0 IDs, 0 named albums) | 85.2%–92.6% / **87.9%–97.7%** (79.8%–93.0% ver) | 33.3%–62.4% / **32.1%–75.5%** (0.0% ver) | **0.0%** | N/A (0 named albums) | **9.8%–55.5%** (of 100% placeholder plays) |
| **Combined (all 6 listeners)** | **88.1% / 95.5%** (91.9% ver) | **64.9% / 73.2%** (38.5% ver) | **38.5%** | **50.6% / 75.5%** (owner only) | **33.9%** across 148,085 placeholder plays |

- **Ungated duration concordance (combined 6-listener generation)**: Across 6,020 recordings with supported observed lengths where duration was never inspected during matching, median absolute difference vs catalog `recording.length` is **99.0 ms** (p90 = 1,601.3 ms; **92.39%** within 2s, **98.04%** within 5s, **98.87%** within 10s).
- **Offline Cover Art Archive metadata availability**: Named-album CAA front-cover metadata covers **74.07%** of owner named-album plays (10,841 albums) and **0%** on Spotify-standard listeners (no named albums). Recording-derived canonical release groups (`mb_canonical.canonical_musicbrainz_data`) have offline CAA front metadata for **31.3%–71.6%** of plays on Spotify-standard listeners (9.6%–52.3% strictly under unambiguous single-official-RG hypotheses), providing metadata leads only with no offline image files.

### 2.3 Cross-listener harmonization findings (aggregate)

| Identity Level | Baseline Shared (Local IDs / Raw Source IDs) | Normalized-Name Baseline (2+ / 3+ Listeners) | Harmonized Verified Only (2+ / 3+) | Harmonized Verified + Probable (2+ / 3+) | Key Harmonization Effect |
| --- | :---: | ---: | ---: | ---: | --- |
| Individual artists | 0 / 0 | 4,049 / 1,444 | **3,201 / 1,133** | **3,717 / 1,324** (26 across all 6) | Confirms 3,716 shared names, recovers **11** variant-name artists missed by text folding, avoids **4** confirmed homonym false merges, abstains on 228 ambiguous/conflicting homonyms. |
| Canonical recording families | 0 / 0 | 10,218 / 1,597 (raw); 10,332 / 1,610 (unremastered) | **0 / 0** | **5,290 / 719** (1 across all 6) | **2.06x** more 2+ shared tracks than exact recordings (2,571); recovers **132** shared families missed by raw normalized titles (34 even after remaster stripping); avoids **69** false merges while abstaining on 3,470 ambiguous/conflicting titles. |
| Exact recordings (experimental) | 0 / 0 | — | 0 / 0 | 2,571 / 301 (0 across all 6) | Severely under-counts cross-listener overlap due to edition/mastering drift. |
| Named release groups | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | Only one listener has named album metadata; requires named albums on both sides. |
| Recording-derived release groups (inferred, opt-in) | 0 / 0 | — | 0 / 0 | 1,385 / 249 (strict single-RG); 3,266 / 686 (canonical `cmd`) | Feasible only when explicitly labeled as recording-inferred rather than observed album playback. |

---

## 3. Empirical Limitations & Identity-Level Recommendations

### Observed empirical limitations

1. **Identifier-free, album-free exports never produce `verified` recordings**: Spotify-standard exports omit track URIs, MBIDs, ISRCs, and album titles, so schema v3 conservatively caps text-only recording matches at `probable`. Restricting cross-listener recording-family comparisons to `verified` only drops shared recording overlap to **0** for all pairs involving Spotify-standard histories.
2. **Conservative `>15s` canonical duration-spread guard trades recall for precision on mainstream catalogs**: Across the five Spotify-standard listeners, **82.5%** of ambiguous recordings (5,610 / 6,803) map to a single canonical family in `mb_canonical` but remain `ambiguous` because catalog recordings sharing `(artist, title)` span `>15s` (e.g., radio edit vs album/extended cuts). Listeners with mainstream/classic catalogs experience higher recording abstention (down to 32.1% play-weighted recording coverage) than indie/niche catalogs (up to 75.5%).
3. **Unflagged podcasts and Spotify title formatting**: Spotify-standard exports lack media-type flags, so podcast shows (`>15 min` mean duration) remain in listening rows and account for **38%–80%** of unresolved artist plays on affected listeners. Spotify's ` - <suffix>` conventions and embedded `(feat. ...)` / `(with ...)` title credits explain a large share of unresolved recordings under resolved artists.
4. **Coverage-window and history-size distortions**: Mixing a 14.6-year, 376k-play archive with 1–2 year, 5.8k–40k-play archives heavily skews raw overlap counts and Jaccard denominators. Restricting all six listeners to their common 2020 calendar window cuts owner-vs-peer shared artist counts by ~67%–68% and changes the highest-overlap pair entirely.
5. **Raw identity overlap is not musical taste similarity**: Listener pairs with more shared distinct artists or higher Jaccard can have substantially lower play-share cosine similarity (3.7x difference observed) when shared artists reflect incidental single plays rather than core rotation.

### Identity-level recommendations for M5

| Identity Level | Readiness | M5 Default Policy | Confidence & Disclosure Rule |
| --- | --- | --- | --- |
| **Individual artist** (`match_scope = 'exact_artist'`) | **Ready** | **Default for M5** | Default `verified + probable` (retains 88.1% entities / 95.5% plays); expose `verified`-only toggle (retains 86.1% of 2+ shared artists). Keep multi-artist credits separate; abstain on conflicts/ambiguities. |
| **Canonical recording family** (`COALESCE(canonical_recording_mbid, resolved_recording_mbid)`) | **Ready** | **Default for M5** | **Must include `verified + probable`** by default so ID-free exports participate. Preserve live/remix/acoustic/demo separation and disclose unresolved/ambiguous recording share per listener. |
| **Release group** (`resolved_release_group_mbid`) | **Ready (metadata-conditional)** | **Default where named album metadata exists** | Compare named albums directly when both listeners have album metadata. Never silently fabricate album plays for placeholder-album histories; if M5 offers recording-derived RG rollups, label them explicitly as inferred (`single_official_release_group` or canonical `cmd`) and keep separate from observed album playback. |
| **Exact recording & exact release** | **Experimental** | **Experimental only** | Never use as default cross-listener join keys in M5 due to cross-provider digital/physical edition drift and low identifier-free recovery. |

---

## 4. Reusable Local Reference Data & Minimal M5 Data Interfaces

The combined six-listener generation at `../listenome-private/catalog-resolution/` is ready for read-only local consumption by Compare without adding a database, hosted service, or canonical identity migration.

### Safe consumption contract

1. **Read-only left-join overlay**: `../listenome-private/history.listenome.gz` and its listener-scoped local IDs (`artist.id`, `album.id`, `recording.id`, `track.id`) remain the sole authoritative source for canonical events, timestamps, qualifying plays, attribution rules, and durations. Unresolved, ambiguous, conflicting, and unidentified entities stay intact in every listener's totals and denominators.
2. **Cryptographic generation verification before use**: Any consumer (Python CLI projector or local dev-server loader) must resolve `../listenome-private/catalog-resolution/current-generation.json`, verify `resolution_schema_version === 3`, confirm `snapshot_id` and `catalog_fingerprint` against `../listenome-catalog/manifests/latest.json`, confirm `source_history_sha256` matches the loaded `history.listenome.gz`, and verify Parquet SHA-256 digests (`catalog.generations.load_verified_generation`). On mismatch or missing generation, degrade cleanly to single-listener mode rather than joining stale IDs.
3. **Privacy & runtime boundary**: Keep resolution outputs strictly inside `../listenome-private/` (`0700`/`0600`), serve any projected dev-time overlay only over loopback same-origin routes with `Cache-Control: no-store` (matching `history.listenome.gz`), keep private state in memory out of URLs/titles/localStorage, and use synthetic harmonized IDs for static builds, previews, and tests.

### M5 implementation

[Compare](compare.md) projects the active generation on demand with `python -m catalog.compare` through a private process pipe. The projector checks the validated latest pointer, recomputes the fingerprint from the registered inventory, hashes the three public tables used by the genre view and checks the read-only database identity. It checks schema, pointer, source history and all six private Parquet digests with the generation loader and additional completeness checks. A fresh projection does not rehash unrelated public tables. Full public revalidation remains part of catalog maintenance.

The wire format carries compact local ID, status and eligible key tuples per level, positive genre labels per matched artist and source provenance. Unsupported scopes carry no join key. The browser checks source compatibility against the exact compressed bytes it opened and requires complete, unique local key sets. Projection failure disables private comparison. No persistent overlay or new catalog output is required.

### Original M4.9 interface sketch

Future M5 application code does **not** need DuckDB or Parquet parsing in the browser. A thin offline build/projection step (or loopback dev-route projector reading the verified generation) can emit one compact, disposable in-memory overlay matching the active `history.listenome.gz`:

```ts
export type HarmonizationConfidence = 'verified' | 'probable';
export type HarmonizationStatus =
  | 'verified'
  | 'probable'
  | 'ambiguous'
  | 'conflicting'
  | 'unresolved'
  | 'missing_source_album';

export interface HarmonizationGenerationProvenance {
  resolutionSchemaVersion: 3;
  generationId: string;
  snapshotId: string;
  catalogFingerprint: string;
  sourceHistorySha256: string;
  resolvedAtUtc: string;
}

export interface ArtistHarmonizationEntry {
  status: HarmonizationStatus;
  matchScope: 'exact_artist' | 'artist_credit' | 'none';
  artistMbid?: string;          // Cross-listener join key when matchScope === 'exact_artist'
  canonicalName?: string;
}

export interface RecordingFamilyHarmonizationEntry {
  status: HarmonizationStatus;
  matchScope: 'exact_recording' | 'canonical_recording' | 'none';
  familyMbid?: string;          // COALESCE(canonical_recording_mbid, resolved_recording_mbid)
  canonicalName?: string;
  albumMultiplicityClass?: string;
  inferredReleaseGroupMbid?: string; // Opt-in inferred lead only; never observed album playback
}

export interface ReleaseGroupHarmonizationEntry {
  status: HarmonizationStatus;
  matchScope: 'exact_release' | 'release_group' | 'none';
  isPlaceholder: boolean;
  releaseGroupMbid?: string;    // Cross-listener join key when !isPlaceholder
  canonicalName?: string;
}

export interface LocalHarmonizationOverlay {
  provenance: HarmonizationGenerationProvenance;
  artistsByLocalId: Record<string, ArtistHarmonizationEntry>;
  recordingFamiliesByLocalId: Record<string, RecordingFamilyHarmonizationEntry>;
  releaseGroupsByLocalId: Record<string, ReleaseGroupHarmonizationEntry>;
}
```

The original query contracts follow. The implementation factors listener and range selection into reusable single-library collections before comparing a pair.
- `resolveHarmonizedKey(overlay, level, localId, minConfidence)` returning a global MBID only for eligible scopes/tiers and `null` otherwise (preserving unresolved plays inside each listener's denominator as an explicit non-matched bucket).
- `computePairwiseCoverageContext(history, overlay, listenerA, listenerB, range)` returning overlapping vs non-overlapping active date spans, each listener's resolved/ambiguous/unresolved play share, and normalized per-listener share distributions so M5 distinguishes binary identity overlap from play-share taste similarity.

---

## 5. Reproducibility & Catalog Refresh Procedures

### Pre-flight requirements

- **Disk headroom**: Maintain at least **30 GiB** free disk space (`MIN_FREE_DISK_GIB = 30.0`, enforced automatically before download and extraction). Current validated snapshot footprint: ~10.26 GiB compressed archives + ~11.93 GiB ZSTD Parquet (`11.24 GiB` CC0 + `0.69 GiB` CC BY-NC-SA) + ~0.23 GiB `catalog.duckdb` + up to 8 GiB bounded transient DuckDB spill.
- **Resource caps**: Pass `--memory-limit 4GB --max-temp-size 8GB --threads 4` on every DuckDB-backed command.
- **Spill hygiene**: Run `python3 -m catalog cleanup-tmp` if any previous run terminated abnormally.

### Standard execution & refresh runbook

Run from `listenome/` with the pinned Python environment (`pyproject.toml`: `duckdb==2.0.1`, `pyarrow==22.0.0`, `zstandard==0.23.0`, `Unidecode==1.4.0`):

1. **Inspect or acquire a new MetaBrainz snapshot** (skip for local re-runs on existing snapshot):
   ```bash
   python3 -m catalog inspect-remote
   python3 -m catalog download
   ```
   Or execute the full catalog refresh chain (`download -> extract -> build-db`) into a new versioned snapshot directory without mutating prior snapshots:
   ```bash
   python3 -m catalog --memory-limit 4GB --max-temp-size 8GB --threads 4 refresh
   ```
2. **Verify archive checksums and MusicBrainz schema headers**:
   ```bash
   python3 -m catalog verify \
     --snapshot-id <snapshot_id> \
     --check-headers
   ```
3. **Stream verified archives to license-separated ZSTD Parquet (resumable)**:
   ```bash
   python3 -m catalog extract --snapshot-id <snapshot_id>
   ```
4. **Build and validate `catalog.duckdb` and advance `manifests/latest.json`**:
   ```bash
   python3 -m catalog --memory-limit 4GB --max-temp-size 8GB --threads 4 build-db \
     --snapshot-id <snapshot_id>
   ```
5. **Resolve and evaluate private histories** (re-run whenever `history.listenome.gz` or `catalog_fingerprint` changes):
   - Single-listener scoped run:
     ```bash
     python3 -m catalog prepare-listener-history \
       --listener-id <listener_id> \
       --output ../listenome-private/<subdir>/listener-history.listenome.gz \
       --manifest ../listenome-private/<subdir>/listener-history-manifest.json

     python3 -m catalog --memory-limit 4GB --max-temp-size 8GB --threads 4 resolve \
       --snapshot-id <snapshot_id> \
       --history ../listenome-private/<subdir>/listener-history.listenome.gz \
       --out-dir ../listenome-private/<subdir>/catalog-resolution \
       --listener-id <listener_id>

     python3 -m catalog --memory-limit 4GB --max-temp-size 8GB --threads 4 evaluate \
       --snapshot-id <snapshot_id> \
       --history ../listenome-private/<subdir>/listener-history.listenome.gz \
       --resolution-dir ../listenome-private/<subdir>/catalog-resolution \
       --listener-id <listener_id>
     ```
   - Combined multi-listener generation (explicit `--all-listeners` required):
     ```bash
     python3 -m catalog --memory-limit 4GB --max-temp-size 8GB --threads 4 resolve \
       --snapshot-id <snapshot_id> \
       --history ../listenome-private/history.listenome.gz \
       --out-dir ../listenome-private/catalog-resolution \
       --all-listeners

     python3 -m catalog --memory-limit 4GB --max-temp-size 8GB --threads 4 evaluate \
       --snapshot-id <snapshot_id> \
       --history ../listenome-private/history.listenome.gz \
       --resolution-dir ../listenome-private/catalog-resolution \
       --all-listeners
     ```
6. **Check status and storage headroom**:
   ```bash
   python3 -m catalog status --snapshot-id <snapshot_id>
   ```

### Actionable failure diagnostics

| Failure Symptom | Likely Cause | Recovery Action |
| --- | --- | --- |
| `Insufficient free disk space` | Available disk fell below `30.0 GiB` | Free space or prune retired snapshot directories; never delete the active validated snapshot. |
| `Out of Memory Error` / `max_temp_directory_size` exceeded | Large join spilled past DuckDB cap | Run `python3 -m catalog cleanup-tmp`, reduce `--threads 2`, or raise `--max-temp-size 12GB` with >= 30 GiB free headroom. |
| `Missing required SCHEMA_SEQUENCE` or `Unsupported MusicBrainz SCHEMA_SEQUENCE` | Upstream schema bumped or archive corrupted | Run `verify --check-headers`; update `catalog/schema.py` and `SUPPORTED_MB_SCHEMA_SEQUENCES` before extracting. |
| `Refusing to validate incomplete or partial extraction` | `extract` interrupted or invoked with `--tables` | Re-run full `python3 -m catalog extract --snapshot-id <id>` (resumes automatically) before `build-db`. |
| `Catalog fingerprint mismatch` / `Source history digest mismatch` | Catalog or `history.listenome.gz` changed after `resolve` | Re-run `resolve` to publish a fresh generation bound to the current inputs. |
| `Unsafe symlink ... rejected` | Symlink present in target or ancestor path | Remove symlink and use physical disjoint paths under `../listenome-catalog/` and `../listenome-private/`. |

---

## 6. Snapshot Exploration & Knowledge-Graph Opportunities

Read-only DuckDB counts on the validated snapshot (`mb-20261216-002810__canon-20261217-080002`). Across the combined six-listener evaluation, matched artists already connect to **93.2%** of plays with CC0 geography/area, **84.3%** of plays with CC BY-NC-SA genre votes, and **69.1%** of distinct matched artists with CC0 artist relationships (**1,908 internal relationship edges** directly connecting listened artists).

| Catalog observation | License Tier | Count |
| --- | --- | ---: |
| Artists / artist credits / multi-artist credits | CC0 | 3,072,060 / 4,017,789 / 2,187,181 |
| Releases / groups / recordings / works | CC0 | 6,022,216 / 4,719,421 / 41,427,998 / 2,938,858 |
| Artists with area / begin area / begin year / end year | CC0 | 1,526,506 / 508,601 / 615,213 / 158,590 |
| Member-of-band / collaboration links | CC0 | 669,540 / 9,490 |
| Recordings linked to works by performance / with producer | CC0 | 7,983,010 / 1,833,606 |
| Works with composer / writer / lyricist | CC0 | 2,085,402 / 548,878 / 870,016 |
| Genre / community tag vocabulary | CC0 / CC BY-NC-SA | 2,232 / 247,910 |
| Artists / groups / recordings with positive genre votes | CC BY-NC-SA | 224,089 / 1,642,293 / 2,065,312 |
| Cover Art Archive rows / releases / groups with front metadata | CC BY-NC-SA | 7,801,031 / 4,008,066 / 3,266,404 |

**Future knowledge-graph opportunities (post-M5 / M7)**:
- Typed, dated band-membership, side-project, collaboration, producer, songwriter, and shared-work paths over CC0 relationship tables (`l_artist_artist`, `l_artist_recording`, `l_recording_work`, `l_artist_work`, `l_artist_label`).
- Release-date age curves (CC0 `release_group_first_dates_cc0`), artist career/discography exploration, and geographic listening distributions (with explicit incomplete-area uncertainty).
- Multi-label, weighted longitudinal genre trajectories with explicit CC BY-NC-SA 3.0 attribution and coverage-gap disclosure.

---

## 7. Licensing Considerations & Explicitly Deferred Capabilities

### Licensing separation

- **CC0 (`cc0/` Parquet prefix, `mb_core` + `mb_canonical`)**: Core entities, relationships, credits, areas, release dates, and canonical recording tables are public-domain dedicated (CC0-1.0) and safe for unrestricted local or future hosted analytical use.
- **CC BY-NC-SA 3.0 (`supplementary_cc_by_nc_sa/` Parquet prefix, `mb_derived` + `mb_caa`)**: Community genre tags, ratings, and Cover Art Archive metadata carry **NonCommercial** and **ShareAlike** obligations. Physical directory separation, `ref.manifest_metadata.license_spdx`, and per-view license columns keep supplementary tables strictly opt-in and removable (e.g., `--skip-derived --skip-caa`) if commercial or incompatible redistribution is ever contemplated. Cover images themselves remain subject to underlying third-party rights (CAA metadata grants no image redistribution rights).

### Explicitly deferred capabilities

1. **Optional overnight artwork catalog completion & non-hinted album lookups**:
   - M4.95 resolved the previously deferred `enrich-artwork.ts` stale-hint refresh and `503` provenance issues, added SHA-256 history validation and release-group deduplication, and completed the authorized 100-cover benchmark plus 500-cover owner expansion batch (654 valid cached albums, 42.32% of named-album plays, 54.9% of On This Day year memories, 0 MusicBrainz API calls, 0 provider errors; see [artwork.md](artwork.md#m495-catalog-backed-retrieval-fixes-and-100-cover-benchmark)).
   - Populating the remaining 9,277 eligible owner release groups (~9.1–9.5 hours) remains strictly opt-in under owner control; `artwork-hints.json` continues to require explicit `--catalog-hints <path>` activation.
2. **S3 synchronization & remote catalog views (`sync-s3`, `build-db --s3-bucket`)**:
   - Explicitly disabled (`S3_SYNC_ENABLED = False`). Before enabling post-M4.9: enforce strict `snapshots/` prefix containment for manifest-declared archive entries in `plan_sync`, validate IAM least-privilege policies, verify remote manifest digests, and test against provisioned AWS credentials.
3. **Production canonical identity migration, new databases, hosted services, and M5 UI**:
   - No canonical identity rewrite, no external database or cloud deployment, and no M5 UI/application features are included in M4.9.

## 8. Musical context for Compare

`python -m catalog musical-context` reads the local MusicBrainz tables and writes one private file under `../listenome-private/musical-context/`. It holds relationships between artists in the prepared libraries, studio albums for matched songs, artist facts and tag reach. It takes about 14 seconds and makes no network request. The current file is 5.2 MB with 40,111 links, 47,798 songs with albums and 13,387 artists.

The file is bound to the history digest, resolution generation, snapshot and catalog fingerprint. Compare ignores it when any of them changes. Rebuild after each new resolution generation. Relationships and album facts are CC0. Tags remain CC BY-NC-SA 3.0.

### ListenBrainz similarity

Checked on 2026-12-25 against the official [dumps](https://data.metabrainz.org/pub/musicbrainz/listenbrainz/), [documentation](https://listenbrainz.readthedocs.io/en/latest/users/listenbrainz-dumps.html) and [server source](https://github.com/metabrainz/listenbrainz-server) at `d350db8`.

| Question | Finding |
| --- | --- |
| Is there a bulk similarity file? | No. The dump code writes no similarity table, and none appears in the public directories. |
| Do the smaller database dumps include it? | No. Their public tables cover users, feedback, pins and user relationships. The documentation describes separate database dumps, but we found none in the current directory. |
| How large are full dumps? | Listens 107 GB, Spark 111 GB, statistics 18 GB. Computing similarity ourselves would need the listens. |
| What does the score mean? | It counts artist pairs in the same listening session, capped at five per user, with featured artists at a quarter weight. Pairs must exceed 10. The score grows with audience size and is not a probability. |
| Which algorithm? | `session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30`, matching the production schedule. Six variants are offered. |
| How often does it change? | [Weekly](https://listenbrainz.readthedocs.io/en/latest/general/data-update-intervals.html) |
| Does it match our identities? | Yes. It uses artist MBIDs. |
| License | ListenBrainz states that listen data is CC0 |

The official [dataset endpoint](https://labs.api.listenbrainz.org/) returns up to 100 neighbors for an artist, about 21.5 KB in 0.95 s. Asking for several artists at once credited each shared neighbor to only one of them, so we ask for one at a time. The endpoint publishes no rate limit.

**Proposed acquisition.** `python -m catalog similarity` prints a plan and makes no request. It ranks artists by public MusicBrainz popularity, so private listening never shapes the request list.

| Artists | Anchor and candidate pairs answered | Time at one request per second |
| --- | --- | --- |
| 5,000 | 77% | 1.4 hours |
| 10,000 | 85% | 2.8 hours |
| **20,000, proposed** | **91%** | **5.6 hours, about 430 MB transferred** |
| 50,000 | 96% | 14 hours |

Asking only for the 1,258 artists we need would take 21 minutes and reveal the group's combined taste to the service. We do not recommend it.

After approval, `python -m catalog similarity --online --approve <plan digest>` saves each answer, resumes after interruption, backs off when asked and stops after five consecutive errors. It publishes a versioned cache only when complete. Scores are divided by each artist's strongest neighbor and discounted for artists who appear beside everybody.
