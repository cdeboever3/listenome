# Compare · M5 review

Choose a listener in the header and a friend in **Compare with**. The first listener receives the suggestions. Switch the header to the friend to reverse the pair. Each library uses its own full span, even when the History chart has a narrower selection. Use Personal or Complete to change both libraries. Back restores the comparison, expanded row, search, page, focus and scroll.

## What connects two libraries?

The summary counts distinct matches present in both libraries regardless of duration. The mirrored chart answers a different question, how much room each artist, recording, album or genre occupies in each library. A hundred incidental matches can tell a different story from a few long-standing favorites.

**Side by side** uses a common zero-based linear scale for each visible page. Names, values, position and color identify each side. Expand a row to inspect totals, the observed span and local profile links. A family or group can include several local versions. The link opens the version associated with the most-played supporting track, breaking ties by track ID and preferring a version with time evidence for Hours. Profiles show that local identity's own numbers. Genre rows open contributing artists in order of allocated share. Covers represent named albums observed in the corresponding library, using the existing local artwork provider. A missing image leaves room for the title.

We compared four designs against the need to name music, show direction and preserve legibility at phone width.

| Approach | Strength | Limitation |
| --- | --- | --- |
| Artist share scatterplot | A diagonal distinguishes symmetric interests | Thousands of low-share observations and single-sided points pile up at the origin or on the axes. Labels need collision handling or hover. |
| Shared and distinctive stacked composition | Compact indication of volume | Shared identities can range from incidental to dominant. Small bands hide the actual names and few boundaries line up. |
| Genre small multiples | Easy to scan at a distance | Artist tags omit listening, obscure recording differences and mix broad and specific labels. |
| Mirrored share bars, selected | The same row shows both values, one label and the direction of the difference. Search and paging retain the tail. | Comparing lengths across the middle is harder than at a single baseline. Direct percentages help. Page scales can change. |

### Denominators and ranking

- `collection(history, overlay, query, verifiedArtists)` builds one listener's reusable distribution from the canonical count report over a half-open Pacific range. Every qualifying play under the selected attribution view contributes once. Unknown identity, ambiguity, conflict, multi-artist credits and excluded probable artists stay in the totals. No join by name. The application computes each side independently and keeps two recent distributions per overlay.
- `resolveHarmonizedKey` admits verified and probable matches within the scopes selected by [the projector](../catalog/compare.py). **Verified artists only** restricts individual artists and their dependent tags and suggestions. Recording families use the canonical recording MBID with the resolved recording MBID as fallback. Named release groups require observed album names. No inferred release group, edition comparison or placeholder match enters the chart.
- Plays divide by all qualifying plays. Hours divide measured plus estimated integer milliseconds by the corresponding listener total. Unknown time has no weight. A match with only missing time remains present in overlap counts and drops out of the hours ranking. A missing denominator suppresses the chart. The hours note and Data details disclose estimates, missing time and provider differences. Relative shares compensate for unequal volume, but cannot remove differences in exposure, time span, resolution or provider coverage.
- `computePairwiseCoverageContext` reports shared distinct counts and the intersection of the active endpoint spans. The side distributions retain separate spans, partial, missing and confirmed quiet days and status counts by level. Endpoints do not certify continuous coverage. **First on record** shows up to four shared artists with five plays on each side and links to their earliest qualifying local days. It makes no aligned-period comparison or claim of influence.
- `compareRows` ranks shared favorites by the lesser share. This rewards substantial listening on both sides. **More from** takes positive percentage-point gaps in the specified direction. **One library only** requires one absent key and sorts by the observed share. A dash means no match under the active rules. All ties use ascending stable key. Counts and gaps are descriptive. There is no pair score.

### Genres

MusicBrainz contributors supply the community tags. The local `ref.artist_genres` view requires positive net votes and a case-insensitive match to the official genre vocabulary. This excludes arbitrary tags such as places. Take at most five labels per individual artist, highest votes first with genre name breaking ties. Give each retained label equal weight within that artist, dividing its plays and time by the number of labels. Vote counts select labels but need not represent the proportions of an artist's music in each style. Do not allocate the missing portion. Genre shares plus the untagged fraction sum to one for a positive denominator.

Across the six histories, 417,983 of 495,569 plays had labels (84.3% overall, 70.0–87.4% by listener). Artists with multiple labels accounted for 383,969 plays. Keeping just one leading label would give 109–450 labels per library, compared with 286–753 with the cap of five. Only 49–84 labels per listener reached 0.2% of plays. We keep granular names searchable and let higher-share styles lead. Manually merging subgenres into a few broad buckets would obscure specific connections and require a separate taxonomy. Artist labels can be sparse, popularity-biased and inaccurate for a particular recording.

