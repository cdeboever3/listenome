# Listenome

Explore one person's music history across services. Archive pairs a listening overview with shared timeline views, listening activity, and artist, album and track profiles. Five fictional listeners across 2015–2025 are included, with an optional local importer for Spotify and Last.fm. The demo runs independently of every private file.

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
- **Overview** aligns total-listening bars and a featured-artist streamgraph. The vertical annotation gives the featured set’s share across the selected range. **Include Other** adds the remaining listening to the ribbons.
- **History** offers the artist heatmap, streamgraph and full-population artist ranks in weekly, monthly or yearly periods. Pin a period to carry it between charts. Set the automatic featured count, search for any artist and check or uncheck individual artists in **Choose featured artists**. Switch the heatmap between absolute intensity and each artist’s peak, or adjust stream smoothing.
- Choose a listener, a date preset or exact local dates, **Plays / Hours**, and **Personal / Complete**. **Listening activity** shows monthly and yearly totals, daily listening in a month and listening by local weekday and hour. **Data details** explains gaps and how time is measured or estimated.
- Focus a chart artist for a spotlight. Use the profile arrow beside an artist or **View artist profile** for a dedicated history, peak periods, albums and tracks. History rankings also link to album and track profiles. Browser Back restores the prior view and filters. Synthetic links restore filters on reload. Private profiles and filters stay in the current browser session’s memory.
- Inspect chart periods with the pointer or arrow keys. Pin with Enter or a tap, then choose **Open period**. Year summaries link to monthly activity and a full-year heatmap. Month calendars link to daily diaries. Move between adjacent periods or use the breadcrumbs to change scale. Weeks open a list of days included in the plotted range.
- Daily diaries show local timestamps, hourly activity, and top artists, albums and tracks. Year and month summaries show first observations within available history. **On This Day** compares any calendar date across years, defaults to Pacific today, and handles February 29 through leap years. Calendar summaries and attribution use America/Los_Angeles.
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

Stop a manual preview before the synthetic Chromium suite on port 4173. It writes ignored synthetic captures to `screenshots/`, including desktop, tablet, and phone views and dark-mode previews. The optional final command needs the private import and runs a separate Chromium check on port 4193 without screenshots or traces. It reports timings, heap, errors and blocked requests, including a [temporal workload](docs/imports.md#m4-performance-sample).

See [analysis and storage](docs/architecture.md), [import results](docs/imports.md), [design questions](docs/design.md) and the [roadmap](docs/roadmap.md). M4 is implemented. M5 covers People and discovery. Sharing and deployment require separate approval.
