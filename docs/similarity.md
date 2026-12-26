# Artist similarity catalog

A local, versioned dataset of public co-listening between artists, built from ListenBrainz. Compare reads it offline. Nothing in the app calls ListenBrainz.

**Status.** Published on 2026-12-26 as `lb-374520c5f37d0f30`. No bulk file exists, so it was built from the official endpoint with the product owner's approval, at no more than one request per second and with a public repository link as the contact.

## Three kinds of knowledge

| Layer | Holds | Kind of claim | Where |
| --- | --- | --- | --- |
| MusicBrainz | People, bands, credits, albums, dates, tags | Documented fact, or a contributor's tag | [Reference catalog](reference-catalog.md) |
| ListenBrainz | Artists that the public plays in the same sessions | Statistical association | This dataset |
| Listenome | What a listener and a friend play, and the notes written about it | Private evidence and editorial opinion | `../listenome-private/` |

The layers join on artist MBIDs and never merge. A co-listening pair cannot become a “musical connection”, and a private play never enters a public dataset.

## Is there a bulk export?

**No.** Checked on 2026-12-25 against the [dump directories](https://data.metabrainz.org/pub/musicbrainz/listenbrainz/), the [dump documentation](https://listenbrainz.readthedocs.io/en/latest/users/listenbrainz-dumps.html), the [server source](https://github.com/metabrainz/listenbrainz-server) at `d350db8`, the issue tracker and the MetaBrainz forum.

| Place | What we found |
| --- | --- |
| Full dumps | Listens 107 GB, Spark 111 GB, statistics 18 GB. No similarity table. |
| Database dump code | Users, feedback, pins and user relationships. A source comment asks whether similarity should be added to the dumps. |
| Sample dump | Metadata and popularity |
| `labs/` | Material from 2020 |
| Derived dumps page | Canonical data and MLHD+ |
| Forum and tracker | Several requests about similarity. No published file. |

### What the endpoint does

| Behavior | Consequence |
| --- | --- |
| Several artists in one request credit each shared neighbor to only one of them. Radiohead kept 43 of 100 neighbors, Metallica 40. | We ask for one artist at a time. |
| `count` returns more than the default 100. `offset` is ignored. | We ask for 500. One unlimited answer held 23,085 rows. |
| Scores are symmetric. All 28 pairs seen from both sides matched. | One observation of a pair is enough. |
| Storage keeps each artist's strongest pairs in one MBID order | A well-known pair can be missing from both lists. |
| A merged neighbor returns its new MBID without a reference | We accept it and mark it `redirected`. |
| The endpoint reads a development table, while the weekly job writes a production one | The data looks frozen around 2024. Three acts that broke through later returned nothing under any algorithm. |

The last point corrects our earlier note that the data changes weekly.

### What a score means

ListenBrainz splits each user's listens into sessions at gaps of 300 seconds, then counts artist pairs within a session. One user adds at most 5 to a pair. Featured artists count a quarter. Pairs must exceed 10. We use `session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30`, the richest of the six variants on offer.

A score grows with audience size. It is not a probability, a rating or proof of musical likeness.

## Policy and license

- **Rate.** The [API documentation](https://listenbrainz.readthedocs.io/) asks for at most one call per second and a User-Agent with contact details. We start one request every 1.1 seconds or more, honor `Retry-After`, stop at once on a refusal, and stop after six errors in a row.
- **Privacy.** Requests carry public MBIDs chosen by public popularity. No private history shapes the list, and the plan is fixed before any private data is read.
- **License, unresolved.** The [ListenBrainz blog](https://blog.metabrainz.org/?p=12333) describes the data as CC0. Ticket [LB-2099](https://tickets.metabrainz.org/browse/LB-2099) of 2026-12-04 says similarity endpoints include MLHD+ data, which permits only noncommercial use. The public source computes artist similarity from ListenBrainz listens alone. We treat the dataset as private and noncommercial until MetaBrainz clarifies.

## The dataset

```text
../listenome-catalog/similarity/
  work/<plan>/        answers.ndjson, plan.json, wave-N.json, lock
  datasets/<id>/      edges.parquet, lookups.parquet, manifest.json
  current.json        moves last
```

| File | Contents |
| --- | --- |
| `edges.parquet` | Source, neighbor, provider rank, raw score, redirect flag. Exactly what the provider said. |
| `lookups.parquet` | Every artist asked about, with status `ok`, `empty` or `failed`, time, wave, and whether the list was cut at 500 |
| `manifest.json` | Endpoint, algorithm, snapshot, seed digest, license, counts, file digests |

- **Seeds.** The first 8,000 come from public MusicBrainz ratings, genre votes and catalog size. MusicBrainz popularity misses many artists that people play, so two later waves add 6,000 artists each that appear in the most public answers so far.
- **Resuming.** Each answer is saved as it arrives. Restarting drops an unfinished line and never repeats a finished request.
- **Publishing.** A dataset is named by its contents, checked, and only then made current. More than 1% failures blocks publication.
- **Missing pairs.** A pair absent from a cut list is unknown. No code treats absence as dissimilarity.
- **Portability.** Relative paths, Parquet and a manifest let the folder move to S3 unchanged.

```sh
python -m catalog similarity                                  # plan, offline
python -m catalog similarity --online --approve <plan digest> # start or resume
python -m catalog similarity --status                         # progress, offline
python -m catalog similarity --calibrate                      # compare adjustments on public facts, offline
python -m catalog similarity --coverage                       # private report, prints aggregates
```

## From scores to neighbors

Raw scores put the same few famous artists beside everybody. We divide each score by the total co-listening of both artists raised to a power, soften scores below about 25, and rank again within each artist's list. A power of 0 keeps raw popularity. A power of 0.5 resembles cosine similarity.

Compare then uses places rather than scores. Being close in both lists counts more than being close in one, and a place that nobody returned stays unknown. An artist's total co-listening also gives a rough audience size, which lets the ranking step back from names everybody has already met.

## Results

| | |
| --- | --- |
| Requests | 20,000 in 6 hours 20 minutes. 19,311 returned neighbors, 689 returned none, 0 failed. |
| Rows | 3,842,557, covering 2,764,893 distinct pairs and 130,626 neighbors |
| Neighbors per artist | Median 140. Only 1,639 lists reached the limit of 500. |
| Size | 66 MB published, 177 MB of raw answers kept for rebuilding |
| Private projection for Compare | 2.7 seconds and 16.8 MB, with every other layer included |

**Symmetry.** Of 1,077,664 pairs seen from both sides, 99.98% had equal scores. Another 576,899 pairs came back from only one side although both artists were asked about. A pair missing from one list is therefore common, and says nothing about likeness.

### Choosing the popularity adjustment

Each artist's ten nearest neighbors, judged only by public MusicBrainz facts.

| Power | Share a specific tag | Documented link | Among the 200 widest audiences | Linked pairs found in the top ten |
| --- | --- | --- | --- | --- |
| 0, raw scores | 64% | 2.2% | 20.1% | 29% |
| 0.25 | 69% | 3.1% | 5.7% | 39% |
| **0.4, in use** | **69%** | **3.5%** | **1.9%** | **42%** |
| 0.5 | 68% | 3.6% | 0.9% | 44% |

0.4 keeps the tag agreement of 0.25, finds more documented pairs and lets fewer famous names crowd in. Tags and links favor well-documented artists, so neither yardstick is truth.

### Reading the neighborhoods

We read the twelve nearest neighbors of 28 public artists. Indie rock, ambient, jazz, electronic, metal, Brazilian music and classic country read very well. Tim Hecker leads to Stars of the Lid, William Basinski and Loscil. Three weaknesses recur.

- **Guests and soundtracks.** Performers known mostly through one artist's record crowd that artist's list. Kendrick Lamar leads first to guests on his albums, and Gillian Welch to the *O Brother, Where Art Thou?* cast.
- **Aliases.** MF DOOM's nearest neighbors are largely his own other names.
- **Outside the seeds.** Mary Halvorson and Mdou Moctar were not among the 20,000 artists asked about. Each still appears in 25 other lists, but not near the top of any list we read. A few thousand more seeds for jazz and music from outside Europe and North America would help.

### Coverage of the six libraries

Figures are the lowest, middle and highest listener or direction. An artist counts when a catalog match is verified or probable.

| Measure | Lowest | Median | Highest |
| --- | --- | --- | --- |
| Artists present, all | 80% | 87% | 93% |
| Plays on artists present | 91% | 97% | 97% |
| Top 100 artists present | 91% | 97% | 99% |
| Top 100 artists asked about | 61% | 87% | 93% |
| Shared favorites present, 14 pairs that have any | 98% | 100% | 100% |
| Candidates with any edge to something the recipient plays, 30 directions | 50% | 80% | 90% |
| Candidates with an edge within the nearest 100 | 28% | 61% | 85% |

Niche artists are covered less. Presence stays above 96% for the 100,000 most popular public artists and falls to 73% beyond them.

### What the earlier 91% meant

An earlier plan said 20,000 artists would answer 91% of anchor and candidate pairs. It counted a pair as answered when either artist had been *asked about*. By that definition the finished dataset reaches **95%** of 1,410,863 pairs. Only **4.2%** of them have an observed edge, which is normal because most pairs of artists are unrelated. The figure says nothing about useful coverage. `--coverage` reports three separate things.

1. **Asked.** We requested this artist's own list.
2. **Present.** The artist appears somewhere in the dataset.
3. **Observed edge.** The dataset holds a pair joining a candidate to something the recipient plays.

Only the third supports a suggestion.

## Could we compute similarity ourselves?

**Feasible, and better than the endpoint for freshness and niche artists. Not needed for M5.1.** No corpus was downloaded.

Sizes below come from the public listing. Times are estimates that nobody has measured. The development Mac has 10 cores, 16 GB of memory and about 250 GB free.

| Route | Input | Work | Where |
| --- | --- | --- | --- |
| **A. Shared audiences from the statistics dump** | 18 GB | The source keeps up to 1,000 top artists per user and period. Reduce to user, artist and count, then compare artists by the listeners they share. | This Mac, DuckDB, probably an evening |
| **B. Sessions from the Spark dump** | 111 GB of Parquet, plus as much again for spill | Rebuild sessions per user, count pairs with a cap, then sum. Hash users into 100 or more partitions so each fits in memory. | Possible here with an external disk, probably a day or more. A single 64-core, 256 GB AWS machine with local SSD should take hours and cost tens of dollars. |
| **C. Run the ListenBrainz Spark job** | Same | Their code, their results | A small cluster. More operations work than this project needs. |

- **Recommended first step.** Route A, as a trial. It needs the smallest download, avoids sessions altogether and measures shared taste rather than playlist order. We have read the code that writes the dump, not the dump itself.
- **Popularity.** Keep each artist's listener count and compare cosine, pointwise mutual information and the power used here on the same public yardsticks.
- **Updates.** Daily incremental dumps are about 1 GB. Recompute only the users who appear in them, then replace their contributions. This needs per-user partials, so the store is larger than the result.
- **Songs and albums.** The same methods work. Pairs grow roughly with the square of a session's distinct items, so songs need stricter thresholds. Mapping to canonical recordings and release groups is already in the catalog.
- **Embeddings and clusters.** Factorizing the user and artist matrix gives compact vectors for neighbors, maps and clusters. Explanations get harder, so keep the direct pairs beside them.
- **Privacy.** The dumps hold public listening by named accounts. Drop user names at import, keep only aggregates, and require several listeners behind every pair.

DuckDB suits every route except C. A distributed engine earns its cost only when partitions no longer fit one machine.

## What this makes possible later

Paths between two libraries, a map of a listener's neighborhoods, bridge artists between friends, and albums that lead from one scene to another. Parquet tables and joins answer all of these at this size. A graph or vector database would add a service to run without a question it alone can answer, so none is planned.

## Draft message to MetaBrainz

Not sent. The product owner can edit and post it to the [forum](https://community.metabrainz.org/).

> **Artist similarity: bulk file, license and freshness**
>
> Hello, and thank you for ListenBrainz. I'm building a private, noncommercial music-history tool that uses artist similarity offline. I read the dumps, the documentation and the server source, and have three questions.
>
> 1. Could the artist similarity table join the dumps? A small Parquet file would replace many thousands of API requests.
> 2. LB-2099 says similarity endpoints include MLHD+ data. Does that apply to `similar-artists`, whose public code seems to read ListenBrainz listens only? Which license should I follow?
> 3. The labs endpoint seems to read `similarity.artist_credit_mbids_dev`, while the weekly job writes `similarity.artist`. Is the older data intentional? HUNTR/X, sombr and Alex Warren return no neighbors.
>
> I also noticed that passing several `artist_mbids` in one object credits a shared neighbor to only one of them. I'm happy to file a ticket.
>
> I currently ask for one artist at a time, below one request per second, with a contact link in the User-Agent. Please tell me if you'd prefer something different.
