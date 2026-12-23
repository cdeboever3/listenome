# Historical highlights

## M4.8 — Full-screen exploration

In **History → Timeline → Historical highlights**, select the diagonal arrows beside **Include Other**. The overview stays in place behind a modal that fills the browser viewport. The two presentations share colors, metric, attribution, period boundaries, smoothing and treatment of unknown listening. The printed percentage beside the artist count always refers to the full filtered range.

![Fictional history with three-month smoothing, aligned monthly hours and time controls](exploration.png)

- Use **+** and **−** to change the number of visible periods. When zoomed, drag the ribbons horizontally, move the slider or use the chevrons. A window can be as small as one period. The aggregation chosen in History stays fixed. Smoothing uses the complete range before cropping. The total area retains its absolute scale.
- Search across ranked artists in the filtered history. Choose a result to isolate its ribbon. When necessary, the set temporarily includes that artist and the displayed denominator changes. The header flags this addition. The **Include Other** denominator always covers all listening. A dot locates a highlighted band without a label. If the selection has no activity in the window, search moves toward its strongest recorded period. Zooming in follows the strongest recorded period in view.
- Arrow keys inspect period and band. Enter or a tap opens the artist profile or calendar period. **Reset** restores the time window, artist set and opening Other setting. Escape and the close button return to the same History filters, scroll and expand control. Search and zoom stay out of routes, browser history and storage.

### Choosing the composition

I compared two production builds at 1440 × 900 using monthly Personal plays across six prepared histories. I inspected anonymized renderings of the real aggregate ribbon boundaries, label placements and total shapes from long and short histories. The renderings replaced names and omitted dates, listener details and absolute values. Screenshots of the application use fictional fixtures only.

| Composition | Longest history | One shorter history |
| --- | --- | --- |
| A · Date and navigation above the plot, larger artist set, labels up to 18 px | 67 artists, 29 labels, 28 callouts | 16 artists, 15 labels, 8 callouts |
| B · Date beside the title, time controls below totals, labels up to 21 px | 60 artists, 22 labels, 19 callouts | 14 artists, 13 labels, no callouts |

**Selected B.** A’s dense callouts obscured some of the short peaks they identified. Moving the navigation below the totals freed vertical space for the chart. In B, a name can occupy just the readable portion of a curved bin. The layout checks each quadratic boundary at both ends of the text footprint and at interior extrema. The shorter histories showed 13–17 names, most directly on the music. The longest still needs search and zoom for many artists. The 60-artist selection covered 93% of annual top-five slots in the study below, compared with 86% for the 50-artist overview. This diagnostic favors the selection algorithm and cannot measure personal recognition.

The chosen budget extends the same historical nominations by up to 28%. Extra room starts above 560 px in height, grows by 20% at 900 px and scales down proportionally below 1100 px in width. The play-count cap and available candidates still apply. The chart measures its remaining space after controls, totals and text layout. It distributes labels by peak region, tries 21, 16 and 13 px type on wider charts, and falls back to callouts at narrow peaks. Artist colors can repeat, as in the overview.

The private Chromium benchmark checked all six histories at 390, 768 and 1440 px with network monitoring. One run opened the prepared snapshot in 1.37 s, entered full screen in 116 ms and zoomed in 65 ms. No external requests or browser errors occurred. The synthetic review included desktop, tablet, 320 and 390 px phones, landscape, dark and light themes, touch emulation, keyboard inspection, short ranges, a search outside the automatic set and restoration on exit. Physical devices and screen-reader user testing remain open.

## M4.6 · Which artists tell the story of a year?

**Recommendation for review — Historical highlights.** On the longest import, the default desktop set contained 86% of annual top-five slots, up from 26% with eight lifetime favorites. A typical month had about six prominent bands. The biggest remaining challenge is identifying a brief peak on a phone.

## Compare on this Mac

