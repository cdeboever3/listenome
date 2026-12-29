# Curated discovery

## Personal and directional collections

[Musical research](music-agent.md) is the preferred editorial workflow. Read [the agent brief](../agents/music-research.md) before beginning. Start with a listening question, follow the most interesting evidence and make the useful musical detail easy to hear. Support a factual relationship with a credit or a reliable source. Attribute criticism. Mark interpretation through the wording of the suggestion. A score alone cannot explain why a record belongs here.

The release key is the ordered recipient and friend, with null for a personal issue. Personal picks can use the whole catalog. Pairwise picks require friend listening. The starting record may be a separate editorial choice. **Why this pick** exposes the supporting plays, limits, public sources and any relevant catalog evidence. Use the requested format without treating the first collection as a writing template.

An approved session produces a versioned private receipt and a content-addressed release. Publishing replaces one context, carries other compatible research directions forward with their original researcher labels and moves the pointer last. Serialize publications. Rollback restores an entire previous set. New history, identity, catalog, similarity or rule bindings require fresh checks. Reload after publishing. Saved records include the original note, start and source, keyed by recipient, optional friend and artist. They remain readable after rollback. A save of the same artist in a different context is independent.

The original packet curator and two-direction pilot below remain historical tools. The pilot cannot publish. Packet publication targets a complete release and does not merge research contexts. Keep it separate from incremental research. Further external processing requires approval of the scope, provider and cost. The M5 pilot ratings exercise has been superseded by direct listening review.

## From ranked candidates to a collection

1. **Prepare.** `node --max-old-space-size=6144 scripts/editorial.ts prepare` builds one packet for each of the 30 directions. It writes the packets and the exact request file under `../listenome-private/recommendations/jobs/<job>/` and prints counts, size, estimated cost and the file's SHA-256. It sends nothing.
2. **Submit.** `… submit <job> --approve <sha256>` requires `OPENAI_API_KEY` and the digest of the file as it stands on disk. A changed file is refused. Repeating the command never uploads or starts a batch twice once its reference is saved.
3. **Check and retrieve.** `… status <job>`, then `… retrieve <job>`. Answers are saved locally before the remote files are deleted.
4. **Retry.** `… retry <job>` puts failed, expired and missing directions in a new file with its own digest and approval.
5. **Publish.** `… publish <job>` checks every answer, writes `review.md` and an immutable release, then moves `current.json`. If nothing passes, the previous release stays.

**Other curators.** `… prepare --backend manual --model <label>` writes the same packets, instructions and schema for a person, a local model or any other service. Listenome never sends that file. Bring back one answer per line as `{"id": …, "value": …}` with `… import <job> <file>`. The answers pass the same checks. Taking the file to an outside service needs the same approval as sending it.

