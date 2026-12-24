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

### Evaluation on the original 150 albums

The approved refresh tried the 132 verified matches and retained all listening identities and match confidence. The new policy selected 58 release-group covers and 21 official-release fallbacks, including the replacement for *In Rainbows*. It returned 12 misses. The remaining 41 refreshes encountered provider errors after retries. The cache ended with 96 displayable covers, including 17 retained from the previous policy. Local Chromium decoded all 96 and confirmed the updated artwork in On This Day, album profiles and artist spotlights with zero external browser requests.

## Cache and provenance

The cache lives in the private sibling at `../listenome-private/artwork/`. The versioned `artwork.json` contains canonical album IDs, matching evidence, source MusicBrainz IDs and artwork statuses. Available records include a relative image file and the approved-front flag, original thumbnail URL, retrieval time and a release artwork page for provenance. The CLI writes images and manifest updates atomically under an exclusive run lock. If interrupted before it can clean up the lock, verify no run is active before removing `.enrichment.lock`. To stop using covers, move the artwork directory out of this location and reload. To discard the cache, remove that directory and any preview file after stopping active runs. Treat the cache as private and keep it outside the repository, demo data and shared artifacts.

The matched edition and release group are recorded separately from the artwork source edition. New filenames pair the artwork source release ID with a digest of the image bytes. This lets a refreshed cover coexist with the old file during migration. The app continues to read legacy filenames.

A future manual override could pin a locally supplied cover to a canonical album ID, retain its provenance and usage permissions, and take precedence over automatic artwork. Keeping that preference separate from the provider cache would preserve it through refreshes and allow returning to the automatic cover.

## Provider requirements

MusicBrainz requires meaningful application identification and a maximum of one call per second. Free API access is for non-commercial use. The CLI identifies itself with its project URL and spaces requests by at least 1.1 seconds. It handles rate limits and transient failures with bounded retries, honoring `Retry-After` or deferring a retry until a later run if the delay exceeds a minute. [MusicBrainz API](https://musicbrainz.org/doc/MusicBrainz_API) · [API FAQ](https://musicbrainz.org/doc/MusicBrainz_API/FAQ) · [Rate limits](https://musicbrainz.org/doc/MusicBrainz_API/Rate_Limiting)

The Cover Art Archive documents the release and release-group listing endpoints, source releases, approved front images, and thumbnail sizes. Its images remain copyrighted by their respective rights holders. MusicBrainz metadata licensing does not cover those images. Check permission for the intended use before fetching or caching thumbnails. An approved front indicates editorial review and grants no license. Keep downloaded covers local to the approved archive. Separate rights clearance is required before publishing or redistributing them. [Cover Art Archive API](https://musicbrainz.org/doc/Cover_Art_Archive/API) · [Cover Art Archive copyright notice](https://coverartarchive.org/) · [MusicBrainz data license](https://musicbrainz.org/doc/About/Data_License)
