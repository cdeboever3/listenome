import { test } from 'node:test'
import assert from 'node:assert/strict'
import { collection } from '../src/analytics/compare.ts'
import type { Side } from '../src/analytics/compare.ts'
import { candidates, discover, evidenceId, isSeasonal, linkStrength, shelfFloor, shortlist, slightLink, specificReach } from '../src/analytics/discovery.ts'
import type { Candidate, Evidence } from '../src/analytics/discovery.ts'
import { reconcile } from '../src/analytics/reconcile.ts'
import { evidenceText, headline, linkText, reasons, songTitle } from '../src/app/discoveryText.ts'
import { initialQuery } from '../src/app/query.ts'
import type { Link } from '../src/data/context.ts'
import { demoOverlay } from '../src/data/harmonization.ts'
import type { Overlay } from '../src/data/harmonization.ts'
import { closeness, decodeSimilarity } from '../src/data/context.ts'
import { generateLibrary } from '../src/data/synthetic.ts'

const history = reconcile(generateLibrary()).history
const demo = demoOverlay(history)
const pair = (overlay: Overlay) => history.listeners.slice(0,2).map(l => collection(history,overlay,initialQuery(history,l)))

test('every suggestion rests on evidence from both libraries', () => {
  const [a,b] = pair(demo), picks = discover(a,b,demo)
  assert.deepEqual(picks, discover(a,b,demo))
  assert.deepEqual(new Set(picks.map(p => p.category)), new Set(['connection','similar','essential']))
  for (const p of picks) {
    assert.ok(b.items.artist.has(p.key))
    assert.ok(p.songs.length || p.albums.length)
    // An essential may carry a faint clue, never a reason strong enough to lead with.
    assert.equal(p.category !== 'essential', p.evidence.some(e => e.strength >= .15 && !(e.kind === 'link' && e.slight)))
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
  assert.ok(!kinds({ tags: false }).has('style'))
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
    examples: [null,'Song'], roles: null, begin: null, end: null, early: true, detail: null, ...changes })
  assert.ok(linkStrength(link({})) > linkStrength(link({ reach: 26 })) * 3)
  assert.ok(linkStrength(link({})) > linkStrength(link({ songs: [0,1] })))
  assert.ok(linkStrength(link({ kind: 'member', songs: [0,0] })) > linkStrength(link({ kind: 'played' })))
})
test('wording states the documented fact and nothing more', () => {
  const [a,b] = pair(demo), picks = discover(a,b,demo)
  const name = (key: string) => a.items.artist.get(key)?.name ?? b.items.artist.get(key)?.name ?? '?'
  const pier = picks.find(p => p.key === 'hollow-pier')!
  assert.equal(headline(pier,name,'Rowan'), 'Tessa Maro connects this to Night Ferry')
  assert.equal(evidenceText(pier.evidence[0],pier,name,'Mira','Rowan'), 'Tessa Maro has been a member of both Hollow Pier (from 2010) and Night Ferry (from 2013).')
  const essential = picks.find(p => p.category === 'essential')!
  assert.match(reasons(essential,name,'Mira','Rowan').join(' '), /no strong musical link/)
  assert.equal(linkText({ kind: 'wrote', from: 'x', to: 'y', via: null, reach: 1, songs: [0,1], examples: [null,'Tune'], roles: null, begin: null, end: null, early: true, detail: null },
    key => key.toUpperCase()), 'X has a writing credit on “Tune”, recorded by Y.')
  assert.equal(songTitle('Tune - 2016 Remaster'), 'Tune')
  assert.equal(songTitle('Tune - Live'), 'Tune - Live')
  assert.equal(new Set(pier.evidence.map(evidenceId)).size, pier.evidence.length)
})

