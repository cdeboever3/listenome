import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { History, CanonicalEvent } from '../src/domain/model.ts'
import type { Overlay } from '../src/data/harmonization.ts'
import { demoOverlay, decodeOverlay } from '../src/data/harmonization.ts'
import { compareRows, collection, computePairwiseCoverageContext } from '../src/analytics/compare.ts'
import { discover } from '../src/analytics/discovery.ts'
import { initialQuery } from '../src/app/query.ts'
import { reconcile } from '../src/analytics/reconcile.ts'
import { generateLibrary } from '../src/data/synthetic.ts'

const ids = ['a', 'b', 'c', 'd', 'e', 'f']
function plays(listenerId: string, tracks: (string|null)[]): CanonicalEvent[] {
  return tracks.map((trackId,i) => ({
    listenerId, trackId, id: listenerId+i, observationIds: [], accountIds: [listenerId],
    atMs: Date.UTC(listenerId === 'x' ? 2020 : 2023, 0, 2, 7, i),
    duration: i === 0 ? { kind: 'unknown' } : i === 1 ? { kind: 'estimated', ms: 2000, method: 'catalog' }
      : { kind: 'observed', ms: 1000 }, qualifies: trackId !== 'f', completion: 'unknown', evidence: [],
  }))
}
const data: History = {
  listeners: ['x','y'].map(id => ({ id, name: id, timeZone: 'UTC' })),
  accounts: ['x','y'].map(id => ({ id, listenerId: id, provider: 'spotify' })),
  artists: ids.map(id => ({ id, name: id })),
  albums: ids.map(id => ({ id, name: id === 'd' ? 'Unknown album' : id, artistId: id })),
  tracks: ids.map(id => ({ id, name: id, artistId: id, recordingId: id, albumId: id })),
  recordings: ids.map(id => ({ id, name: id, artistId: id })),
  coverage: [], imports: [], rules: [{ id: 'rule', priority: 1, category: 'child', listenerId: 'x', trackId: 'e' }],
  events: [...plays('x',['a','b','c',null,'e','f']), ...plays('y',['d','d','d','d'])],
}
const overlay: Overlay = {
  artist: new Map([
    ['a',{ status: 'probable', key: 'shared' }], ['b',{ status: 'ambiguous', key: 'shared' }],
    ['c',{ status: 'conflicting', key: null }], ['d',{ status: 'verified', key: 'shared' }],
    ['e',{ status: 'credit', key: 'credit' }],
  ]),
  recording: new Map(ids.map(id => [id,{ status: 'probable', key: 'family' }])),
  album: new Map(ids.map(id => [id,{ status: 'verified', key: 'group' }])),
  genres: new Map([['shared',['soul','jazz']]]),
}
const x = initialQuery(data)
const y = initialQuery(data,data.listeners[1])
test('qualified play denominators survive missing identities, non-overlap and verified sensitivity', () => {
  const a = collection(data,overlay,x), b = collection(data,overlay,y)
  assert.equal(a.plays, 4)
  assert.equal(a.items.artist.get('shared')?.share,.25)
  assert.equal(a.items.artist.get('shared')?.first,'2020-01-01')
  assert.equal(a.items.genre.get('soul')?.share,.125)
  assert.equal(a.tagged,1)
  assert.deepEqual(a.coverage.artist,{probable:1,ambiguous:1,conflicting:1,unidentified:1})
  assert.equal(a.items.recording.get('family')?.plays,3)
  assert.equal(b.items.album.size,0)
  assert.deepEqual(computePairwiseCoverageContext(a,b),{overlap:null,artist:1,recording:1,album:0,genre:2})
  assert.equal(compareRows(a,b,'album','only').length,0)
  assert.equal(compareRows(a,b,'artist','right').length,1)
  assert.equal(compareRows(a,b,'artist','only').length,0)
  assert.deepEqual(compareRows(a,b,'genre','shared').map(r => r.key),['jazz','soul'])
  const strict = collection(data,overlay,x,true)
  assert.equal(strict.plays,4)
  assert.equal(strict.items.artist.size,0)
  assert.equal(strict.items.recording.size,1)
  assert.equal(collection(data,overlay,{ ...x, view:'complete' }).plays,5)
  assert.deepEqual(discover(a,b),[])
})
test('unknown duration can establish presence but cannot create a preference or a recommendation', () => {
  const a = collection(data,overlay,{...x,metric:'duration'}), b = collection(data,overlay,{...y,metric:'duration'})
  assert.equal(a.total,4000)
  assert.equal(a.missing,1)
  assert.equal(a.estimated,2000)
  assert.equal(a.items.recording.get('family')?.share,.75)
  assert.equal(a.items.artist.get('shared')?.share,null)
  assert.equal(computePairwiseCoverageContext(a,b).artist,1)
  for (const mode of ['shared','left','right','only'] as const) assert.equal(compareRows(a,b,'artist',mode).length,0)
  const none = collection(data,overlay,{...x,startDate:'2019-01-01',endDate:'2019-01-02'})
  assert.equal(none.unknownDays,1)
  assert.equal(none.quietDays,0)
  assert.equal(compareRows(none,b,'artist','only').length,0)
})
test('projection rejects incompatible sources, schema and missing local keys', () => {
  const payload: Parameters<typeof decodeOverlay>[1] = {
    provenance: { resolution_schema_version:3, snapshot_id:'snap',catalog_fingerprint:'fp',generation_id:'id',
      source_history_sha256:'hash',resolved_at_utc:'now' }, tagsLicense:'CC-BY-NC-SA-3.0', genres:[],
    artist:[],recording:[],album:[],
  }
  assert.throws(() => decodeOverlay(data,payload,'other'), /Stale/)
  assert.throws(() => decodeOverlay(data,payload,'hash'), /Incomplete/)
  payload.provenance.resolution_schema_version = 2
  assert.throws(() => decodeOverlay(data,payload,'hash'), /Stale/)
})
test('recommendations require support beyond popularity, preserve evidence and abstain on collisions', () => {
  const history = reconcile(generateLibrary()).history
  const demo = demoOverlay(history)
  const [a,b] = history.listeners.slice(0,2).map(l => collection(history,demo,initialQuery(history,l)))
  const results = discover(a,b)
  assert.deepEqual(results.map(r => [r.kind,r.artist.name]),[
    ['artist','Lower Concourse'],['deeper','Rainhouse'],['genre','Twin Circuit'],
  ])
  assert.deepEqual(discover(a,b),results)
  assert.ok(results[0].anchor?.labels.includes(results[0].genre!))
  assert.equal(results[0].here,undefined)
  assert.ok(!a.items.recording.has(results[1].recording!.key))
  assert.ok(results[1].artist.families.has(results[1].recording!.key))
  const noTags = { ...demo, genres:new Map() }
  const bare = history.listeners.slice(0,2).map(l => collection(history,noTags,initialQuery(history,l)))
  assert.deepEqual(discover(bare[0],bare[1]).map(x => x.kind), ['deeper'])
  a.unmatchedNames.add('lower concourse')
  a.unmatchedNames.add('twin circuit')
  const known = a.items.artist.get('rainhouse')!
  for (const k of b.items.artist.get('rainhouse')!.families) known.titles!.add(b.items.recording.get(k)!.name.toLowerCase())
  assert.deepEqual(discover(a,b),[])
  known.titles!.clear()
  known.localRecordings!.add('unresolved')
  assert.deepEqual(discover(a,b),[])
})
