# M4.7 · Musical memories

Use **On This Day** as a way to find music worth revisiting. The date above the play count is the day itself. A date range marks nearby listening. Select a name to explore its evidence, a matching date to read the diary or **Full month** for a broader view. A nearby note about the same artist links through its date range.

## Local review

Run `npm run dev` for the prepared local snapshot. Use the production preview for fictional examples after `npm run build`. With Mira Ellis, Personal and Plays, try these dates.

- **January 1** brings back Night Ferry on the exact date in seven calendar years. The first recorded play in 2015 was followed by 101 plays over the next 30 days. The 2024 entry features Portraits in Transit by Miro Lane.
- **February 29** shows only leap years. In 2024 Glass Orchard accounted for 10 of 16 plays that day. Over February 26 through March 3 the artist appeared on six days with 46 plays. Follow the range to compare the profile with the single-day diary.
- Try changing a day, listener and attribution view. Does the period feel recognizable? Do nearby notes add context? Are frequent favorites crowding out albums or more surprising choices? Does the smaller total chart still reveal sparse stretches?

For the six local imports run `node scripts/memories.ts`. It reads the prepared snapshot in memory and prints anonymous counts and timings. For a **private terminal only**, `node scripts/memories.ts 1 02-29` selects the first listener in import order and a calendar date. Substitute the desired one-based position and MM-DD. Detail mode includes private names, dates, text, scores, IDs, windows, denominators and reasons for selection or rejection. Keep the output local and out of saved logs, screenshots, bug reports and Git. Neither mode changes history. No inspector ships in the app.

## Analytical contract

All evidence counts qualifying canonical plays under one attribution view, including unknown durations. All-play denominators retain unidentified music. Hours affect the emphasized total and the destination metric. Measured, estimated and missing time remain distinct. Calendar days use America/Los_Angeles in Archive, with half-open civil intervals and inclusive display labels. Clip to the evidence span through local today. Empty dates with unknown or partial coverage cannot certify inactivity. A recorded play establishes evidence for that day without certifying continuous coverage.

The picker steps through a leap reference year. February 29 only compares leap anchors. A cross-year week belongs to the year of its anchor even when some plays fall in December of the preceding year. Surprise me samples distinct month/day keys of past first-recorded artist dates, excluding the current selection. If none remain, sample another active past day. Sampling changes the date only. All scores and selections for a given query and cutoff are deterministic.

### Day candidates

Shares below are fractions from zero to one. Scores are ordering heuristics within a group. Artist scores add 12 times the artist's day share.

| Candidate | Support | Base score |
| --- | --- | --- |
| Artist | Any identified artist that day | 10 |
| First record | Earliest qualifying day in this view | 11, rising to 45 at three day plays. Five subsequent plays on at least three days in the next 30 replace this with 80 plus subsequent active days capped at 15 |
| Return | Previous recorded day at least 180 civil days earlier, plus two plays today or 25% day share | 54 plus elapsed days divided by 45, with the bonus capped at 24 |
| Album | Named release with six distinct tracks, four distinct tracks and 18% share, or two distinct tracks with five plays and at least half the day | 58 plus distinct tracks capped at 18 and 12 times album share |
| Repeated track | Five plays of a release track with at least 15% share | 49 plus plays capped at 20 and eight times track share |

Returns compare consecutive recorded artist days and show elapsed time. A single **Data details** disclosure lists missing or partial coverage for the chosen date across years and retains coverage for the story evidence windows. First records and follow-up plays describe the available listening history. Release tracks count by canonical ID. Skips or partial events can qualify, so breadth cannot establish order, completion or sessions.

### Context and recurrence

Only consider artists heard within three days of the anchor. Choose the nearest recorded day as a target, earlier on ties. For nearby scores subtract three per day of distance.

- **Rotation** uses seven days centered on the date when at least four days have listening. Otherwise use 14 days (six before, seven after) when at least five days have listening, then 29 centered days for sparse evidence. Require six plays across three days and 12% share. If the artist played on the anchor, use a local high point above the previous day and at least equal to the next. Score 30 plus artist days plus 15 times local share.
- **Phase** uses the 14-day window and requires 12 plays across six days, 12% share, at least twice full-history share, and 60 plays outside the window. Score 76 plus artist days. This can identify local concentrations without assigning era boundaries.
- **Rise** compares those 14 days against up to 60 preceding days. Require ten local artist plays on four days, triple the prior share and at least ten percentage points of growth. Require 60 prior total plays across ten listening days and two prior artist plays. Score 60 plus 20 times local share. For both phase and rise require the earliest highest artist count within three days either side to fall on the anchor. This limits adjacent duplication.
- **Recurring favorite** counts distinct exact-date years. Require at least two. A two-year match needs two plays in each and at most five populated comparison dates. Below four years require 1.5 times full-history share. Four or more years can describe an ordinary frequent favorite, with no seasonal claim.
- **Seasonal candidate** compares equivalent seven-day windows. Require ten pooled plays, at least two plays in each of three or more windows, and at least triple full-history share. The upper median signed offset of nearest hits must be zero to reduce repetition on adjacent dates. Count all matching annual windows. This is evidence of recurrence around the date, without an inference about its cause.
- Both recurrence calculations divide pooled artist plays by all pooled plays across eligible windows, including those without an artist hit. Divide this share by full-history share for lift. Score ten per matching year plus lift capped at ten and a six-point exact-date bonus.

Pick one cross-year observation, then at most one day story and one nearby note per year, newest first. Sort descending by score then ascending by type and stable subject ID. Reserve each contextual artist once across years, including the cross-year feature. Suppress a redundant rotation alongside a more specific story about that artist. A phase or rise can deepen an exact-day story. Ordinary day evidence can recur. Never substitute nearby music for the day itself. Retain the year by default for recorded plays or a selected nearby note, with all other years optional.

