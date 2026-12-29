# Listenome implementation roadmap

M1 through M5 are accepted and consolidated on `main` at the annotated `m5-complete` checkpoint. The product owner reviewed and accepted the initial six personal and pairwise Discovery collections. Pushing, deployment, additional recommendation collections and M6 have not started.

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

## M4.9 — Local reference catalog (accepted at `m4.9-complete`)

- Delivered the local-first MusicBrainz reference catalog pipeline (`catalog/`), license-separated CC0 and CC BY-NC-SA 3.0 Parquet extraction, DuckDB catalog build (`mb-20261216-002810__canon-20261217-080002`, 147 tables, 411.4M rows), calibrated entity resolution (resolution schema v3), atomic digest-bound generations, and independent evaluation. See [reference catalog and M4.9 closure record](reference-catalog.md).
- Completed empirical owner calibration and the authorized six-listener local batch evaluation (500,490 events, 495,569 qualifying plays) with exact per-listener analytical conservation, unchanged canonical source history, zero leftover spill, and zero entity diffs between individual and combined generations.
- Empirical multi-listener findings: individual artists resolve at **88.1%** unique / **95.5%** identified plays (**3,717** shared by 2+ listeners; **3,201** verified-only) and canonical recording families resolve at **64.9%** unique / **73.2%** identified plays (**5,290** shared by 2+ listeners, **2.06x** exact recordings). Spotify-standard exports lack identifiers and album names, capping their recordings at `probable` (0 `verified` recordings, 32.1%–75.5% play-weighted recording-family coverage, 0 named albums) and making `verified + probable` mandatory for cross-listener recording-family comparisons.
- **M5 readiness & identity defaults**: Ready for M5 using **individual artists** (`verified + probable`, with verified-only toggle), **canonical recording families** (`verified + probable`), and **release groups** (where named album metadata exists; inferred single-official-RG or canonical recording-derived RG strictly opt-in and clearly labeled). **Exact recordings** and **exact releases** remain experimental. Minimal M5 overlay contracts are documented in [reference-catalog.md](reference-catalog.md#4-reusable-local-reference-data--minimal-m5-data-interfaces) and [architecture.md](architecture.md#reference-catalog-and-harmonization-overlay-m49).
- **Explicitly deferred**: S3 synchronization (`sync-s3` / `--s3-bucket`), canonical identity migration, hosted databases/services, and M5 user-facing features. Keep all private histories, generations, and evaluation reports in `../listenome-private/` outside Git.

## M4.95 — Album artwork integration (accepted at `m4.95-complete`)

- Connected M4.9 validated local catalog hints (`artwork-hints.json`, SHA-256 bound to `history.listenome.gz` and snapshot `mb-20261216-002810__canon-20261217-080002`) to `scripts/enrich-artwork.ts`, resolving the M4.9 deferred stale-hint refresh precedence and transient `provider-error` provenance issues, adding release-group deduplication and 4-signal editorial prioritization (volume, spotlight/profiles, On This Day memories, historical periods).
- Completed the authorized 100-cover benchmark and 500-cover owner expansion batch (`--priority editorial --hints-only`, 600 planned unique RGs total): **0** MusicBrainz API requests, **0** provider errors, **525** newly downloaded approved 250 px covers + **33** zero-request release-group cache hits + **677** zero-request offline CAA misses. Owner coverage rose from **96 albums (14.58% all / 15.88% named plays)** to **654 albums (38.86% all / 42.32% named plays; 16.02 MiB cache)**, covering **54.9%** of all On This Day historical year memories (**66.3%** of album memories, **79.1%** of recurring banners, **366/366** calendar days). See [artwork.md](artwork.md#m495-catalog-backed-retrieval-fixes-and-100-cover-benchmark).
- Integrated cached artwork consistently across Archive: primary square artwork column (144–170 px desktop) and uncropped 1–3 cover compositions in On This Day memories and seasonal banners (preserving observed-album vs nearby-representative provenance), 1–3 covers in Artist Spotlight, favorite-album cover shelves in Artist Profiles, hero covers on Album Profiles, and a compact 6-card Album Gallery plus inline thumbnails in Library, cleanly collapsing missing-artwork slots without oversized placeholders.
- Verified with Python `pytest`, TypeScript `typecheck`, `lint`, unit tests, production build, and Playwright desktop/tablet/mobile visual checks in light and dark themes. Optional larger overnight batches (~9.1–9.5 hours for the remaining 9,277 eligible owner RGs) remain opt-in under owner control.

## M5 — Compare and discovery (accepted at `m5-complete`)

- Added pair selection, mirrored preferences, recording families, observed album groups, weighted genre tags and evidence links to both libraries. First recorded days open Pacific diaries. See [product direction](product.md#m5--shared-musical-interests-and-friend-powered-discovery).
- Added deterministic artist, recording and shared-genre recommendations, with conservative checks for unresolved listening. The [methodology and private evaluation](compare.md) document the alternatives, ranking rules, metadata limitations and performance sample.
- Checked the matching six-history generation across all 15 pairs and both directions. No private pair has named albums on both sides. All 495,569 qualifying plays were conserved. The private review file contains 164 suggestions. Independent review prompted title and same-name vetoes and a stricter discography breadth comparison.
- Python and TypeScript tests, lint, typecheck, production build and synthetic Playwright checks passed. Desktop, tablet and phone captures in both themes are in the ignored screenshots directory.
- Group UI, aligned historical periods, listening attribution, external recommendations and relationship graphs were outside this initial pass. M5.2 and M5.3 added research-backed discovery, and the product owner accepted M5 for consolidation at `m5-complete`.

### M5 refinement — Musical relationships and editorial discovery (accepted with M5)

- Recordings are now Songs. Albums can start from songs both people played, without claiming album playback.
- Suggestions use documented MusicBrainz relationships and specific tags. Broad genres no longer count as similarity. See the [comparison of strategies](compare.md#comparing-sources-of-evidence).
- Discovery is a full-width collection with a temporary saved list.
- ListenBrainz offers no bulk similarity file. A [resumable acquisition](reference-catalog.md#listenbrainz-similarity) is ready and has not run.
- The [offline curator](editorial.md) is ready with a fictional collection and a dry run for all 30 directions. No real data has been sent.
- **Owner decisions.** The visual design, the ListenBrainz acquisition, the curator's exact payload, service and cost, covers for suggested albums, and whether saved picks should last.

## M5.1 — Similarity catalog and editorial discovery (accepted with M5)

- Found no bulk similarity export. Built a [similarity catalog](similarity.md) of 2.8 million artist pairs from 20,000 public requests, with no failures.
- Rebuilt the [ranking](compare.md#how-suggestions-earn-a-place). In a [blinded reading](compare.md#comparing-sources-of-evidence) of all 30 directions, 71% of its picks were good, against 30% for the M5 genre method. One reader rated them, and on untouched directions the figure was 65%.
- Shelves stop early when nothing else holds up. Shared genre is no longer a category.
- Saved recommendations now last. The curator has stricter checks, imported answers and [rollback](editorial.md).
- Prepared fresh curator packets, which have not been sent.
- With approval, fetched [covers for suggested albums](artwork.md#covers-for-suggestions). 216 of the 234 suggested albums then had one, up from 71. After the new import and a second approved download of 5 covers, it was 218 of 233. The later rule changes brought in albums without covers, so it is 206 of 225.
- Imports now merge [newer exports that overlap](imports.md#newer-exports-that-overlap) older ones. With approval, the new export was imported on 2026-12-26 and the Compare matches rebuilt. The curator packets were prepared again and have not been sent. The evaluation still describes the earlier history.
- Audited [every link sentence](compare.md#comparing-sources-of-evidence) shown with a suggestion, and fixed the rules that overstated guest spots, remixes, brief members and executive producers. Curator packets now carry the [full credit and its scope](editorial.md). They were prepared again and have not been sent.
- Prepared a [two-direction curator pilot](editorial.md#a-blinded-comparison) with a blinded comparison. The curator may now add an artist's history from its own knowledge, labelled for checking. With approval, it was sent on 2026-12-26. The planned ratings are superseded by the direct M5.2 review.
- **Remaining decisions.** Sending batch packets to a model service and contacting MetaBrainz remain deferred. The similarity [license question](similarity.md#policy-and-license) must be settled before any commercial or hosted use.
- **Next for quality.** Ratings from the listeners themselves, better detection of holiday listening, and a trial of [shared audiences](similarity.md#could-we-compute-similarity-ourselves) for artists the endpoint does not know.

## M5.2 — Musical research (reference collection accepted with M5)

- With separate approval for hosted processing of one pair and public music searches, the development agent followed leads across two collections, MusicBrainz credits, ListenBrainz associations and public sources. Four of five artists fell outside the automatic shelf. The retained artist has a different starting album.
- [Research tools and workflow](music-agent.md) cover compact read-only queries, personal listening evidence, separate public summaries, the validated private release and rollback. Compare presents five picks and eleven source links. Automatic picks, profile navigation and saved lists remain available. No ranking or import rules changed.
- Independent review prompted tighter relationship output, stronger checks for source links and dates, digest checks for resolved picks and explicit cover queue approval. One starting cover was cached. Four missing records have a separate offline queue.
- Verified with the project suite, synthetic captures and a private layout check at 1440 and 390 pixels without private screenshots. The existing performance benchmark reported zero errors or external requests. No all-pairs recommendation run or new inference job.
- The owner endorsed the five recommendations as the reference for future work. Keep the original private evidence, sources, drafts, receipt and release. M5.3 acquired the four missing covers with approval.

## M5.3 — Personal Discovery and milestone review (accepted at `m5-complete`)

- Added a personal Discovery destination. Compare opens Curated when the direction and filters support it, with Automatic as an alternative or fallback. Both preserve evidence, starting points, local profile navigation and independent saved choices. Personal Discovery has an empty state for listeners without a published collection.
- The [musical research agent](music-agent.md) follows relevant questions through local evidence, MusicBrainz discographies and credits, private ListenBrainz session ranks and targeted public sources. Its [standalone brief](../agents/music-research.md) covers privacy, verification, authorship and handoff. No ranking optimization or further blinded evaluation was undertaken.
- With explicit approval for hosted research and artwork, one recipient now has five personal picks and five incoming collections of five. The 30 picks include the original five unchanged, with 56 source links in total. Sixteen of the 20 new pairwise choices were outside their automatic shelves. Private session timestamps span about 7 minutes 45 seconds from setup through the last publication, excluding preparation, cover downloads and verification. No new paid inference job ran. Exact session cost was unavailable.
- Acquired the four original missing covers, then 17 of 18 remaining groups. The browser decoded 29 covers. One record retains its typographic placeholder. The six archived receipts reproduce their digests. Public output checks found no private release ID, note headlines or selected citation links.
- **Independent review** covered the entire branch from `m4.95-complete`, including overlay and playback semantics, comparison, album inference, similarity integrity, credit interpretation, ranking, research and external processing, releases, saves, Discovery, build exclusions, failure handling and reproducibility. Fixes included validating resumed similarity waves, aligning example credits, preserving supported evidence, fixing a sparse-neighbor crash and isolating listener state. The reviewer rechecked the changes and ran 69 focused synthetic tests. No material findings remain open.
- **Verification** passed on the pinned runtime, including lint, typecheck, 145 Node tests, 63 Python tests, production build, 43 browser tests, comparison and memory audits, private benchmark and six-context loopback inspection. Synthetic desktop, tablet and phone captures cover both themes. The benchmark and private collection checks recorded zero errors or outbound requests.
- **Acceptance and status.** The product owner reviewed the personal and pairwise Discovery collections and accepted M5. Consolidated onto `main` and tagged `m5-complete` with all private research artifacts, editorial releases, saved recommendations, similarity catalogs and artwork caches preserved. Do not expand the remaining five personal and 25 directional contexts without a new scope decision. Pushing, deployment and M6 remain closed pending explicit approval.

### Future musical research

Use the same scoped queries and cited evidence for research-backed artist profiles, musical relationship exploration, musical neighborhoods, personalized discography guides, curated listening journeys, historical context for On This Day and conversational Ask Listenome. A persistent Discovery Library could retain journeys and track subsequent appearances in recorded history, with coverage caveats. Decide storage, consent and infrastructure from concrete use. No hosted agent platform, graph or vector database, orchestration service or cloud rollout is part of this milestone.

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
| Identity | Use M4.9 harmonized MBIDs as read-only overlay: individual artists (V+P, V-only toggle), canonical recording families (V+P), and named release groups; keep exact recordings/releases experimental and disclose coverage/abstention | M5 |
| Storage | Keep gzip ledgers and bounded in-memory queries. Profile broader comparison workloads before considering a worker or columnar reads | M5/M6 |
| Exact genre data/source | Positive MusicBrainz artist genre tags, fractional weights, untagged residual and local CC BY-NC-SA limits | M5/M7 |
| Recommendation scoring | Transparent normalized share gaps; predictive version requires temporal evaluation | M5/M7 |
| Sharing granularity | Summary-level opt-in; owner raw access only; kids private | M6 |
| Cloudflare persistence/hosting | Static first, evaluate Worker/D1/R2 after workload and privacy design | M6 |
| Generative analysis | Later, permission-aware analytics functions, not raw-history upload | M7 |

Before starting new slices, select priorities with the owner. Keep this document updated with observed acceptance status and decisions, not aspirational completion.
