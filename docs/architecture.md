# Listenome architecture

## Proposed stack and boundaries

- React + TypeScript (strict) + Vite, initially static output in `dist/`. Use a stable supported Node/npm version available locally; pin it and commit the lockfile. No server runtime or credentials in M1.
- Tailwind CSS is a candidate for consistent styling; plain CSS/custom properties are acceptable if simpler. Use accessible native controls or a small set of Radix/shadcn-style primitives; avoid adopting their default visual language as the design.
- Chart abstraction: use ECharts for interactive analytical charts when needed. Use D3/Visx for custom editorial graphics if that adds value; evaluate Observable Plot later for specialized analytical views. Avoid more than one charting library at first without concrete justification. Chart library choices can change while the data contracts remain stable.
- Start with pure TypeScript analytics and event-level fixtures in memory. Profile real data volume and query latency before introducing DuckDB-Wasm, Web Workers or preaggregation infrastructure. The UI does not depend on any query engine implementation.
- Later consider Cloudflare Pages or static assets on Workers for hosting; Workers for auth/API, D1 for users/permissions and metadata/queryable small aggregates, R2 for private raw exports or partitioned Parquet. Decide whether query workloads belong in browser, server or precomputed aggregates after profiling and access-control design. No production config, resources or publication until authorized.

Suggested layout (adapt based on real scaffolding):
```
src/
  domain/       # stable entities, event semantics, units, rules
  analytics/    # selectors/pure transforms, documented metrics
  data/         # repository interfaces and synthetic adapter
  fixtures/     # deterministic generator and scenario catalog
  app/          # routing, shared query state, page shell
  components/   # shared accessible controls/presentation
  charts/       # thin adapters; no hidden analytics
  features/     # overview, history, people, discover, library
tests/         # fixtures, pure-domain tests, browser suites
docs/
```
Use files/interfaces as proposed only when called for; do not scaffold empty layers.

## Logical data contracts

The following are domain concepts, not a fixed storage schema:

| Entity | Important fields |
| --- | --- |
| Listener | listenerId, displayName, optional profile kind (real/virtual), privacy scope |
| Source account | sourceAccountId, ownerListenerId, provider, provenance |
| Import | importId, sourceAccountId, observed coverage, status, parser/version, fingerprint, ingestion time |
| Artist | canonicalArtistId, normalized name, source IDs, optional genre links |
| Album | canonicalAlbumId, title, credited artists, source IDs, release metadata where known |
| Track | canonicalTrackId, title, album/artist references, source IDs, optional duration; allow collaborations |
| Playback event | stable eventId, sourceAccountId, original provider identifier(s), UTC timestamp, timestamp semantics (e.g. end), durationMs, track reference or unknown item, import/provenance reference, optional allowed context |
| Attribution rule | ruleId, account scope, entity IDs, optional date/weekday/local-time conditions and timezone, target attribution, explicit priority, creation/version metadata |
| Effective attribution | derived eventId, category and optional attributed listener, matched rule/version; source observation untouched |
| Coverage | source/account and date interval with known coverage status; distinguish no recorded plays, unobserved history and uncertain coverage |

Use opaque stable IDs; display names and song titles are not primary keys. Keep originals needed for provenance and confidence-aware canonicalization; do not merge ambiguous artist names or remastered tracks without evidence. A provider-neutral normalized event layer supports future Spotify, Last.fm, ListenBrainz and Apple Music adapters. No untrusted pickle deserialization or live provider client required.

Use integer durationMs and UTC instants. Document conversion and time bucketing; preserve original timestamp precision and meaning. Derive civil dates in an explicit IANA timezone, use half-open ranges [start,end), handle DST and overnight rules. Do not infer exact session start from partial plays without labeling approximation. Track unknown items separately, and do not invent information from missing fields. Drop unnecessary personal identifiers (IP, precise location, user agents) before durable storage; keep only authorized context.

## Attribution and queries

Define `QuerySpec` (actual names may vary): selected listener(s), inclusive start/exclusive end, timezone, entity level, metric, attribution view, filters/minimum duration, granularity. Use one canonical query contract in views and shareable local URL state where safe (no sensitive identifiers in external URLs).

