import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { current, rollback, write } from '../scripts/editorial.ts'
import { pair, personal, research } from '../scripts/research.ts'
import { releasedCovers } from '../scripts/research-queue.ts'
import { matchesSource } from '../src/editorial/contract.ts'
import { coverQueue, publishResearch, sessionFor, validate } from '../scripts/research-release.ts'
import type { Draft } from '../scripts/research-release.ts'
import { reconcile } from '../src/analytics/reconcile.ts'
import { demoOverlay } from '../src/data/harmonization.ts'
import { generateLibrary } from '../src/data/synthetic.ts'
import { restoreResearch, validSource } from '../src/editorial/research.ts'
import { discover } from '../src/analytics/discovery.ts'

const history = reconcile(generateLibrary()).history
const overlay = demoOverlay(history)
const data = { ...pair(history, overlay, 'mira:rowan'), digest: 'demo' }
const { recipient: a, friend: b } = data
const session = sessionFor(data, 'fictional')
const draft: Draft = {
  artist: 'hollow-pier', group: 'hollow-pier-2', familiar: ['night-ferry'], friendSong: 'recording-hollow-pier-1-1', recipientSongs: [],
  category: 'connection', headline: 'Follow the drummer', description: 'Listen for Tessa Maro here. Compare the ending with Night Ferry.',
  citations: ['band'], confidence: 'medium', limitations: 'The session date is unknown.', rationale: 'An alternate entry point.',
}
const source = { group: draft.group, title: 'Band interview', summary: 'Tessa Maro played drums for both groups.',
  basis: 'fact' as const, url: 'https://example.org/interview', accessed: '2026-12-26' }
const sources = { band: source }

test('queries isolate the chosen pair, report coverage and leave collection totals and identities intact', () => {
  const before = [a, b].map(s => [s.plays, ...s.items.artist.keys()])
  const profile = research(data, { op: 'profile', limit: 1, side: 'friend' })
  assert.ok('artists' in profile && profile.artists)
  assert.equal(profile.artists.length, 1)
  assert.equal(profile.artists[0].plays, Math.max(...[...b.items.artist.values()].map(x => x.plays)))
  assert.equal(profile.coverage.plays, b.plays)
  const automatic = research(data, { op: 'candidates' })
  assert.deepEqual(automatic.rows?.map(x => x.key), discover(a, b, overlay).map(x => x.key))
  const detail = research(data, { op: 'artist', key: draft.artist, limit: 1 })
  assert.ok(detail.recipient && detail.friend)
  assert.equal(detail.recipient.matched, null)
  assert.equal(detail.friend.matched?.plays, b.items.artist.get(draft.artist)!.plays)
  assert.equal(detail.friend.songs?.[0].key, draft.friendSong)
  assert.ok(detail.friend.observedAlbums?.length && detail.friend.inferredGroups?.length)
  const ref = research(data, { op: 'reference', key: draft.artist })
  assert.ok(ref.relationships?.some(x => x.kind === 'shared-member'))
  assert.doesNotMatch(JSON.stringify(ref.relationships), /"reach"|"songs"|"detail"|"examples"/)
  const near = research(data, { op: 'reference', key: 'low-tide-assembly' })
  assert.ok(near.associations?.some(x => x.rank === 2 && x.farther === 5))
  const rows = research(data, { op: 'favorites', level: 'recording', search: 'Undertow Waltz', side: 'friend' })
  assert.ok(rows.rows?.some(x => x.key === draft.friendSong))
  assert.doesNotMatch(JSON.stringify([profile, detail, ref]), /mira-ellis|rowan-vale|listenerId|localId|accountId/)
  assert.throws(() => pair(history, overlay, 'mira:mira'))
  assert.throws(() => research(data, { op: 'profile', side: 'other' as 'friend' }))
  assert.throws(() => research(data, { op: 'favorites', limit: 51 }))
  const isolated = { ...a, items: { ...a.items, artist: new Map() } }
  assert.throws(() => research({ ...data, recipient: isolated, friend: isolated }, { op: 'artist', key: draft.artist }))
  const missing = research({ ...data, overlay: { ...overlay, context: undefined } }, { op: 'reference', key: draft.artist })
  assert.ok(missing.releases?.length === 0 && !missing.musicBrainz)
  assert.deepEqual([a, b].map(s => [s.plays, ...s.items.artist.keys()]), before)
})

