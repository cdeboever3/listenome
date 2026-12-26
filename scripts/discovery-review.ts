// A private, blinded reading of suggestions. `make` pools several methods and hides which one chose each card.
// `make <name> <earlier...>` leaves out the directions of earlier reviews. `score` joins the ratings with the hidden key. Every file stays in the private directory.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { collection } from '../src/analytics/compare.ts'
import { tagsOnly } from '../src/analytics/discovery.ts'
import { reasons } from '../src/app/discoveryText.ts'
import { initialQuery } from '../src/app/query.ts'
import { output } from './files.ts'
import { openPrivate } from './private.ts'
import { save } from './save.ts'
import { names, strategies } from './strategies.ts'
import type { Strategy } from './strategies.ts'

type Card = { id: string; direction: number; artist: string; tags: readonly string[]; chosenBy: Partial<Record<Strategy, number>>; category: string | null; tagsOnly: boolean; score: number | null }
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const [command = 'make', name = 'review', ...earlier] = process.argv.slice(2)
if (![name, ...earlier].every(x => /^[a-z0-9-]+$/.test(x))) throw Error('Use a simple review name')
const file = (kind: string) => 'discovery-' + name + '-' + kind

if (command === 'make') {
  const { history, overlay } = openPrivate()
  const sides = history.listeners.map(l => collection(history, overlay, initialQuery(history, l)))
  const all = sides.flatMap(a => sides.flatMap(b => a === b ? [] : [{ a, b }]))
  // Twelve directions that give and receive evenly, fixed by hash rather than chosen by how good they look.
  const choose = (seed: string, from: typeof all) => {
    const place = (x: typeof all[number]) => hash(seed + x.a.query.listenerId + x.b.query.listenerId)
    const wanted: typeof all = []
    for (const x of [...from].sort((x, y) => place(x) < place(y) ? -1 : 1))
      if (wanted.length < 12 && wanted.filter(w => w.a === x.a).length < 2 && wanted.filter(w => w.b === x.b).length < 2) wanted.push(x)
    return wanted
  }
  // Tuning on one review needs a second one with directions it never saw.
  const seen: typeof all = []
  for (const other of earlier) seen.push(...choose(other, all.filter(x => !seen.includes(x))))
  const wanted = choose(name, all.filter(x => !seen.includes(x)))
  const cards: Card[] = [], sheet: string[] = []
  wanted.forEach(({ a, b }, direction) => {
    const pooled = new Map<string, Card & { lines: string[]; start: string | null }>()
    for (const strategy of names) strategies[strategy](a, b, overlay).forEach((pick, place) => {
      const label = (key: string) => a.items.artist.get(key)?.name ?? b.items.artist.get(key)?.name ?? '?'
      const old = pooled.get(pick.key)
      const card = old ?? { id: hash(name + direction + pick.key).slice(0, 8), direction, artist: pick.artist.name, tags: pick.artist.labels, chosenBy: {},
        category: null, tagsOnly: false, score: null, lines: [], start: null }
      card.chosenBy[strategy] = place + 1
      if (pick.candidate && (!old?.category || strategy === 'Hybrid')) Object.assign(card, { category: pick.candidate.category, tagsOnly: tagsOnly(pick.candidate), score: pick.candidate.score,
        lines: reasons(pick.candidate, label, 'the recipient', 'the friend'), start: pick.start })
      else if (!card.lines.length) card.start ??= pick.start
      pooled.set(pick.key, card)
    })
    const top = [...a.items.artist.values()].sort((x, y) => y.plays - x.plays)
    sheet.push('## Direction ' + direction, 'Core: ' + top.slice(0, 25).map(x => x.name).join(', '), 'Further down: ' + top.slice(25, 60).map(x => x.name).join(', '))
    // The method is hidden and the reason is separate, so a card is first judged on fit alone.
    for (const card of [...pooled.values()].sort((x, y) => x.id < y.id ? -1 : 1)) {
      const { lines, start, ...hidden } = card
      cards.push(hidden)
      sheet.push(card.id + ' | ' + card.artist + ' | ' + card.tags.join(', ') + ' | heard ' + (a.items.artist.get([...pooled].find(([, c]) => c === card)![0])?.plays ?? 0) +
        ' | start: ' + (start ?? '-') + (lines.length ? ' | ' + lines.join(' ') : ''))
    }
  })
  save(file('sheet.md'), sheet.join('\n'))
  save(file('key.json'), JSON.stringify(cards))
  console.log(JSON.stringify({ directions: wanted.length, cards: cards.length }))
} else {
  const cards = JSON.parse(readFileSync(join(output, file('key.json')), 'utf8')) as Card[]
  const ratings = new Map(readFileSync(join(output, file('ratings.txt')), 'utf8').split('\n').filter(x => /^[0-9a-f]{8} [0-3]/.test(x)).map(x => [x.slice(0, 8), Number(x[9])]))
  const rows = cards.flatMap(c => ratings.has(c.id) ? [{ ...c, rating: ratings.get(c.id)! }] : [])
  const measure = (list: typeof rows) => ({ rated: list.length, mean: Math.round(list.reduce((n, x) => n + x.rating, 0) / list.length * 100) / 100,
    strong: Math.round(list.filter(x => x.rating === 3).length / list.length * 100), good: Math.round(list.filter(x => x.rating >= 2).length / list.length * 100),
    poor: Math.round(list.filter(x => x.rating === 0).length / list.length * 100) })
  const by = <K extends string>(keys: K[], test: (row: typeof rows[number], key: K) => boolean) => Object.fromEntries(keys.flatMap(key => {
    const list = rows.filter(x => test(x, key))
    return list.length ? [[key, measure(list)]] : []
  }))
  const hybrid = rows.filter(x => x.chosenBy.Hybrid)
  console.log(JSON.stringify({ cards: cards.length, rated: rows.length, methods: by(names, (x, k) => !!x.chosenBy[k]),
    hybridByCategory: by([...new Set(hybrid.map(x => x.category!))], (x, k) => !!x.chosenBy.Hybrid && x.category === k),
    hybridTagsOnly: hybrid.some(x => x.tagsOnly) ? measure(hybrid.filter(x => x.tagsOnly)) : null }, null, 1))
}
