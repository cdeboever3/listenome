# Listenome

Explore one person's music history across services. Archive combines a listening streamgraph, artist heatmap and profiles. Five fictional listeners across 2015–2025 are included, with an optional local importer for Spotify and Last.fm. The demo runs independently of every private file.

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

The dev server streams the prepared snapshot to same-origin requests on a loopback-only listener with caching disabled. A missing snapshot starts the demo. The file picker appears on loopback hosts, including the local production preview. The browser keeps the opened snapshot in memory. Private files contain all mapped histories and are unencrypted. Keep both sibling folders private and outside Git, static assets, screenshots and shared logs. The tools require no credentials, Python, APIs or cloud services.

## Explore

- Use the moon or sun button beside the listener selector to change the theme. Listenome follows the system appearance until you choose a theme, then remembers your choice in that browser.
- **Overview** aligns unsmoothed monthly totals with the featured-artist streamgraph. The left margin shows the featured set’s share of the selected period. **History** offers an artist-by-time heatmap and a streamgraph with shared filters and artist focus. Open the spotlight’s **View artist profile** for an axis-labeled monthly listening chart and top tracks.
- Change listener, months, **Plays / Hours** or **Personal / Complete**. Open **Data details** for gaps, source spans, reconciliation and estimated time. A scrobble counts once even if its duration is unknown. Hours include estimates and omit unknown time.
- Focus an artist in the stream, legend, rankings or matrix. Use Tab, arrow keys, Enter or Space and **Clear selection**. **Browse** opens searchable rankings. Try Mira Ellis with all years and switch to Complete to see bedtime and shared music. Imported histories start without attribution rules.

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

Stop a manual preview before the synthetic Chromium suite on port 4173. It writes ignored synthetic captures to `screenshots/`, including desktop, tablet, and phone views and dark-mode previews. The optional final command needs the private import and runs a separate Chromium check on port 4193 without screenshots or traces. It reports timings, heap, errors and blocked requests.

See [analysis and storage](docs/architecture.md), [import results](docs/imports.md), [design questions](docs/design.md) and the [roadmap](docs/roadmap.md). Local review and reversible curation are proposed next. Sharing and deployment require separate approval.
