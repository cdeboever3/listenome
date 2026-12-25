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
| [ListenBrainz similarity](similarity.md) | The two artists sit close to each other in public listening sessions, after adjusting for fame |
| Specific tags | At least two shared tags that each reach at most 1% of tagged artists, or one very rare tag with further agreement |
| Depth | Distinct songs known on each side |

- **Interest.** A reason weighs more when it leads to an artist the recipient plays often.
- **Several anchors.** Three familiar artists pointing the same way beat one, each adding less than the last. Six credits for one familiar artist are one reason.
- **Slight credits.** One session, one cover, one joint song or a member who joined late cannot lead alone. It counts once co-listening or tags agree.
- **Tags last.** Tags alone never lift a pick far, and at most one tag-only pick reaches a shelf. Broad tags such as electronic never count. That rule began with Sofi Tukker suggested beside Nine Inch Nails.
- **Specific people.** A link loses weight as its connecting person reaches more artists in the libraries.
- **Affinity.** Music the friend returns to over years and across songs outranks one enthusiastic week.
- **Fame.** Artists with the very widest public audiences step back, because nearly everyone has met them. Silence in a history is not proof of never having heard someone.
- **Novelty.** Twenty recipient plays, or more than two plays above 0.05%, make an artist familiar. A familiar artist can appear only under Go deeper.
- **Variety.** At most nine picks, with four connections, four under You might love and two in each other category. A familiar artist leads one pick, except for Go deeper.
- **Missing data.** An absent pair, tag or credit removes a reason. It never counts against an artist.

**Where to start.** An album is chosen by the friend's plays of its songs, public ratings and editions, the record behind the connection and the styles of the artist it is recommended beside. Records the recipient knows step back. Holiday albums never appear. Songs exclude holiday music and talking, and prefer studio versions and the artist's own material. The page says whether the friend's export names the album, contains only some of its songs, or shows nothing and the album is our suggestion.

**Why this pick** shows the supporting facts as strong, moderate or slight. These levels order evidence. They are not the probability of liking an artist. Rules live in [discovery.ts](../src/analytics/discovery.ts) and wording in [discoveryText.ts](../src/app/discoveryText.ts).

A [curated collection](editorial.md) can replace the automatic shelf after review. **Save for later** keeps a pick with its words, starting point, source and date, even after a new release replaces it. Private lists live in one file in the private folder and never enter browser storage. The demo's fictional list stays in the browser. See [the architecture](architecture.md#compare).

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

> These are the M5 results. M5.1 changed the evidence and the ranking, and its comparison waits for the finished similarity catalog.

Every strategy saw the same 30 directions.

| Strategy | Suggestions | Different artists | Outside friend's top ten | Links / similar / deeper / genre / essential |
| --- | --- | --- | --- | --- |
| Earlier genre method | 164 | 77 | 77 | 113 of its 114 tag-based picks relied on a broad tag |
| MusicBrainz links | 190 | 117 | 99 | 90 / 0 / 45 / 0 / 55 |
| Specific tags | 202 | 121 | 115 | 0 / 87 / 45 / 11 / 59 |
| ListenBrainz similarity | Not evaluated | | | The dataset has not been acquired |
| **Hybrid** | **280** | **178** | **188** | 90 / 83 / 45 / 10 / 52 |
| Curator model | Not evaluated | | | No real data has been sent |

Hybrid gives 6–11 suggestions per direction. 252 have a song and 266 an album. It shares 66 suggestions with the earlier method.

Counts cannot show quality. The implementer also read all 53 hybrid suggestions for six contrasting directions and rated 15 strong, 33 fair and 5 weak. This was one unblinded reading, not a listener study. In the same directions, all 22 tag-based picks from the earlier method relied on broad tags such as rock or electronic.

- **Works well.** Shared members, side projects, long collaborations and a producer both people know. These explain something and lead somewhere specific.
- **Still weak.** A single guest or writing credit, including covers. Two fairly loose tags. Seasonal songs as a starting point.
- **Fixed after reading results.** Mashup links, touring players shown as members, legal names in place of familiar ones, and artists with 50–110 plays shown as new in a very large library.

Tags carry most of the Similar artist suggestions and are the least convincing evidence. [ListenBrainz](reference-catalog.md#listenbrainz-similarity) is the best candidate to improve them.

In one Node 26.5.0 run the projection took about 1.1 s, decoding 1.4 s, all twelve collections 2.8 s and all pair diagnostics 2.8 s. The compressed projection was 11.8 MB and the heap 877 MiB.

The production Chromium suite writes synthetic `screenshots/Compare-{light,dark}-{desktop,tablet,mobile}.png` locally. It covers touch and keyboard, profile and diary return, filters, layout and themes. The dev-server fixture separately exercises stale-source rejection and private navigation. Live private browser capture and network enrichment are outside this review.
