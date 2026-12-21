# Listenome: product vision

## North star

Listenome turns a person's listening life into an interactive record collection. Explore changing tastes and eventually compare histories and discover music through friends and family. Keep it inviting to nontechnical listeners while retaining credible analysis and transparent uncertainty.

## M2 experience

Start with a person. A change of service should never require a different chart or a second session. Overview and History use one listener, date range, metric, attribution view and artist focus across all mapped accounts. Service names appear in Data details for provenance, observed dates and reconciliation. Local development opens the prepared private snapshot at startup. The demo offers five fictional listeners across 2015–2025 and is the default in the production build. A local file picker supports manual loading.

A qualifying event contributes one play. Hours include observed and clearly identified estimated time. All unknown durations remain visible as a count. Gaps and partial months communicate incomplete information. Reconciled events have one effective attribution. For the all-years Mira Ellis demo, compare 53,359 personal plays with 55,728 complete plays. Nightly plays of *Paper Moons* account for 1,904 and shared seasonal music for 465. Daytime plays of the song remain personal. Imported histories have no inferred household rules.

Archive aligns monthly totals and a featured-artist streamgraph on Overview. History switches between that timeline and the heatmap. Light and dark modes share the same layout. Artist profiles extend the spotlight with a listening trend and top tracks for the active filters.

The remaining sections describe future product direction. Comparisons, recommendations, album and track profiles, and rule editing remain open.

## Information architecture

| Area | Primary task | Main content |
| --- | --- | --- |
| Overview | Understand a listening life at a glance | Summary, recent discoveries, top artists, memorable periods, featured comparison |
| History | Explore evolution over time | Artist/album/track rankings, streamgraph, artist-by-time heatmap, rank trajectories, listening rhythm, musical eras |
| People | Explore musical relationships | Listener profiles, pairwise and group comparisons, listener-by-artist heatmap, shared favorites, taste similarity over time |
| Discover | Find music worth exploring | Explainable friend-based recommendations, rediscoveries, related-artist exploration |
| Library | Search and manage the underlying collection | Artists/albums/tracks, imports and data coverage, attribution rules, profile settings |

Every entity (artist, album, track, listener) should eventually have a profile/deep link. Clicking an artist in a streamgraph should lead to the same entity and selection state as clicking it in a ranking or recommendation. Navigation, selected listeners, date range, attribution view, entity granularity and metric remain consistent wherever applicable. Views must say when a global filter is not applicable.

## Core workflows

1. Select a person and time interval (lifetime, recent periods, custom dates). Explore history by artist, album or track; genre later where metadata exists. Select a ribbon, rank line, heatmap cell or search result to inspect the corresponding entity and time window.
2. Inspect an artist's profile: overall listening time and plays, monthly/weekly trajectory, first observed play, peak periods, favorite tracks/albums and side-by-side comparisons across listeners. First observed does not imply actual discovery before recorded coverage.
3. Compare arbitrary subsets of listeners. See simple shared-favorite lists and normalized shares, comparison matrix sortable by consensus, distinctiveness, polarization, friend opportunity; explore a taste map with transparent similarity metrics and temporal changes.
4. Choose a friend; find artists/albums/tracks they love that you rarely/never listen to, with evidence for why each recommendation appears, and links to artist detail. Avoid fabricated match probabilities. Later introduce collaborative filtering, novelty and retrospective temporal holdout tests.
5. Search the library. Identify misattributed listening (children's sleep music, party playlists, shared speakers, etc.). Preview a reversible rule, see affected events, apply and toggle between personal and complete history. Eventually attribute to a private virtual family/kids profile rather than merely exclude.

## Listening attribution (de-kidding)

Playback is not a reliable indicator of personal preference. Repeated bedtime listening can serve a child while daytime listening to the same recording reflects personal taste. Never delete or rewrite the original events.

- Begin with manual rules scoped to source account and stable artist/album/track IDs; allow optional date/time and weekday conditions. Time-of-day conditions use selected local timezone; support windows crossing midnight.
- Offer explicit attribution categories: self, shared family, child/family, excluded/other. Complete history always includes all permitted imported events. Personal taste excludes nonpersonal categories by default, with transparent filtering. A separate virtual family profile is a later enhancement, private by default.
- Preview matching count/duration plus sample events before applying. Show active rules, overlap behavior and undo/edit/delete; make derived results reproducible. For a given event, assignment must be unambiguous. Rules should remain understandable and not label all plays by an artist when only a single track is implicated.
- Synthetic fixtures include repeated bedtime listening and legitimate non-bedtime plays of the same song to test selective rules. Include a shared Christmas/party pattern.
- Later, suggest candidate rules based on repetitions, context and temporal patterns, but do not silently classify listeners or children. Require confirmation. Do not assume an account attribution is known from timestamps alone.

## Analytical features

- Absolute time and play counts; normalized proportion for meaningful cross-person comparisons.
- Longitudinal artist-by-time heatmaps (daily/weekly/monthly), artist rank histories with ties handled consistently, streamgraphs with an optional Other category, adjustable moving averages, calendar/activity heatmaps, hour-of-week distribution.
- Flexible sorting and thresholds for shared favorites (not raw play-count products). Consensus could combine support across listeners and geometric mean of normalized shares with clearly documented smoothing; show zeros and low coverage. Distinctiveness/polarization use relative distributions and support filters.
- Musical eras: change-point detection or clustering on normalized period profiles, with user annotations; distinguish real taste changes from changed listening coverage or household context.
- Related-artist graph: stable seeds, expandable neighbors, meaningful edge weights, node size by listening intensity, optional trim leaves; listener overlays. Use licensed/authorized metadata or sufficiently supported co-listening data and state the source. Five synthetic personas are not adequate evidence for real artist similarity.
- Long-term: revisit former favorites, discovery timelines, diversity and novelty, personalized friend recommendations and aggregate success evaluation. Distinguish temporal association from causal influence.

## Scope guardrails

Not a player, social feed, generic chart gallery, public data-sharing service or AI chat application in the initial build. Do not require Spotify OAuth, a paid account, live API calls, background synchronization, an LLM or cloud credentials for the demo. Do not create automatic playlists initially. Support future platforms through adapters rather than promising every importer at launch.

Use synthetic data with fictional people and clearly labeled fictional behavior; real artist names may be used illustratively without implying endorsement or actual history. Use authorized exports locally. Before sharing, agree on provider terms, consent, access controls, deletion, export and privacy defaults.
