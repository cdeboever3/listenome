# Compare · M5 review

Choose a listener in the header and a friend in **Compare with**. The first listener receives the suggestions. Switch the header to the friend to reverse the pair. Each library uses its own full span, even when the History chart has a narrower selection. Use Personal or Complete to change both libraries. Back restores the comparison, expanded row, search, page, focus and scroll.

## What connects two libraries?

The summary counts distinct matches present in both libraries regardless of duration. The mirrored chart answers a different question, how much room each artist, song, album or genre occupies in each library. A hundred incidental matches can tell a different story from a few long-standing favorites.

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

### Songs and albums

The interface says *song*. Internally it is still a canonical recording family, which groups matched versions of one recording. Live takes and remixes usually stay separate. Chart help explains this.

**Played albums** needs named albums in both histories. When one lacks them, Albums shows **From shared songs** instead. With names on both sides, a switch offers either view.

`albumsWithSharedSongs` takes each song both people played and finds its official studio albums and EPs in MusicBrainz. Compilations, live releases, soundtracks and other secondary types are left out. A song counts once, on its earliest studio album, or on an EP when there is no album. The row says how many other albums contain it. Albums rank by the smaller of the two shares for each song, added together. Open an album to see its songs and each person's plays of those songs.

The catalog supplies the album. A row never carries an album play count, and never says either person heard that edition. Across the 15 pairs none has named albums on both sides, while 87% of shared songs can be placed. That gives 18–830 albums per pair with a median of 93.

### Genres

MusicBrainz contributors supply the community tags. The local `ref.artist_genres` view requires positive net votes and a case-insensitive match to the official genre vocabulary. This excludes arbitrary tags such as places. Take at most five labels per individual artist, highest votes first with genre name breaking ties. Give each retained label equal weight within that artist, dividing its plays and time by the number of labels. Vote counts select labels but need not represent the proportions of an artist's music in each style. Do not allocate the missing portion. Genre shares plus the untagged fraction sum to one for a positive denominator.

Across the six histories, 417,983 of 495,569 plays had labels (84.3% overall, 70.0–87.4% by listener). Artists with multiple labels accounted for 383,969 plays. Keeping just one leading label would give 109–450 labels per library, compared with 286–753 with the cap of five. Only 49–84 labels per listener reached 0.2% of plays. We keep granular names searchable and let higher-share styles lead. Manually merging subgenres into a few broad buckets would obscure specific connections and require a separate taxonomy. Artist labels can be sparse, popularity-biased and inaccurate for a particular recording.

