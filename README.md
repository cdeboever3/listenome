# Listenome

Listenome is a private music-history explorer for tracing how taste changes over time. **M1 is a synthetic-only local prototype.** Five fictional listeners share an invented catalog across 2015–2025. No real accounts, uploads, credentials, API calls or backend are required.

## Run locally

From the `listenome/` repository, use Node **26.5.0** and npm **11.17.0**, as pinned in `.nvmrc` and `package.json`. With nvm, run `nvm install` and `nvm use` first. Check `node --version` and `npm --version`. If necessary, install the pinned npm in that Node environment with `npm install --global npm@11.17.0`.

```sh
npm ci
npm run dev
```

Open [Listenome locally](http://127.0.0.1:5173/). To build and review the static output in `dist/`, run `npm run build`, then `npm run preview` and visit [the production preview](http://127.0.0.1:4173/).

## Try the two designs

- **Archive** opens with a labeled artist streamgraph. Choose **History** for the ranked heatmap. **Atlas** opens with record artwork and the heatmap. Its **Timeline** returns to the stream. The header switch keeps your query.
- Choose a listener, date preset or custom months, source, personal or complete history, and plays or hours. Presets end in December 2025. Last.fm supports scrobble counts only. Overlapping accounts always appear separately.
- Select ribbons, legend entries or ranking rows to link the spotlight, tracks and artist history. Use Tab, arrow keys, Enter or Space, and Clear selection. Other opens the full ranking.
- Try Mira Ellis, Spotify, all years. Switch from Personal to Complete and select Sunroom Radio to see how bedtime plays of *Paper Moons* affect the ranking. Daytime plays remain personal. See the footer for event counts.

## Verify

```sh
npm run typecheck
npm run lint
npm test
npm run build
npx playwright install chromium --only-shell
npm run test:e2e
```

Stop any manual preview first. Playwright serves the existing build on port 4173. It writes ignored full-page screenshots to `screenshots/{archive,atlas}-{desktop,tablet,mobile}.png`. The browser suite targets Chromium. No Python environment is needed for the app or its tests.

## Privacy and next steps

Keep private exports in the **sibling** directory `../listenome-data/`, outside this repository, the development server and static output. Never copy private histories, pickle files, account identifiers or credentials into fixtures, screenshots, logs or Git. The app never reads this directory. Earlier experiments in `../../spotify-analysis/` and `../../spotify-dash-viz/` are references only.

Review the [designs](docs/design.md), [data model and analytics](docs/architecture.md), and [import findings and proposal](docs/imports.md). After design review and separate authorization, [M2](docs/roadmap.md) can start with local import previews. Curation, comparisons, recommendations and private hosting remain future work.