- Start with immutable raw events, apply reversible rules, then filter/aggregate.
- Document a deterministic rule resolution policy. Proposed: explicit priority wins, then more-specific entity/time scope and a stable final tie-break. Preview overlaps rather than silently treating several matches as additive. A default unmatched event is self-attributed. Shared and child categories are excluded from personal view by default; complete view retains all permitted source events. Virtual profiles cannot double-count complete totals in group aggregation. Test conflicts, edits, removal, account isolation, overnight conditions and cutoff boundaries.
- Listening time = sum(durationMs), converted at presentation; observed playback record count is not necessarily completed songs. Optional min-duration filter is explicit and consistent. Define qualifying plays and distinguish from completed plays if completion available.
- Normalized artist/album/etc. share = entity listening duration / comparable listener total under the same query/filter/coverage. Define zero denominator as unavailable, not a fake zero percentage.
- Similarity: cosine of aligned artist-share or duration vectors, with documented minimum support and zero-vector handling. Show method, period, coverage and shared-artist evidence; do not label scores as probabilities. Pairwise similarity visualization positions must reflect a specified distance/embedding (or explicitly a diagram), not arbitrary spatial geometry pretending to be metric.
- Friend recommendations initial score can use positive normalized share gap, with minimum support and familiarity penalty (and clear explanation); distinguish unexplored from insufficient history. Compare methods with time-split held-out listening, preventing use of future records. Do not claim predictive accuracy without tests.
- For genres assigned to multiple artists/labels, use explicit fractional allocation if reporting total hours, or explain non-exclusive counts. Ensure denominators, rank ties and Other buckets reconcile to the whole within rounding.
- Missing dates and coverage: fill zero only within confirmed observed windows. Make partial months/years visible, and prefer matched coverage when comparing.

## Synthetic fixtures and test strategy

Deterministic seed/version, five fictional listeners, roughly 10–12 years of coverage, enough artists, albums and tracks for meaningful visualization; generate event-level histories, not separately fabricated per-chart values. Include coherent partial plays and repeated tracks, clustered sessions, artist obsessions, trends, rediscoveries, differing tastes and differing listening volumes. Include gaps/partial coverage, repeated bedtime folk/pop listening and shared contexts, with some legitimate listens of the same track. Vary first-observed dates, avoid all listeners covering every artist. Use a smaller hand-built fixture with exact expected totals for tests and a configurable larger performance fixture. Generate locally using stable seed; avoid checked-in private data and excessive generated assets.
 
Pure unit tests cover:
- determinism and valid references;
- aggregate totals, counts, ranks, Other reconciliation and share denominators;
- known coverage versus gaps, timezone boundaries and DST;
- attribution precedence, preview/apply/undo and invariants;
- comparison symmetry, identity and zero-vector cases;
- recommendation rationale and no future leakage when predictive evaluation lands.

Browser tests cover actual route/UI state, chart selections, tooltips, responsive layout, empty and loading/error states and no unintended data exposure. Build, run tests and inspect screenshots. Establish a performance baseline with dataset size and machine/browser recorded, then optimize measured bottlenecks. Do not report invented timing metrics.

## Real imports and privacy (later milestone)

Use adapters for supported export formats, preview fields and date range, validate schemas, deduplicate repeated imports with stable keys/provenance while preserving distinct events. Treat user-export permissions and provider API terms as separate questions; verify current terms and applicable consent before using real data, external metadata or model-based analysis. Do not assume historical Spotify related-artist or recommendation endpoints still exist or may be used for this purpose. Use authorized alternatives as needed. Avoid uploading full private histories to third-party charting or AI services.

Permission model before cloud storage: owner/private by default; explicitly consented per-listener sharing with scoped summaries; no raw history visible to others without approval, virtual child profiles private; authenticated server-side authorization for every query/object, not just UI hiding. Export and deletion behavior, revoked access/caches and data retention are required before real sharing. Private R2 objects (no public bucket or permanent signed links), least-privilege secrets and no production data in Git/logs. Final deployment design is subject to current Cloudflare capabilities and measured workload.