test('research can choose outside the automatic pool, but requires its own exact evidence and filter scope', () => {
  const limited = { ...data, friend: { ...b, plays: 90 } }
  assert.deepEqual(discover(a, limited.friend, overlay), [])
  const { direction } = validate(limited, session, [draft], sources)
  const note = direction.picks[0]
  const queue = coverQueue(limited, direction)
  assert.equal(queue.input_sha256, direction.input_sha256)
  assert.deepEqual(queue.albums.map(row => [row.release_group_mbid, row.lead]), [[draft.group, 1]])
  assert.deepEqual(coverQueue({ ...limited, covers: new Set([draft.group]) }, direction).albums, [])
  assert.equal(note.research?.sources[0].url, source.url)
  assert.equal(restoreResearch(a, limited.friend, overlay, note)?.albums[0].fact.group, draft.group)
  assert.equal(restoreResearch({ ...a, verifiedArtists: true }, b, overlay, note), null)
  assert.equal(restoreResearch(a, b, { ...overlay, context: undefined }, note), null)
  assert.equal(restoreResearch(a, b, overlay, { ...note, start: { ...note.start, title: 'Other' } }), null)
  assert.throws(() => validate({ ...data, digest: 'changed' }, session, [draft], sources))
  assert.throws(() => validate({ ...data, recipient: b, friend: a }, session, [draft], sources))
  for (const change of [{ group: 'night-ferry-1' }, { artist: 'absent' }, { familiar: ['absent'] }, { recipientSongs: [draft.friendSong!] },
    { friendSong: 'unknown' }, { citations: [] }, { citations: ['missing'] }, { headline: '<b>Markup</b>' },
    { description: 'You have never heard this. Try it.' }, { description: 'You would like Brian Eno. Try it.' }])
    assert.throws(() => validate(data, session, [{ ...draft, ...change }], sources))
  for (const url of ['javascript:alert(1)', 'http://example.org/page', 'https://user@example.org/page', 'https://example.org/?private=1'])
    assert.equal(validSource({ ...source, url }), false)
  assert.equal(validSource({ ...source, accessed: '2026-02-30' }), false)
  assert.throws(() => validate(data, session, [{ ...draft, citations: ['band', 'other'] }], { ...sources, other: source }))
  assert.throws(() => validate(data, session, [draft], { band: { ...source, group: 'another' } }))
  assert.throws(() => validate(data, session, [draft, draft], sources))
})

test('a failed or changed draft leaves the release alone, and rollback retains sources', t => {
  const root = mkdtempSync(join(tmpdir(), 'listenome-test-'))
  t.after(() => rmSync(root, { recursive: true }))
  const put = (file: string, body: unknown) => write(join(root, 'research', 'test', file + '.json'), JSON.stringify(body))
  put('session', session)
  put('draft', [draft])
  put('sources', sources)
  const publish = (digest?: string) => publishResearch(root, 'test', data, digest)
  const hash = publish().digest!
  assert.equal(current(root), null)
  const first = publish(hash).release!
  put('draft', [{ ...draft, headline: 'Alternate' }])
  assert.throws(() => publish(hash))
  assert.equal(current(root)?.release_id, first)
  const second = publish(publish().digest!).release
  assert.notEqual(second, first)
  put('sources', {})
  assert.throws(() => publish(hash))
  assert.equal(current(root)?.release_id, second)
  assert.equal(rollback(root, first).directions[0].picks[0].research?.sources[0].summary, source.summary)
})

const solo = { ...personal(history, overlay, 'mira'), digest: 'demo',
  records: [{ artist: 'unheard', name: 'Wind Table', group: 'wind', title: 'Lines', year: 2001, kind: 'Album', credit: 'Wind Table' }] }
const ownSession = sessionFor(solo, 'music researcher')
const ownDraft: Draft = {
  ...draft, artist: 'unheard', group: 'wind', friendSong: null, category: 'outside',
  recipientSongs: ['recording-night-ferry-2-1'], headline: 'Inside the piano',
  description: 'Play “Passenger in Blue” by Night Ferry again. Follow the kick drum into the piano strokes of Wind Table.',
}
const ownSources = { band: { ...source, group: 'wind', summary: 'Wind Table recorded Lines inside a piano factory.' } }

