# Curated discovery

Compare can show a collection written in advance by a curator model. The curator chooses from candidates that our own ranking found, explains each pick and may choose nothing. The web app never calls a model. It reads one checked local file, and falls back to the automatic picks when that file is missing, damaged or out of date.

**Status.** The pipeline and a fictional demo collection work. No real packet has been sent. Submission needs the product owner's approval of the exact request file, the service and the cost.

## From candidates to a collection

1. **Prepare.** `node --max-old-space-size=6144 scripts/editorial.ts prepare` builds one packet for each of the 30 directions. It writes the packets and the exact request file under `../listenome-private/recommendations/jobs/<job>/` and prints counts, size, estimated cost and the file's SHA-256. It sends nothing.
2. **Submit.** `… submit <job> --approve <sha256>` requires `OPENAI_API_KEY` and the digest of the file as it stands on disk. A changed file is refused. Repeating the command never uploads or starts a batch twice once its reference is saved.
3. **Check and retrieve.** `… status <job>`, then `… retrieve <job>`. Answers are saved locally before the remote files are deleted.
4. **Retry.** `… retry <job>` puts failed, expired and missing directions in a new file with its own digest and approval.
5. **Publish.** `… publish <job>` checks every answer, writes `review.md` and an immutable release, then moves `current.json`. If nothing passes, the previous release stays.

If a crash falls between a service accepting a batch and our saving its reference, submitting again could start a second batch. Look at the service's batch list first in that case.

`node scripts/editorial.ts demo` rebuilds the fictional collection from [handwritten answers](../tests/fixtures/demo-curation.json) through the same packet, checks and release code.

## What a packet contains

A direction holds 13–32 candidates in the current libraries. Weak candidates stay in so that the curator has something to reject.

| Included | Never included |
| --- | --- |
| Artist, song and album names | Listener names, accounts and local IDs |
| Up to five reasons per candidate, with short IDs and a strong, moderate or weak level | Plays, shares, ranks and scores |
| Familiar artists marked core, regular or occasional | Dates, times and individual listens |
| MusicBrainz tags, origin and first active year | Catalog identifiers |
| Up to four starting points | Listening levels for anyone outside the pair |

Artists appear alphabetically so the order does not reveal our ranking. Each reason is marked as a public reference, listening evidence or an inference.

**A packet is still personal.** The artists and levels describe two people's taste. One request file also lets the service see that several directions share a recipient. Song examples come from music someone in the group has played. Removing names does not make a taste profile anonymous.

## What the curator must return

The [contract](../src/editorial/contract.ts) uses a strict JSON schema. Each pick has a category, headline, short description, starting point, familiar artists, evidence IDs, confidence, limitations, a private rationale and a list of claims marked documented or interpretation. Rejections carry a reason.

A schema guarantees shape, not truth. Local checks hold back a pick when it

- cites a candidate, reason, artist or starting point outside its packet
- calls something a musical connection without a documented relationship, or rests only on weak evidence
- includes a name or number that the packet lacks
- says someone has never heard an artist
- uses stock phrases, links or markup, or runs too long.

The checks cannot judge a description of sound. They also miss a false claim made only from known names. That is why sound is labelled as interpretation and `review.md` exists. The name check is strict and can hold back a harmless word such as a nationality.

## Comparing the curator with the automatic picks

Both start from the same candidates. `review.md` lists the automatic picks, marks those the curator kept, and shows its reasons, rejections and held-back drafts. Fluent writing is not evidence of a better choice. Before adopting a release, compare several contrasting pairs on relevance, novelty, specificity, variety, evidence and starting point, ideally without knowing which list is which.

The fictional example shows both sides.

- **Better.** The curator drops Lower Concourse and Paper Lighthouse, which rest on one session player and one shared genre. The automatic shelf includes Paper Lighthouse.
- **Overconfident.** “Brian Eno produced it” and “It sold 40,000 copies” read well. The tests confirm that both are held back.

These answers were written by hand. They show the format and the checks, not a model's quality.

## Versions and reuse

A release records the source history digest, identity generation, catalog snapshot and fingerprint, ListenBrainz dataset version, ranking, packet, prompt and output versions, service, model and time. The app compares all sources and rules with the open history and ignores a release that differs in any of them. The server also checks the file's SHA-256.

A later run reuses a direction when its packet, rules, service and model are unchanged. Only changed directions go into the new file.

## Services and cost

`CurationBackend` in [editorial-backend.ts](../scripts/editorial-backend.ts) has five operations: encode, submit, poll, retrieve and remove. Packets, checks and releases know nothing about the service, so another batch provider or a local model can be added there.

The first backend uses the [OpenAI Batch API](https://developers.openai.com/api/docs/guides/batch), at half the standard price with a 24-hour window. We propose `gpt-6.2-sol`. [Prices](https://developers.openai.com/api/docs/pricing) were read on 2026-12-25.

| Model | Expected | At the output limit |
| --- | --- | --- |
| gpt-6.3-astra | $7.10 | $11.30 |
| **gpt-6.2-sol** | **$1.77** | **$2.82** |
| gpt-6.1-terra | $0.89 | $1.41 |
| gpt-6-luna | $0.09 | $0.14 |

This covers 30 requests in a 1.49 MB file, about 424,000 input tokens and 270,000 output tokens. Input is estimated from characters. Output assumes 9,000 tokens per direction including hidden reasoning, which we have not measured. The limit is 16,000. A retry costs extra for the directions it repeats.

OpenAI [states](https://developers.openai.com/api/docs/guides/your-data) that API data is not used for training by default. Abuse-monitoring logs can last 30 days, and batch files remain until deleted. We delete the input and output files after saving the answers. Batch does not qualify for zero data retention.