const find = (overlay: Overlay, key: string, reverse = false) => {
  const [a,b] = pair(overlay)
  return (reverse ? candidates(b,a,overlay) : candidates(a,b,overlay)).find(c => c.key === key)
}
const near = (edges: [string,string,number,number|null,number|null][], audience: [string,number][] = []) =>
  decodeSimilarity({ version: 'test', algorithm: 'test', edges, audience })
test('one shared tag never joins two artists, however famous both are', () => {
  // Twin Circuit and Miro Lane share only "electronic". One broad tag must never be enough.
  const bare: Overlay = { ...demo, similarity: undefined, context: { ...demo.context!, links: new Map() } }
  const pick = find(bare,'twin-circuit')
  assert.ok(!pick?.evidence.some(e => e.kind === 'style' && e.anchor.key === 'miro-lane'))
})
test('a slight credit needs other support before it can lead', () => {
  const slight = (extra?: Overlay['similarity']): Overlay => ({ ...demo, genres: new Map(), similarity: extra, context: { ...demo.context!,
    links: new Map([...demo.context!.links].map(([key,links]) => [key, links.map(l => l.via === 'Tessa Maro'
      ? { ...l, kind: 'shared-played' as const, songs: [1,1] as const, reach: 1 } : l)])) } })
  assert.ok(!discover(...pair(slight()) as [Side,Side], slight()).some(p => p.key === 'hollow-pier' && p.category !== 'essential'))
  const agreed = find(slight(near([['hollow-pier','night-ferry',50,3,4]])),'hollow-pier')!
  assert.notEqual(agreed.category, 'essential')
  assert.ok(agreed.evidence.some(e => e.kind === 'link' && e.slight))
})
test('places in public listening give strength, and one-sided or missing pairs stay honest', () => {
  assert.equal(closeness(1,1), 1)
  assert.ok(closeness(1,100) < closeness(10,10))
  assert.ok(closeness(5,null) < closeness(5,5))
  const oneSided = near([['a','b',40,null,7]]).near.get('a')!.get('b')!
  assert.deepEqual([oneSided.rank,oneSided.farther,oneSided.mutual], [7,null,false])
  // Absence from a truncated list removes evidence. It never counts against an artist.
  const without = find({ ...demo, similarity: near([]) },'hollow-pier')!, bare = find({ ...demo, similarity: undefined },'hollow-pier')!
  assert.equal(without.score, bare.score)
})
test('several familiar neighbors beat one, and the most famous names step back', () => {
  const one = near([['low-tide-assembly','soft-meridian',9,20,20]])
  const two = near([['low-tide-assembly','soft-meridian',9,20,20],['glass-orchard','low-tide-assembly',9,20,20]])
  const score = (similarity: Overlay['similarity']) => find({ ...demo, similarity },'low-tide-assembly')!.score
  assert.ok(score(two) > score(one))
  assert.ok(score(near([['low-tide-assembly','soft-meridian',9,20,20]],[['low-tide-assembly',3]])) < score(one))
})
test('directions are judged separately', () => {
  assert.ok(find(demo,'hollow-pier'))
  assert.equal(find(demo,'hollow-pier',true), undefined)
  assert.ok(find(demo,'juniper-static',true))
})
test('holiday music, talking and covers do not introduce an artist', () => {
  assert.ok(isSeasonal('Santa Claus Is Coming to Town'))
  assert.ok(!isSeasonal('Joyful Noise') && !isSeasonal('Snowbound'))
  const songs = [...pair(demo)[1].items.artist.get('hollow-pier')!.families]
  const flagged = (keys: string[], flags: object): Overlay => ({ ...demo, context: { ...demo.context!,
    songFlags: new Map(keys.map(key => [key, { seasonal: false, cover: false, spoken: false, ...flags }])) } })
  assert.equal(find(flagged(songs,{ seasonal: true }),'hollow-pier'), undefined)
  assert.equal(find(flagged(songs,{ spoken: true }),'hollow-pier')!.songs.length, 0)
  const first = find(demo,'hollow-pier')!.songs[0].key
  assert.notEqual(find(flagged([first],{ cover: true }),'hollow-pier')!.songs[0].key, first)
})
test('one or two joint songs are a curiosity, and a lasting collaboration is not', () => {
  const songs = (n: number): Link => ({ kind: 'together', from: 'x', to: 'y', via: null, reach: 1, songs: [n,n],
    examples: ['Song','Song'], roles: null, begin: null, end: null, early: true, detail: null })
  assert.ok(linkStrength(songs(2)) < slightLink)
  assert.ok(linkStrength(songs(8)) > slightLink)
})
test('a guest spot is weaker than a joint record, and wording says whose song it is', () => {
  const link = (kind: Link['kind'], n = 1): Link => ({ kind, from: 'x', to: 'y', via: null, reach: 1, songs: [n,n], examples: ['Song',null],
    roles: null, begin: null, end: null, early: true, detail: { credit: 'Z feat. X & Y', main: 'Z', albums: [null,null] } })
  assert.ok(linkStrength(link('together')) > linkStrength(link('featured')) && linkStrength(link('featured')) > linkStrength(link('guests')))
  assert.ok(linkStrength(link('guests', 50)) < slightLink)
  const text = (x: Link) => linkText(x, key => key.toUpperCase())
  assert.equal(text(link('guests')), 'X and Y both appear on “Song” by Z.')
  assert.equal(text(link('featured')), '“Song” by X features Y.')
  assert.equal(text(link('featured', 3)), '“Song” by X features Y. They share credit on other songs too.')
  assert.ok(isSeasonal('What Child Is This/The Holly And The Ivy - Medley') && isSeasonal('Hark! The Herald Angels Sing'))
})
test('a short shelf beats a full one, while the curator still sees weaker entries', () => {
  const [a,b] = pair(demo), picks = discover(a,b,demo)
  assert.ok(picks.every(p => p.category === 'essential' || p.score >= shelfFloor))
  assert.ok(picks.filter(p => p.category === 'essential').length <= 1)
  assert.ok(shortlist(a,b,demo).some(p => p.score < shelfFloor))
})
test('music the recipient hears only in December leads nowhere', () => {
  const leads = (side: Side, b: Side) => candidates(side,b,demo).some(c => c.evidence.some(e => 'anchor' in e && e.anchor.name === 'Night Ferry'))
  const [a,b] = pair(demo)
  assert.ok(leads(a,b))
  const ferry = [...a.items.artist.values()].find(x => x.name === 'Night Ferry')!
  for (const key of ferry.families) a.items.recording.set(key, { ...a.items.recording.get(key)!, name: 'Silent Night' })
  assert.ok(!leads(a,b))
  assert.ok(isSeasonal('Season’s Greetings') && isSeasonal('Home for the Holidays') && !isSeasonal('Four Seasons'))
})
test('similarity wording gives a place and never a frequency', () => {
  const a = { key: 'a', name: 'Glass Orchard' }, b = { key: 'b', name: 'Soft Meridian' }
  const text = (rank: number) => evidenceText({ kind: 'similarity', anchor: b, strength: .5, neighbor: { rank, farther: null, strength: .5, score: 1, mutual: false } } as unknown as Evidence,
    { artist: a } as unknown as Candidate, k => k, 'A', 'B')
  assert.equal(text(4), 'Public ListenBrainz sessions place Glass Orchard close to Soft Meridian.')
  assert.equal(text(80), 'Public ListenBrainz sessions place Glass Orchard in the wider neighborhood of Soft Meridian.')
})

test('several slight associations can make a shelf without a close neighbor', () => {
  const [a,b] = pair(demo)
  const similarity = near([...a.items.artist.keys()].slice(1,7).map((k,i) => ['lower-concourse',k,100,66+i,null]))
  const item = discover(a,b,{ ...demo, similarity }).find(c => c.key === 'lower-concourse')!
  assert.match(headline(item, k => k, 'demo'), /neighbor/)
})
