# Local album artwork

Listenome can use an optional cache of 250 px front-cover thumbnails in its loopback development server. The production build and preview use synthetic fixtures. Private albums without a usable local cover use the app’s placeholder.

From the Listenome repository, run `npm run artwork` to inspect aggregate match coverage, local image availability, and the number of albums selected for a potential run. This reads the prepared private snapshot and any cache. It performs zero network requests and writes no files.

To review the proposed scope privately, run `npm run artwork -- --preview --limit 25`. It writes artist and album identities to `../listenome-private/artwork-preview.json` without contacting anyone. This file is sensitive. The preview shows the current plan. The online command recomputes it, so keep the snapshot, cache and selection flags unchanged between review and execution.

Once the owner has approved disclosing the selected album identities to the providers, `npm run artwork -- --online --limit 25` explicitly enables a batch. The limit counts canonical albums and defaults to 25. A repeat run advances to uncached albums or retries recoverable errors. Use `--refresh` with a limit to reconsider earlier results, including cached misses. There is no automatic schedule or background refresh. After enrichment, reload the page served by `npm run dev`. Only the prepared snapshot on loopback reads this cache. The file picker and production preview continue to use placeholders for private histories.

Use `--listener 1` to scope selection and coverage to the first listener in the prepared history. Use `--release-ids-only` to limit outgoing lookups to albums with existing release IDs. Combine both options with the same limit in preview and online mode. The coverage summary still counts all album identities in the selected listener scope.

### Refresh artwork for verified matches

`npm run artwork -- --refresh-artwork --listener 1 --release-ids-only --limit 150` reports how many existing matches need the current artwork policy. Add `--preview` to write the exact scope to the private `artwork-refresh-preview.json`. After approving the scope and provider requests, add `--online` for the live refresh. The refresh skips unresolved and unattempted albums. It reuses verified identities and previously discovered release-group IDs and release status. Older records may need one public release lookup to fill in those fields. Once a cover or a miss is recorded under the current policy, later artwork refreshes skip it. Combine `--refresh-artwork` and `--refresh` to check it again using the same match.

## What was missing in M4.7

The importer ignores export image URLs. Private histories always received the empty artwork provider, even if an album already had a MusicBrainz ID. The only covers were fictional fixtures. M4.8 connects the existing provider interface to a separate cache without modifying imported observations or the analytics catalog.

The offline audit across the six prepared histories found 36,963 canonical album IDs with qualifying plays. These IDs are listener-scoped, so an album heard by two listeners can occur twice. The command considers all mapped accounts together, independent of UI filters. Review scope with each listener’s permission.

| Measure | Offline result |
| --- | ---: |
| Existing release MBIDs available for verification | 8,895 |
| Additional artist and title pairs eligible for search | 13,587 |
| Missing usable identity, skipped | 14,481 |
| Cached matches / eligible identities | 0 / 22,482 |
| Available local thumbnails | 0 |
| Confirmed missing thumbnails | 0 |
| Artwork unchecked, including skipped identities | 36,963 |

