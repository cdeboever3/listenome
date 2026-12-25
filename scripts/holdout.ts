// A secondary check. Hide the end of a recipient's history, suggest from what came before, then see what they played next.
import { collection } from '../src/analytics/compare.ts'
import type { Side } from '../src/analytics/compare.ts'
import { initialQuery } from '../src/app/query.ts'
import type { Overlay } from '../src/data/harmonization.ts'
import type { History } from '../src/domain/model.ts'
import { names, strategies } from './strategies.ts'
import type { Strategy } from './strategies.ts'

const day = 86_400_000
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10)
/** Both libraries stop at the same moment, so the friend's later listening cannot leak into a suggestion. */
export function holdout(history: History, overlay: Overlay, months = 18) {
  const tally = Object.fromEntries(names.map(name => [name, { picks: 0, tried: 0, kept: 0 }])) as Record<Strategy, { picks: number; tried: number; kept: number }>
  const chance = { artists: 0, tried: 0, kept: 0 }
  let directions = 0
  for (const listener of history.listeners) {
    const full = initialQuery(history, listener), whole = collection(history, overlay, full)
    if (!whole.last) continue
    const cut = Date.parse(whole.last) - months * 30 * day
    const before = { startDate: full.startDate, endDate: iso(cut) }, after = { startDate: iso(cut + day), endDate: full.endDate }
    const past = collection(history, overlay, { ...full, ...before }), next = collection(history, overlay, { ...full, ...after })
    if (past.plays < 2000 || next.plays < 1000) continue
    const later = (key: string) => next.items.artist.get(key)?.plays ?? 0
    for (const friend of history.listeners) {
      if (friend === listener) continue
      const query = initialQuery(history, friend)
      if (query.startDate >= before.endDate) continue
      const side: Side = collection(history, overlay, { ...query, endDate: before.endDate < query.endDate ? before.endDate : query.endDate })
      if (side.plays < 1000) continue
      directions++
      for (const name of names) for (const pick of strategies[name](past, side, overlay)) {
        if (pick.candidate?.category === 'deeper') continue
        tally[name].picks++
        tally[name].tried += Number(later(pick.key) >= 1)
        tally[name].kept += Number(later(pick.key) >= 5)
      }
      for (const x of side.items.artist.values()) if (x.plays >= 8 && x.plays / side.plays >= .0005 && (past.items.artist.get(x.key)?.plays ?? 0) <= 2) {
        chance.artists++
        chance.tried += Number(later(x.key) >= 1)
        chance.kept += Number(later(x.key) >= 5)
      }
    }
  }
  return { months, directions, any: chance, strategies: tally }
}