test('personal research has only one side and can choose beyond the entire archive', () => {
  assert.equal(ownSession.context.friend, null)
  assert.deepEqual(ownSession.automatic, [])
  assert.throws(() => personal(history, overlay, 'mira:rowan'))
  assert.throws(() => research(solo, { op: 'profile', side: 'friend' }))
  assert.throws(() => research(solo, { op: 'candidates' }))
  assert.throws(() => research(solo, { op: 'artist', key: draft.artist }))
  assert.equal(research(solo, { op: 'artist', key: 'night-ferry' }).friend, null)
  assert.doesNotMatch(JSON.stringify(research(solo, { op: 'reference', key: 'night-ferry' })), /hollow-pier|rowan-vale/)
  const note = validate(solo, ownSession, [ownDraft], ownSources).direction.picks[0]
  assert.equal(note.start.support, 'our_suggestion')
  assert.equal(note.research?.record?.name, 'Wind Table')
  const item = restoreResearch(a, null, overlay, note)!
  assert.equal(item.artist.localId, '')
  assert.equal(item.here, undefined)
  assert.equal(item.albums[0].observed, null)
  assert.equal(restoreResearch(a, b, overlay, note), null)
  assert.equal(restoreResearch(a, null, overlay, validate(data, session, [draft], sources).direction.picks[0]), null)
  assert.throws(() => validate(data, ownSession, [ownDraft], ownSources))
  for (const change of [{ friendSong: draft.friendSong }, { familiar: [draft.artist] }, { group: 'unknown' },
    { recipientSongs: [draft.friendSong!] }, { category: 'deeper' as const }])
    assert.throws(() => validate(solo, ownSession, [{ ...ownDraft, ...change }], ownSources))
})

test('publication replaces only the named context, retains provenance and rolls back the entire set', t => {
  const root = mkdtempSync(join(tmpdir(), 'listenome-contexts-'))
  t.after(() => rmSync(root, { recursive: true }))
  const put = (id: string, file: string, body: unknown) => write(join(root, 'research', id, file + '.json'), JSON.stringify(body))
  for (const [id, ctx, d, refs] of [['pair', session, draft, sources], ['solo', ownSession, ownDraft, ownSources]] as const) {
    put(id, 'session', ctx)
    put(id, 'draft', [d])
    put(id, 'sources', refs)
  }
  const publish = (id: string, ctx: typeof data | typeof solo) =>
    publishResearch(root, id, ctx, publishResearch(root, id, ctx).digest!).release!
  const first = publish('pair', data), second = publish('solo', solo)
  const both = current(root)!
  assert.deepEqual(both.directions.map(d => [d.friend, d.researcher]), [[b.query.listenerId,'fictional'],[null,'music researcher']])
  const input = { history, overlay, digest: 'demo', covers: new Set<string>() }
  assert.equal(releasedCovers(both, input).albums.length, 2)
  const more = { ...both, directions: [...both.directions, { ...both.directions[0], recipient: history.listeners[2].id }] }
  const queue = releasedCovers(more, input)
  assert.equal(queue.picks, 3)
  assert.equal(queue.albums.length, 2)
  assert.equal(queue.albums[0].lead, 2)
  assert.equal(releasedCovers(more, { ...input, covers: new Set([draft.group]) }).ready, 2)
  assert.throws(() => releasedCovers(more, { ...input, digest: 'stale' }))
  assert.doesNotMatch(JSON.stringify(queue), /mira-ellis|rowan-vale|inez-marsh|listenerId|recipient|friendSong/)
  const wrong = structuredClone(more)
  wrong.directions[2].picks[0].familiar = ['missing']
  assert.throws(() => releasedCovers(wrong, input))
  const binding = { source_history_sha256: 'demo', generation_id: 'demo', snapshot_id: 'demo',
    catalog_fingerprint: 'demo', similarity_version: overlay.similarity!.version }
  assert.ok(matchesSource(both, binding))
  for (const directions of [[both.directions[0], both.directions[0]], [{ ...both.directions[0], friend: null }],
    [{ ...both.directions[1], friend: b.query.listenerId }], [{ ...both.directions[0], friend: a.query.listenerId }]])
    assert.equal(matchesSource({ ...both, directions }, binding), false)
  put('solo', 'draft', [{ ...ownDraft, headline: 'A different angle' }])
  publish('solo', solo)
  assert.deepEqual(current(root)!.directions[0], both.directions[0])
  assert.equal(current(root)!.directions.length, 2)
  assert.equal(rollback(root, first).directions.length, 1)
  assert.deepEqual(rollback(root, second), both)
})
