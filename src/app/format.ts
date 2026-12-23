import type { Query } from '../domain/model.ts'

export const sources = { spotify: 'Spotify', lastfm: 'Last.fm' }
export const count = (n: number) => n.toLocaleString('en-US')
export const unit = (metric: Query['metric']) => (metric === 'duration' ? 'hours' : 'plays')
export function amount(value: number | null, metric: Query['metric']) {
  if (value === null) return 'Unavailable'
  if (metric === 'count') return count(value)
  if (value > 0 && value < 180_000) return '<0.1'
  return (value / 3_600_000).toLocaleString('en-US', { maximumFractionDigits: 1 })
}
export const percent = (share: number | null) => (share === null ? '—' : share > 0 && share < 0.0005 ? '<0.1%' : (share * 100).toFixed(1) + '%')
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

// Dark and light annotation ink is selected against the artist's fill, which
// remains consistent across themes.
export function ribbonLabelColor(fill: string) {
  const luminance = [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
    const channel = Number.parseInt(fill.slice(1 + i * 2, 3 + i * 2), 16) / 255
    const linear = channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    return sum + weight * linear
  }, 0)
  return luminance > 0.179 ? '#000' : '#fff'
}

const civilDate = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
})
export const day = (key: string) => civilDate.format(new Date(key + 'T00:00:00Z'))
export const periodName = (key: string) => key.includes('-Q') ? key.slice(5) + ' ' + key.slice(0, 4) : key.length === 4 ? key : key.length === 7 ? month(key) : day(key)
