# Listenome design direction

## Visual goal

Archive is Listenome's design system. Warm paper, Newsreader headings, DM Sans controls and horizontal navigation frame the listening data. Use original artwork and keep charts integrated with the page. The earlier Atlas prototype contributed its artist-by-time heatmap and record spotlight. Dark mode uses a warm charcoal paper, light text and the same artist colors. Controls, gridlines and tooltips use theme tokens. The header toggle remembers the explicit choice, with system appearance as the initial default.

## History, Library and On This Day

Navigation follows intent. History opens on the timeline. Library emphasizes searchable rankings and related profiles. On This Day gives years, release sleeves and artist names more space, shows recorded listening first and makes quiet years optional. Keep copy factual and grounded in recorded history.

The timeline leads with [Historical highlights](timeline.md). A compact unsmoothed area underneath shares period centers and inspection with the ribbons. Preserve a visible zero baseline, absolute scale, blank shaded gaps and a full-height pointer target per period. Stable membership and rolling shares let a short-lived favorite rise and return without a new ranking every month. A full-height stack gives names room. The Peak share preview leaves empty space around a centered stack to show the selected share of all listening. A thickness ruler replaces an absolute position axis in centered views.

Place names in coherent spans, distributing labels over time. Where peaks are narrow, anchor a colored callout at a strong observation. Omit colliding labels. Use the small key and searchable table for other artists. Highlight the whole ribbon temporarily during inspection. Keep rankings and individually scaled sparklines independent of trend smoothing. The manual picker stays with Featured artists, heatmaps and rank panels.

Rank small multiples keep common axes and full-population context while removing crossing lines. Isolated observations get dots. A top-N bump view would hide the tail of a featured artist’s career. Annual defaults can erase brief peaks, so Auto switches to weeks for short ranges and the shared interval can also be set explicitly, including quarters. There is no overlay mode.

The same square-root teal ramps apply to calendar, rhythm and artist cells. Light paper progresses from pale to deep teal, charcoal from dark to luminous teal. Select text by relative luminance. Keep zero neutral and missing values hatched. Include the numeric domain and identify row normalization explicitly.

## Musical memories

Keep the picker in reach. Use one optional cross-year observation with diary links, followed by dated stories of variable length. Place a related sleeve only where a local asset exists. Keep the exact day’s totals together and give nearby evidence a separate date range. When both refer to the same artist, one headline is enough. Let longer titles wrap and let the dated note move below the main story on narrow screens.

We considered a sleeve gallery, a year-by-year top-three list and a small artist trajectory in every entry. The local imports rarely supplied reliable album names outside the longest history. The gallery would fill with missing art, the list mixed unrelated music and the charts duplicated profile detail. The chosen layout spends that space on linked music, with full evidence behind disclosures. See [review notes](memories.md).

## Compare

