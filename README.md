# Listenome

Explore music histories across services. Archive brings together History, Library, On This Day, Compare and Discovery. Five fictional listeners across 2015–2025 are included, with an optional local importer for Spotify and Last.fm. The demo runs independently of every private file.

## Run locally

From the `listenome/` repository use Node **26.5.0** and npm **11.17.0**. With nvm, run `nvm install` and `nvm use` first. Check `node --version` and `npm --version`. If needed, run `npm install --global npm@11.17.0` in that Node environment.

```sh
npm ci
npm run dev
```

Open [Listenome](http://127.0.0.1:5173/). Local development opens the prepared `../listenome-private/history.listenome.gz` at startup when available. **Use demo** switches the current session to fictional data. Open [the demo directly](http://127.0.0.1:5173/?demo=1) to keep it selected across reloads of that URL.

For static output in `dist/`, run `npm run build`, then `npm run preview` and visit [the production preview](http://127.0.0.1:4173/), which starts with fictional data.

## Import authorized histories on this Mac

1. Keep originals outside the repository in `../listenome-data/spotify/<account>/` or `../listenome-data/lastfm/<account>/`. Nested folders, JSON and ZIP copies are supported. See [accepted inputs](docs/imports.md).
2. Run `npm run map`. It creates `../listenome-private/accounts.json` once. Subsequent runs validate the existing file and count unmapped directories. Each new proposal starts with one separate listener per folder.
3. Review that private file. Set listener `name` and review the IANA `timeZone`, which defaults to `America/Los_Angeles` for new mappings. Link confirmed accounts by assigning the same `listenerId` to both account entries and removing the unused listener. Keep account IDs stable. Put the default listener first. For a later folder, add an account with a unique ID, provider, provider-relative path such as `spotify/example` in `directory`, and a valid listener ID. Leave uncertain associations separate.
4. Run `npm run import`. This rebuilds the private ledgers, browser file and aggregate diagnostics from the mapped originals. Check counts and rejections in `../listenome-private/diagnostics.json`. Repeat after changing the mapping or exports.
5. Open or reload the local development app. For manual loading, choose **Open history** and select **`../listenome-private/history.listenome.gz`**.

The dev server streams the prepared snapshot to same-origin requests on a loopback-only listener with caching disabled. A missing snapshot starts the demo. The file picker appears on loopback hosts, including the local production preview. The browser keeps the opened snapshot in memory. Private files contain all mapped histories and are unencrypted. Keep both sibling folders private and outside Git, static assets, screenshots and shared logs. Single-listener exploration and imports need no Python environment. All browsing works offline.

### Update an existing history

A newer export can overlap older ones. Matching plays merge, so leave the old exports in place. See [how overlaps merge](docs/imports.md#newer-exports-that-overlap).

1. Copy `../listenome-private/` somewhere private as a backup. The import replaces the prepared history.
2. Put the new ZIP in the account's existing folder under `../listenome-data/`, then run `npm run import`. Compare the counts in `diagnostics.json` with the backup.
3. Compare needs new matches for the new history. In the Python environment, run these offline steps:

```sh
python -m catalog --memory-limit 4GB --max-temp-size 8GB --threads 4 resolve --all-listeners
python -m catalog musical-context
python -m catalog export-artwork-hints
node --max-old-space-size=6144 scripts/artwork-queue.ts
```

Saved recommendations and downloaded covers carry over. Curator packets and evaluations describe the old history, so prepare them again.

### Optional local artwork

Run `npm run artwork` for offline coverage. Review the [scope, cache and provider requirements](docs/artwork.md) before opting in. Only `npm run artwork -- --online --limit 25` or another explicit online batch sends artist and album identities or public IDs to MusicBrainz and Cover Art Archive. Use only with permission. No listening events, dates, frequencies or listener IDs are sent. The prepared history reads cached covers on reload. Missing covers retain the disc placeholder.

## Compare libraries

Open [Compare in the demo](http://127.0.0.1:5173/?demo=1#/compare). The header selects the listener receiving suggestions. Choose a friend with **Compare with**. Open a mirrored row for totals and profile links, or browse the collection from your friend's library. See [methodology and evaluation](docs/compare.md) and the [offline curator](docs/editorial.md).

For private comparisons, start `npm run dev` in the Python environment from `pyproject.toml` with the [validated catalog and matching resolution generation](docs/reference-catalog.md#5-reproducibility--catalog-refresh-procedures) in place. The server uses `python` from PATH or the executable specified by `LISTENOME_PYTHON`. Open the prepared history and select Compare. Reload after a catalog refresh. A stale or missing generation, a manually selected private file or a missing Python dependency leaves single-listener features available. No artwork download is required.

After each new resolution generation, run `python -m catalog musical-context` to add relationships and albums for shared songs. The optional [ListenBrainz similarity catalog](docs/similarity.md) adds public co-listening. `python -m catalog similarity` prints its plan and `--status` shows progress, both offline.

Open [Discovery in the demo](http://127.0.0.1:5173/?demo=1#/discovery) for a fictional personal collection. In the prepared app, select a listener and open **Discovery** for a collection based on their own history. **Compare** defaults to Curated when the selected direction and filters support it. Automatic remains available. Personal collections have an explicit empty state.

See [musical research](docs/music-agent.md) and [the reusable agent brief](agents/music-research.md) for scoped research, approvals, publication, cover queues and rollback. Try the read-only tools on fictional data with `echo '{"op":"profile"}' | node scripts/research.ts --demo`.

Saved recommendations live in `../listenome-private/saved-recommendations.json`. In the demo they stay in the browser.

These commands read private data and write private reports. None contacts a service.

| Command | Result |
| --- | --- |
| `python -m catalog similarity --coverage` | How much of each library the similarity catalog covers |
| `node --max-old-space-size=6144 scripts/compare.ts` | Comparison of recommendation methods |
| `node --max-old-space-size=6144 scripts/discovery-review.ts make` | A blinded review sheet |
| `node --max-old-space-size=6144 scripts/artwork-queue.ts` | Covers worth fetching, in order |
| `node scripts/fetch-queue-artwork.ts` | What a [cover download](docs/artwork.md#covers-for-suggestions) would do |
| `node --max-old-space-size=6144 scripts/editorial.ts prepare` | Curator packets and their cost |

## Explore

- Use the moon or sun button beside the listener selector to change the theme. Listenome follows the system appearance until you choose a theme, then remembers your choice in that browser.
- **History** starts on Timeline. **Historical highlights** follows a single set of locally important artists above the unsmoothed Total listening area. Thickness shows share among displayed artists. **Include Other** switches the denominator to all listening. Inspect the area for the period’s actual leaders, or a ribbon for recorded quantity and trend share.
- Use the expand icon beside Historical highlights to [explore full screen](docs/timeline.md#m48--full-screen-exploration). Search the filtered history for an artist, zoom with **+** or **−**, and pan by dragging the chart, moving the time slider or using the chevrons. **Reset** returns to the opening view. Escape or **×** returns to the overview.
- Change **Artists** to **Peak share · preview** for a centered stream showing shares of all listening. **Top artists per period** uses exact changing membership. **Featured artists** opens the manual picker and offers **Centered stream**, **100% stacked** and **Absolute** scales. The picker also controls heatmaps and rank panels. The table follows the displayed artists and shows full-range ranks.
- Auto uses weeks through 90 days and months thereafter. Choose weekly, monthly, quarterly or yearly periods explicitly at any time. Choose a listener, date preset or exact local dates, **Plays / Hours**, and **Personal / Complete**. **Listening activity** shows monthly or yearly totals, a daily calendar and local weekday and hour. **Data details** explains gaps, attribution and timing.
- **Library** searches ranked artists, albums and tracks. Select an artist row to change the spotlight and use its arrow to open a profile. Artist chart marks open profiles directly. Back restores the prior filters and position. Synthetic links can restore filters on reload. Private exploration stays in memory.
- Inspect with hover or arrow keys. Click, tap or press Enter on a total to open its full period. Weekly and quarterly totals open activity filtered to the included days. Select a calendar day for its diary. Breadcrumbs and adjacent links move through years, months and days.
- Daily diaries show local timestamps, hourly activity, and top artists, albums and tracks. Year and month summaries show first observations within available history. **On This Day** compares any calendar date across years, defaults to Pacific today, and handles February 29 through leap years. Open a dated note to see the artist over that stretch. Try January 1 for Mira Ellis to compare a recurring favorite, an album and a first recorded listen. Calendar summaries and attribution use America/Los_Angeles.
- Choose **Chart help** for interaction and scale guidance, or **Tour temporal exploration** in the footer for the optional walkthrough. Completion or dismissal stays on the device, with **Restart tour** available afterward.
- Try Mira Ellis with all years and switch to Complete to see bedtime and shared music. Imported histories start without attribution rules.

## Verify

```sh
npm run typecheck
npm run lint
npm test
npm run build
npx playwright install chromium --only-shell
npm run test:e2e
npm run benchmark
```

The synthetic Chromium suite uses its own preview on port 4183. It writes ignored synthetic captures to `screenshots/`, including desktop, tablet, and phone views and dark-mode previews. The optional final command needs the private import and runs a separate Chromium check on port 4193 without screenshots or traces. It reports timings, heap, errors and blocked requests, including a [temporal workload](docs/imports.md#m45-performance-sample).

Run `node --max-old-space-size=6144 scripts/compare.ts` with the prepared six-history generation to check all pairs. This writes sensitive examples and diagnostics to `../listenome-private/m51-evaluation.json` and prints only aggregates. Compare and Discovery browser tests use synthetic histories and write desktop, tablet and phone captures under `screenshots/` in both themes. For a research release in the approved scope, `node scripts/check-research.ts RELEASE` checks the private loopback views with outbound requests blocked, verifies cover decoding and reports aggregates only. Find the active ID with `node scripts/editorial.ts releases`.

Run `node scripts/memories.ts` for a local aggregate calendar sweep and sampled evidence checks. See the [private inspector instructions](docs/memories.md#local-review). For the optional local MusicBrainz reference catalog pipeline (`pyproject.toml`), run `pytest` from `listenome/`.

See [analysis and storage](docs/architecture.md), [import results](docs/imports.md), [reference catalog](docs/reference-catalog.md), [local artwork](docs/artwork.md), [design questions](docs/design.md) and the [roadmap](docs/roadmap.md). M4.95 (catalog-backed album artwork integration and expanded local cover coverage) is consolidated on `main`. M5 is on `milestone/m5` for product-owner review. Sharing and deployment require separate approval.