The table is the baseline before the original live batch. That batch verified 132 out of 150 release identities and cached 64 covers under the original policy. A confirmed identity can lack artwork. A missing image has no effect on [album-memory selection](memories.md#why-album-memories-are-missing).

## Privacy and matching

- The CLI counts qualifying canonical listening events locally by album ID, then selects the most frequently listened-to uncached albums. It randomizes request order within the selected batch. Providers can observe the identities looked up, the source IP and request timing. Request URLs contain artist and album names or public MusicBrainz IDs. They contain no listening events, play timestamps, listener identities, local IDs or frequency counts.
- A canonical release ID bypasses text search. The CLI checks the ID, artist credit and available title against a MusicBrainz release lookup before requesting a cover. A conflicting ID stays unresolved. Otherwise a MusicBrainz release-group query uses the canonical artist MBID where present, or the artist name. Selection requires a complete result page with a unique exact normalized title and a single matching artist credit, plus a provider search score of at least 90. Name matching normalizes Unicode composition, space and case. Ambiguous, truncated and weak results remain unlinked. A release group's cover can represent a different edition.
- Identity coverage counts matched, ambiguous, unresolved, missing-identity and unattempted albums. Placeholder albums without a canonical release ID stay local and do not use a batch slot. The independent artwork totals count available local files, covers unavailable under the current policy and unchecked artwork. A temporary provider error stays retryable and a failed refresh preserves a usable cached record.

## Representative cover selection

1. Start with the Cover Art Archive's representative front for the verified MusicBrainz release group. Check that its source is an official release in that group.
2. When the representative is unsuitable or unavailable, try the verified individual release if it is official, then up to three other official releases from the same group. Prefer candidates with earlier release dates among the returned releases and use the release ID to break ties.
3. Require an approved 250 px front thumbnail. Reject back, medium, booklet, other non-front tags, and explicit comments describing promotional material or photos and scans of the physical disc. Unknown or inaccurate descriptions can still hide unsuitable images.

For Radiohead's *In Rainbows*, this allows an official release to supply the recognizable cover while preserving the promotional release's listening identity. The listening data, album grouping and match confidence are independent of the cover choice. [MusicBrainz release statuses](https://musicbrainz.org/doc/Release) · [Cover art types](https://musicbrainz.org/doc/Cover_Art/Types)

### Evaluation on the original 150 albums (M4.8)

The approved refresh tried the 132 verified matches and retained all listening identities and match confidence. The new policy selected 58 release-group covers and 21 official-release fallbacks, including the replacement for *In Rainbows*. It returned 12 misses. The remaining 41 refreshes encountered provider errors after retries. The cache ended with 96 displayable covers, including 17 retained from the previous policy. Local Chromium decoded all 96 and confirmed the updated artwork in On This Day, album profiles and artist spotlights with zero external browser requests.

### M4.95 catalog-backed retrieval, fixes and 100-cover benchmark

M4.95 connects `scripts/enrich-artwork.ts` cleanly to validated M4.9 local catalog hints (`python3 -m catalog export-artwork-hints` -> `../listenome-private/catalog-resolution/artwork-hints.json`, verified against the active `history.listenome.gz` SHA-256 digest and snapshot `mb-20261216-002810__canon-20261217-080002`):

- **Resolved M4.9 deferred issues**: Verified local hints now supersede stale or mismatched previous `releaseGroupMbid` entries during refresh without falling back to live MusicBrainz queries, upgrade previously `unresolved` or legacy policy-1 misses when local CAA dump metadata confirms an official front cover, preserve `artworkCatalogSnapshotId` and `artworkMetadataLicenseSpdx` provenance on transient `provider-error` failures, and reuse validated policy-2 local cover files across sibling local album IDs sharing the same verified release group with zero extra requests.
- **Editorial prioritization & deduplication (`--priority editorial --hints-only`)**: Combines listening volume with Artist Spotlight / Profile top albums, On This Day musical memories, and historical period leaders, deduplicating queued lookups by `releaseGroupMbid` and recording local-CAA-confirmed misses offline with zero network calls.
- **Approval boundary**: Local `mb_caa.cover_art` metadata lacks an `approved` boolean (recording `edits_pending` only). Accordingly, M4.95 eliminates live MusicBrainz API requests (`0` calls to `musicbrainz.org`) while retaining live Cover Art Archive release-listing verification (`approved === true`) before downloading each 250 px thumbnail.
- **100-cover benchmark & 500-cover expansion vs M4.8** (both run on 2026-12-25 with `--listener 1 --priority editorial --hints-only` against `artwork-hints.json`):
  - **100-cover benchmark (`--limit 100`)**: 441.4 s (~7m 21s), **0** `musicbrainz.org` calls, 243 `coverartarchive.org` calls (730 total HTTP hops incl. redirects), 1 retry, **0 provider errors** (vs 41 provider errors / 31.1% failure rate in M4.8). Retrieved **80** newly downloaded 250 px covers (1.83 MiB, 23.4 KiB avg) + **8** zero-request RG cache hits + **677** zero-request `local-caa-dump` misses (20 filtered live by CAA approval/type/comment/404), lifting owner coverage from **96 albums / 54,882 plays (14.58% all / 15.88% named)** to **184 albums / 88,955 plays (23.63% all / 25.74% named)**.
  - **500-cover batch (`--limit 500`, targeting 500 unique RGs / 525 local albums, 482 in On This Day)**: 1,764.7 s (**29m 25s**, 3.53 s/RG), **0** `musicbrainz.org` calls, **1,130** `coverartarchive.org` calls (**2,262** `archive.org` redirect hops = 3,392 total HTTP hops; 0.64 logical CAA calls/s, 1.92 HTTP hops/s; 2.54 logical calls / 7.62 HTTP hops per downloaded cover), **2** retries, **0 provider errors**. Retrieved **445 / 500 (89.0%)** newly downloaded approved 250 px thumbnails (9.88 MiB, **22.7 KiB** avg) + **25** zero-request RG sibling cache hits (**+470 newly covered albums**), with **55** filtered out live as missing/ineligible.
  - **Final M4.95 owner coverage & On This Day impact**: **654** valid cached albums (**2.90%** of 22,515 named albums; **613** unique release groups; **146,275 plays = 38.86% of all qualifying plays / 42.32% of named-album plays**; total cache **16.02 MiB** across 668 image files + 1.14 MiB manifest). Within **On This Day**, primary artwork now covers **2,685 / 4,895 (54.9%)** historical year memories (up from 21.4% in M4.8 and 34.3% after 100 covers), **2,448 / 3,693 (66.3%)** album memories, **237 / 1,200** artist memories (196 exact-day + 41 nearby representative), **269 / 340 (79.1%)** recurring/seasonal banners, and **366 / 366** calendar days.
  - **Estimated scaling for the remaining eligible owner catalog**: **9,277** remaining unique release groups with local official front metadata (at measured 3.53–3.68 s/RG, ~87.5% combined hit rate, ~22.7 KiB/cover) ≈ **9.1–9.5 hours** total runtime, ~8,100 additional covers, and ~180 MiB additional thumbnail storage (~196 MiB total cache).
- **Resumable unattended overnight command** (run from `listenome/` after owner approval; persists `artwork.json` atomically after each cover and stops cleanly on provider cooldown or error):
  ```sh
  for i in $(seq 1 20); do
    npm run artwork -- --online --listener 1 --priority editorial --hints-only --limit 500 \
      --catalog-hints ../listenome-private/catalog-resolution/artwork-hints.json || break
  done
  ```
- **Listeners without album metadata**: Exports lacking album names (such as Spotify standard histories) keep placeholder albums local and unqueried; M4.95 never infers observed album playback from recording-level catalog links and omits empty placeholder chrome in the UI.

## Compare

Compare reuses the Archive cover component and provider. The chart selects an available sleeve from the matched row's observed albums, prioritizing plays and then local ID. It can use the other listener's observed sleeve when the first side lacks artwork. Artist suggestions can use a representative album by that artist. Go deeper uses only the proposed recording's observed albums. None of these choices creates album evidence for another listener or affects ranking. Missing artwork collapses without a provider request.

### Covers for suggestions

Suggested albums are often absent from every history, so their covers are stored by MusicBrainz release group. Records sit in the same manifest under `release-group:<id>`. The app checks them like any other cover and also requires the key to match the record.

1. `node scripts/artwork-queue.ts` lists the albums on the automatic shelves, most useful first. It is offline and writes the private `discovery-artwork-queue.json`.
2. `node scripts/fetch-queue-artwork.ts` shows what a download would do, offline.
3. Adding `--online` downloads the covers. This needs approval, because the list derives from listening. Requests go only to the Cover Art Archive in random order, and contain public release IDs. The local catalog picks each release. `--reserve` adds albums that only a curator might choose, and needs its own approval.

The owner approved the shelf covers on 2026-12-26. Of 117 albums, 102 got a cover. Two have no official front cover in the local catalog, and 13 had none that passed the live checks. The run made 764 requests with 2 retries and no errors. After the new history import, a second approved run tried 16 more albums and fetched 5. Reserve albums have not been requested. An album without a cover shows a colored fallback.

## Cache and provenance

The cache lives in the private sibling at `../listenome-private/artwork/`. The versioned `artwork.json` contains canonical album IDs, matching evidence, source MusicBrainz IDs and artwork statuses. Available records include a relative image file and the approved-front flag, original thumbnail URL, retrieval time and a release artwork page for provenance. The CLI writes images and manifest updates atomically under an exclusive run lock. If interrupted before it can clean up the lock, verify no run is active before removing `.enrichment.lock`. To stop using covers, move the artwork directory out of this location and reload. To discard the cache, remove that directory and any preview file after stopping active runs. Treat the cache as private and keep it outside the repository, demo data and shared artifacts.

The matched edition and release group are recorded separately from the artwork source edition. New filenames pair the artwork source release ID with a digest of the image bytes. This lets a refreshed cover coexist with the old file during migration. The app continues to read legacy filenames.

A future manual override could pin a locally supplied cover to a canonical album ID, retain its provenance and usage permissions, and take precedence over automatic artwork. Keeping that preference separate from the provider cache would preserve it through refreshes and allow returning to the automatic cover.

## Provider requirements

MusicBrainz requires meaningful application identification and a maximum of one call per second. Free API access is for non-commercial use. The CLI identifies itself with its project URL and spaces requests by at least 1.1 seconds. It handles rate limits and transient failures with bounded retries, honoring `Retry-After` or deferring a retry until a later run if the delay exceeds a minute. [MusicBrainz API](https://musicbrainz.org/doc/MusicBrainz_API) · [API FAQ](https://musicbrainz.org/doc/MusicBrainz_API/FAQ) · [Rate limits](https://musicbrainz.org/doc/MusicBrainz_API/Rate_Limiting)

The Cover Art Archive documents the release and release-group listing endpoints, source releases, approved front images, and thumbnail sizes. Its images remain copyrighted by their respective rights holders. MusicBrainz metadata licensing does not cover those images. Check permission for the intended use before fetching or caching thumbnails. An approved front indicates editorial review and grants no license. Keep downloaded covers local to the approved archive. Separate rights clearance is required before publishing or redistributing them. [Cover Art Archive API](https://musicbrainz.org/doc/Cover_Art_Archive/API) · [Cover Art Archive copyright notice](https://coverartarchive.org/) · [MusicBrainz data license](https://musicbrainz.org/doc/About/Data_License)

## Published research

[The research commands](music-agent.md#check-and-publish) rebuild the active collections against their bound data, count existing covers and deduplicate missing groups in an owner-only queue. A published queue is tied to the current release, history digest and exact queue digest. It covers selected album starts only. The fetcher verifies the local MusicBrainz and CAA input tables and uses official front evidence, provider pacing, live approval checks and the existing group cache. Approval for any new listening-derived scope is separate. Preserve the placeholder for an unverified result. The older per-session and automatic queues have different scopes.
