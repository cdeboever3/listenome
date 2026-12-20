# Local export findings and proposed ingestion

M1 included a read-only, recursive aggregate survey of the private sibling directory, using local Python scripts via `mamba run -n listenome python3`. The bare environment resolved the system Python 3.9.6. No Python package or runtime is part of the app. The following totals describe file contents before deduplication. Calendar spans are observed endpoints, with no claim of uninterrupted coverage.

## Inventory

About 794 MB across 323 files, with six apparent Spotify listener groups and one Last.fm history. Folder grouping is evidence for review only. The number of unique people and the owner of any overlapping accounts require confirmation. Do not put an identity mapping in Git.

| Anonymous group | Extracted listening rows | Date span | Format |
| --- | ---: | --- | --- |
| A | 40,859 | 2020-01-02 to 2021-01-02 | Spotify standard |
| B | 100,834 | 2019-12-31 to 2024-01-03 | Spotify standard |
| B | 253,593 | 2011-07-20 to 2022-01-13 | Spotify extended |
| C | 5,849 | 2020-01-03 to 2021-12-25 | Spotify standard |
| D | 41,016 | 2020-01-02 to 2022-01-07 | Spotify standard |
| E | 14,803 | 2020-01-07 to 2021-12-31 | Spotify standard |
| F | 18,023 | 2020-01-02 to 2022-01-03 | Spotify standard |
| Unassigned | 212,053 | 2009-06-08 to 2022-03-28 | Last.fm pages |

The 474,977 extracted Spotify rows include overlapping standard and extended windows within B. Exact row comparisons also found 9,598 repeated rows in B and two in C. Repetition alone cannot establish whether these are the same event. The 11 ZIPs coexist with extracted material. The archived listening rows checked already occur in the extracted set, including one partial copy. Never add archive totals to the table. Account dumps also contain unrelated telemetry, PDFs, sensitive personal fields and at least one malformed non-stream JSON. Parse only recognized listening payloads. The observed combined volume of 687,030 source rows is a useful future performance target, before allowing for multiple versions and new exports.

### Adapter requirements

- **Spotify standard** had 221,384 rows with `endTime`, `artistName`, `trackName`, `msPlayed`. Preserve minute precision and end semantics. Verify the export's timezone convention before converting a zone-less string. Flag unresolved assumptions during preview. No dependable recording ID or album in this shape.
- **Spotify extended** uses `ts` (UTC end), `ms_played`, `master_metadata_track_name`, `master_metadata_album_artist_name`, `master_metadata_album_album_name` and `spotify_track_uri`. Track metadata/URI present on 251,561 of 253,593 rows. Separate episodes and unidentified items. Shuffle was populated throughout, skip on 105,959, start reason on 250,811 and end reason on 250,761. Preserve optional fields individually, including a coarse platform category where permitted. Both Spotify formats had observed durations throughout, including 1,661 standard and 3,379 extended zeroes. Preserve zero separately from null.
- **Last.fm** had 1,061 page wrappers with nested `track` arrays. All 212,053 rows had a timestamp, artist and title. Album text was present on 211,610. Nonempty artist, recording and album MBIDs numbered 177,773, 167,264 and 160,228 respectively. Traverse wrappers and ignore pagination metadata. Read `artist.#text`, `name`, `album.#text` and optional `artist.mbid`, `mbid`, `album.mbid`. Validate string `date.uts` as integer UTC seconds, then convert to milliseconds with second precision and reported-time semantics. Treat `date.#text` as context. Quarantine missing or invalid dates and now-playing placeholders with counts. Treat blank IDs as absent. Ignore URLs and images for identity and artwork. No duration field was observed. A scrobble supplies count evidence only. Never infer listening duration from the next timestamp.

The older Data Processing notebook maps both Spotify schemas and derives calendar columns. Spotify Scrape uses search, frequency cutoffs and cached artist metadata. The Dash project suggests weekly rhythms, rolling timelines, genre views, pairwise comparisons and related-artist networks. Preserve the useful questions. Avoid indiscriminate null-row removal, accepting the first name-search result, API assumptions, live credentials and pickle caches. No pickles were loaded.

## Proposed next slice, subject to approval

1. Let the owner confirm each source account and listener separately. Select local files explicitly, validate schema by content, restrict archive expansion and preview parse failures, media types, timezone assumptions, coverage, missing fields and duplicate candidates. Keep raw exports read-only and outside the served tree. Allowlist fields before persistence. Discard usernames, IP addresses, precise location, device identifiers and user agents. Keep diagnostics aggregate-only.
2. Stage immutable observations and import provenance separately from normalized entities. Record parser version, account, file fingerprint, page/row locator, precision and semantics. Detect an identical file on repeat import. Across overlapping exports compare source event IDs where available, otherwise fingerprints of meaningful fields with multiplicity within each export. Preserve distinct repeated occurrences and links to every contributing import. Never drop rows solely for identical artist/title or rounded timestamps.
3. Resolve entities independently. Prefer stable provider IDs within their namespaces and validated MusicBrainz IDs of the same entity type. Use normalized artist, album and track text to propose candidates, retaining edition and version information. Preserve unmatched items, confidence, evidence and reversible decisions. Model album tracks separately from recordings. A matched recording does not prove two observations are the same listen.
4. For an explicitly linked listener, compare only overlapping intervals. Account for timestamp precision, playback end versus reported scrobble time and observed duration when constructing candidate windows. Use ordered, one-to-one matching with identity evidence and repeated-listen checks. Handle standard/extended overlap too. Keep uncertain candidates separate for review. A future reconciled view may count an accepted group once, retaining both originals and using only observed playback time. Keep single-source queries as the default until the policy is validated.
5. Test malformed and partial files, reimports, repeated songs, source overlaps, ambiguous matches, revocation, deletion, timezone changes and gaps using fabricated exports first. Benchmark local parsing, memory and queries near corpus scale. Review consent, provider terms, retention and ownership before any real import. No transmission, external metadata lookup or hosting is part of this step.
