# Local export findings and M2 ingestion

M1 included a read-only, recursive aggregate survey of the private sibling directory, using local Python scripts via `mamba run -n listenome python3`. The bare environment resolved the system Python 3.9.6. No Python package or runtime is part of the app. The following totals describe file contents before deduplication. Calendar spans are observed endpoints, with no claim of uninterrupted coverage.

## Inventory

About 794 MB across 323 files, with six apparent Spotify listener groups and one Last.fm history. The owner confirmed the two accounts for group B. The five other Spotify folders remain separate provisional listeners. Do not put an identity mapping in Git.

| Anonymous group | Extracted listening rows | Date span | Format |
| --- | ---: | --- | --- |
| A | 40,859 | 2020-01-02 to 2021-01-02 | Spotify standard |
| B | 100,834 | 2019-12-31 to 2024-01-03 | Spotify standard |
| B | 253,593 | 2011-07-20 to 2022-01-13 | Spotify extended |
| C | 5,849 | 2020-01-03 to 2021-12-25 | Spotify standard |
| D | 41,016 | 2020-01-02 to 2022-01-07 | Spotify standard |
| E | 14,803 | 2020-01-07 to 2021-12-31 | Spotify standard |
| F | 18,023 | 2020-01-02 to 2022-01-03 | Spotify standard |
| B | 212,053 | 2009-06-08 to 2022-03-28 | Last.fm pages |

The 474,977 extracted Spotify rows include overlapping standard and extended windows within B. Exact row comparisons also found 9,598 repeated rows in B and two in C. Repetition alone cannot establish whether these are the same event. The 11 ZIPs coexist with extracted material. The archived listening rows checked already occur in the extracted set, including one partial copy. Never add archive totals to the table. Account dumps also contain unrelated telemetry, PDFs, sensitive personal fields and at least one malformed non-stream JSON. Parse only recognized listening payloads. The observed combined volume of 687,030 source rows is the M2 benchmark input, before allowing for multiple versions and new exports.

### Format findings

- **Spotify standard** had 221,384 rows with `endTime`, `artistName`, `trackName`, `msPlayed`. Preserve minute precision and end semantics. M2 interprets zone-less end times as UTC floored to the minute based on overlap with extended history. No dependable recording ID or album in this shape.
- **Spotify extended** uses `ts` (UTC end), `ms_played`, `master_metadata_track_name`, `master_metadata_album_artist_name`, `master_metadata_album_album_name` and `spotify_track_uri`. Track metadata/URI present on 251,561 of 253,593 rows. Separate episodes and unidentified items. Shuffle was populated throughout, skip on 105,959, start reason on 250,811 and end reason on 250,761. Preserve optional fields individually, including a coarse platform category where permitted. Both Spotify formats had observed durations throughout, including 1,661 standard and 3,379 extended zeroes. Preserve zero separately from null.
- **Last.fm** had 1,061 page wrappers with nested `track` arrays. All 212,053 rows had a timestamp, artist and title. Album text was present on 211,610. Nonempty artist, recording and album MBIDs numbered 177,773, 167,264 and 160,228 respectively. Traverse wrappers and ignore pagination metadata. Read `artist.#text`, `name`, `album.#text` and optional `artist.mbid`, `mbid`, `album.mbid`. Validate string `date.uts` as integer UTC seconds, then convert to milliseconds with second precision and reported-time semantics. Treat `date.#text` as context. Quarantine missing or invalid dates and now-playing placeholders with counts. Treat blank IDs as absent. Ignore URLs and images for identity and artwork. No duration field was observed. A scrobble counts as a full play. See [duration estimates](architecture.md). Never infer listening duration from the next timestamp.

The older Data Processing notebook maps both Spotify schemas and derives calendar columns. Spotify Scrape uses search, frequency cutoffs and cached artist metadata. The Dash project suggests weekly rhythms, rolling timelines, genre views, pairwise comparisons and related-artist networks. Preserve the useful questions. Avoid indiscriminate null-row removal, accepting the first name-search result, API assumptions, live credentials and pickle caches. No pickles were loaded.

## Local pipeline