[Side by side](compare.md) centers the music between mirrored shares. Keep both values visible at rest, move them above the bars on phones and preserve names when artwork is missing. First recorded days sit beside the chart. The friend’s library follows as a full-width collection with one large lead, then a grid. A jump control reaches it from the top. Covers carry the page. A title card stands in when no cover is available, and a caption names a cover from a different album. Keep category labels quiet and scores inside Why this pick. Pair-specific filters and open evidence survive a profile visit. The [design comparison](compare.md#what-connects-two-libraries) records the scatterplot, composition and genre alternatives.

## Personal Discovery

Keep the visual language of the friend collection. Give a single lead story space beside its exact cover and place the remaining stories below a thin rule. Stack the sleeve and text on phones. Keep starting points, profile links, saving and the evidence disclosure near the prose. The listener picker is enough context here. Leave date ranges, attribution switches and metrics on their analytical pages. Keep the empty state short and the recipient’s saved list accessible.

## Visualization principles

- Favor Tufte-inspired information density. Use restrained rules and ticks, direct labels where space allows, and color that carries meaning. Let the editorial layout give the chart its context.
- Give standalone analytical charts a visible title, time range, units and readable scale. Hover, touch and keyboard inspection add exact values and context. Compact ranking sparklines can omit axes when their table provides the context. Table sparklines scale to each artist’s own peak.
- Adapt tick density and temporal resolution to the selected range and available width. Preserve the selected chart resolution across widths and adjust label density to retain readability.
- Make charts readable at rest. Label units, denominators and scale domains. Align time across panels, retaining absolute totals regardless of membership.
- Give actions a visible outcome. Hover and arrows inspect, leaving clears transient feedback. Open a full calendar summary from a total, a clipped week or quarter in activity, or a diary from a day. Artist bands, heatmap rows and rank panels open profiles. Ranking rows change the adjacent spotlight and have separate profile links.
- Keep technical diagnostics in contextual Data details. Preserve visible gaps, show confirmed inactivity as zero and flag incomplete hours concisely. On profiles, use a zero-based time axis and leave unavailable artist durations as gaps.
- Use the same typography, muted labels, visible focus and restrained chart furniture across themes. Keep contextual help available without adding paragraphs to the reading path.

## Temporal drill-down

Preserve filters, scroll, focus and chart on return. Give day links accessible names with the date and value or availability. Show days outside a clipped range separately. Label the full destination span and adjacent links.

## Onboarding and contextual visualization guidance

- Place one consistent **Chart help** control near each major visualization’s heading. Give it an accessible name that identifies the chart and use the same placement and treatment across views. Keep axes, units, legends and essential coverage cues visible alongside the data.
- Use a short disclosure or panel for the default help. Start with what the chart shows and how to read it. Explain the active metric, units and denominator, any smoothing or normalization, the pointer, touch and keyboard interactions, and relevant coverage or duration limits. Update mode-specific explanations when controls change. For example, explain how the heatmap’s shared intensity scale differs from the artist-peak scale and how Other changes the denominator.
- Offer an optional, step-by-step walkthrough where explanation alone is insufficient. Use the existing chart controls or a labeled synthetic example. Let people exit at any step and restore their listening context after the walkthrough.
- Use a visible focus state, logical tab order and screen-reader-readable content. Inline help should leave focus on its trigger when opened. For a dialog, support Escape, keep focus in the dialog while open and return focus to the trigger on close. Help and walkthroughs must fit narrow screens, work without hover, respect reduced motion and use legible Archive tokens in both themes.
- Keep the first-time tour short and optional. Introduce the active product capabilities, make skip and finish actions clear, and offer a discoverable **Restart tour** action. Persist only the tour preference locally, separate from the theme and listening state.

Archive uses inline chart disclosures and a short, optional temporal walkthrough. The full application tour follows the core product workflows.

## Global interface

- Desktop-first, responsive without losing core tasks on a tablet/phone. On smaller screens prioritize controls and content; allow labeled chart pan/zoom or accessible alternate summary views for dense plots, not tiny illegible axes.
- Keep navigation, page titles and breadcrumbs consistent. Keep personal Discovery and the friend collection in Compare visually consistent.
- A persistent context bar or equivalent controls selected listener, dates (presets/custom), metric and attribution view. Support entity level/time granularity where relevant.
- Chart labels, tick fonts, tooltips, colors, margins and empty/error states use the same design tokens as the shell. Data first; avoid heavy card outlines, grid-of-KPI boilerplate or gratuitous chart descriptions.
- Consistent artist/listener palettes within a view and stable identity assignments across views. With many artists, avoid promising a unique distinguishable color for every thousands of artists. Use direct labels, selection states, opacity and markers as necessary; avoid conveying meaning through color alone.
- Support keyboard and touch equivalents for critical interactions. Provide values on demand. Never require a permanent tooltip to explain a chart.
- Avoid falsely precise "compatibility %" language: a numerical score is a selected similarity metric, not a prediction.

## Acceptance criteria for visual work

- Review a built page with synthetic datasets and 2+ real responsive viewport widths (e.g., 1440x900 and 768x1024). Also inspect mobile navigation/legend behavior. Actual browser screenshots, not fabricated mockups.
- Typography is comfortable, axes/legends fit, no unintentional overflow/clipping/overlap, sufficient contrast, visible focus, functional keyboard and touch controls.
- Changing people, date range, attribution or metric visibly updates compatible linked views and totals. No decorative nonfunctional selectors.
- Empty/gap data and long artist titles are handled gracefully. Selected artist color persists across timeline and detail. No generic dashboard-card dependency or unnecessary visual ornaments.
- Capture History, Library and On This Day with the same synthetic data at desktop, tablet and phone widths. Check that profiles preserve the originating view and shared filters.
- Verify chart help with keyboard, touch and screen-reader output. Check mode-specific explanations, focus on dismiss, and legibility in both themes at desktop and narrow widths. Walkthroughs must be skippable and restore their origin. Once the tour ships, verify persistence and restart across reloads.
