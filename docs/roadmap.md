# Listenome implementation roadmap

M1 through M4.8 are accepted and consolidated on `main` at the annotated `m4.8-complete` checkpoint. M4.9 is in progress on the reference catalog branch. Owner evaluation is complete and awaits review.

## M1 — Foundation and design exploration

The accepted foundation includes the React and TypeScript shell, synthetic generator, reversible attribution and linked Archive and Atlas concepts. M2 supersedes the original per-account filters.

## M2 — Unified local histories

Delivered private mapping, Spotify standard and extended JSON, Last.fm pages, ZIP handling, identity resolution, one-to-one event reconciliation and explicit local file loading. Canonical events drive the interface, with uncertainty exposed through Data details. See [reproduction](../README.md), [results and limits](imports.md) and [analytical semantics](architecture.md). Chromium and synthetic fixtures cover the primary interactions. Broader browser and assistive technology checks remain open.

## Archive consolidation

Archive provides a shared light and dark shell. Monthly totals align with the featured-artist streamgraph, which annotates the featured set’s share in the left margin and offers Other as an option. History offers the timeline and heatmap with shared filters and artist focus. Artist profiles reuse the spotlight’s listening trend and top tracks. Local development opens the prepared private snapshot at startup. The current six local listeners use Pacific time.

## M3 — Personal Listening Explorer