Core identities use the M4.9 CC0 data. The genre associations are a local selection and reweighting of MusicBrainz community data under [CC BY-NC-SA 3.0](https://creativecommons.org/licenses/by-nc-sa/3.0/). Preserve attribution, noncommercial and share-alike restrictions. No supplementary mappings or images ship with the demo. See [catalog licensing](reference-catalog.md#licensing-separation) and [artwork rights](artwork.md#provider-requirements).

## How suggestions earn a place

`discover(recipient, friend, overlay)` always uses plays, even in Hours. Both histories need 100. A candidate needs eight friend plays and 0.05% of the friend's library. An unmatched artist of the same name in the recipient's history removes it. So does a match hidden by the strict filter.

Each category answers a different question. They are guides, not quotas, and an empty one stays empty.

| Category | What earns it |
| --- | --- |
| **Musical connection** | A documented relationship leads: a shared member, side project, sustained collaboration or producer |
| **You might love** | Public co-listening, or specific shared tags, lead to artists the recipient plays |
| **Go deeper** | The recipient knows a few songs and the friend knows many more. Names the next album. |
| **Outside your usual rotation** | The artist's styles are under 1.5% of the recipient's plays, yet a link or a close neighbor leads there |
| **A friend's essential** | A top-15 artist for the friend with no convincing link, presented as exactly that |

| Evidence | Meaning |
| --- | --- |
| Documented link | MusicBrainz records a membership, project, collaboration, production, writing or performance credit |
| [ListenBrainz similarity](similarity.md) | The two artists sit close to each other in public listening sessions, after adjusting for fame. The text says “close to” within thirty places and “in the wider neighborhood of” beyond. It never says how often people play both. |
| Specific tags | At least two shared tags that each reach at most 1% of tagged artists, or one very rare tag with further agreement |
| Depth | Distinct songs known on each side |

- **Interest.** A reason weighs more when it leads to an artist the recipient plays often.
- **Several anchors.** Three familiar artists pointing the same way beat one, each adding less than the last. Six credits for one familiar artist are one reason.
- **Slight credits.** One session, one cover, one or two joint songs or a member who joined late cannot lead alone. It counts once co-listening or tags agree.
- **Who shared the credit.** A joint credit, a guest spot and two guests on someone else's song are three different links, in falling order of weight. The text says which one it is and names the main artist.
- **Songs, not versions.** Remixes, edits and clean versions of one song count once.
- **Brief members.** Someone who stayed a year or less in a longer-lived band counts half. Years appear beside shared members when known.
- **Tags last.** Tags alone never lift a pick far, and at most one tag-only pick reaches a shelf. Broad tags such as electronic never count. That rule began with two unrelated artists joined only by *electronic*.
- **Specific people.** A link loses weight as its connecting person reaches more artists in the libraries.
- **Affinity.** Music the friend returns to over years and across songs outranks one enthusiastic week.
- **Fame.** Artists with the very widest public audiences step back, because nearly everyone has met them. Silence in a history is not proof of never having heard someone.
- **Novelty.** Twenty recipient plays, or more than two plays above 0.05%, make an artist familiar. A familiar artist can appear only under Go deeper.
- **Variety.** At most nine picks, with up to four connections, four under You might love, two each to go deeper and to step outside, and one essential. The best two chances to go deeper are placed first, because they are the surest. A familiar artist leads one pick, except for Go deeper.
- **Missing data.** An absent pair, tag or credit removes a reason. It never counts against an artist.

**Where to start.** An album is chosen by the friend's plays of its songs, public ratings and editions, the record behind the connection and the styles of the artist it is recommended beside. Records the recipient knows step back. Holiday albums never appear, and an artist the recipient hears mainly in December leads nowhere. Songs exclude holiday music and talking, and prefer studio versions and the artist's own material. The page says whether the friend's export names the album, contains only some of its songs, or shows nothing and the album is our suggestion.

**Why this pick** shows the supporting facts as strong, moderate or slight. These levels order evidence. They are not the probability of liking an artist. Rules live in [discovery.ts](../src/analytics/discovery.ts) and wording in [discoveryText.ts](../src/app/discoveryText.ts).

When a valid [curated collection](editorial.md) exists for the selected direction, Compare opens it first. Automatic is an optional alternative and the fallback. Switching either listener resets this choice. The separate Discovery destination shows only a personal collection for the selected recipient. [Research collections](music-agent.md) can also choose a different record or a friend artist outside the shortlist. They use Personal with verified and probable artists. Why this pick shows cited songs, the provenance of the album suggestion, any relevant catalog evidence and public source links. The page contacts a source only when the reader follows a link. **Save for later** keeps a pick with its words, starting point, source and date, even after a new release replaces it. Private lists live in one file in the private folder and never enter browser storage. The demo's fictional list stays in the browser. See [the architecture](architecture.md#compare).

### Which relationships help?

| Relationship among artists in the six libraries | Coverage | Use |
| --- | --- | --- |
| Band members and shared members | 1,454 direct links | Strongest and easiest to explain |
| Collaborations and joint credits | Common | Strong when official. Mashups, bootlegs and live banter first produced false links and are excluded. |
| Producers | 14,104 of 46,437 songs | Strong for a sustained partnership. Weak for people who work with everyone. |
| Writers and composers | 8,823–14,358 songs per role | Useful, but a cover version can make a trivial link |
| Instruments and vocals | 9,673 and 8,731 songs | Good supporting detail, seldom enough alone |
| Supporting musicians, founders, subgroups | 49, 15 and 12 links | Rare and specific |
| Marriage, family, teaching | Present | Excluded |

## Private evaluation and reproducibility

Run `node scripts/compare.ts` in the catalog environment after [local preparation](../README.md#compare-libraries). This audit assumes the current rule-free imports. It verifies canonical play and millisecond totals, status partitions, genre mass, uniqueness and recommendation evidence. It atomically replaces owner-only `../listenome-private/m51-evaluation.json`. Keep that file private. It contains the verified generation, listener denominators and coverage, 15 pair records and their real recommendations. Listener numbers follow import order. In each pair, `forward` suggests music to the first listener and `reverse` to the second. Each example records supporting IDs, shares, counts, friend's rank, genre weights, matched breadth and recording evidence where applicable.

| Check on the six prepared histories | Result |
| --- | --- |
| Shared artists per pair | 158–1,395 default, 125–1,207 verified only |
| Shared songs | 24–1,892 |
| Pairs with album evidence on both sides | 0 of 15. Only one history has named albums. Synthetic pairs exercise the positive case. |

### Comparing sources of evidence

Every method saw the same 30 directions. Picks for all of them were pooled and rated from 0 to 3 for whether they suit the recipient, are worth hearing about and are not already obvious. *Good* means 2 or 3, *poor* means 0.

| Method | Picks | Different artists | Rated good | Rated poor |
| --- | --- | --- | --- | --- |
| Public popularity | 270 | 124 | 8%* | 54%* |
| Friend's favorites | 270 | 120 | 21%* | 34%* |
| M5 genre method | 164 | 77 | 30% | 23% |
| MusicBrainz links and tags | 104 | 65 | 61% | 15% |
| ListenBrainz similarity | 169 | 109 | 64% | 11% |
| Hybrid without links | 172 | 114 | 65% | 10% |
| Hybrid without tags | 230 | 151 | 71% | 7% |
| **Hybrid** | **234** | **152** | **71%** | **6%** |
| Curator model | Not evaluated | | | No real data has been sent |

\* Rated on 12 of the 30 directions.

**The hybrid is the best of these.** Similarity more than doubles the picks that links and tags support alone, at higher quality. Links add another third, and explain themselves best. Tags add almost nothing once the other two are present. 152 of the 234 picks rest on several kinds of evidence, and none on tags alone.

| Hybrid category | Picks | Good | Poor |
| --- | --- | --- | --- |
| Go deeper | 23 | 96% | 0% |
| You might love | 98 | 79% | 4% |
| Musical connection | 75 | 75% | 1% |
| Outside your usual rotation | 24 | 50% | 4% |
| A friend's essential | 14 | 0% | 50% |

**How far to trust this.** One reader, the implementer, rated everything. The method was hidden, but cards from the simple methods show no reasons and can be recognized. The rules were tuned on 23 directions in two rounds. On the 7 directions kept for the end, the hybrid was good 65% of the time, similarity alone 46%, links and tags 59% and the M5 method 26%. The hybrid still leads by a smaller margin, and links and tags did better than similarity there. Listeners have not rated anything yet.

**Changed since this reading.** On 2026-12-26 we checked every link sentence on the shelves against the MusicBrainz records behind it. The facts were recorded, but some sentences overstated them. That led to the rules above on shared credits, versions and brief members, and executive producers no longer count as producers. With the new import, the shelves went from 233 to 225 picks and 215 stayed. The ratings here were not repeated, so they describe the earlier rules.

**A shorter shelf.** In the second round, picks under a score of .28 were good only about four times in ten, so they no longer reach the shelf. A direction now shows 2–9 picks, and the median is still 9. Above that line the score only loosely tracks quality.

**Missing data.** Removing half of all similarity pairs keeps 153 of the 234 picks. Removing every tag keeps 211.

**Looking back in time.** We hid the last 18 months and asked which suggestions the recipient then tried on their own. Hybrid picks were tried 40% of the time (60 of 149), against 19% for any artist the friend plays, 39% for the M5 method and public popularity, and 40% for similarity alone. This favors artists people would meet anyway, so it is a weak check on discovery.

**What still goes wrong**

- Two stars who meet once on a record. Fame, guest spots and joint songs now count for less, but some remain.
- A side trip supported by one or two neighbors. *Outside your usual rotation* is the weakest reasoned category.
- Holiday listening that is not recognizable by title or tag, such as some carol medleys, which leads to mid-century crooners.
- MusicBrainz trivia, such as one session player heard on two unrelated records.
- A friend's essentials have no link by definition. At most one appears, and it says so.

Real examples, with every rating, are in the private `m51-recommendation-review.md`. To repeat the reading, run `node scripts/discovery-review.ts make <name> [earlier names]`, write one `<id> <0-3>` per line in the ratings file, then run `… score <name>`.

One Node 26.5.0 run opened the history and projection in 5.2 s, built all collections in 3.3 s and compared every method in 9.8 s. The compressed projection is 16.8 MB and the heap 1,075 MiB.

The production Chromium suite writes synthetic `screenshots/Compare-{light,dark}-{desktop,tablet,mobile}.png` locally. It covers touch and keyboard, profile and diary return, filters, layout and themes. The dev-server fixture separately exercises stale-source rejection and private navigation. Live private browser capture and network enrichment are outside this review.
