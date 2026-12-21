# Listenome implementation roadmap

M1 and M2 are accepted. M3 is implemented in Archive and ready for local review.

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

- Deliver linked year, month and day summaries with direct URLs, navigation between levels and adjacent periods, and drill-down from timeline charts. Preserve the listener, metric and attribution view and restore the originating chart context on return.
- Add clickable monthly calendar heatmaps that open daily summaries and chronological listening diaries. Show diary times in the selected local timezone. On This Day compares the same local month and day across historical years and links to each day's diary. Compare February 29 across leap years.
- Use the same [listening semantics](architecture.md#time-plays-and-attribution) across all providers and temporal views. Surface partial and unknown coverage, distinguish confirmed zeros from gaps, and preserve measured, estimated and unknown duration information.
- Gate: reconcile summaries and diary entries with shared analytics for the same range and filters. Test local midnight, daylight-saving transitions, leap day, coverage gaps and attribution changes with exact fixtures. Verify chart and calendar drill-down, direct links and Back navigation in the browser.

## M5 — People and discovery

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

Keep changes within approved roadmap scope.

## Open questions and recommended defaults

| Question | Starting position | Resolve by |
| --- | --- | --- |
| Account attribution | Preview local rules on linked events, keep complete history | Future curation |
| Metrics | Evaluate short-play thresholds and track equivalents after reviewing duration confidence | Future curation |
| Identity | Assess edition ambiguity, overrides and shared entity keys before comparisons | M5 |
| Storage | Keep gzip ledgers and in-memory reports. Profile diary workloads and consider worker or columnar reads if needed | M4/M6 |
| Exact genre data/source | Multi-label, weighted/nonexclusive clearly documented; no dependency until authorized metadata | M5/M7 |
| Recommendation scoring | Transparent normalized share gaps; predictive version requires temporal evaluation | M5/M7 |
| Sharing granularity | Summary-level opt-in; owner raw access only; kids private | M6 |
| Cloudflare persistence/hosting | Static first, evaluate Worker/D1/R2 after workload and privacy design | M6 |
| Generative analysis | Later, permission-aware analytics functions, not raw-history upload | M7 |

Before starting new slices, select priorities with the owner. Keep this document updated with observed acceptance status and decisions, not aspirational completion.
