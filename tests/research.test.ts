import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { current, rollback, write } from '../scripts/editorial.ts'
import { pair, research } from '../scripts/research.ts'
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
  for (const change of [{ group: 'night-ferry-1' }, { artist: 'absent' }, { familiar: ['absent'] }, { recipientSongs: [draft.friendSong] },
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
