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
import { discover } from '../src/analytics/discovery.ts'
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
function direction(a: Side, b: Side) {
  const popular = [...b.items.artist.values()].sort((x,y) => y.plays - x.plays || compareIds(x.key,y.key))
  const picks = discover(a,b)
  const baseline = popular.filter(artist => {
    const here = a.items.artist.get(artist.key)?.plays ?? 0
    return !a.unmatchedNames.has(fold(artist.name)) && artist.plays >= 8 && artist.plays / b.plays >= .001 &&
      (here <= 2 || here / a.plays <= .0005) && artist.plays / b.plays >= 4 * here / a.plays
  }).slice(0, picks.filter(x => x.kind !== 'deeper').length)
  assert.equal(new Set(picks.map(x => x.artist.key)).size, picks.length)
  return picks.map(({ kind, artist, here, recording, genre, anchor, score }) => {
    assert.ok(!a.unmatchedNames.has(fold(artist.name)))
    if (recording) assert.ok(!here?.titles?.has(fold(recording.name)) && !a.items.recording.has(recording.key) && artist.families.has(recording.key))
    if (genre) assert.ok(a.items.genre.has(genre) && b.items.genre.has(genre) && artist.labels.includes(genre))
    if (anchor) assert.ok(b.items.artist.has(anchor.key) && anchor.labels.includes(genre!))
    return { kind, inBaseline: baseline.includes(artist), localBreadth: here?.localRecordings?.size, name: artist.name, key: artist.key, score, rank: popular.indexOf(artist) + 1,
      localArtist: [here?.localId, artist.localId],
      independentWeightedPlays: genre && [a,b].map((side,i) => (side.items.genre.get(genre)?.plays ?? 0) -
        (i ? artist.plays : (here?.plays ?? 0)) / artist.labels.length),
      plays: [here?.plays ?? 0, artist.plays], shares: [here?.share ?? 0, artist.share], tags: artist.labels,
      genre, genreShares: genre && [a.items.genre.get(genre)?.share, b.items.genre.get(genre)?.share],
      bridge: anchor && [anchor.name, anchor.key, anchor.plays, b.items.artist.get(anchor.key)?.plays],
      breadth: [here?.families.size ?? 0, artist.families.size],
      recording: recording && [recording.name, recording.key, recording.plays, recording.localId] }
  })
}
const pairs = listeners.flatMap((x,i) => listeners.slice(i+1).map((y,j) => ({
  listeners: [i+1,i+j+2], coverage: computePairwiseCoverageContext(x.side,y.side),
  verified: computePairwiseCoverageContext(x.strict,y.strict),
  forward: direction(x.side,y.side), reverse: direction(y.side,x.side),
})))
const timings = { projectionMs: projected-start, decodeMs: decoded-projected,
  collectionsMs: analyzed-decoded, pairsMs: performance.now()-analyzed, heapMiB: process.memoryUsage().heapUsed/2**20 }
save('m5-evaluation.json', JSON.stringify({ provenance: overlay.provenance, timings, listeners: listeners.map(x => x.stats), pairs }, null, 2))
const directions = pairs.flatMap(p => [p.forward,p.reverse])
const suggestions = directions.flat()
const range = (rows: number[]) => [Math.min(...rows),Math.max(...rows)]
console.log({ pairs: pairs.length, timings, bytes: bytes.length,
  plays: listeners.reduce((n,x) => n + x.side.plays, 0), tagged: listeners.reduce((n,x) => n + x.side.tagged, 0),
  genreCoverage: range(listeners.map(x => x.side.tagged/x.side.plays)), genres: range(listeners.map(x => x.stats.genres)),
  leadingOnly: range(listeners.map(x => x.stats.leading)), substantial: range(listeners.map(x => x.stats.substantial)),
  multi: listeners.reduce((n,x) => n + x.stats.multi,0),
  collectionMs: range(listeners.map(x => x.stats.elapsed)),
  overlap: levels.map(l => range(pairs.map(p => p.coverage[l]))), verified: range(pairs.map(p => p.verified.artist)),
  suggestions: suggestions.length, counts: range(directions.map(x => x.length)),
  categories: ['artist','deeper','genre'].map(k => [k, directions.filter(x => x.some(y => y.kind === k)).length,
    suggestions.filter(x => x.kind === k).length]),
  withRecording: suggestions.filter(x => x.recording).length,
  outsideBaseline: suggestions.filter(x => x.kind !== 'deeper' && !x.inBaseline).length,
  changed: directions.filter(p => p.some(x => x.kind !== 'deeper' && !x.inBaseline)).length,
  outsideTopTen: suggestions.filter(x => x.kind !== 'deeper' && x.rank > 10).length,
  rare: suggestions.filter(x => x.kind !== 'deeper' && x.plays[0]).length })
