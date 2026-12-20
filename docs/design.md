# Listenome design direction

## Visual goal

A distinctive music-centered data experience: editorial typography and rhythm, discoverable music entities, and visually sophisticated graphics that are the interface itself. It should feel composed, not like charts dropped on a Bootstrap template. The main experience should be enjoyable for friends; deeper views should support careful analytical exploration.

The prior synthetic prototype was dark forest/charcoal with warm muted artist colors and record-groove motifs. Treat that as one option, not a permanent brand. The old Dash app is a functional reference only. Do not copy any commercial site's interface or use proprietary album artwork without a suitable source/permission. In early demos use intentional type, color, generated visual motifs and clearly licensed or original assets instead of relying on third-party album images. Avoid ornamental badges, decorative numbering and redundant copy.

## Archive and Atlas in M2

**Archive** opens on the flow of listening over time. Newsreader and DM Sans, warm paper, labeled ribbons and a restrained header lead into a ranked list of small multiples and a record spotlight. History shows the exact artist-by-period grid. The centered stream emphasizes eras. Use its tooltip for unsmoothed monthly values and the matrix to compare aligned periods.

**Atlas** opens on the selected artist, their illustrated sleeve, leading tracks and ranked matrix. The dark canvas uses DM Sans, persistent desktop controls in a left rail and lime navigation. Timeline reveals the same stream below the artist. Both designs share selection and query state. The active navigation position carries across concepts, so switching from the opening Archive view opens Collection.

All artwork is original geometric SVG/CSS. Colors follow synthetic catalog order or lifetime play rank within a private listener across filters. The matrix uses a per-page maximum and square-root opacity scale. Unavailable bins are transparent, known zeros faint, and partial bins underlined. Smaller screens move controls above the music and aggregate longer matrices to quarters. Keyboard focus or pointer inspection gives exact amounts. Reduced motion disables transitions. Persistent selection updates the ranking, chart and spotlight without changing the global denominator. Clear selection returns the spotlight to the leader.

Both layouts open a listener's whole mapped history. Data details discloses service spans, matching, measured and estimated hours, omitted unknown time and the meaning of partial months. Date presets follow that person's latest month. The header distinguishes local and synthetic data. The local file stays in memory only for the open session.

Large histories need different emphasis. The top eight can represent less than a tenth of listening. If the featured share starts below half, the stream shows featured artists, labels their combined share and offers **Include Other**. Other includes the long tail and unidentified plays. Search from **Browse** or the matrix. Both render at most 20 rows per page, retain ranks from the full query and promote a selected artist into the stream. Name wrapping and truncation protect chart space. Focus changes reuse totals. Repeated colors in deep catalogs make names and selection cues essential.

Run the browser suite for ignored desktop (1440 × 960), tablet (768 × 1024) and mobile (390 × 844) full-page captures in `screenshots/`. Review the same data and date range first. Which should open first, the listening story or the collection? Is a separate History tab useful, or should it be a view switch? Is seven-month smoothing too broad? Should attribution context and coverage be more prominent? Decide after testing with the prototype.

## Original exploration brief

Compare the same usable overview/history slice with consistent synthetic data and shared query state under two or three genuinely different treatments:

1. **Editorial archive** — warm ivory or deep ink page, expressive serif headings, rhythmic spacing, expansive streamgraph and direct labels, restrained nav. Make the long-range listening story the dominant composition.
2. **Record collection** — a more immersive darker canvas, album/artist identities, compact library navigation, persistent exploration controls and strong visual relationship between music and history.
3. **Analytical atlas** — crisp lighter or neutral theme, deeper filters, linked heatmap/rank views and dense but readable comparisons. Useful for exploring many artists and people.

At minimum deliver two meaningful concepts for review. Prefer a single shared working shell and theme/layout configurations over separate forks, duplicated analytics or fake screenshots. Use a clearly marked local development/design toggle or routes; retain a clean default. Ask the owner which direction to refine after comparing actual renders.

## Global interface

- Desktop-first, responsive without losing core tasks on a tablet/phone. On smaller screens prioritize controls and content; allow labeled chart pan/zoom or accessible alternate summary views for dense plots, not tiny illegible axes.
- Navigation: Overview, History, People, Discover, Library as implemented; show only functional routes or clearly label planned areas, never inert controls presented as finished.
- A persistent context bar or equivalent controls selected listener, dates (presets/custom), metric and attribution view. Support entity level/time granularity where relevant.
- Shared focus: clicking a chart/legend or search result selects an entity/time interval, shows visible selection and context, updates linked components and allows reset. Selection is not the same as silently applying a filter. Transitions should preserve visual continuity and respect reduced motion.
- Chart labels, tick fonts, tooltips, colors, margins and empty/error states use the same design tokens as the shell. Data first; avoid heavy card outlines, grid-of-KPI boilerplate or gratuitous chart descriptions.
- Consistent artist/listener palettes within a view and stable identity assignments across views. With many artists, avoid promising a unique distinguishable color for every thousands of artists. Use direct labels, selection states, opacity and markers as necessary; avoid conveying meaning through color alone.
- Real legend controls (toggle/highlight/multi-select) and contextual details. Tooltips include units, time interval, entity and missing/coverage status. Keyboard and touch equivalents for critical hover-only interactions.
- Display exactly what is measured: listening time, observed plays, normalized share, inferred/synthetic outcomes. Use visual encodings that match the metric; in a streamgraph, area/width represents intensity, not arbitrary aesthetic waves.
- Avoid falsely precise "compatibility %" language: a numerical score is a selected similarity metric, not a prediction.

## Page composition ideas

| View | Signature visual | Linked details |
| --- | --- | --- |
| Overview | Wide personal timeline / streamgraph | Listening totals, spotlight artist, period and discoveries |
| History | Artist-by-time heatmap and bump chart | Selected artist history, day/week activity, rank list, precise filter |
| People | Taste map + listener-by-artist matrix | Selected pair, shared/unique favorites, normalized comparisons |
| Discover | Curated recommendation sequence + related-artist graph later | Evidence, friend source, familiarity and artist profile |
| Library | Searchable accessible entity/event tables | Drill-down, coverage, attribution rules and preview |

Profile pages should reuse patterns and support deep links rather than force all features onto one scrolling page. Charts can navigate to profiles and reveal compact details without modal overload.

## Acceptance criteria for visual work

- Review a built page with synthetic datasets and 2+ real responsive viewport widths (e.g., 1440x900 and 768x1024). Also inspect mobile navigation/legend behavior. Actual browser screenshots, not fabricated mockups.
- Typography is comfortable, axes/legends fit, no unintentional overflow/clipping/overlap, sufficient contrast, visible focus, functional keyboard and touch controls.
- Changing people, date range, attribution or metric visibly updates compatible linked views and totals. No decorative nonfunctional selectors.
- Empty/gap data and long artist titles are handled gracefully. Selected artist color persists across timeline and detail. No generic dashboard-card dependency or unnecessary visual ornaments.
- Capture two concept renders with the same data for honest comparison. Explain chosen defaults and open design decisions; don't prematurely commit to dark vs light, typography, or exact navigation placement.
