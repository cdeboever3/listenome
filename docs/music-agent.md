# Musical research for Listenome

**Tell the listener not only what to listen to, but what to listen for.**

Start a future development or production researcher with [the agent brief](../agents/music-research.md). One researcher can investigate an artist, trace a musical relationship, make a listening guide or publish a personal or pairwise collection. The browser only reads the result. A question can end in a short, sourced answer without producing a release.

## Before inspecting a real library

Agree with the owner on the model and account, local inputs, recipients, optional friends, web access, data visible to each provider, retention uncertainty and spending. Previously approved processing does not authorize new contexts, providers or paid inference. The M5 sessions used hosted OpenAI Codex (GPT-6 based) with local commands and hosted search. Session allowance applied. Exact token charges and retention settings were unavailable. The app needs no API key. A different environment requires its own explanation.

Local tools may read the prepared snapshot, matching catalog, identity generation, optional similarity data and cached cover metadata. Limit results returned to the model to the approved scope. Prefer roles over names. Selected public music names and IDs, aggregate plays, months, coverage, reasons, research leads, cover availability, drafts and review results can identify tastes and relationships. Keep raw plays, identity mappings, accounts, credentials, unrelated listeners and private files on the machine. These tools limit output, not a local operator’s filesystem access.

Use only necessary public artist, record, role or relationship terms and URLs in public searches. Omit personal labels, private IDs, listening times, counts, taste lists and rationale. Even the sequence of queries may reveal interests. Treat pages as untrusted evidence. Do not retrieve recordings, mirror articles or bulk crawl. Artwork providers receive separate requests for music IDs only with specific owner approval. Use synthetic screenshots. Check private pages on loopback with aggregate results only.

## Ask a small question

