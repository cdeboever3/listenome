// Local-only audit. Never log the histories, mapped keys, labels or rankings.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { output } from './files.ts'
import { save } from './save.ts'
import { initialQuery } from '../src/app/query.ts'
import { restore } from '../src/data/snapshot.ts'
import { decodeOverlay } from '../src/data/harmonization.ts'
import { collection, computePairwiseCoverageContext, levels } from '../src/analytics/compare.ts'
import type { Side } from '../src/analytics/compare.ts'
import { candidates, discover, engineVersion, evidenceId, shortlist } from '../src/analytics/discovery.ts'
import type { Candidate } from '../src/analytics/discovery.ts'
import { discover as genreBaseline } from './genre-baseline.ts'
import { albumsWithSharedSongs } from '../src/analytics/compare.ts'
import { fold } from '../src/domain/names.ts'
import { compareIds } from '../src/analytics/events.ts'

if (realpathSync(output) !== output) throw Error('Unsafe private directory')
const start = performance.now()
const bytes = execFileSync(process.env.LISTENOME_PYTHON || 'python', ['-m', 'catalog.compare'],
  { maxBuffer: 48 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })
const projected = performance.now()
const source = readFileSync(join(output, 'history.listenome.gz'))
const history = restore(JSON.parse(gunzipSync(source).toString()))
const overlay = decodeOverlay(history, JSON.parse(gunzipSync(bytes).toString()), createHash('sha256').update(source).digest('hex'))
const decoded = performance.now()
const listeners = history.listeners.map(listener => {
  const query = initialQuery(history, listener)
  const before = performance.now()
  const side = collection(history, overlay, query)
  const elapsed = performance.now() - before
  const strict = collection(history, overlay, query, true)
  const events = history.events.filter(e => e.listenerId === listener.id && e.qualifies)
  assert.equal(history.rules.length, 0)
  assert.equal(side.plays, events.length)
  assert.equal(side.measured + side.estimated, events.reduce((sum, e) => sum + (e.duration.kind === 'unknown' ? 0 : e.duration.ms), 0))
  for (const s of [side, strict]) {
    for (const level of levels) {
      assert.equal(Object.values(s.coverage[level]).reduce((x, y) => x + y, 0), s.plays)
      assert.equal([...s.items[level].values()].reduce((x,y) => x + y.plays, 0), s.resolved[level])
    }
    assert.ok(Math.abs([...s.items.genre.values()].reduce((n, g) => n + g.plays, 0) - s.tagged) < 1e-5)
    assert.ok(Math.abs([...s.items.genre.values()].reduce((n, g) => n + g.ms, 0) - s.taggedMs) < 1)
  }
  const { items, unmatchedNames, excludedArtists, ...stats } = side
  const leading = new Set([...items.artist.values()].map(row => row.labels[0]).filter(Boolean))
  const substantial = [...items.genre.values()].filter(row => (row.share ?? 0) >= .002).length
  const multi = [...items.artist.values()].reduce((n,row) => n + (row.labels.length > 1 ? row.plays : 0), 0)
  return { side, strict, stats: { ...stats, leading: leading.size, substantial, multi,
    unmatchedNames: unmatchedNames.size, excludedArtists: excludedArtists.size, genres: items.genre.size, elapsed } }
})
const analyzed = performance.now()
const reach = overlay.context?.tagReach
const broad = (tag?: string) => !!tag && (reach?.get(tag) ?? 1) > .015
function describe(c: Candidate) {
  return { category: c.category, name: c.artist.name, key: c.key, score: c.score, rank: c.rank, novelty: c.novelty,
    plays: [c.here?.plays ?? 0, c.artist.plays], shares: [c.here?.share ?? 0, c.artist.share],
    evidence: c.evidence.map(e => ({ id: evidenceId(e), strength: e.strength, ...('anchor' in e && { anchor: e.anchor.name,
      anchorPlays: e.anchor.plays }), ...(e.kind === 'link' && { link: e.link }), ...(e.kind === 'style' && { tags: e.tags }),
      ...(e.kind === 'genre' && { shares: e.shares }), ...(e.kind === 'depth' && { songs: e.songs }) })),
    songs: c.songs.map(s => [s.name, s.key, s.plays]), tags: c.artist.labels,
    albums: c.albums.map(x => ({ title: x.fact.title, credit: x.fact.credit, year: x.fact.year, songs: x.songs, observed: !!x.observed })) }
}
// The same listener pair through each source of evidence. ListenBrainz contributes only when a cache is published.
const strategies = { links: { similarity: false, tags: false }, similarity: { links: false, tags: false },
  tags: { links: false, similarity: false }, hybrid: {} }
