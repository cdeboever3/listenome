# Listenome architecture

## Implemented M1 boundaries

- Node 26.5.0 and npm 11.17.0 match the local toolchain. Strict erasable TypeScript and ES modules let Node run the pure tests directly. React and Vite produce static relative assets. Browser tests use Playwright against the build. No backend, secrets or real-data path exists.
- `src/domain` defines readonly observations, provider accounts, catalog entities, imports, coverage, rules, query and report. `src/data/synthetic.ts` is the only adapter. The entry point generates a Library and injects it into the app. There is no repository framework or storage engine.
- `src/analytics` owns timezone conversion, attribution, aggregation, matrix grouping, stack calculation and smoothing. `src/app` owns shared React query state and formatting. `src/charts` and `src/components` render the report. A native dialog and selects keep keyboard behavior familiar. The two layouts use common CSS tokens. Native SVG enables direct labels, focusable ribbons and intentional gaps. It also makes us responsible for tooltips, responsive geometry and performance. Revisit a chart library if interaction complexity or scale warrants it. Fonts and Lucide icons are bundled locally with notices.
- The static deployment target remains open. Future Cloudflare options include static assets, Workers for authorization, D1 for account metadata and private R2 for approved objects. Evaluate after profiling and permission design. No infrastructure was provisioned.

## M1 analytical contract

A query selects exactly one account owned by the chosen listener. It uses a half-open local civil date range in that listener’s IANA timezone. The month picker converts the inclusive final month to the next exclusive boundary. The analytics API accepts other zones. UTC instants and observed durations are integer milliseconds. Offset intervals handle variable-length local days. Calendar bins use the observation timestamp, retaining whether this is playback end or reported scrobble time.

Attribution runs before aggregation. Higher priority wins, then more populated scope conditions, then track over album over artist, then ascending stable rule ID. Local minutes and dates are half-open, including overnight minute windows. Weekdays use the event’s local date with Sunday zero. Unmatched events are personal. Personal retains only that category. Complete includes personal, shared, child and excluded observations. Changing a view never edits events. Counts by category precede view filtering.

Count includes every retained source record, including short and zero-duration playback. Hours use only observed milliseconds divided by 3,600,000. Estimated and unknown duration are excluded and counted as unavailable. An account with no duration evidence cannot supply hours. Months containing only unknown durations have null time. Confirmed empty windows can contribute zero. Partial coverage reports recorded subtotals. No observed coverage and no records gives null. Observations outside confirmed windows imply partial coverage. Never interpolate across null bins.

Rank descending by metric with ascending ID ties. Share uses the comparable retained total, including unidentified items. A zero denominator gives null. Artist focus leaves totals unchanged. First observation is within the current query, peak uses the earliest tied month. The stream shows eight artists, promoting a focused lower rank into eighth place. Other includes the remainder and unknown items. Each ribbon uses a centered triangular mean over seven months above 60 bins, three above 12, otherwise unsmoothed, renormalized at edges and gaps. Tooltips report original monthly values. Heatmaps show unsmoothed values with quarterly sums on narrow long views.

The default seed 517201 generates 214,788 observations across seven accounts. Change `generateLibrary({ seed, scale })` to vary the reproducible sample and session density. Larger scales are load tests and can overlap sessions. On local macOS arm64 with Node 26.5.0, one run measured 263 ms generation, 54 ms first full Mira Spotify query and 38–40 ms for the next five. These are indicative in-process samples, excluding rendering. Profile again at [real export scale](imports.md) before introducing workers, preaggregation or DuckDB-Wasm.

## Longer-term logical data contracts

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

## Future attribution and queries

Define `QuerySpec` (actual names may vary): selected listener(s), inclusive start/exclusive end, timezone, entity level, metric, attribution view, filters/minimum duration, granularity. Use one canonical query contract in views and shareable local URL state where safe (no sensitive identifiers in external URLs).

- Start with immutable raw events, apply reversible rules, then filter/aggregate.
- Document a deterministic rule resolution policy. Proposed: explicit priority wins, then more-specific entity/time scope and a stable final tie-break. Preview overlaps rather than silently treating several matches as additive. A default unmatched event is self-attributed. Shared and child categories are excluded from personal view by default; complete view retains all permitted source events. Virtual profiles cannot double-count complete totals in group aggregation. Test conflicts, edits, removal, account isolation, overnight conditions and cutoff boundaries.
- Listening time = sum(durationMs), converted at presentation; observed playback record count is not necessarily completed songs. Optional min-duration filter is explicit and consistent. Define qualifying plays and distinguish from completed plays if completion available.
- Normalized artist/album/etc. share = entity listening duration / comparable listener total under the same query/filter/coverage. Define zero denominator as unavailable, not a fake zero percentage.
- Similarity: cosine of aligned artist-share or duration vectors, with documented minimum support and zero-vector handling. Show method, period, coverage and shared-artist evidence; do not label scores as probabilities. Pairwise similarity visualization positions must reflect a specified distance/embedding (or explicitly a diagram), not arbitrary spatial geometry pretending to be metric.
- Friend recommendations initial score can use positive normalized share gap, with minimum support and familiarity penalty (and clear explanation); distinguish unexplored from insufficient history. Compare methods with time-split held-out listening, preventing use of future records. Do not claim predictive accuracy without tests.
- For genres assigned to multiple artists/labels, use explicit fractional allocation if reporting total hours, or explain non-exclusive counts. Ensure denominators, rank ties and Other buckets reconcile to the whole within rounding.
- Missing dates and coverage: fill zero only within confirmed observed windows. Make partial months/years visible, and prefer matched coverage when comparing.

## Fixture and verification goals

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

See [survey and proposed import pipeline](imports.md) for the two Spotify adapters, Last.fm pagination, missing duration policy, provenance, repeated imports and cross-provider candidate resolution.

Use adapters for supported export formats, preview fields and date range, validate schemas, deduplicate repeated imports with stable keys/provenance while preserving distinct events. Treat user-export permissions and provider API terms as separate questions; verify current terms and applicable consent before using real data, external metadata or model-based analysis. Do not assume historical Spotify related-artist or recommendation endpoints still exist or may be used for this purpose. Use authorized alternatives as needed. Avoid uploading full private histories to third-party charting or AI services.

Permission model before cloud storage: owner/private by default; explicitly consented per-listener sharing with scoped summaries; no raw history visible to others without approval, virtual child profiles private; authenticated server-side authorization for every query/object, not just UI hiding. Export and deletion behavior, revoked access/caches and data retention are required before real sharing. Private R2 objects (no public bucket or permanent signed links), least-privilege secrets and no production data in Git/logs. Final deployment design is subject to current Cloudflare capabilities and measured workload.
