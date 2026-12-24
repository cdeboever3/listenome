import { test } from 'node:test'
import assert from 'node:assert/strict'
import { civilKey, DAY_MS } from '../src/analytics/calendar.ts'
import { listeningInsights, selectedInsight } from '../src/analytics/insights.ts'
import { listeningIndex } from '../src/analytics/listeningIndex.ts'
import { evidenceText, insightText } from '../src/app/insightText.ts'
import type { CanonicalEvent, History, Query } from '../src/domain/model.ts'

const query: Query = {
  listenerId: 'person', timeZone: 'America/Los_Angeles', startDate: '2024-03-01', endDate: '2024-04-01',
  metric: 'duration', view: 'personal', artistId: null,
}
const anchor = '2024-03-10'
const offset = (n: number) => civilKey(Date.parse(anchor) + n * DAY_MS)
function plays(date: string, n = 1, trackId = 'a1'): CanonicalEvent[] {
  return Array.from({ length: n }, (_, i) => ({
    id: date + trackId + i, atMs: Date.parse(date.length === 10 ? date + 'T18:00Z' : date) + i * 1000,
    listenerId: 'person', trackId, accountIds: ['account'], observationIds: [], qualifies: true,
    duration: { kind: 'unknown' }, completion: 'unknown', evidence: [],
  }))
}
function history(events: CanonicalEvent[]): History {
  return {
    events, listeners: [{ id: 'person', name: 'Demo', timeZone: query.timeZone }],
    accounts: [{ listenerId: 'person', id: 'account', provider: 'spotify' }],
    artists: ['a', 'b'].map(id => ({ id, name: id })),
    albums: ['a', 'b'].map(id => ({ id, artistId: id, name: 'Album ' + id })),
    tracks: ['a1', 'a2', 'a3', 'a4', 'b1'].map(id => ({
      id, name: id, albumId: id[0], artistId: id[0], recordingId: id,
    })),
    recordings: [], imports: [], coverage: [], rules: [],
  }
}
const run = (events: CanonicalEvent[], dates = [anchor]) =>
  listeningInsights(listeningIndex(history(events), query, '2025-12-31'), dates)

test('Pacific DST, attribution and first records use all dates through today, regardless of metric', () => {
  const data = {
    ...history([...plays('2024-03-10T07:59Z'), ...plays('2024-03-10T08:00Z'),
      ...plays('2024-03-11T06:59Z'), ...plays('2024-03-11T07:00Z', 2),
      ...plays(offset(2), 2), ...plays(offset(3), 2), ...plays(offset(4), 10)]),
    rules: [{ listenerId: 'person', id: 'r', priority: 1, category: 'shared' as const, endDate: anchor }],
  }
  const index = listeningIndex(data, query, offset(3))
  assert.equal(index, listeningIndex(data, { ...query, metric: 'count' }, offset(3)))
  const result = selectedInsight(listeningInsights(index, [anchor]).years[0].exact)!
  assert.equal(result.type, 'first')
  assert.equal(result.windows[0].plays, 2)
  assert.equal(result.followUp?.days, 3)
  assert.equal(result.followUp?.plays, 6)
  assert.match(insightText(result), /Another 6 plays followed/)
  assert.equal(result.score, 95)
  const complete = listeningIndex(data, { ...query, view: 'complete' }, offset(3))
  assert.equal(complete.first.get('a'), offset(-1))
  assert.equal(selectedInsight(listeningInsights(complete, [anchor]).years[0].exact)?.type, 'artist')
})

test('return stories report elapsed days and retain gap counts in the evidence', () => {
  const events = [...plays(offset(-180)), ...plays(anchor, 2)]
  const back = selectedInsight(run(events).years[0].exact)!
  assert.equal(back.type, 'return')
  assert.equal(back.baseline?.startDate, offset(-180))
  assert.equal(insightText(back), 'The previous recorded listen was 180 days earlier.')
  assert.match(evidenceText(back.baseline!), /179 missing days/)
  assert.equal(selectedInsight(run([...events, ...plays(offset(-179))]).years[0].exact)?.type, 'artist')
  const index = listeningIndex({ ...history(events), coverage: [{
    accountId: 'account', status: 'observed', startMs: Date.parse(offset(-180)), endMs: Date.parse(offset(2)),
  }] }, query, offset(1))
  const covered = selectedInsight(listeningInsights(index, [anchor]).years[0].exact)!
  assert.equal(insightText(covered), insightText(back))
  assert.match(evidenceText(covered.baseline!), /full coverage/)
})

