import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { History, CanonicalEvent } from '../src/domain/model.ts'
import type { Overlay } from '../src/data/harmonization.ts'
import { decodeOverlay } from '../src/data/harmonization.ts'
import { albumsWithSharedSongs, compareRows, collection, computePairwiseCoverageContext } from '../src/analytics/compare.ts'
import { discover } from '../src/analytics/discovery.ts'
import { initialQuery } from '../src/app/query.ts'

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
  assert.deepEqual(discover(a,b,overlay),[])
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
test('albums around shared songs carry song evidence and never an album play count', () => {
  const fact = (group: string) => ({ group, title: group, credit: 'Someone', year: 2001, kind: 'Album', votes: 0, editions: 1, genres: [], seasonal: false })
  const known: Overlay = { ...overlay, context: { links: new Map(), artists: new Map(), tagReach: new Map(), artistAlbums: new Map(), songFlags: new Map(),
    songAlbums: new Map([['family',[fact('first'),fact('later')]],['elsewhere',[fact('unrelated')]]]) } }
  const a = collection(data,known,x), b = collection(data,known,y)
  // Neither side names a comparable album, yet both played one song that appears on two.
  assert.equal(compareRows(a,b,'album','shared').length,0)
  const rows = albumsWithSharedSongs(a,b,known)
  assert.deepEqual(rows.map(r => [r.fact.group,r.songs.length,r.songs[0].others]),[['first',1,1]])
  assert.deepEqual([rows[0].songs[0].a.plays,rows[0].songs[0].b.plays],[3,4])
  assert.deepEqual(Object.keys(rows[0]).sort(),['fact','score','songs'])
  assert.deepEqual(albumsWithSharedSongs(a,b,overlay),[])
})