## Six-history study

A sweep of 366 calendar keys per personal history found 7,452 active dates and 403 additional year entries with nearby context alone. All active import days had partial coverage. The sweep checked 185 evidence windows against bounded canonical reports for subject plays, total plays and coverage. It samples the first two selections per family per import, checking windows up to 90 days. This checks consistency with the report and does not independently validate the source exports.

| Local import in snapshot order | Active dates | Nearby only | Plain artist leads | First records | Returns | Phases | Rises | Exact / nearby recurrences |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 4,896 | 177 | 343 | 379 | 478 | 536 | 94 | 103 / 237 |
| 2 | 352 | 4 | 80 | 95 | 10 | 8 | 8 | 0 / 0 |
| 3 | 290 | 122 | 171 | 95 | 21 | 10 | 7 | 2 / 0 |
| 4 | 726 | 10 | 399 | 189 | 107 | 39 | 9 | 88 / 0 |
| 5 | 514 | 69 | 311 | 156 | 44 | 8 | 8 | 11 / 0 |
| 6 | 674 | 21 | 369 | 203 | 88 | 24 | 11 | 9 / 0 |

These are selected placements across overlapping windows. Several dates can describe the same underlying phase. The longest history had 3,693 album leads and the other five had none. A sleeve-first layout would have left too much empty space. The second history had 167 repeated-track leads. The shortest by active dates gained 122 entries from nearby music. One early pass produced a seasonal lead on 302 of 366 dates for the longest import. Raising support and lift reduced that to 237. Chance overlaps, concentrated histories, missing releases, changed providers and repeated rotations remain important limitations. Only the owner can judge personal resonance.

### Why album memories are missing

The aggregate inspector measures release naming, listening support and final selection on the same six Personal histories. It counts each canonical album grouping once per local day. Support is evaluated with the full day's play count as the denominator, then the named support count is checked against the insight engine's actual candidate count.

| Import | Named album plays / all plays | Days with named albums / active days | Named groups below support | Album candidates | Selected | Unnamed groups passing numeric support |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 345,607 / 376,410 | 4,858 / 4,896 | 87,133 | 16,384 | 3,693 | 861 |
| 2 | 0 / 40,301 | 0 / 352 | 0 | 0 | 0 | 405 |
| 3 | 0 / 5,818 | 0 / 290 | 0 | 0 | 0 | 124 |
| 4 | 0 / 40,411 | 0 / 726 | 0 | 0 | 0 | 1,315 |
| 5 | 0 / 14,767 | 0 / 514 | 0 | 0 | 0 | 528 |
| 6 | 0 / 17,862 | 0 / 674 | 0 | 0 | 0 | 736 |

Release metadata is the binding constraint for imports 2–6. All 119,159 qualifying plays had a canonical track, and none had a named album. Their Spotify standard exports provide artist and track names without dependable release information. Lowering the listening thresholds alone would still produce zero album stories. The 3,108 supported unnamed groups show that track breadth and concentration can exist within unresolved groupings. A placeholder can pool tracks from several releases, so these counts cannot estimate how many album stories richer exports would yield. [Import findings](imports.md)

In import 1, naming covered 91.8% of plays. Of 103,517 named album-day groups, 87,133 fell below the support rules. Of 16,384 candidates, 12,691 lost the single exact-day story slot to stronger exact-day candidates, including other albums on the same day. Metadata availability explains the complete absence in imports 2–6. The support rules and ranking substantially narrow the named evidence in import 1.

On this Mac, building the personal index took 7–271 ms in Node. The 95th percentile across picker dates was 8.85 ms for the longest import and at most 1.34 ms for the others, excluding UI and the audit. A local Chromium production run loaded the snapshot in 1.42 s, opened memories in 265 ms, changed dates in a median 50 ms and switched to Hours in 83 ms. Collected heap rose from 246 to 264 MiB over the entire temporal workload. The benchmark exercised all six histories at 390, 768 and 1440 pixels without private images or traces. No browser errors or external requests occurred. Synthetic review included keyboard, touch emulation, both themes and a 320-pixel phone. Physical devices and screen-reader user testing remain open.

## Future work

See [visual explorations](visual-explorations.md) for possible Archive views and longer-term comparison concepts.

**Metadata.** Keep the [artwork boundary](architecture.md#artwork-boundary). Authorized local artwork, reliable ordered track lists and stronger playback evidence could support album journeys. Resolve aliases, edition and remaster identities before combining releases. With attributed genre metadata, explore genre phases. Verified original release dates could support release anniversaries distinct from first recorded listens.

**M5/M7.** Start from two authorized histories and search for interesting shared periods independent of a chosen calendar day. Compare stable shared identities, overlapping phases, near-simultaneous first records, shared interests emerging or diverging and changes in similarity. Retain separate listener windows, eligibility, denominators and coverage. Require consent, access checks on every query and result, and handling for revocation. One listener preceding another establishes no influence or causality.

**Optional conversational exploration.** A future assistant could ask when an artist peaked, which artists first recorded in 2015 later faded, when an album was on repeat or when two consenting listeners were most similar. Resolve names and permitted scopes, retrieve deterministic insights or invoke bounded typed aggregation and comparison tools locally or server-side. Return only the evidence needed, with links and uncertainty. Reuse analytical chart interfaces for requested visualizations. Statistics must come from verified calculations. Require explicit authorization, minimize outputs and avoid sending raw histories to external models. No model integration, comparison engine or chat is included. The optional [artwork cache](artwork.md) supplies images only.