Core identities use the M4.9 CC0 data. The genre associations are a local selection and reweighting of MusicBrainz community data under [CC BY-NC-SA 3.0](https://creativecommons.org/licenses/by-nc-sa/3.0/). Preserve attribution, noncommercial and share-alike restrictions. No supplementary mappings or images ship with the demo. See [catalog licensing](reference-catalog.md#licensing-separation) and [artwork rights](artwork.md#provider-requirements).

## How suggestions earn a place

`discover(recipient, friend)` always uses qualifying plays, even in Hours. Both histories need 100 plays. Each candidate requires eight friend plays and at least 0.1% of the friend's library. Unmatched same-name credits in the recipient's history veto a suggestion, as do matches hidden by the strict artist filter. Text can suppress a guess but never establishes shared identity.

1. **Worth exploring.** Require two or fewer recipient plays or at most 0.05% of recipient plays, and a friend share at least four times as large. For a candidate genre, subtract the candidate on both sides. Each side must still have five allocated plays and 0.2% of its total. A connecting artist with this tag needs five plays and 0.1% on each side. Choose the strongest by smaller share, then stable ID.
2. **Go deeper.** The recipient needs five plays and a matched family. The friend's matched family count must exceed the recipient's count of *all distinct local recordings* by at least two and reach 1.5 times that count. This conservative bound allows for unresolved recordings. Rank by geometric mean artist share multiplied by log(1 + suggested track plays) and log(friend breadth / local breadth).
3. **A genre you share.** Use the same independent genre and rarity checks as in the first category. A common anchor artist is optional. Allow unused candidates from the first category. Show concrete genre shares.

Artist and genre ordering multiplies the square root of the positive artist share gap by the square root of the geometric mean of independent genre shares. Divide by the square root of the artist's tag count to discount diffuse evidence. A shared anchor multiplies this by 1 + min(1, √(100 × recipient anchor share)). Use the best label, retaining vote order on ties. Choose up to two per category, distinct labels within each category, one appearance per artist across categories. When only two anchored candidates and no unanchored candidates exist, reserve one for the genre view. Ties use stable IDs.

Whenever possible, link the most-played friend family with three or more plays, a consistent artist match and no family match anywhere in the recipient library. Veto matching folded titles under that artist, including unresolved versions. A deeper suggestion requires such a track. No history can establish that someone has never heard the music.

## Private evaluation and reproducibility

Run `node scripts/compare.ts` in the catalog environment after [local preparation](../README.md#compare-libraries). This audit assumes the current rule-free imports. It verifies canonical play and millisecond totals, status partitions, genre mass, uniqueness and recommendation evidence. It atomically replaces owner-only `../listenome-private/m5-evaluation.json`. Keep that file private. It contains the verified generation, listener denominators and coverage, 15 pair records and their real recommendations. Listener numbers follow import order. In each pair, `forward` suggests music to the first listener and `reverse` to the second. Each example records supporting IDs, shares, counts, friend's rank, genre weights, matched breadth and recording evidence where applicable.

| Check on the six prepared histories | Result |
| --- | --- |
| Shared artists per pair | 158–1,395 default, 125–1,207 verified only |
| Shared recording families | 24–1,892 |
| Pairs with album evidence on both sides | 0 of 15. Only one history has named albums. Synthetic pairs exercise the positive case. |
| Suggestions | 164 in 30 directions, 3–6 per direction. 158 include a specific recording. |
| Artist / depth / genre | 54 / 50 / 60 suggestions in 28 / 26 / 30 directions |
| Artist and genre suggestions | 77 with no matched recipient plays and 37 with limited exposure. 52 of 114 outside the friend's overall top ten. |
| Popularity control | For each direction take the same number of highest-played friend artists meeting the same minimum support, rarity, share-gap and name checks. 64 of 114 suggestions fell outside that list. Selections differed in 28 of 30 directions. |

Independent implementation review identified six early depth picks whose titles already appeared under the same artist and six artist picks with additional unresolved same-name plays. The vetoes and conservative breadth test above address these cases. The audit tests evidence and differentiation from popularity. Only listener review can tell us how interesting the results are. Short histories can exaggerate shares, broad tags can dominate, and conservative matching can omit good candidates.

One local Node 26.5.0 run took 832 ms for the 6,131,044-byte compressed projection, 1,380 ms to load and decode history and overlay, and 2,866 ms for all six default and verified collections including checks. Individual default scans took 22–1,158 ms. All pair diagnostics and both recommendation directions took 253 ms. The audit held twelve collections and reported 909 MiB JS heap at sampling time. These are local process measurements, not browser latency or peak memory. The largest synchronous scan may pause the interface. Consider a worker if histories grow.

The production Chromium suite writes synthetic `screenshots/Compare-{light,dark}-{desktop,tablet,mobile}.png` locally. It covers touch and keyboard, profile and diary return, filters, layout and themes. The dev-server fixture separately exercises stale-source rejection and private navigation. Live private browser capture and network enrichment are outside this review.