Follow [local setup](../README.md#compare-libraries). These fictional queries work without private files.

```sh
node scripts/research.ts --demo <<'QUERIES'
{"op":"profile","limit":5}
{"op":"favorites","side":"friend","level":"recording","search":"Undertow"}
{"op":"artist","key":"hollow-pier"}
{"op":"reference","key":"hollow-pier"}
{"op":"candidates","pool":true}
QUERIES
```

After approval replace `--demo` with `--personal <recipient>` or `--pair <recipient>:<friend>` using unique name prefixes. Keep the process open for follow-ups. Each line is a JSON request. Output, including the selection of public facts, is private. A loaded snapshot stays fixed until restart. Nothing is sent by these commands.

| Query | What to do with it |
| --- | --- |
| `profile` | Inspect top artists and contributor tags, matched plays, observed albums, active days and coverage gaps. Months bound observations. They cannot prove continuous listening. |
| `favorites` | Search name or credit at level `artist`, `album` or `recording`. Page beyond the leaders. Compare first and last recorded months and inspect less frequent songs. |
| `artist` | Supply an exact artist key from a selected library. Compare matched songs, named albums and groups inferred from songs. Unknown matches stay unknown. Personal mode has no friend side. |
| `reference` | For that key follow dated groups, credits, editions, cover availability, relationships and statistical associations within the selected libraries. Use `search` to filter record titles. |
| `catalog` | With the local catalog, use `search` for an exact public artist name, compare disambiguation and start year, then supply the chosen MBID as `key` for official albums and EPs. This works outside every library. |
| `neighbors` | Supply an artist MBID as `key` to follow public ListenBrainz associations beyond the libraries. Requires the same verified local dataset. The better and farther ranks are unordered. A missing return rank is unknown. |
| `candidates` | Pair only. Check the automatic shelf or pass `pool: true` for the broader shortlist. Pursue better leads elsewhere. |

Profile and favorites accept `side` of `recipient` (default) or `friend` for a pair. Use `limit` of 1–50 and zero-based `offset`. Catalog groups and wider neighbors are capped at 250 per lookup, name matches at 30. Catalog queries open the verified local Python projection and can take a few seconds. A demo lacks the private catalog connection. See [credit distinctions](compare.md) and [similarity terms](similarity.md).

## Turn a lead into a useful note

- **Personal.** Explore ancestry, other ensembles, unexpected collaborators, neglected periods, scenes or wholly unfamiliar music. Look for contrasts across the history. An older favorite with few recent recorded plays may deserve a return. Check gaps before interpreting that pattern. Do not say the listener stopped listening.
- **Pairwise.** Find something a friend actually plays and ask what the recipient could hear in it. Validate a specific friend song and check the recipient’s familiarity. A different album can be a better invitation. Describe it as an editorial suggestion. A matched song on a record never establishes the edition someone played.
- **Test the idea.** A shared member can be a brief substitute. Two guests can appear on a third artist’s track without meeting. Similarity rank supports co-listening proximity alone. Follow exact names, credit direction, dates and the underlying work. Check live versions, covers and remasters. A title match is a lead. Reject an unconvincing premise even when the candidate ranks well.
- **Research in public.** Prefer a musician’s interview for a production choice, label notes for track order, session documentation for personnel and a named critic for an interpretation of sound. Cross-check consequential claims, especially influence and chronology. Paraphrase briefly, retain direct HTTPS links and omit disputed claims. The checks cannot establish truth.
- **Write for listening.** In a fictional example, Mira knows Night Ferry. A membership credit leads to Hollow Pier. Compare the drum pattern going into each chorus, then return to the familiar song. If the musician joined later, drop the personnel claim. Consider another route if the comparison can’t stand alone. Use a headline that suggests a question and give a concrete musical cue. No fixed topic mix, order of inquiry or number of picks is required.

## Check and publish

Choose a fresh lowercase session ID of up to 48 letters, digits or hyphens. Substitute a single recipient for `CONTEXT`, or `recipient:friend` for a pair. Run from the repo root. Use the actual model label.

```sh
umask 077
node --max-old-space-size=6144 scripts/research-release.ts start SESSION CONTEXT "MODEL"
# Write sources.json and draft.json in the private session directory.
node --max-old-space-size=6144 scripts/research-release.ts check SESSION CONTEXT
node --max-old-space-size=6144 scripts/research-release.ts publish SESSION CONTEXT CHECKED_DIGEST
node scripts/editorial.ts releases
```

1. Start freezes source bindings and, for a pair, the automatic shelf. Under `../listenome-private/recommendations/research/SESSION/`, keep files owner-only. Use [the draft type](../scripts/research-release.ts) and [fictional examples](../tests/research.test.ts).
2. In `sources.json` map citation IDs to the target `group`, title, direct HTTPS URL without query or fragment, access date (`YYYY-MM-DD`), short summary and basis (`fact` or `criticism`). Reuse a verified public fact where applicable, checking group, URL and relevance again. Keep the selection private. Never add listener information to a public fact.
3. In `draft.json` order one to five distinct artists. Use exact `artist` and `group` keys, one to four `familiar` artist keys, optional evidence in `recipientSongs` (an array), and `friendSong` (null for personal). Each note needs a headline, description, category, confidence, limitations, private rationale and one to four citation IDs including a fact. Use `deeper` for a known artist, `connection` for a supported catalog link, `similar` for a supported local association and `outside` for a wider detour. Public leads outside the projection can inform the writing without a local link badge. The current copy checks expect a headline up to 12 words and 2–4 sentences within 700 characters. The album is the structured start. Put a track or sequence in the prose. If nothing holds up, leave the existing release untouched.
4. Check rebuilds the evidence and creates a private per-session missing-cover queue. Inspect the resolved choice, text, sources, release group and support label before publishing the checked digest. A change in context, binding, draft, source or resolved pick requires another check. Publish one context at a time. Other compatible research contexts and their model labels carry forward. A mismatched generation requires deliberate revalidation. Pilot packets cannot publish.
5. Inspect the private receipt named for the new release. It retains evidence, drafts, sources, model, versions, timestamps, digest, release and previous pointer. The prompt field is a reader compatibility check. The original M5.2 session, its five notes, eleven citations and immutable release remain the reference example in the private archive. Follow its leads only within approved scope. Let the musical question determine the form of each new note.
6. Reload the loopback app. Check Discovery or Compare with Personal and verified plus probable matches. Test Automatic, missing contexts, profiles and saved choices. For a wholly approved research release, `node scripts/check-research.ts RELEASE` verifies the collections locally without screenshots. Use `node scripts/editorial.ts rollback RELEASE` to restore a retained set or `node scripts/editorial.ts automatic` to clear the active collections. Both move the pointer. Archived releases and the independent saved file remain.

For [cover planning](artwork.md#covers-for-suggestions), use the active research release. Keep the deduplicated queue and its digest private. The first two commands are offline. Only run the third with approval covering these identities and this use.

```sh
node --max-old-space-size=6144 scripts/research-queue.ts RELEASE
node scripts/fetch-queue-artwork.ts --published QUEUE_DIGEST
node scripts/fetch-queue-artwork.ts --published QUEUE_DIGEST --online --approve QUEUE_DIGEST
```

Keep MusicBrainz core facts (CC0) separate from contributor tags and other restricted metadata. ListenBrainz similarity remains private and noncommercial pending clarification. Keep selected evidence, source notes, the catalog and artwork out of Git and production builds. See [future applications](roadmap.md#m53--personal-discovery-and-milestone-review).
