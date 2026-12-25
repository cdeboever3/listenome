import { test } from 'node:test'
import assert from 'node:assert/strict'
import { collection } from '../src/analytics/compare.ts'
import { candidates, discover, evidenceId, linkStrength, shortlist, specificReach } from '../src/analytics/discovery.ts'
import { reconcile } from '../src/analytics/reconcile.ts'
import { evidenceText, headline, linkText, reasons, songTitle } from '../src/app/discoveryText.ts'
import { initialQuery } from '../src/app/query.ts'
import type { Link } from '../src/data/context.ts'
import { demoOverlay } from '../src/data/harmonization.ts'
import type { Overlay } from '../src/data/harmonization.ts'
import { generateLibrary } from '../src/data/synthetic.ts'

const history = reconcile(generateLibrary()).history
const demo = demoOverlay(history)
const pair = (overlay: Overlay) => history.listeners.slice(0,2).map(l => collection(history,overlay,initialQuery(history,l)))

test('every suggestion rests on evidence from both libraries', () => {
  const [a,b] = pair(demo), picks = discover(a,b,demo)
  assert.deepEqual(picks, discover(a,b,demo))
  assert.deepEqual(new Set(picks.map(p => p.category)), new Set(['connection','similar','genre','essential']))
  for (const p of picks) {
    assert.ok(b.items.artist.has(p.key))
    assert.ok(p.songs.length || p.albums.length)
    assert.equal(p.category === 'essential', !p.evidence.length)
    for (const song of p.songs) assert.ok(b.items.recording.has(song.key) && !a.items.recording.has(song.key))
    for (const e of p.evidence) if ('anchor' in e) assert.equal(a.items.artist.get(e.anchor.key), e.anchor)
  }
})
test('broad tags cannot create a suggestion', () => {
  const broad: Overlay = { ...demo, similarity: undefined, context: { ...demo.context!, links: new Map(),
    tagReach: new Map([...demo.context!.tagReach.keys()].map(tag => [tag, specificReach * 2])) } }
  const [a,b] = pair(broad)
  assert.ok(discover(a,b,broad).every(p => p.category === 'essential' || p.category === 'deeper'))
})
test('each source can be removed, and missing context leaves honest essentials', () => {
  const [a,b] = pair(demo)
  const kinds = (use: object) => new Set(candidates(a,b,demo,use).flatMap(c => c.evidence.map(e => e.kind)))
  assert.ok(!kinds({ links: false }).has('link'))
  assert.ok(!kinds({ similarity: false }).has('similarity'))
  assert.ok(!kinds({ tags: false }).has('style') && !kinds({ tags: false }).has('genre'))
  const bare: Overlay = { ...demo, context: undefined, similarity: undefined, genres: new Map() }
  const [c,d] = pair(bare)
  assert.ok(discover(c,d,bare).every(p => p.category === 'essential' || p.category === 'deeper'))
})
test('possible name collisions are left out', () => {
  const [a,b] = pair(demo)
  assert.ok(discover(a,b,demo).some(p => p.key === 'hollow-pier'))
  a.unmatchedNames.add('hollow pier')
  assert.ok(!shortlist(a,b,demo).some(p => p.key === 'hollow-pier'))
})
test('highly connected producers and faint credits weigh less', () => {
  const link = (changes: Partial<Link>): Link => ({ kind: 'produced', from: 'x', to: 'y', via: null, reach: 1, songs: [0,8],
    examples: [null,'Song'], roles: null, begin: null, end: null, ...changes })
  assert.ok(linkStrength(link({})) > linkStrength(link({ reach: 26 })) * 3)
  assert.ok(linkStrength(link({})) > linkStrength(link({ songs: [0,1] })))
  assert.ok(linkStrength(link({ kind: 'member', songs: [0,0] })) > linkStrength(link({ kind: 'played' })))
})
test('wording states the documented fact and nothing more', () => {
  const [a,b] = pair(demo), picks = discover(a,b,demo)
  const name = (key: string) => a.items.artist.get(key)?.name ?? b.items.artist.get(key)?.name ?? '?'
  const pier = picks.find(p => p.key === 'hollow-pier')!
  assert.equal(headline(pier,name,'Rowan'), 'Tessa Maro connects this to Night Ferry')
  assert.equal(evidenceText(pier.evidence[0],pier,name,'Mira','Rowan'), 'Tessa Maro has been a member of both Hollow Pier and Night Ferry.')
  const essential = picks.find(p => p.category === 'essential')!
  assert.match(reasons(essential,name,'Mira','Rowan').join(' '), /no strong musical link/)
  assert.equal(linkText({ kind: 'wrote', from: 'x', to: 'y', via: null, reach: 1, songs: [0,1], examples: [null,'Tune'], roles: null, begin: null, end: null },
    key => key.toUpperCase()), 'X has a writing credit on “Tune”, recorded by Y.')
  assert.equal(songTitle('Tune - 2016 Remaster'), 'Tune')
  assert.equal(songTitle('Tune - Live'), 'Tune - Live')
  assert.equal(new Set(pier.evidence.map(evidenceId)).size, pier.evidence.length)
})
