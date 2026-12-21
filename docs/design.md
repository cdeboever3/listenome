# Listenome design direction

## Visual goal

Archive is Listenome's design system. Warm paper, Newsreader headings, DM Sans controls and horizontal navigation frame the listening data. Use original artwork and keep charts integrated with the page. The earlier Atlas prototype contributed its artist-by-time heatmap and record spotlight. Dark mode uses a warm charcoal paper, light text and the same artist colors. Controls, gridlines and tooltips use theme tokens. The header toggle remembers the explicit choice, with system appearance as the initial default.

## Overview, History and artist profiles

**Overview** leads with a labeled streamgraph, ranked small multiples and an artist spotlight. The streamgraph shares its time axis and inspection cursor with a compact bar panel. Bars show unsmoothed totals for the active filters, including listening outside the featured artists. The ribbons preserve their range-based smoothing. Tooltips report unsmoothed values. Use the pointer or arrow keys to inspect both panels and click the bars or press Enter on the totals panel to pin a month. **History** defaults to the artist-by-time heatmap and also offers the streamgraph. Add monthly ranking trajectories to the same visualization control when rank data and interactions are ready.

Overview, History and profiles share the listener, date range, metric and attribution filters. The two History visualizations also share artist focus. Changing charts preserves those values and keeps the same denominator. Artist colors follow catalog order for demo listeners and lifetime play rank for each imported listener.

The heatmap uses thin rules, aligned periods and per-page square-root intensity scaling. Zero values are faint, unavailable values are transparent and partial periods are underlined. Narrow layouts aggregate long histories into quarters. Pointer, touch and arrow keys reveal exact cell values. Search and paging retain the rank from the full query.

The spotlight opens a dedicated in-app artist profile. It pairs the illustrated sleeve, share, first and peak months and track ranking with a monthly listening chart. Profiles show up to 20 tracks and keep the active filters. Returning to Overview or History restores the prior chart and selection.

Data details discloses coverage, provenance and measured and estimated time. The stream starts with featured artists. Its left margin shows their combined share of total listening for the current filters and featured set. Use **Include Other** to add a ribbon for the remaining listening. Other includes the long tail and unidentified plays. Search from the heatmap or **Browse** in the rankings, with up to 20 artists per page. Selecting a lower-ranked artist promotes it into the stream.

## Visualization principles

- Favor Tufte-inspired information density. Use restrained rules and ticks, direct labels where space allows, and color that carries meaning. Let the editorial layout give the chart its context.
- Give standalone analytical charts a visible title, time range, units and readable scale. Hover, touch and keyboard inspection add exact values and context. Compact ranking sparklines can omit axes when their table provides the context. Rank trends scale to each artist's own peak.
- Adapt tick density and temporal resolution to the selected range and available width. Preserve monthly detail in the profile, with sparse calendar-year labels on long ranges. The heatmap can group months into quarters on narrow screens.
- Identify absolute quantities, proportions and normalized values explicitly. Total bars and profile charts use absolute values. The stream's featured share describes the whole selected period, and the heatmap's intensity scale is relative to the artists on the current page.
- Align time scales across related panels so the same date occupies the same horizontal position. The Overview bars and ribbons share monthly boundaries and an inspection cursor.
- Show observed zeros at the baseline and keep unavailable periods as gaps. Mark partial coverage where it affects interpretation. Hours can include estimated listening time. Disclose estimates and unknown durations near the chart and separate measured from estimated time in detail views.
- Use the same typography, muted labels and coverage cues in both themes. Integrate charts into the page flow with editorial spacing and light rules.

The artist profile uses a zero-based area chart with unsmoothed monthly values. It shows the selected date range and the metric above the plot. Inspect a month to see its value and coverage. In Hours, the tooltip shows the measured and estimated portions when estimates contribute and identifies plays with unknown duration. An artist-month with only unknown durations stays unavailable even if other artists have recorded durations in that month.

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
| History | Artist-by-time heatmap and streamgraph, with monthly ranking trajectories planned | Selected artist history and period values |
| People | Taste map + listener-by-artist matrix | Selected pair, shared/unique favorites, normalized comparisons |
| Discover | Curated recommendation sequence + related-artist graph later | Evidence, friend source, familiarity and artist profile |
| Library | Searchable accessible entity/event tables | Drill-down, coverage, attribution rules and preview |

When adding profile routes, reuse the profile content and preserve the originating chart context.

## Acceptance criteria for visual work

- Review a built page with synthetic datasets and 2+ real responsive viewport widths (e.g., 1440x900 and 768x1024). Also inspect mobile navigation/legend behavior. Actual browser screenshots, not fabricated mockups.
- Typography is comfortable, axes/legends fit, no unintentional overflow/clipping/overlap, sufficient contrast, visible focus, functional keyboard and touch controls.
- Changing people, date range, attribution or metric visibly updates compatible linked views and totals. No decorative nonfunctional selectors.
- Empty/gap data and long artist titles are handled gracefully. Selected artist color persists across timeline and detail. No generic dashboard-card dependency or unnecessary visual ornaments.
- Capture Overview and History with the same synthetic data at desktop, tablet and phone widths. Check that profiles preserve the originating view and shared filters.
