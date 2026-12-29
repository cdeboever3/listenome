# Listenome: product vision

## North star

Listenome turns a person's listening life into an interactive record collection. Explore changing tastes, compare histories and discover music through friends and family. Keep it inviting to nontechnical listeners while retaining credible analysis and transparent uncertainty.

## Information architecture

Organize the application around what the listener wants to do. Show only working destinations.

| Area | Intent | Main content |
| --- | --- | --- |
| History | Explore a listening life over time | Timeline, Artist heatmap, Artist ranks, Listening activity, years, months and daily diaries |
| Library | Inspect a collection | Searchable artist, album and track rankings, spotlight and profiles |
| On This Day | Rediscover music | Recorded years, music highlights, anniversaries and links to diaries |
| Compare | Explore another collection | Shared favorites, distinctive artists and songs, albums around shared songs, genres, a discovery collection and first recorded days |
| Discovery | Hear something unexpected | A personal lead story, supporting records, listening cues, sources and a saved list |

History is the landing page. An album, track or artist can be reached from any relevant context. Keep the period scope on profiles opened from a diary, summary or anniversary. Keep the previous range available on return. Discovery starts with a single listener. Compare keeps the collection drawn from a friend’s library alongside shared favorites. The workflows below include future work.

## Shared listening context

Start with a person. Combine mapped services under one listener, date range, metric and attribution filter. Local development can open the prepared private snapshot. Static builds start with five fictional listeners across 2015–2025. A qualifying event contributes one play. The Mira Ellis demo has 53,359 personal plays and 55,728 complete plays. Bedtime plays of *Paper Moons* account for 1,904 and shared seasonal music for 465. Imported histories have no inferred household rules.

