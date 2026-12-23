// Aggregate by default. Explicit detail mode is local terminal output only.
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { join } from 'node:path'
import { output } from './files.ts'
import { restore } from '../src/data/snapshot.ts'
import { insightText } from '../src/app/insightText.ts'
import { analyze } from '../src/analytics/report.ts'
import { initialQuery } from '../src/app/query.ts'
import { civilDays, localDay, validMonthDay } from '../src/analytics/calendar.ts'
import { memoryAnchors } from '../src/analytics/temporal.ts'
import { listeningIndex } from '../src/analytics/listeningIndex.ts'
import { listeningInsights, selectedInsight } from '../src/analytics/insights.ts'

const history = restore(JSON.parse(gunzipSync(readFileSync(join(output, 'history.listenome.gz'))).toString()))
const [, , number, date] = process.argv
if ((date || number) && (!history.listeners[Number(number) - 1] || !date || !validMonthDay(date))) {
  throw Error('Use node scripts/memories.ts [listener-number MM-DD]')
}
const today = localDay(Date.now())
for (const [n, listener] of history.listeners.entries()) {
  if (number && n !== Number(number) - 1) continue
  const query = initialQuery(history, listener)
  const start = performance.now()
  const index = listeningIndex(history, query, today)
  const buildMs = Math.round(performance.now() - start)
  const times = []
  let audited = 0
  const selected: Record<string, number> = {}, candidates: Record<string, number> = {}
  let empty = 0, contextOnly = 0, active = 0, same = 0, partial = 0
  for (const key of date ? [date] : civilDays('2000-01-01', '2001-01-01').map(d => d.slice(5))) {
    const before = performance.now()
    const dates = memoryAnchors(history, query, key, today).map(p => p.key).filter(d => d <= today)
    const result = listeningInsights(index, dates)
    times.push(performance.now() - before)
    if (date) {
      for (const choice of [...result.across, ...result.years.flatMap(y => [...y.exact, ...y.context])]) {
        console.dir({ text: insightText(choice.insight), ...choice }, { depth: null })
      }
      continue
    }
    for (const { anchor, exact, context } of result.years) {
      const day = index.days[index.offset(anchor)]
      const lead = selectedInsight(exact), extra = selectedInsight(context)
      if (day?.plays) {
        active++
        if (day.coverage === 'partial') partial++
      } else if (extra) contextOnly++
      else empty++
      if (lead && lead.artist.id === extra?.artist.id) same++
    }
    for (const { insight, reason } of [...result.across, ...result.years.flatMap(y => [...y.exact, ...y.context])]) {
      candidates[insight.type] = (candidates[insight.type] ?? 0) + 1
      if (reason !== 'selected') continue
      selected[insight.type] = (selected[insight.type] ?? 0) + 1
      // Check the first two instances per family against independent bounded reports.
      if (selected[insight.type] > 2) continue
      for (const w of [...insight.windows, insight.followUp, insight.baseline]) {
        if (!w || w.days > 90) continue
        const report = analyze(history, { ...query, startDate: w.startDate, endDate: w.endDate })
        const { kind, id } = insight.subject
        const profile = kind === 'track' ? report.getTrackProfile(id) :
          kind === 'album' ? report.getAlbumProfile(id) : report.getArtistProfile(id)
        if (w.total !== report.count || w.plays !== (profile?.count ?? 0) ||
          w.observedDays !== report.days.filter(d => d.coverage === 'observed').length ||
          w.partialDays !== report.days.filter(d => d.coverage === 'partial').length) {
          throw Error('Memory evidence mismatch for ' + insight.type)
        }
        audited++
      }
    }
  }
  if (!date) {
    times.sort((a, b) => a - b)
    console.log({ buildMs, audited, p95Ms: +times[347].toFixed(2), active, partial, contextOnly, empty, same, selected, candidates })
  }
}