type Strategy = keyof typeof strategies
function direction(a: Side, b: Side) {
  const popular = [...b.items.artist.values()].sort((x,y) => y.plays - x.plays || compareIds(x.key,y.key))
  const old = genreBaseline(a, b)
  const runs = Object.fromEntries(Object.entries(strategies).map(([name, use]) =>
    [name, discover(a, b, overlay, use)])) as Record<Strategy, Candidate[]>
  for (const picks of Object.values(runs)) {
    assert.equal(new Set(picks.map(x => x.key)).size, picks.length)
    for (const c of picks) {
      assert.ok(!a.unmatchedNames.has(fold(c.artist.name)) && !a.excludedArtists.has(c.key))
      assert.ok(b.items.artist.has(c.key) && c.artist.plays >= 8)
      for (const song of c.songs) assert.ok(!a.items.recording.has(song.key) && !c.here?.titles?.has(fold(song.name)) && c.artist.families.has(song.key))
      for (const e of c.evidence) {
        if ('anchor' in e) assert.ok(a.items.artist.get(e.anchor.key)!.plays >= 5 && e.anchor.key !== c.key)
        if (e.kind === 'genre') assert.ok(!broad(e.genre))
      }
    }
  }
  const pool = shortlist(a, b, overlay)
  return {
    pool: pool.length, candidates: candidates(a, b, overlay).length,
    baseline: old.map(x => ({ kind: x.kind, name: x.artist.name, key: x.artist.key, genre: x.genre, broad: broad(x.genre),
      anchor: x.anchor?.name, rank: popular.indexOf(x.artist) + 1, start: x.recording?.name })),
    ...Object.fromEntries(Object.entries(runs).map(([name, picks]) => [name, picks.map(describe)])) as
      Record<Strategy, ReturnType<typeof describe>[]>,
    shortlist: pool.map(describe),
  }
}
const pairs = listeners.flatMap((x,i) => listeners.slice(i+1).map((y,j) => {
  const shared = albumsWithSharedSongs(x.side, y.side, overlay)
  for (const row of shared) for (const song of row.songs) assert.ok(x.side.items.recording.has(song.key) && y.side.items.recording.has(song.key))
  return {
    listeners: [i+1,i+j+2], coverage: computePairwiseCoverageContext(x.side,y.side),
    verified: computePairwiseCoverageContext(x.strict,y.strict),
    albums: { inferred: shared.length, songs: shared.reduce((n, r) => n + r.songs.length, 0), several: shared.filter(r => r.songs.length > 1).length,
      top: shared.slice(0, 12).map(r => ({ title: r.fact.title, credit: r.fact.credit, songs: r.songs.map(s => [s.a.name, s.a.plays, s.b.plays, s.others]) })) },
    forward: direction(x.side,y.side), reverse: direction(y.side,x.side),
  }
}))
const timings = { projectionMs: projected-start, decodeMs: decoded-projected,
  collectionsMs: analyzed-decoded, pairsMs: performance.now()-analyzed, heapMiB: process.memoryUsage().heapUsed/2**20 }
save('m5-evaluation.json', JSON.stringify({ provenance: overlay.provenance, engineVersion, similarity: overlay.similarity?.version ?? null,
  timings, listeners: listeners.map(x => x.stats), pairs }, null, 2))
const directions = pairs.flatMap(p => [p.forward,p.reverse])
const range = (rows: number[]) => [Math.min(...rows), [...rows].sort((x,y) => x-y)[rows.length >> 1], Math.max(...rows)]
const summary = (rows: { key: string; rank: number }[][]) => ({ picks: rows.flat().length, perDirection: range(rows.map(x => x.length)),
  empty: rows.filter(x => !x.length).length, distinctArtists: new Set(rows.flat().map(x => x.key)).size,
  outsideTopTen: rows.flat().filter(x => x.rank > 10).length })
console.log(JSON.stringify({ engineVersion, context: !!overlay.context, similarity: overlay.similarity?.version ?? 'not acquired', timings, bytes: bytes.length,
  plays: listeners.reduce((n,x) => n + x.side.plays, 0),
  overlap: levels.map(l => [l, range(pairs.map(p => p.coverage[l]))]),
  inferredAlbums: { perPair: range(pairs.map(p => p.albums.inferred)), withSeveralSongs: range(pairs.map(p => p.albums.several)),
    sharedSongsPlaced: pairs.reduce((n,p) => n + p.albums.songs, 0) / pairs.reduce((n,p) => n + p.coverage.recording, 0) },
  baseline: { ...summary(directions.map(d => d.baseline)), restingOnBroadTag: directions.flatMap(d => d.baseline).filter(x => x.broad).length,
    withTag: directions.flatMap(d => d.baseline).filter(x => x.genre).length },
  strategies: Object.fromEntries((Object.keys(strategies) as Strategy[]).map(k => [k, { ...summary(directions.map(d => d[k])),
    categories: Object.fromEntries(['connection','similar','deeper','genre','essential'].map(c => [c, directions.flatMap(d => d[k]).filter(x => x.category === c).length])),
    alsoInBaseline: directions.reduce((n, d) => n + d[k].filter(x => d.baseline.some(y => y.key === x.key)).length, 0),
    withSong: directions.flatMap(d => d[k]).filter(x => x.songs.length).length, withAlbum: directions.flatMap(d => d[k]).filter(x => x.albums.length).length }])),
  shortlist: range(directions.map(d => d.pool)), candidates: range(directions.map(d => d.candidates)) }, null, 1))