Run `npm run dev`, open [History](http://127.0.0.1:5173/) and use **Timeline → Artists**. The prepared snapshot stays on loopback. For a fair comparison, keep the listener, range, aggregation, metric and smoothing the same. Try the full span and then a year you remember well. Inspect Total listening for the three actual leaders, including those outside the displayed set. Search the table for an artist who returned after a break. Selecting a row opens the spotlight. Selecting the arrow or chart ribbon opens the profile.

### A · Historical highlights

The full-height stack emphasizes changes within one historically representative set. The default share divides by the displayed artists’ combined listening. The caption gives their share of all listening over the entire range. **Include Other** restores the full denominator in each period and adds the residual, including unidentified listening. Hiding Other gives smaller bands room but can overstate how central these artists were to the listener. A thinly supported month can fill the plot, so check the area below.

![Fictional monthly totals and Historical highlights with six-month smoothing](highlights.png)

### B · Peak share

The preview prioritizes each artist’s strongest supported local share. Thickness is relative to all eligible listening, even with Other hidden. The centered silhouette expands where these artists collectively mattered most. Read the bracket as a thickness reference. A short burst can outrank a recurring favorite. In periods dominated by the long tail the stream can become too thin for names. Adding Other fills the silhouette.

![Fictional monthly totals and Peak share with three-month smoothing](peaks.png)

These M4.6 screenshots predate the M4.7 layout change and use the same fictional listener. The small fictional catalog makes the envelopes look similar. The difference is much larger in diverse imports. The two captures also illustrate the two smoothing windows.

### Existing options

**Featured artists** starts with eight range leaders and retains manual additions and exclusions. **Centered stream** follows their absolute quantities with its own thickness scale. **100% stacked** and **Absolute** retain the exact stepped views. **Top artists per period** keeps exact local rank membership and both stepped scales. The displayed table for this option is the union of period leaders, ranked on their full selected-range values. The heatmap and rank panels retain the manual set. Their shared axes and profile links already support closer inspection.

## Selection and display

- Reuse the report’s monthly evidence across chart resolutions. Break nomination runs at unavailable or silent months. Nominate up to 12 leaders per calendar year and per three- and six-month window starting each quarter or at a run boundary. Clip at the edges. Count only plays eligible for the chosen metric. Minimum local support is the integer part of the square root of range plays divided by ten, bounded to 2–8. If no artist qualifies, show up to four range leaders for sparse or new imports.
- Weight local share by eligible plays divided by plays plus minimum support. Peak share ranks by the maximum adjusted short-window share. Historical highlights starts with the highest range leader in the candidate pool. Then greedily add the largest combined score. Add the square root of adjusted peak share to the sum of inverse local ranks weighted by square-root reliability, with up to 30% extra for active months and fourfold weight for calendar years. Divide each vote by one plus the number of already selected nominees in that window. Recurring leaders collect several votes. Artists popular in the same windows have diminishing returns. This encourages time coverage without excluding two important artists with similar trajectories. Ties use ascending stable IDs.
- Start with four slots plus six and one quarter of the number of populated months, scaling the additional slots by the share outside the top five. Reduce those additional slots to 85% on tablets or 65% on phones and by another quarter at yearly resolution. Round after capping at the square root of plays. The candidate pool can run out first. This is a review heuristic. No fixed eight-artist ceiling applies.
- Auto uses weeks through 90 days, then months. Smoothing is off for yearly views, fewer than ten populated bins, less than half populated, or fewer than three plays per populated bin on average. Otherwise use three bins, rising to six at 48 populated bins. Explicit smoothing uses the active unit. Six uses seven symmetric samples with half-weight endpoints. Reweight at run edges and gaps. A period with no displayed quantities stays blank. Divide pooled quantities after smoothing so a low-volume bin has less influence. An artist’s rolling share can persist when their recorded amount is zero. Unknown duration contributes no eligible time. Inspection reports the actual amount separately from the trend.
- Stack order stays fixed. Shared quadratic edges show the trend between periods. Time gaps and silence interrupt the stack. Artist colors follow catalog IDs and repeat beyond the palette. Labels favor broad peaks and spread across the timeline. Narrow peaks can carry outlined names. The small key, transient isolation, arrows and searchable table help when a name does not fit.

## Local study

Run `node scripts/highlights.ts` against the prepared snapshot. The diagnostic uses personal plays. It counts the fraction of top-five artist slots in calendar years with at least five eligible artists occupied by selected IDs. Each eligible year counts equally, including partial years. This measures membership, not personal recognition or label visibility. The balanced method uses annual ranks as one input, so this diagnostic favors it.

| Longest history · annual top-five slots covered | 8 | 20 | 40 | 60 |
| --- | ---: | ---: | ---: | ---: |
| Range leaders | 26% | 46% | 69% | 83% |
| Peak share | 15% | 40% | 65% | 80% |
| Historical highlights | 28% | 46% | 76% | 93% |

The longest history had 176 monthly bins and over 10,000 artists. Moving from 40 to 60 increased coverage, at the cost of more artists sharing a 24-color palette. The automatic compromise was 50 at desktop width and 34 on a phone (68% coverage). The other five imports selected 12–14 artists on desktop and covered 70–100% of annual slots. Removing the first month retained 83–100% of the original selections across the six histories. Weekly and quarterly views reuse monthly evidence and the same budget at a given width. Yearly retained 77–86% with its smaller budget.

On the longest import, average turnover between adjacent populated months was 73% with exact period top eight, 60% with the selected set unsmoothed, 28% with three months and 14% with six. Turnover is half the sum of absolute changes in displayed shares, including entries and exits. With six months an average of 6.2 artists reached 5% of displayed listening in a bin. Three months gave shorter imports more distinct peaks. Six softened the rapid color changes on the longest history. These results support smoothing for overview and keeping exact controls for investigation.

Local visual review used anonymous renderings of aggregate ribbon geometry and label positions from all six histories. In the shorter imports both views showed clear changes in dominance. One strongly concentrated history kept a broad persistent band. In another, the peak view left very little room for names through quieter stretches of represented listening. The long history showed departures and returns more clearly with six months, but mobile still needs inspection or a narrower range. Only the listener can judge whether the choices match their memories. No private screenshots, traces or named examples were retained.

Synthetic Chromium review covered light and dark themes at 1440, 768 and 390 pixels, keyboard and touch, gaps, custom dates, profile return and a single-play local fixture. The production benchmark checked both automatic views across the six imports at all three widths, including overflow and label collisions. One Chromium run loaded the local snapshot in 1.40 s and switched to hours in 734 ms with no browser errors or external requests. These timings are local samples. Physical device and screen reader user testing remain open.

## Owner decision

Which view makes a remembered year easiest to recognize? Are there defining artists whose names are missing, or periods where a thin selection makes the normalized plot misleading? Compare the alternatives before promoting or removing the preview. [Listening eras](product.md#m46--recognizing-a-year-in-music) is a separate future question.