Use **Data details** for coverage, attribution counts, time evidence and source information. Maintain a visible distinction between zero and unavailable activity. Signal missing time when it affects reported hours. See [Explore](../README.md#explore).

## Core workflows

1. Select a person and time interval (lifetime, recent periods, custom dates). Explore history by artist, album or track; genre later where metadata exists. Select a ribbon, rank line, heatmap cell or search result to inspect the corresponding entity and time window.
2. Inspect an artist's profile: overall listening time and plays, monthly/weekly trajectory, first observed play, peak periods, favorite tracks/albums and side-by-side comparisons across listeners. First observed does not imply actual discovery before recorded coverage.
3. Compare arbitrary subsets of listeners. See simple shared-favorite lists and normalized shares, comparison matrix sortable by consensus, distinctiveness, polarization, friend opportunity; explore a taste map with transparent similarity metrics and temporal changes.
4. Choose a friend; find artists/albums/tracks they love that you rarely/never listen to, with evidence for why each recommendation appears, and links to artist detail. Avoid fabricated match probabilities. Later introduce collaborative filtering, novelty and retrospective temporal holdout tests.
5. Search the library. Identify misattributed listening (children's sleep music, party playlists, shared speakers, etc.). Preview a reversible rule, see affected events, apply and toggle between personal and complete history. Eventually attribute to a private virtual family/kids profile rather than merely exclude.

## M4.7 — Rediscovering music

A calendar date offers a way back into a period of listening. Lead with music that actually played that day. Add a dated observation when the surrounding days reveal a phase, return to regular rotation or change in listening share. Let the listener move straight to the diary, month or evidence behind the observation. Keep historical first plays explicitly tied to the available record. Show subsequent activity as hindsight.

[Musical memories](memories.md) selects a small number of observations. A quiet date can earn a place through nearby music. A plain account of an ordinary day is useful too. Review how well the choices bring a period to mind and which paths encourage further exploration. Later, the same evidence could answer questions about peaks and forgotten albums, or reveal shared interests across authorized histories.

## M4.6 — Recognizing a year in music

History should make it possible to recognize the artists associated with a period even when they rank low over a lifetime. [Historical highlights](timeline.md) balances local prominence with continuity. The aligned area beneath the ribbons preserves absolute volume. Search the displayed artists for a particular trajectory, or switch to exact period leaders and manual selection for narrower questions.

**Listening eras** is a separate future investigation. Estimate contiguous intervals of relatively stable artist preference from normalized listening distributions using change points or temporal segmentation. Check support and sensitivity to provider gaps, attribution changes and short-term spikes. Allow a single stable era or insufficient evidence. A future browser could link each interval to defining artists, albums and tracks, summaries and transitions, with comparisons between consenting friends later. The current timeline draws no such boundaries.

## M4 — Temporal exploration and listening diaries

- Open a year, month or day summary from an available timeline period, a calendar day or a synthetic deep link. Move between levels and use Previous or Next to visit the adjacent period. A weekly or quarterly total opens History filtered to the included days.
- A summary covers the complete local calendar period and shows totals, highlights and coverage. If the chart date range clipped the source bin, make the wider scope clear on the destination. Carry the selected listener, metric and attribution view into each period. Back restores the original range, chart, featured artists and scroll position.
- Open a month’s calendar heatmap and select a day to view its summary and chronological diary. Show qualifying plays in Pacific time, including unidentified tracks and plays whose duration is unknown. Distinguish unavailable days from confirmed inactivity.
- Open **On This Day** from the main navigation. Start on today’s month and day in America/Los_Angeles and choose any valid month and day. The newest years appear first, with exact-day totals and links to diaries and months. A switch reveals quiet years with distinct labels for future dates, confirmed inactivity and gaps. Surprise me chooses a date with an artist first observed in the available history when possible, falling back to a recorded day. February 29 compares leap years.
- Annual and monthly highlights link to profiles scoped to the period. First observed artists and tracks come from qualifying evidence across the full available history under the active attribution filter. The annual summary lists first observed artists. The monthly summary also lists first observed tracks.

Every temporal view uses the same canonical listening history, qualification rules and attribution filters as History across providers. Data details separates measured and estimated time and counts plays with unknown duration. See [temporal architecture](architecture.md#m4-temporal-drill-down).

## Onboarding and contextual guidance

- Offer a brief, optional first-time tour that introduces the application's main capabilities. Let people skip or leave it at any step. Remember completion or dismissal locally in the browser, and offer a clear **Restart tour** action in Help or settings.
- Give each major visualization a consistent, unobtrusive **Chart help** control. Explain how to read the chart, the active metrics and normalization, how to interact with it, and any data limitations that could change interpretation. Complex charts may offer a separate optional interactive walkthrough.
- Make the tour, help and walkthroughs usable with keyboard, touch and assistive technology on desktop, tablet and phone, in both light and dark modes. Keep essential units and coverage cues on the charts themselves.

M4 applies shared contextual help to temporal views, History charts, and the artist timeline. The optional temporal walkthrough uses the shared tour controls. Deliver the app-wide tour once the core exploration and People and Discover workflows are established. See [design conventions](design.md#onboarding-and-contextual-visualization-guidance).

## Listening attribution (de-kidding)

Playback is not a reliable indicator of personal preference. Repeated bedtime listening can serve a child while daytime listening to the same recording reflects personal taste. Never delete or rewrite the original events.

- Begin with manual rules scoped to source account and stable artist/album/track IDs; allow optional date/time and weekday conditions. Time-of-day conditions use the Archive calendar’s timezone and support windows crossing midnight.
- Offer explicit attribution categories: self, shared family, child/family, excluded/other. Complete history always includes all permitted imported events. Personal taste excludes nonpersonal categories by default, with transparent filtering. A separate virtual family profile is a later enhancement, private by default.
- Preview matching count/duration plus sample events before applying. Show active rules, overlap behavior and undo/edit/delete; make derived results reproducible. For a given event, assignment must be unambiguous. Rules should remain understandable and not label all plays by an artist when only a single track is implicated.
- Synthetic fixtures include repeated bedtime listening and legitimate non-bedtime plays of the same song to test selective rules. Include a shared Christmas/party pattern.
- Later, suggest candidate rules based on repetitions, context and temporal patterns, but do not silently classify listeners or children. Require confirmation. Do not assume an account attribution is known from timestamps alone.

## Analytical features

- Absolute time and play counts; normalized proportion for meaningful cross-person comparisons.
- Weekly, monthly, quarterly and yearly artist heatmaps, population rank histories, stacked compositions with optional Other, daily calendars and hour-of-week patterns.
- Flexible sorting and thresholds for shared favorites (not raw play-count products). Consensus could combine support across listeners and geometric mean of normalized shares with clearly documented smoothing; show zeros and low coverage. Distinctiveness/polarization use relative distributions and support filters.
- Musical eras: change-point detection or clustering on normalized period profiles, with user annotations; distinguish real taste changes from changed listening coverage or household context.
- Related-artist graph: stable seeds, expandable neighbors, meaningful edge weights, node size by listening intensity, optional trim leaves; listener overlays. Use licensed/authorized metadata or sufficiently supported co-listening data and state the source. Five synthetic personas are not adequate evidence for real artist similarity.
- Long-term: revisit former favorites, discovery timelines, diversity and novelty, personalized friend recommendations and aggregate success evaluation. Distinguish temporal association from causal influence.

## M5 — Shared musical interests and friend-powered discovery

[Compare](compare.md) puts the selected listener and a friend side by side. Start with their shared favorites, switch to the music that matters more to one of them, or look for music with plays in only one library. Explore artists, songs, genres and albums. When a history lacks album names, start from the songs both people played. First recorded dates open each listener's diary independently.

**From a friend's library** is an editorial collection. One large pick leads, followed by a varied set of covers, headlines and short notes. A suggestion may share a musician with a favorite, sound close to one, go deeper into a familiar artist or follow a specific genre. A friend's essential is presented as exactly that. Each pick says where to start and can show its evidence. Saved picks stay on the list after a new collection arrives. Missing matches leave room for earlier listening or incomplete records.

Listening providers supply what was played. Independent catalogs supply what we know about the music. Listenome interprets the two. See the [metadata policy](architecture.md#metadata-policy). The [research curator](music-agent.md) can follow a favorite song back to its players, try a different album or look outside the automatic shelf. A short explanation leads to a particular listening moment. **Why this pick** keeps listening evidence, public sources and interpretation distinct. The review question is whether the listener wants to put on a record.

**Discovery** can start with an earlier obsession, a favorite’s predecessor, a surprising personnel credit or a song worth hearing in a different context. An artist can come from the broader catalog. A local profile link appears only where the listener has a corresponding entity. A listener with no published issue sees a clear empty state. The list combines that recipient’s personal and friend picks, keeping their origins distinct.

For owner review, try a starting track, follow one musical detail and return to the familiar song. Did that change what you heard? Was a connection overstated, or was a better starting point missing? A short reaction is enough. Group views, common-period analysis and conversational exploration remain future work.

## Future catalog-enabled capabilities (M4.9 foundation)

M4.9 establishes MusicBrainz as Listenome's local-first, provider-independent reference catalog and validates cross-listener identity harmonization across all six local histories without changing canonical listening semantics or coupling the product to any streaming vendor. None of the user-facing features below shipped in M4.9 (later milestones have started on some, as noted); they build on its validated resolution generations (defaulting to individual artists, canonical recording families, and named release groups while keeping exact recordings/releases experimental), license-separated CC0 and CC BY-NC-SA 3.0 Parquet/DuckDB catalog, and relationship graph. See [the M4.9 closure record](reference-catalog.md).

- **Genre-level longitudinal listening exploration**: Track how multi-label, weighted MusicBrainz genre distributions shift across years, seasons, and listening eras, clearly distinguishing CC0 core facts from CC BY-NC-SA 3.0 community genre tags and disclosing tag-coverage gaps.
- **Historical release-date and music-era analysis**: Compare *when music was originally released* (via verified release-group first-release dates) against *when it was listened to*, surfacing catalog age curves, decade affinities, contemporary-vs-back-catalog shifts, and original release anniversaries distinct from first recorded listens.
- **Artist discography and career timelines**: Place a listener's plays directly on an artist's full MusicBrainz discography (studio albums, EPs, singles, live albums, compilations), showing which eras of an artist's career a listener explored, which albums remain unheard, and how listening aligns with release timelines.
- **Musical knowledge graph (artist relationships, side projects, collaborations, and shared creative credits)**: Treat MusicBrainz's typed, dated, directional relationship tables (`l_artist_artist`, `l_artist_recording`, `l_artist_work`, `l_artist_release`, `l_recording_work`, `l_artist_label`, etc.) as a structured musical knowledge graph. Explore band memberships, lineups over time, side projects, collaborations, producers, songwriters, remixers, cover versions of shared musical works, and shared labels—always anchored to verified relationship types, dates, direction, and credits.
- **Geographic exploration of musical tastes**: Map artists' MusicBrainz areas, begin areas, places, and ISO-3166 country codes onto listening histories over time, revealing regional scenes, international shifts, and geographic diversity while preserving incomplete-area uncertainty.
- **Album-centered listening insights**: Combine verified release-group structure, ordered track lists, and release status with local listening evidence to support deeper album journeys, track-list completeness views, and representative artwork—without inventing album playback history for source exports that lack reliable album identity.
- **Cross-listener comparisons using harmonized catalog identities**: Unify listener-scoped Spotify, Last.fm, and future provider catalogs onto shared MusicBrainz artist, recording, and release-group MBIDs so future group views and current pairwise comparisons operate on consistent global entities across heterogeneous providers, while keeping each listener's private history, coverage windows, and denominators independent.
- **Explainable recommendations based on musical relationships**: Surface transparent, evidence-backed recommendations grounded in the musical knowledge graph (e.g., "side project of an artist you played 400 times," "produced by the same producer as three of your top albums," "shares band members with two artists you rediscovered") alongside friend-based overlap, with explicit citations to catalog relationships rather than opaque scores.
- **ListenBrainz-based population-level recommendation models**: Incorporate future ListenBrainz derived datasets (artist/recording similarity, collaborative filtering models, and population listening statistics) as an optional, cleanly attributed population layer—evaluated rigorously with temporal holdouts and kept distinct from personal and friend-based evidence. M5.1 adds artist similarity as a separate local dataset; see [similarity](similarity.md). Recording similarity and trained models remain future work.
- **AI-assisted research and exploration of listening histories and music catalog relationships**: Support optional, permission-aware conversational or guided research over bounded, deterministic analytical and knowledge-graph tools (answering questions that join personal listening trajectories with discographies, eras, genres, geography, and artist relationships), without transmitting raw listening histories to external services or replacing deterministic statistics with unverified model claims.

## Scope guardrails

Not a player, social feed, generic chart gallery, public data-sharing service or AI chat application in the initial build. Do not require Spotify OAuth, a paid account, live API calls, background synchronization, an LLM or cloud credentials for the demo. Do not create automatic playlists initially. Support future platforms through adapters rather than promising every importer at launch.

Use synthetic data with fictional people and clearly labeled fictional behavior; real artist names may be used illustratively without implying endorsement or actual history. Use authorized exports locally. Before sharing, agree on provider terms, consent, access controls, deletion, export and privacy defaults.