test('broad albums compete with unusual single-track repeats and sustained first listens', () => {
  const album = ['a1','a2','a3','a4'].flatMap(id => plays(anchor, 2, id))
  const lead = selectedInsight(run(album).years[0].exact)!
  assert.equal(lead.type, 'album')
  assert.equal(lead.distinctTracks, 4)
  assert.equal(lead.windows[0].plays, 8)
  assert.equal(selectedInsight(run(plays(anchor, 5)).years[0].exact)?.type, 'repeat')
  const follow = [1,2,3].flatMap(i => plays(offset(i), 2))
  assert.equal(selectedInsight(run([...album, ...follow]).years[0].exact)?.type, 'first')
  assert.equal(selectedInsight(run([...album, ...follow.slice(0, 4)]).years[0].exact)?.type, 'album')
  assert.equal(run([...album, ...follow]).years[0].context[0]?.reason, 'same artist')
})

test('a supported phase outranks a rise and rotation at a local peak, with stable ties', () => {
  const baseline = Array.from({ length: 20 }, (_, i) => plays(offset(-30 + i), 8, 'b1')).flat()
  const burst = [-3, -2, -1, 0, 1, 2, 3].flatMap(i => plays(offset(i), i === 0 ? 5 : 2))
  const events = [...baseline, ...plays(offset(-11), 2), ...burst, ...plays(offset(9), 1, 'b1')]
  const { context } = run(events).years[0]
  assert.deepEqual(context.map(c => c.insight.type), ['phase', 'rise', 'rotation'])
  assert.deepEqual(context.map(c => c.reason), ['selected', 'lower score', 'same artist'])
  assert.equal(context[0].insight.windows[0].days, 14)
  assert.equal(context[0].insight.windows[0].activeDays, 7)
  assert.equal(context[0].insight.baseline?.total, 180)
  assert.equal(context[1].insight.baseline?.total, 162)
  assert.equal(context[2].insight.windows[0].days, 7)
  assert.equal(run(events, [offset(1)]).years[0].context.length, 0)
  assert.ok(!run(burst).years[0].context.some(c => c.insight.type === 'phase'))
  const tie = [...plays(anchor), ...plays(anchor, 1, 'b1')]
  assert.deepEqual(run(tie), run(tie.reverse()))
  assert.equal(selectedInsight(run(tie).years[0].exact)?.artist.id, 'a')
})

test('sparse listening can explain a silent date with a wider window and a real target', () => {
  const { exact, context } = run([-14, -2, 14].flatMap(i => plays(offset(i), 2))).years[0]
  assert.equal(exact.length, 0)
  const note = selectedInsight(context)!
  assert.equal(note.type, 'rotation')
  assert.equal(note.targetDate, offset(-2))
  assert.equal(note.windows[0].days, 29)
  assert.equal(note.windows[0].partialDays, 3)
  assert.equal(run(plays(offset(-1), 20)).years[0].context.length, 0)
})

test('distinct anniversary years and seasonal windows compare pooled shares with all history', () => {
  const dates = ['2024-03-10', '2023-03-10', '2022-03-10']
  const other = plays('2021-06-01', 200, 'b1')
  const exact = run([...other, ...dates.flatMap(d => plays(d, 2))], [...dates, dates[0]])
  const anniversary = selectedInsight(exact.across)!
  assert.equal(anniversary.type, 'anniversary')
  assert.match(insightText(anniversary), /3 different calendar years/)
  const cluster = ['2024-03-09', '2023-03-10', '2022-03-11'].flatMap(d => plays(d, 4))
  const seasonal = selectedInsight(run([...other, ...cluster], dates).across)!
  assert.equal(seasonal.type, 'seasonal')
  assert.equal(seasonal.targetDate, '2024-03-09')
  assert.equal(seasonal.windows[0].endDate, '2024-03-10')
  assert.equal(run(cluster, dates).across.length, 0)
  assert.equal(run([...other, ...cluster], dates.map(d => d.slice(0,8) + '11')).across.length, 0)
})

test('context is shown once across years even when both windows meet support', () => {
  const dates = [anchor, '2023-03-10']
  const events = dates.flatMap(d => [1, 2, 3].flatMap(i => plays(d.slice(0, 8) + (10 + i), 2)))
  const result = run(events, dates)
  assert.equal(result.years[0].context[0].reason, 'selected')
  assert.equal(result.years[1].context[0].reason, 'already featured')
})