See the [README](../README.md) for exact commands. The CLI scans mapped directories recursively. It selects Spotify JSON basenames beginning with `endsong`, `StreamingHistory` or `Streaming_History`, and Last.fm JSON, including ZIP members. It reads archives in memory with a 512 MiB input cap, up to 4,096 selected members, 256 MiB per member and 512 MiB total declared expansion. Use trusted exports. Nested archives and encrypted archives are unsupported. It does not extract to disk or follow linked directory entries.

Detect formats from the dominant Spotify row shape or nested Last.fm track arrays. Count unrecognized documents, invalid JSON, row, timestamp, duration and now-playing rejections separately. Only recognized listening fields are retained. Platform is coarsened, reasons allowlisted, and IP, location, usernames from payloads, device identifiers, URLs and images are excluded. The local provenance ledger contains relative paths. Treat it as private.

The mapping is authoritative. Archive uses `America/Los_Angeles` for calendar queries. New mappings default to the same timezone and retain the mapped timezone as metadata. Each import ID depends on a stable account ID and SHA-256 file digest. Identical bytes under the same account add locations to one batch. The record key includes the row locator or flattened page and track indices. Different file contents produce new source IDs even when rows overlap. Rebuilds start from mapped originals. Three successive imports produced byte-identical browser files and ledgers. Timing diagnostics vary.

### Identity and event policy

