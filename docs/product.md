# Listenome: product vision

## North star

Listenome turns a person's listening life into an interactive record collection. Explore changing tastes and eventually compare histories and discover music through friends and family. Keep it inviting to nontechnical listeners while retaining credible analysis and transparent uncertainty.

## Information architecture

Organize the application around what the listener wants to do. Show only working destinations.

| Area | Intent | Main content |
| --- | --- | --- |
| History | Explore a listening life over time | Timeline, Artist heatmap, Artist ranks, Listening activity, years, months and daily diaries |
| Library | Inspect a collection | Searchable artist, album and track rankings, spotlight and profiles |
| On This Day | Rediscover music | Recorded years, music highlights, anniversaries and links to diaries |

History is the landing page. An album, track or artist can be reached from any relevant context. Keep the period scope on profiles opened from a diary, summary or anniversary. Keep the previous range available on return. Compare and Discover are future destinations. The workflows below include future work.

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

## Scope guardrails

Not a player, social feed, generic chart gallery, public data-sharing service or AI chat application in the initial build. Do not require Spotify OAuth, a paid account, live API calls, background synchronization, an LLM or cloud credentials for the demo. Do not create automatic playlists initially. Support future platforms through adapters rather than promising every importer at launch.

Use synthetic data with fictional people and clearly labeled fictional behavior; real artist names may be used illustratively without implying endorsement or actual history. Use authorized exports locally. Before sharing, agree on provider terms, consent, access controls, deletion, export and privacy defaults.
