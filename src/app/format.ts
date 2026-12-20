import type { Provider, Query } from '../domain/model.ts'

export const sources = { spotify: 'Spotify', lastfm: 'Last.fm' }
export const count = (n: number) => n.toLocaleString('en-US')
export const unit = (metric: Query['metric'], provider: Provider) =>
  metric === 'duration' ? 'hours' : provider === 'spotify' ? 'plays' : 'scrobbles'
export function amount(value: number | null, metric: Query['metric']) {
  if (value === null) return 'Unavailable'
  if (metric === 'count') return count(value)
  if (value > 0 && value < 180_000) return '<0.1'
  return (value / 3_600_000).toLocaleString('en-US', { maximumFractionDigits: 1 })
}
export const percent = (share: number | null) => (share === null ? '—' : (share * 100).toFixed(1) + '%')
const date = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })
export const month = (key: string) => date.format(new Date(key.slice(0, 7) + '-01T00:00:00Z'))

// Stable catalog order maps identities to colors independently of rank and query.
const colors = [
  '#ea593e',
  '#f2a344',
  '#387e76',
  '#9c88cc',
  '#e9899b',
  '#537dcc',
  '#b0bd56',
  '#56b3b1',
  '#bb624b',
  '#7b66ac',
  '#53965b',
  '#d58545',
  '#bf598b',
  '#5694a6',
  '#939e49',
  '#bf736f',
  '#6f81b5',
  '#ae8954',
  '#9977a1',
  '#79aba0',
  '#d17c8c',
  '#668e68',
  '#c56e50',
  '#80699b',
]
export function palette(ids: string[]) {
  const map = new Map(ids.map((id, i) => [id, colors[i % colors.length]]))
  return (id: string) => map.get(id) ?? '#bcb7ac'
}