1. Normalize Unicode NFC, case, whitespace, apostrophes and dash variants. Retain accents, feature credits, live and remaster qualifiers. Do not split collaborations. Use artist MusicBrainz IDs or a unique name association, album IDs within artist and recording IDs or Spotify track URIs within their namespaces. Require unambiguous artist/title and release evidence to propagate identifiers across metadata-only rows. Missing albums can inherit a single consistent release. Preserve original values, including malformed IDs, separately. Text-only grouping can still conflate homonyms. Multiple release candidates can fragment one recording.
2. Per account, collapse exact normalized row repeats across batches with matching precision, time, duration, original metadata and retained context. Preserve the largest within-file multiplicity for plays too short to rule out a real repeat. [Restated plays](#newer-exports-that-overlap) also merge. Match standard to extended only for the same end minute, normalized artist/title and equal observed milliseconds. Keep the extended primary. Both endpoints must have exactly one strong candidate.
3. Within each confirmed listener, look for the same normalized artist/title within 90 seconds of playback end minus observed duration. Zero-duration rows cannot match. For the same unambiguous track, accept residuals of −4 to +6 seconds for extended or −61 to +6 seconds for standard. Minute flooring accounts for the asymmetry. A separate path accepts identical normalized artist, title and album within ±4 seconds for second-precision playback even when the catalog edition is ambiguous. This corroborates an event without equating the recordings.
4. Accept only one-to-one strong pairs, keeping all support. Record competing, timing, identity and Spotify conflict candidates in the ledger. Alternatives displaced by accepted matches are marked superseded. Other uncertain observations count separately, potentially inflating totals. Candidates are pairs, and several can touch one observation. Different credits, missing metadata, large offsets and events outside the search window can also escape reconciliation. Diagnostics cannot establish a true error rate.

### Newer exports that overlap

A full Spotify export repeats the whole account history, so a newer one overlaps every older one. Exact row matching isn't enough. A rehearsal on 2026-12-26 compared an export covering 2011 to 2026 with one ending in January 2022, on an isolated copy:

- About half of the old plays (123,757 of 253,593 rows) had moved one second earlier.
- 75,211 of the rows at an unchanged time had a blank skip flag that now says false. About 2,000 had a changed title, album or artist name.
- The new export lists about 10,000 plays twice, with the same track, end second and exact length. Spotify's yearly exports can check 7,553 of these between 2020 and 2023. They list 7,481 of them once and 28 twice.

Reconciliation therefore also merges second-precision rows of one account when the track and measured length agree and the end times are within a second. This applies across exports. Within one export it applies only when the plays would overlap, so very short repeats keep their count. This replaces the M2 rule that kept every repeated row in a file. Any wording of a merged play can match a scrobble or a standard row. An end time exactly on the minute can also match the previous minute of a standard export.

| Linked listener B | Plays |
| --- | ---: |
| Prepared history before | 376,410 |
| New export with the old rules | 804,999 |
| New export with these rules | 459,451 |

Up to 2024-01-03 the count falls by 3,008, because double listings no longer count. The export adds 86,049 later plays. Other listeners are unchanged. About 2,400 standard rows still have no match in the new export, and some may count a play twice, mostly after a rename. Another 1,892 old rows without a track name are missing from the new export and stay in the history.

To add a newer export, see [Update an existing history](../README.md#update-an-existing-history).

## Aggregate validation

The totals below are from M2, before the rules for newer exports.

There were 46 distinct accepted documents, 42 identical copies representing 449,128 additional row occurrences, no rejected rows and no unmapped directories. Rows after byte-copy suppression follow.

| Stage | All six listeners | Linked listener B |
| --- | ---: | ---: |
| Source observations | 687,030 | 566,480 |
| After removing 9,166 / 9,164 cross-file repeats | 677,864 | 557,316 |
| After 50,847 standard/extended matches | 627,017 | 506,469 |
| After 126,527 cross-service matches | 500,490 | 379,942 |
| Qualifying plays | 495,569 | 376,410 |

For B, 354,427 Spotify observations yield 294,416 playback events before cross-service matching. Last.fm contributes 212,053 scrobbles. The observed UTC ranges give Last.fm alone from 2009-06-08 through 2011-07-19, both from 2011-07-20 through 2022-03-28, and Spotify alone from 2022-03-29 through 2024-01-03. Both reported in 129 months. August 2010 has no observations. Endpoints do not imply uninterrupted coverage.

Within the exact overlap, 126,527 of 189,138 scrobbles (66.90%) and 126,526 of 251,629 Spotify events (50.28%) matched. One linked playback ended beyond the last scrobble. Of accepted pairs, 44,493 used album and tight start-time corroboration. 21,364 open cross-service pairs touch 18,920 scrobbles. A further 1,542 pairs concern Spotify alone. Across both stages, open reasons were identity (14,527), timing (4,238), competition (4,126) and Spotify conflict (15). Another 3,250 alternatives were superseded.

For an independent timing check, use unambiguous same-track second-precision pairs isolated from other occurrences by 15 minutes and within 15 minutes of one another. Selection ignores duration. Among 81,921 pairs, median Spotify end minus reported time was +210 s. Subtracting measured duration reduced the median to +1.546 s (10th–90th percentiles +0.633 to +3.164 s). This supports start-like scrobble semantics. Among accepted matches, median end offset was +207 s. The start residual was +1.477 s for 124,644 second-precision matches (10th–90th +0.640 to +2.408 s) and −29.320 s for 1,883 minute matches. Extended end minus standard end had median +30 s.

B had 10,341 artists and 96,176 tracks. Identity classifications across observations were 253,196 direct identifiers, 94,328 text, 216,924 ambiguous and 2,032 unmatched. These measure catalog evidence, independently of event confidence. 3,417 zero playbacks and 121 identified episodes overlapped on six events, excluding 3,532 in total. Among plays, duration was measured on 290,884, estimated on 12,877 and unknown on 72,649.

## M2 performance sample

Local Apple M1 Pro, 10 cores, 16 GiB, macOS arm64, Node 26.5.0, npm 11.17.0. One `npm run import` took 23.19 s including diagnostics and compression. Parsing took 3.64 s, resolution 2.48 s and reconciliation including artist ordering 5.76 s. Peak process RSS was 2.23 GiB. Gzip ledgers occupied about 110 MiB, and the projection was 31,603,694 bytes. Full-history Node queries for B took 344, 309 and 327 ms for plays, time and plays.

After `npm run build`, `npm run benchmark` in headless Chromium 161 at 1440 × 960 measured synthetic startup 498 ms, file selection through first private chart 1,300 ms, artist focus 53 ms, Hours 317 ms, Atlas 116 ms, paging plus selection 134 ms, search 33 ms and range change 99 ms. Timings include browser automation and two animation frames. Sampled JS heap was 444 MiB. All six listener totals agreed, with zero browser errors or external requests. These are single-run measurements, not latency guarantees. No private images or traces were captured.

## M3 performance sample

The local benchmark reused the 31.6 MB private projection for six listeners and 500,490 canonical events. The largest history spans 176 local months with 10,319 artists and 89,853 ranked tracks in plays. Chromium 161 at 1440 × 960 measured the following with the production build. Timing includes automation and two animation frames.

| Interaction | Milliseconds |
| --- | ---: |
| Synthetic startup / local file through first chart | 476 / 1,233 |
| Artist focus / feature toggle / profile | 59 / 67 / 70 |
| Artist search / track search | 49 / 43 |
| Heatmap / rank trajectory / listening activity | 100 / 67 / 62 |
| Last three years / weekly aggregation / yearly aggregation | 133 / 516 / 383 |
| Switch from plays to hours across the full history | 717 |

Sampled browser JS heap was 640 MiB after exercising the new views. The sample includes allocations awaiting garbage collection. All six listeners matched their import play totals and used America/Los_Angeles. The benchmark recorded zero browser errors and zero external requests. Private verification emits aggregate output. The screenshots use the fictional library.

Metric changes and full-history aggregation remain the most expensive interactive queries. Use M4 diary and longest-history workloads to decide whether a disposable query cache or worker is warranted.

## M4 performance sample

Headless Chromium 161.0.8219.4 at 1440 × 960 used the production build and the same six-listener local projection as M3. The benchmark opened the year before the latest year in the primary history, then a month and day with recorded plays. Timings include browser automation and two animation frames.

| Interaction | Milliseconds |
| --- | ---: |
| Year summary with first-observed cache cold | 331 |
| Month summary | 101 |
| Open a daily diary | 67 |
| Next day, median of five | 67 |
| Open On This Day | 83 |
| Change comparison date, median of five | 33 |
| Switch On This Day to Hours | 67 |
| Synthetic startup / local file through first chart | 530 / 1,350 |
| Switch from Plays to Hours across full history | 683 |

Sampled live JS heap after explicit garbage collection was 244 MiB before the temporal sequence and 249 MiB after it. The ordinary M3-style sample earlier in the run was 601 MiB including allocations awaiting collection. All six listener totals matched the import diagnostics. The run recorded zero browser errors and zero external requests. The private workload emits performance and aggregate verification results. Browser screenshots and accessibility checks use fictional data.

## M4.5 performance sample

The production build ran locally in headless Chromium 161.0.8219.4 at 1440 × 960 using the same six-listener projection. All six listener totals and the primary listener’s hours matched the import diagnostics within display precision. No browser errors or external requests were recorded. No private screenshots or traces were taken.

| Interaction | Milliseconds |
| --- | ---: |
| Synthetic startup / private file through first chart | 522 / 1,301 |
| Spotlight / full-range Hours | 57 / 666 |
| Heatmap / picker search / add featured artist | 83 / 50 / 67 |
| Weekly / yearly aggregation | 450 / 400 |
| Rank panels / Library tracks / track search | 67 / 89 / 67 |
| Listening activity / date range / profile | 69 / 96 / 68 |
| Cold year / month / diary | 334 / 82 / 67 |
| Adjacent day, median of five | 84 |
| On This Day / date change median / Hours | 83 / 34 / 67 |

The ordinary heap sample was 594 MiB including pending garbage. After explicit collection, the temporal workload started at 244 MiB and ended at 248 MiB. The M4 sample measured 1,350 ms for private load and 683 ms for the full-range metric switch. Across three successful M4.5 runs during development, those timings ranged from 1,299 to 1,500 ms and 666 to 783 ms. Samples include automation overhead and two animation frames. The new workload opens a period directly from a bar and searches tracks through Library.

## Questions for review

Assess album corroboration and minute-level matches against a privately reviewed sample. Should ambiguous links be shown as a sensitivity range? How should reviewed overrides survive new exports, spelling changes and catalog splits? Should short partial plays have an optional threshold? Review standard UTC assumptions before drawing conclusions about daily rhythms. If higher duration coverage is needed, consider separately authorized local metadata keyed by verified recording and release IDs. No external lookups were made.
