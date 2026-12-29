// Rehydrate only the reviewed release. No requests and no recipient names in the queue.
import { join } from 'node:path'
import { collection } from '../src/analytics/compare.ts'
import type { Side } from '../src/analytics/compare.ts'
import { initialQuery } from '../src/app/query.ts'
import type { Release } from '../src/editorial/contract.ts'
import { matchesSource } from '../src/editorial/contract.ts'
import { restoreResearch } from '../src/editorial/research.ts'
import { bindingsFor, current, sha256, write } from './editorial.ts'
import { output } from './files.ts'
import { preparedResearch } from './research.ts'

type Row = { credit: string; title: string; release_group_mbid: string; lead: number; shelf: number }
export function releasedCovers(release: Release, { history, overlay, digest, covers }: Awaited<ReturnType<typeof preparedResearch>>) {
  const { source_history_sha256, generation_id, snapshot_id, catalog_fingerprint, similarity_version } = bindingsFor(overlay, digest, '', '')
  if (!matchesSource(release, { source_history_sha256, generation_id, snapshot_id, catalog_fingerprint, similarity_version }))
    throw Error('Stale release')
  const sides = new Map<string, Side>()
  function side(id: string) {
    const person = history.listeners.find(l => l.id === id)
    if (!person) throw Error('Unknown listener')
    if (!sides.has(id)) sides.set(id, collection(history, overlay, initialQuery(history, person)))
    return sides.get(id)!
  }
  const rows = new Map<string, Row>()
  let picks = 0, ready = 0
  for (const d of release.directions) {
    const a = side(d.recipient), b = d.friend === null ? null : side(d.friend)
    for (const [i, note] of d.picks.entries()) {
      const item = restoreResearch(a, b, overlay, note)
      if (!item) throw Error('Unverified pick in release')
      picks++
      const { group, credit, title } = item.albums[0].fact
      if (covers.has(group)) { ready++; continue }
      const row = rows.get(group) ?? { credit, title, release_group_mbid: group, lead: 0, shelf: 0 }
      if (row.title !== title || row.credit !== credit) throw Error('Conflicting release group')
      if (i === 0) row.lead++
      else row.shelf++
      rows.set(group, row)
    }
  }
  const albums = [...rows.values()].sort((a,b) => b.lead - a.lead)
  return { source_history_sha256, release_id: release.release_id, picks, ready, albums }
}

if (import.meta.main) {
  const root = join(output, 'recommendations'), release = current(root)
  if (!release || release.release_id !== process.argv[2]) throw Error('Specify the active release ID')
  const queue = releasedCovers(release, await preparedResearch())
  const text = JSON.stringify(queue, null, 2)
  const digest = sha256(text)
  write(join(root, 'queues', digest + '.json'), text)
  console.log({ picks: queue.picks, ready: queue.ready, missingGroups: queue.albums.length, digest })
}