- Delivered shared weekly, monthly and yearly streamgraph, heatmap and artist rank trajectories with an independent total-listening reference, configurable smoothing and featured selection, stable colors and pinned periods. Custom date ranges support exact local days.
- Added artist, album and track rankings and linked profiles. Artist profiles include volume, time confidence, share of the full history, observed dates, peak periods, favorite albums and tracks, and a listening chart.
- Added monthly and yearly activity totals, a daily calendar and weekday-by-hour listening. Confirmed inactivity and unavailable activity have different encodings.
- Prepared navigation and calendar query semantics for M4. Synthetic links are addressable. Private filters and entities remain in memory and return through Back during the active session. See [architecture](architecture.md#runtime-and-data-boundaries).
- Candidate review, reconciliation overrides and a manual attribution-rule editor remain future curation work. The M3 gate covers profile drill-down, shared chart state, date filters, exact analytics, Chromium interaction tests and private-volume performance. See [verification](../README.md#verify) and [performance](imports.md#m3-performance-sample).

## M4 — Temporal exploration and listening diaries

- Delivered year and month summaries, daily listening diaries, and navigation from chart pins and calendar days. Previous, next and breadcrumbs follow the local calendar. Browser Back and Forward preserve the originating chart, calendar month and filters.
- Delivered On This Day in the main navigation and on Overview. It defaults to Pacific today, compares arbitrary dates and distinguishes missing coverage, partial coverage, confirmed inactivity and future dates. February 29 compares leap years.
- Added contextual chart help and an optional temporal tour with local completion, dismissal and restart. The app-wide walkthrough remains later work. Diary entries use canonical UTC ordering and local display. Session inference is deferred.
- Verified with analytics fixtures and synthetic Chromium checks. See [temporal contracts](architecture.md#m4-temporal-drill-down), [verification commands](../README.md#verify) and [private-fixture performance](imports.md#m4-performance-sample).

## M4.5 — Information architecture and usability refinement

- History combines the former Overview and History. Library owns searchable rankings and profiles. On This Day leads with music and keeps inactive years optional.
- Direct calendar drill-down, temporary inspection, fixed featured selection and contextual Data details replace chart pins and routine diagnostics. Period leaders, normalized and absolute compositions, common-axis rank panels and quantitative heatmap legends are available.
- Local-only cover interface and synthetic fixtures are implemented. M4.8 adds optional local enrichment. See [architecture](architecture.md#artwork-boundary).
- Verification uses the [project checks](../README.md#verify), synthetic visual review and the private [benchmark](imports.md#m45-performance-sample).

## M4.6 — Signature listening history visualization

- Delivered [Historical highlights and Peak share](timeline.md) for comparison on the six local imports. The comparative design recommendation remains provisional.
- Quarterly aggregation, adaptive trend windows, searchable displayed artists, the fixed centered stream and exact period leaders are available. The study and benchmark use aggregate diagnostics. Only fictional charts appear in the review document.
- [Listening eras](product.md#m46--recognizing-a-year-in-music) remains future analysis. No segmentation or M5 work is included.

## M4.7 — Musical memories and listening insights

- Delivered [single-listener insights](memories.md), a local candidate inspector, an editorial On This Day view and a compact total area beneath Historical highlights.
- The [local review guide](memories.md#local-review) covers musical recognition, adjacent dates, quiet periods, coverage and evidence links across all six imports.

## M4.8 — Exploring the archive

- Delivered [full-screen Historical highlights](timeline.md#m48--full-screen-exploration), [representative artwork with official-release fallback](artwork.md#representative-cover-selection) and one On This Day disclosure for date coverage and story evidence. Artwork coverage is independent of [album-story eligibility](memories.md#why-album-memories-are-missing).
- The approved artwork refresh left 41 provider failures eligible for an explicitly authorized retry. The cache held 96 displayable covers at consolidation. See the [refresh evaluation](artwork.md#evaluation-on-the-original-150-albums).
- [Five visualization ideas](visual-explorations.md) remain proposals. Broader browser and assistive technology verification, sharing and deployment remain future work.

## M4.9 — Local reference catalog

- The [validated snapshot and owner run](reference-catalog.md) passed Gate 2 at `13f0f5c` and completed empirical entity-resolution calibration (resolution schema v3). Private resolution preserved the validated catalog, baseline evaluation, canonical history hashes, and exact analytical conservation.
- Calibration distinguished imported release-track vs recording MBID namespaces, stopped promoting release-group evidence to exact recording claims, enabled true canonical family self-membership with version/duration guards, and reduced conflicting artist plays by 44.6%. Paired identifier-free exact concordance rose from 46.1% to 86.6% (0 verified exact disagreements) while canonical-family recovery rose from 43.2% to 64.6% (97.0% concordance; 81.9% recovery / 96.7% concordance provider-assisted).
- Feature readiness: individual artists, canonical recording families, and release groups are ready as default M5 identity levels; exact-recording and exact-release analytics remain experimental. Recommended next step: run the five remaining listeners as a private evaluation batch before starting M5. Keep private evaluation reports and review samples outside Git.
- No canonical identity migration, online artwork lookup, external synchronization, deployment or M5 work is authorized.

## M5 — People and discovery

- Future M5/M7 investigation of [cross-listener memories](memories.md#future-work) starts with authorized histories, comparable coverage and stable identities. Shared timing alone cannot establish influence.

- Arbitrary group and pair comparisons; listener-by-artist heatmap with normalized/absolute metrics and shared/unique sorting.
- Similarity matrix/network, method and uncertainty/coverage context; select friends and update comparisons.
- Explainable friend-based recommendations and first-order music rediscovery, artist detail links.
- Gate: analytically validated synthetic fixtures, accessibility, actual linked interactions and comparison denominator correctness. Optional virtual family profile with strict no-double-counting semantics.

## M6 — Private Cloudflare deployment and sharing (requires explicit approval)

- Decide storage and query strategy from measured workloads: static assets, Worker API, D1 and/or R2 as appropriate. Implement auth, authorization, per-listener consent and private defaults before uploading real data.
- Privacy/security review including raw-vs-summary sharing, child profiles, signed request expiry, access revocation, deletion, export, provider terms and secrets.
- Deploy only to explicitly authorized account/domain. Gate: tests for authorization with multiple users, no private data exposed, backup/deletion/export and verified deployment.

## M7 — Advanced analytics, optional AI and continuous history

- Change-point analysis / musical eras with annotations, novelty and diversity, stable related-artist network with independent relationship source, recommendation evaluation using temporal holds.
- Optional virtual child/family profile refinements and reviewable rule suggestions.
- Consider provider-agnostic ongoing scrobble import, authorized metadata, and LLM query interface over a deliberately limited, permission-aware analytics layer. No unrestricted SQL or third-party transmission of raw histories; verify provider and AI terms.
- Gate: document methodology, benchmark with temporal leakage prevention, qualify unsupported claims and validate privacy.

## Later onboarding and deferred curation

- Deliver the polished, optional first-time application tour after the main workflows stabilize. Keep completion or dismissal local and provide a restart action. Reuse the M4 contextual help conventions.
- Review candidate pairs and edition conflicts locally. Preserve reversible accept/reject overrides with provenance, preview their impact on totals, and keep decisions separate from imports. Review the standard playback end-time convention, short plays and estimated durations.
- Add a reversible attribution-rule editor with preview, date/time/account conditions, priority and undo. Preserve personal, complete and family curation requirements. Any local demo persistence should be explained and testable.

Keep changes within approved roadmap scope.

## Open questions and recommended defaults

| Question | Starting position | Resolve by |
| --- | --- | --- |
| Account attribution | Preview local rules on linked events, keep complete history | Future curation |
| Metrics | Evaluate short-play thresholds and track equivalents after reviewing duration confidence | Future curation |
| Identity | Assess edition ambiguity, overrides and shared entity keys before comparisons | M5 |
| Storage | Keep gzip ledgers and bounded in-memory queries. Profile broader comparison workloads before considering a worker or columnar reads | M5/M6 |
| Exact genre data/source | Multi-label, weighted/nonexclusive clearly documented; no dependency until authorized metadata | M5/M7 |
| Recommendation scoring | Transparent normalized share gaps; predictive version requires temporal evaluation | M5/M7 |
| Sharing granularity | Summary-level opt-in; owner raw access only; kids private | M6 |
| Cloudflare persistence/hosting | Static first, evaluate Worker/D1/R2 after workload and privacy design | M6 |
| Generative analysis | Later, permission-aware analytics functions, not raw-history upload | M7 |

Before starting new slices, select priorities with the owner. Keep this document updated with observed acceptance status and decisions, not aspirational completion.
