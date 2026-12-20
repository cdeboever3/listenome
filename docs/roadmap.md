# Listenome implementation roadmap

Status: greenfield. No milestones are presumed complete. Each slice should remain runnable, testable, and sufficiently documented to hand off between agents.

## M1 — Foundation and design exploration (initial assignment)

**Scope:** establish strict React/TypeScript/Vite project (static, local only), reproducible commands and a deterministic event-level synthetic generator for five fictional people. Build one high-quality overview/history slice with at least two distinct, selectable visual treatments showing identical data. Include a meaningful time/artist visualization (streamgraph or artist-by-time heatmap), linked top-artist rankings/details, global listener/date/metric controls, and an initial personal-versus-complete attribution selector. Use a seeded bedtime attribution scenario, even if editing rules is deferred. Use one visualization library, or custom rendering if that is the simpler choice; explain tradeoffs.

**Gates:** reproducible dependency install + typecheck + lint + unit tests + production build; browser smoke/interaction checks if possible; desktop/tablet renders of both designs. Core data invariants, selected time/listener consistency, attribution totals and all displayed chart data computed from events. No real data/API/backend/deployment. Provide screenshots and discuss tradeoffs. Do not implement all five sections or build a complete platform before design review. In an unborn repo, report initial branch strategy; commit isolated validated changes only as authorized.

**Decision gate:** user reviews visual directions and chooses one or requests revision. Don't proceed into all feature areas automatically.

## M2 — Personal history and curation

- Refine chosen UI, implement real route navigation and profiles, timeline/ranks/heatmaps, time resolution, search and custom date range.
- Track/album/artist views, shared state, selected metric, coverage and empty states.
- Manual reversible attribution-rule editor with preview, time/date/account conditions, priority and undo; personal/complete/family categories. Persist demo settings locally only if clearly explained and testable.
- Gate: profile/drilldown, filters, rules and analytics reconciling all totals; exact tests and browser verification. No real uploads.

## M3 — People and discovery

- Arbitrary group and pair comparisons; listener-by-artist heatmap with normalized/absolute metrics and shared/unique sorting.
- Similarity matrix/network, method and uncertainty/coverage context; select friends and update comparisons.
- Explainable friend-based recommendations and first-order music rediscovery, artist detail links.
- Gate: analytically validated synthetic fixtures, accessibility, actual linked interactions and comparison denominator correctness. Optional virtual family profile with strict no-double-counting semantics.

## M4 — Real local data ingestion (requires explicit approval)

- Verify applicable provider export formats and terms before implementation. Build import adapters with previews, normalization, deduplication, coverage and safe failure behavior. Begin with user-authorized files locally only.
- Do not reuse the old pickle file as a production format. If user specifically authorizes using old data, review provenance and convert safely from a trusted source with a reproducible process; do not deserialize untrusted pickle. Preserve boundaries and remove unnecessary identifiers.
- Benchmark real permitted data and measure bottlenecks; consider DuckDB-Wasm, worker or preaggregation only when justified.
- Gate: repeated import idempotence, valid/invalid fixture handling, deletion and export workflows, data-size performance. No unconsented external data transfer.

## M5 — Private Cloudflare deployment and sharing (requires explicit approval)

- Decide storage and query strategy from measured workloads: static assets, Worker API, D1 and/or R2 as appropriate. Implement auth, authorization, per-listener consent and private defaults before uploading real data.
- Privacy/security review including raw-vs-summary sharing, child profiles, signed request expiry, access revocation, deletion, export, provider terms and secrets.
- Deploy only to explicitly authorized account/domain. Gate: tests for authorization with multiple users, no private data exposed, backup/deletion/export and verified deployment.

## M6 — Advanced analytics, optional AI and continuous history

- Change-point analysis / musical eras with annotations, novelty and diversity, stable related-artist network with independent relationship source, recommendation evaluation using temporal holds.
- Optional virtual child/family profile refinements and reviewable rule suggestions.
- Consider provider-agnostic ongoing scrobble import, authorized metadata, and LLM query interface over a deliberately limited, permission-aware analytics layer. No unrestricted SQL or third-party transmission of raw histories; verify provider and AI terms.
- Gate: document methodology, benchmark with temporal leakage prevention, qualify unsupported claims and validate privacy.

M4 and M5 may be reordered if a synthetic-only hosted demo is useful, but no real data should be hosted before appropriate controls. Keep changes within approved roadmap scope.

## Open questions and recommended defaults

| Question | Starting position | Resolve by |
| --- | --- | --- |
| Visual theme and navigation | Explore at least two concepts; editorial + collection for friendly pages, analytical detail views | M1 review |
| Frontend and visualization dependencies | React/TS/Vite; minimal chart library choice, shared chart styling; consider ECharts and D3/Visx based on real needs | M1 |
| Account attribution | Manual rules, personal vs complete first; virtual kids/family profile later; default private | M1 contract / M2 interface |
| Query metric | Duration and observed event count, normalized shares for comparisons, explicit minimum-duration controls | M1/M2 |
| Date and coverage semantics | UTC source records and selected IANA timezone for views, known gaps not zero | M1/M2 |
| Exact genre data/source | Multi-label, weighted/nonexclusive clearly documented; no dependency until authorized metadata | M4/M6 |
| Recommendation scoring | Transparent normalized share gaps; predictive version requires temporal evaluation | M3/M6 |
| Real history and provider permissions | Manual consented exports first, not live API; verify current terms | M4 |
| Identity and matching | Stable provider-neutral IDs; preserve uncertain matches/provenance | M4 |
| Local storage/analytics engine | In-memory fixtures first; measured need for DuckDB, persistence or workers | M4 |
| Sharing granularity | Summary-level opt-in; owner raw access only; kids private | M5 |
| Cloudflare persistence/hosting | Static first, evaluate Worker/D1/R2 after workload and privacy design | M5 |
| Generative analysis | Later, permission-aware analytics functions, not raw-history upload | M6 |

Before starting new slices, select priorities with the owner. Keep this document updated with observed acceptance status and decisions, not aspirational completion.
