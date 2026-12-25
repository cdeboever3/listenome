// Local-only audit. Never log the histories, mapped keys, labels or rankings.
import assert from 'node:assert/strict'
import { holdout } from './holdout.ts'
import { save } from './save.ts'
import { openPrivate } from './private.ts'
import { names, strategies } from './strategies.ts'
import type { Choice, Strategy } from './strategies.ts'
import { initialQuery } from '../src/app/query.ts'
import { collection, computePairwiseCoverageContext, levels } from '../src/analytics/compare.ts'
import type { Side } from '../src/analytics/compare.ts'
import { candidates, engineVersion, evidenceId, shortlist } from '../src/analytics/discovery.ts'
import type { Candidate } from '../src/analytics/discovery.ts'
import type { Overlay } from '../src/data/harmonization.ts'
import { albumsWithSharedSongs } from '../src/analytics/compare.ts'
import { fold } from '../src/domain/names.ts'

const start = performance.now()
const { history, overlay, bytes } = openPrivate()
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
function describe(c: Candidate) {
  return { category: c.category, name: c.artist.name, key: c.key, score: c.score, rank: c.rank, novelty: c.novelty,
    plays: [c.here?.plays ?? 0, c.artist.plays], shares: [c.here?.share ?? 0, c.artist.share],
    evidence: c.evidence.map(e => ({ id: evidenceId(e), strength: e.strength, ...('anchor' in e && { anchor: e.anchor.name,
      anchorPlays: e.anchor.plays }), ...(e.kind === 'link' && { link: e.link, slight: e.slight }), ...(e.kind === 'style' && { tags: e.tags }),
      ...(e.kind === 'similarity' && { rank: e.neighbor.rank, raw: e.neighbor.score, mutual: e.neighbor.mutual }), ...(e.kind === 'depth' && { songs: e.songs }) })),
    songs: c.songs.map(s => [s.name, s.key, s.plays]), tags: c.artist.labels,
    albums: c.albums.map(x => ({ title: x.fact.title, credit: x.fact.credit, year: x.fact.year, songs: x.songs, known: x.known, observed: !!x.observed })) }
}
function check(a: Side, b: Side, c: Candidate) {
  assert.ok(!a.unmatchedNames.has(fold(c.artist.name)) && !a.excludedArtists.has(c.key))
  assert.ok(b.items.artist.has(c.key) && c.artist.plays >= 8)
  for (const song of c.songs) assert.ok(!a.items.recording.has(song.key) && !c.here?.titles?.has(fold(song.name)) && c.artist.families.has(song.key))
  for (const e of c.evidence) if ('anchor' in e) assert.ok(a.items.artist.get(e.anchor.key)!.plays >= 5 && e.anchor.key !== c.key)
  assert.ok(!c.albums.some(x => x.fact.seasonal))
}
const place = (c: Choice) => overlay.similarity?.audience.get(c.key) ?? Infinity
/** Shared leading tags between picks on one shelf. Lower means more variety. */
function redundancy(picks: Choice[]) {
  let pairs = 0, same = 0
  picks.forEach((x, i) => picks.slice(i + 1).forEach(y => {
    pairs++
    const union = new Set([...x.artist.labels, ...y.artist.labels]).size
    same += union ? x.artist.labels.filter(t => y.artist.labels.includes(t)).length / union : 0
  }))
  return pairs ? same / pairs : 0
}
function direction(a: Side, b: Side) {
  const runs = Object.fromEntries(names.map(name => [name, strategies[name](a, b, overlay)])) as Record<Strategy, Choice[]>
  for (const picks of Object.values(runs)) {
    assert.equal(new Set(picks.map(x => x.key)).size, picks.length)
    for (const c of picks) if (c.candidate) check(a, b, c.candidate)
  }
  const pool = shortlist(a, b, overlay), all = candidates(a, b, overlay)
  // Remove every other similarity pair, then all context, to see how much a shelf leans on complete metadata.
  const half = overlay.similarity && { ...overlay, similarity: { ...overlay.similarity, near: new Map([...overlay.similarity.near].map(([key, list]) =>
    [key, new Map([...list].filter(([other]) => parseInt((key < other ? key + other : other + key).replaceAll('-', '').slice(-6), 16) % 2))])) } }
  const kept = (other: Overlay) => { const set = new Set(strategies.Hybrid(a, b, other).map(x => x.key)); return runs.Hybrid.filter(x => set.has(x.key)).length }
  return {
    pool: pool.length, candidates: all.length, stable: { halfSimilarity: half ? kept(half) : null, noTags: runs['Hybrid without tags'].filter(x => runs.Hybrid.some(y => y.key === x.key)).length },
    runs: Object.fromEntries(names.map(name => [name, runs[name].map(x => ({ key: x.key, name: x.artist.name, weak: x.weak, start: x.start,
      place: overlay.similarity?.audience.get(x.key) ?? null, share: x.artist.plays / b.plays, heard: a.items.artist.get(x.key)?.plays ?? 0,
      ...(x.candidate && describe(x.candidate)) }))])),
    redundancy: Object.fromEntries(names.map(name => [name, redundancy(runs[name])])),
    famous: Object.fromEntries(names.map(name => [name, runs[name].filter(x => place(x) <= 200).length])),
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
const timings = { openMs: decoded-start, collectionsMs: analyzed-decoded, pairsMs: performance.now()-analyzed, heapMiB: process.memoryUsage().heapUsed/2**20 }
const later = holdout(history, overlay)
save('m51-evaluation.json', JSON.stringify({ provenance: overlay.provenance, engineVersion, similarity: overlay.similarity?.version ?? null,
  timings, listeners: listeners.map(x => x.stats), holdout: later, pairs }, null, 2))
const directions = pairs.flatMap(p => [p.forward,p.reverse])
const range = (rows: number[]) => [Math.min(...rows), [...rows].sort((x,y) => x-y)[rows.length >> 1], Math.max(...rows)]
const mean = (rows: number[]) => Math.round(rows.reduce((n, x) => n + x, 0) / rows.length * 1000) / 1000
const kinds = ['link', 'similarity', 'style', 'depth'] as const
const summary = (name: Strategy) => {
  const shelves = directions.map(d => d.runs[name]), picks = shelves.flat()
  const reasoned = picks.filter(x => 'evidence' in x && x.evidence) as ReturnType<typeof describe>[]
  return { picks: picks.length, perDirection: range(shelves.map(x => x.length)), distinctArtists: new Set(picks.map(x => x.key)).size,
    weakOnly: picks.filter(x => x.weak).length, widelyKnown: directions.reduce((n, d) => n + d.famous[name], 0),
    audienceMedian: range(picks.map(x => x.place ?? 1e6))[1], redundancy: mean(directions.map(d => d.redundancy[name])),
    friendShareMedian: Math.round(range(picks.map(x => x.share))[1] * 1e5) / 1e5, someRecipientPlays: picks.filter(x => x.heard).length, withStart: picks.filter(x => x.start).length,
    ...(reasoned.length && { categories: Object.fromEntries(['connection','similar','deeper','outside','essential'].map(c => [c, reasoned.filter(x => x.category === c).length])),
      supportedBy: Object.fromEntries(kinds.map(k => [k, reasoned.filter(x => x.evidence.some(e => e.id.startsWith(k) && e.strength >= .15)).length])),
      severalKinds: reasoned.filter(x => new Set(x.evidence.filter(e => e.strength >= .15).map(e => e.id.split(':')[0])).size > 1).length }) }
}
console.log(JSON.stringify({ engineVersion, context: !!overlay.context, similarity: overlay.similarity?.version ?? 'not acquired', timings, bytes,
  plays: listeners.reduce((n,x) => n + x.side.plays, 0),
  overlap: levels.map(l => [l, range(pairs.map(p => p.coverage[l]))]),
  inferredAlbums: { perPair: range(pairs.map(p => p.albums.inferred)), withSeveralSongs: range(pairs.map(p => p.albums.several)),
    sharedSongsPlaced: pairs.reduce((n,p) => n + p.albums.songs, 0) / pairs.reduce((n,p) => n + p.coverage.recording, 0) },
  strategies: Object.fromEntries(names.map(name => [name, summary(name)])),
  hybridKept: { halfSimilarity: directions.reduce((n, d) => n + (d.stable.halfSimilarity ?? 0), 0), noTags: directions.reduce((n, d) => n + d.stable.noTags, 0) },
  holdout: later,
  shortlist: range(directions.map(d => d.pool)), candidates: range(directions.map(d => d.candidates)) }, null, 1))
