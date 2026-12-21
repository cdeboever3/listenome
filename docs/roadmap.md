# Listenome implementation roadmap

M1 and M2 are implemented. Archive is the chosen design direction for further work.

## M1 — Foundation and design exploration

The accepted foundation includes the React and TypeScript shell, synthetic generator, reversible attribution and linked Archive and Atlas concepts. M2 supersedes the original per-account filters.

## M2 — Unified local histories

Delivered private mapping, Spotify standard and extended JSON, Last.fm pages, ZIP handling, identity resolution, one-to-one event reconciliation and explicit local file loading. Canonical events drive the interface, with uncertainty exposed through Data details. See [reproduction](../README.md), [results and limits](imports.md) and [analytical semantics](architecture.md). Chromium and synthetic fixtures cover the primary interactions. Broader browser and assistive technology checks remain open.

## Archive consolidation

Archive provides a shared light and dark shell. Monthly totals align with the featured-artist streamgraph, which annotates the featured set’s share in the left margin and offers Other as an option. History offers the timeline and heatmap with shared filters and artist focus. Artist profiles reuse the spotlight’s listening trend and top tracks. Local development opens the prepared private snapshot at startup. The current six local listeners use Pacific time.

## M3 — Personal history and curation

- Start with a local review of candidate pairs and edition conflicts. Allow reversible accept/reject overrides with provenance, preview the impact on totals and persist decisions separately from imports. Validate standard end-time convention, short plays and estimated lengths.
- Extend the Archive shell with routable profiles, monthly ranking trajectories in History, finer time resolution and date controls.
- Track/album/artist views, shared state, selected metric, coverage and empty states.
- Manual reversible attribution-rule editor with preview, time/date/account conditions, priority and undo; personal/complete/family categories. Persist demo settings locally only if clearly explained and testable.
- Gate: profile/drilldown, filters, rules and analytics reconciling all totals; exact tests and browser verification. No real uploads.

## M4 — People and discovery

- Arbitrary group and pair comparisons; listener-by-artist heatmap with normalized/absolute metrics and shared/unique sorting.
- Similarity matrix/network, method and uncertainty/coverage context; select friends and update comparisons.
- Explainable friend-based recommendations and first-order music rediscovery, artist detail links.
- Gate: analytically validated synthetic fixtures, accessibility, actual linked interactions and comparison denominator correctness. Optional virtual family profile with strict no-double-counting semantics.

## M5 — Private Cloudflare deployment and sharing (requires explicit approval)

- Decide storage and query strategy from measured workloads: static assets, Worker API, D1 and/or R2 as appropriate. Implement auth, authorization, per-listener consent and private defaults before uploading real data.
- Privacy/security review including raw-vs-summary sharing, child profiles, signed request expiry, access revocation, deletion, export, provider terms and secrets.
- Deploy only to explicitly authorized account/domain. Gate: tests for authorization with multiple users, no private data exposed, backup/deletion/export and verified deployment.

## M6 — Advanced analytics, optional AI and continuous history

- Change-point analysis / musical eras with annotations, novelty and diversity, stable related-artist network with independent relationship source, recommendation evaluation using temporal holds.
- Optional virtual child/family profile refinements and reviewable rule suggestions.
- Consider provider-agnostic ongoing scrobble import, authorized metadata, and LLM query interface over a deliberately limited, permission-aware analytics layer. No unrestricted SQL or third-party transmission of raw histories; verify provider and AI terms.
- Gate: document methodology, benchmark with temporal leakage prevention, qualify unsupported claims and validate privacy.

Keep changes within approved roadmap scope.

## Open questions and recommended defaults

| Question | Starting position | Resolve by |
| --- | --- | --- |
| Account attribution | Preview local rules on linked events, keep complete history | M3 |
| Metrics | Evaluate short-play thresholds and track equivalents only after reviewing duration confidence | M3 |
| Identity | Assess edition ambiguity, overrides and shared entity keys before comparisons | M3/M4 |
| Storage | Keep gzip ledgers and in-memory reports, profile a worker or columnar reads if volume grows | M3/M5 |
| Exact genre data/source | Multi-label, weighted/nonexclusive clearly documented; no dependency until authorized metadata | M4/M6 |
| Recommendation scoring | Transparent normalized share gaps; predictive version requires temporal evaluation | M4/M6 |
| Sharing granularity | Summary-level opt-in; owner raw access only; kids private | M5 |
| Cloudflare persistence/hosting | Static first, evaluate Worker/D1/R2 after workload and privacy design | M5 |
| Generative analysis | Later, permission-aware analytics functions, not raw-history upload | M6 |

Before starting new slices, select priorities with the owner. Keep this document updated with observed acceptance status and decisions, not aspirational completion.
