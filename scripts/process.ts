import { ledger, project, save } from './save.ts'
import { readFileSync } from 'node:fs'
import { documents, mappingPath, raw, validateMapping, type Mapping } from './files.ts'
import { importDocuments } from '../src/ingest/adapters.ts'
import { resolveCatalog } from '../src/ingest/identity.ts'
import { reconcile } from '../src/analytics/reconcile.ts'
import { diagnostics } from './diagnose.ts'
import type { History, Library } from '../src/domain/model.ts'

export async function processData() {
  const mapping: Mapping = JSON.parse(readFileSync(mappingPath, 'utf8'))
  const unmapped = validateMapping(raw, mapping)
  const start = performance.now()
  const result = await importDocuments(documents(raw, mapping))
  const parsingMs = Math.round(performance.now() - start)
  console.log({
    unmapped,
    parsingMs,
    files: result.imports.length,
    rows: result.observations.length,
    duplicates: result.duplicateFiles,
    copyRows: result.duplicateRows,
    ignored: result.ignoredFiles,
    rejected: result.rejected,
  })
  const parts: History[] = []
  const all = []
  for (const listener of mapping.listeners) {
    const accounts = mapping.accounts
      .filter((a) => a.listenerId === listener.id)
      .map(({ id, provider, listenerId }) => ({ id, provider, listenerId }))
    const ids = new Set(accounts.map((a) => a.id))
    const inputs = result.observations.filter((o) => ids.has(o.accountId))
    if (!inputs.length) throw Error('No listening rows for a mapped listener')
    const t = performance.now()
    const { counts, ...resolved } = resolveCatalog(inputs, listener.id)
    const u = performance.now()
    const library: Library = {
      ...resolved,
      listeners: [listener],
      accounts,
      imports: result.imports.filter((b) => ids.has(b.accountId)),
      rules: [],
      coverage: [],
    }
    const { history: base, candidates } = reconcile(library)
    const trackArtists = new Map(library.tracks.map((t) => [t.id, t.artistId]))
    const plays = new Map<string, number>()
    for (const e of base.events) {
      const id = e.trackId && trackArtists.get(e.trackId)
      if (e.qualifies && id) plays.set(id, (plays.get(id) ?? 0) + 1)
    }
    const history: History = {
      ...base,
      artists: base.artists
        .map((a) => ({ ...a, ownerId: listener.id }))
        .sort((a, b) => (plays.get(b.id) ?? 0) - (plays.get(a.id) ?? 0) || a.id.localeCompare(b.id)),
    }
    const v = performance.now()
    const diagnostic = {
      ...diagnostics(history, resolved.observations, candidates),
      identity: counts,
      resolveMs: Math.round(u - t),
      reconcileMs: Math.round(v - u),
    }
    all.push(diagnostic)
    console.log(
      parts.length === 0
        ? diagnostic
        : {
            rows: diagnostic.raw,
            canonical: diagnostic.canonical,
            plays: diagnostic.plays,
            artists: diagnostic.artists,
          },
    )
    parts.push(history)
    await ledger(parts.length, history, resolved.observations, candidates)
  }
  const bytes = project(parts)
  const summary = {
    unmapped,
    parsingMs,
    files: result.imports.length,
    rows: result.observations.length,
    duplicateFiles: result.duplicateFiles,
    duplicateRows: result.duplicateRows,
    ignored: result.ignoredFiles,
    rejected: result.rejected,
    listeners: all,
    canonical: all.reduce((sum, d) => sum + d.canonical, 0),
    plays: all.reduce((sum, d) => sum + d.plays, 0),
    resolveMs: all.reduce((sum, d) => sum + d.resolveMs, 0),
    reconcileMs: all.reduce((sum, d) => sum + d.reconcileMs, 0),
    bytes,
    totalMs: Math.round(performance.now() - start),
    peakRssKiB: process.resourceUsage().maxRSS,
  }
  save('diagnostics.json', JSON.stringify(summary, null, 2) + '\n')
  console.log({
    bytes,
    totalMs: summary.totalMs,
    canonical: summary.canonical,
    plays: summary.plays,
    peakRssKiB: summary.peakRssKiB,
  })
}
