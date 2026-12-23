import type { EvidenceWindow, Insight } from '../domain/insight.ts'
import { civilKey, DAY_MS, parseCivilDate } from '../analytics/calendar.ts'
import { count, day, percent } from './format.ts'

export function windowLabel(w: EvidenceWindow) {
  const last = civilKey(parseCivilDate(w.endDate) - DAY_MS)
  if (w.days === 1) return day(last)
  const first = day(w.startDate)
  return (last.slice(0, 4) === w.startDate.slice(0, 4) ? first.split(',')[0] : first) + ' – ' + day(last)
}

export function evidenceText(w: EvidenceWindow) {
  const missing = w.days - w.observedDays - w.partialDays
  const days = (n: number, status: string) => n + ' ' + status + (n === 1 ? ' day' : ' days')
  const coverage = w.days === w.observedDays ? 'full coverage' :
    [w.partialDays && days(w.partialDays, 'partial'), missing && days(missing, 'missing')].filter(Boolean).join(', ')
  const recorded = w.total ? count(w.plays) + ' of ' + count(w.total) + (w.total === 1 ? ' play' : ' plays') :
    w.observedDays === w.days ? 'Confirmed inactivity' : 'No plays recorded'
  return windowLabel(w) + ' · ' + recorded + ' · ' + coverage
}

export function insightText(insight: Insight) {
  const { type, windows, followUp, baseline, distinctTracks } = insight
  const w = windows[0]
  const fraction = count(w.plays) + ' of ' + count(w.total) + (w.total === 1 ? ' play' : ' plays')
  const years = windows.filter(row => row.plays).length
  switch (type) {
    case 'first':
      return followUp && followUp.plays >= 5 && followUp.activeDays >= 3
        ? 'First recorded listen. Another ' + count(followUp.plays) + ' plays followed over the next ' + followUp.days + ' days.'
        : 'First recorded listen in this history.'
    case 'return':
      return 'The previous recorded listen was ' + count(insight.elapsedDays!) + ' days earlier.' +
        (baseline!.observedDays < baseline!.days ? ' Coverage between listens is incomplete.' : '')
    case 'album':
      if (w.plays === w.total) return 'All ' + count(w.plays) + ' plays came from ' + distinctTracks + ' tracks on this album.'
      if (w.plays === distinctTracks) return 'You explored ' + distinctTracks + ' different tracks from this album.'
      return fraction + ' came from ' + distinctTracks + ' tracks on this album.'
    case 'repeat': return 'You played this track ' + count(w.plays) + ' times.'
    case 'artist': return w.plays === w.total ? (w.total === 1 ? 'One recorded play.' : 'All ' + count(w.total) + ' plays that day.') : fraction + ' that day.'
    case 'phase': return 'You listened on ' + w.activeDays + ' of ' + w.days + ' days. During this phase, ' +
      percent(w.plays / w.total) + ' of plays went to this artist, compared with ' + percent(baseline!.plays / baseline!.total) + ' overall.'
    case 'rotation': return 'In rotation on ' + w.activeDays + ' of ' + w.days + ' days, with ' + count(w.plays) + ' plays.'
    case 'rise': return 'Up from ' + percent(baseline!.plays / baseline!.total) + ' of plays in the preceding ' +
      baseline!.days + ' days to ' + percent(w.plays / w.total) + ' in this stretch.'
    case 'anniversary': return 'You played this artist on this date in ' + years + ' different calendar years.'
    case 'seasonal': return 'You played this artist within three days of this date across ' + years + ' annual windows.'
  }
}