**A small pilot.** `… prepare --only <recipient>:<friend>` limits a job to the named directions and can be repeated. A pilot is for evaluation and can never be published. See [the blinded comparison](#a-blinded-comparison).

**Going back.** `… releases` lists every kept release. `… rollback <release>` makes an earlier one current after confirming that its contents still match its name. A release made for an older history or older rules stays hidden in the app.

If a crash falls between a service accepting a batch and our saving its reference, submitting again could start a second batch. Look at the service's batch list first in that case.

`node scripts/editorial.ts demo` rebuilds the fictional collection from [handwritten answers](../tests/fixtures/demo-curation.json) through the same packet, checks and release code.

## What a packet contains

Weak candidates stay in, so that the curator has something to reject.

| Included | Never included |
| --- | --- |
| Artist, song and album names | Listener names, accounts and local IDs |
| Up to six reasons per candidate, with short IDs and a strong, moderate or weak level | Plays, shares, ranks and raw scores |
| Familiar artists marked core, regular or occasional | Dates, times and individual listens |
| MusicBrainz tags, origin, up to eight dated records and, for groups only, the year they formed | Catalog identifiers |
| Up to four starting points, each with what we know about it and the full credit when it differs from the artist | Listening levels for anyone outside the pair |

Every reason names its basis.

| Basis | Example of what it supports |
| --- | --- |
| `reference` | A shared member or producer, as MusicBrainz documents it |
| `co-listening` | The artists sit near each other in public listening sessions, with a rough place such as “among the other's ten closest” |
| `tags` | Contributors gave both artists the same specific tags |
| `listening` | The recipient knows some songs and the friend knows more |

Each reason also names its relationship, so that a shared band, a production credit, a hired player, a remix, two guests on someone else's song and mere listening proximity stay apart.

A `reference` reason about shared songs or credits also carries a `detail`, so that the curator can recognize a thin link.

| Detail | Meaning |
| --- | --- |
| `songs` | One, a few, several or many songs. Versions of one song count once. |
| `main_artist` | Whose song it is, when that is neither of the two artists |
| `full_credit` | The whole credit on the example song |
| `example_albums` | The records behind the example |

Every starting point says what the friend's history shows.

| Support | Meaning |
| --- | --- |
| `friend_plays_song` | The friend plays this song |
| `friend_export_names_album` | The friend's export names this album |
| `album_contains_songs_friend_plays` | The friend plays songs found on it. The release they used is unknown. |
| `our_suggestion` | Nothing shows that the friend has played it |

Artists appear alphabetically so the order does not reveal our ranking.

**A packet is still personal.** The artists and levels describe two people's taste. One request file also lets the service see that several directions share a recipient. Song examples come from music someone in the group has played. Removing names does not make a taste profile anonymous.

## What the curator must return

The [contract](../src/editorial/contract.ts) uses a strict JSON schema. Each pick has a category, headline, short description, starting point, familiar artists, evidence IDs, confidence, limitations, a private rationale and a list of claims. Rejections carry a reason. Nine picks is a ceiling, and none is a valid answer.

| Claim | Rests on |
| --- | --- |
| Documented | The packet, with the evidence, starting point or candidate cited |
| Background | The model's own knowledge of that artist's history. A person must check it. It may not link the artist to anyone else in the packet. |
| Interpretation | How the music sounds |

A schema guarantees shape, not truth. Local checks hold back a pick when it

- cites a candidate, reason, artist or starting point outside its packet
- calls something a musical connection without a documented relationship, or rests only on weak evidence or on two guests who appear on someone else's song
- includes a name, number or decade that neither the packet nor a background claim contains
- uses a background claim to link the artist with another one in the packet
- says the friend plays an album when the packet shows only its songs, or nothing
- says the listener plays an artist missing from their history, or has never heard one
- asserts influence, mentorship, touring, sales or awards, none of which the packet documents
- uses stock phrases, links or markup, or runs too long.

The checks cannot judge a description of sound. They also miss a false claim made only from known names, and cannot tell whether a background claim is true. That is why claims are labelled, `review.md` lists all background claims, and the app says that some history is unchecked. The name check is strict and can hold back a harmless word. The pilot first lost 12 of 16 picks to faults in these checks: valid references to starting points, contractions, nationalities and a phrase the instructions had never forbidden. Those are fixed, and 15 pass.

## Comparing the curator with the automatic picks

Both start from the same candidates. `review.md` lists the automatic picks, marks those the curator kept, and shows its reasons, rejections and held-back drafts. Fluent writing is not evidence of a better choice. Before adopting a release, compare several contrasting pairs on relevance, novelty, specificity, variety, evidence and starting point, ideally without knowing which list is which.

The fictional example shows both sides.

- **Better.** The curator rejects Lower Concourse, whose only link is one session player, and turns a producer credit into a detour with a clear way in. The automatic shelf shows Lower Concourse as a friend's essential.
- **Overconfident.** “Brian Eno produced it” and “It sold 40,000 copies” read well. The tests confirm that both are held back.

These answers were written by hand. They show the format and the checks, not a model's quality.

### A blinded comparison

`node scripts/editorial-pilot.ts <command> <job>` handles a pilot. It makes no request and keeps every file in the job's private folder.

| Command | Result |
| --- | --- |
| `packets` | `packets.md`, with the settings, cost, instructions and complete packets in readable form |
| `compare` | `evaluation.html` for rating, `evaluation-key.json` with the hidden sources, and `claims.md` listing each claim beside its support |
| `score <job> <ratings file>` | Aggregates for each method |
| `demo` | An example page with fictional music |

The automatic picks are frozen when the job is prepared. Part one of the page shows only artists and starting points, mixed together, so that good prose cannot sell a poor choice. Part two sets both lists side by side in a hidden order. It asks separately about the connection, the explanation, accuracy and the wish to listen. When both methods chose the same artist, it also asks which note is better.

Two limits remain. Writing style will often give the method away in part two. A reader can only report errors they recognize, so background claims also need checking against sources.

## Versions and reuse

A release records the source history digest, identity generation, catalog snapshot and fingerprint, ListenBrainz dataset version, ranking, packet, prompt and output versions, service, model and time. The app compares all sources and rules with the open history and ignores a release that differs in any of them. The server also checks the file's SHA-256.

A later run reuses a direction when its packet, rules, service and model are unchanged. Only changed directions go into the new file.

## Services and cost

`CurationBackend` in [editorial-backend.ts](../scripts/editorial-backend.ts) has five operations: encode, submit, poll, retrieve and remove. Packets, checks and releases know nothing about the service, so another batch provider or a local model can be added there.

The first backend uses the [OpenAI Batch API](https://developers.openai.com/api/docs/guides/batch), at half the standard price with a 24-hour window. A full run was planned with `gpt-6.2-sol`. The pilot proposes `gpt-6.3-astra` at high reasoning effort, because musical knowledge and taste are what it tests. [Prices](https://developers.openai.com/api/docs/pricing) were read again on 2026-12-26.

The pilot has 2 requests and about 55,000 input tokens. With 15,000 output tokens per direction it would cost $0.82, and $1.50 at the limit of 32,000. On `gpt-6.2-sol` those figures are $0.20 and $0.37. The pilot actually used 44,119 input and 10,290 output tokens, about $0.38. The table below is an earlier estimate for all 30 directions with a lower limit. `prepare` prints current figures.

| Model | Expected | At the output limit |
| --- | --- | --- |
| gpt-6.3-astra | $7.86 | $12.06 |
| **gpt-6.2-sol** | **$1.96** | **$3.01** |
| gpt-6.1-terra | $0.98 | $1.51 |
| gpt-6-luna | $0.10 | $0.15 |
| claude-opus-5-6 | $4.29 | $6.39 |
| claude-sonnet-5-6 | $2.15 | $3.20 |
| claude-haiku-5-5 | $0.11 | $0.16 |

This covers 30 requests in a 2.16 MB file, with 21 to 32 candidates each. We estimate 614,000 input tokens for OpenAI, 797,000 for Claude, and 270,000 output tokens. Input is estimated from characters. Output assumes 9,000 tokens per direction including hidden reasoning, which we have not measured. The limit is 16,000. A retry costs extra for the directions it repeats.

Anthropic's [batch prices](https://platform.claude.com/docs/en/about-claude/pricing), read the same day, are in the same table. A backend for it is not built, because its official SDK would be a new dependency. The manual path works with any service meanwhile.

| | OpenAI Batch | Anthropic Message Batches |
| --- | --- | --- |
| Discount and window | Half price, 24 hours | Half price, 24 hours, often under one |
| Training | [Not used by default](https://developers.openai.com/api/docs/guides/your-data) | Check the terms for the account before use |
| Retention | Files until deleted, abuse logs up to 30 days | [Up to 29 days](https://platform.claude.com/docs/en/build-with-claude/batch-processing), or until deleted after processing |
| Zero data retention | Not eligible | Not eligible |

We delete the remote input and output files after saving the answers.
