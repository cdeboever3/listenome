import type { Month, RankedArtist, Report } from '../domain/report.ts'

export interface Band {
  id: string
  name: string
  values: (number | null)[]
}

function defaultFeatured(report: Report) {
  const visible = report.artists.slice(0, 8)
  // A selected lower-ranked artist gets its own ribbon instead of being lost in Other.
  if (report.selected && !visible.includes(report.selected)) visible[7] = report.selected
  return visible
}

export function bands(report: Report, visible = defaultFeatured(report)): Band[] {
  const rows = visible.map(({ id, name, series }) => ({ id, name, values: series }))
  const remainder = report.months.map(({ value }, i) =>
    value === null ? null : value - visible.reduce((sum, row) => sum + (row.series[i] ?? 0), 0),
  )
  if (remainder.some((v) => v !== null && v > 0)) rows.push({ id: 'other', name: 'Other', values: remainder })
  return rows
}

// Centered triangular mean. Never draw across months of unknown coverage.
export function smooth(values: (number | null)[], radius: number) {
  return values.map((value, index) => {
    if (value === null) return null
    let weight = radius + 1
    let total = value * weight
    for (const direction of [-1, 1]) {
      for (let step = 1; step <= radius; step++) {
        const neighbour = values[index + direction * step]
        if (neighbour == null) break
        const contribution = radius + 1 - step
        weight += contribution
        total += neighbour * contribution
      }
    }
    return total / weight
  })
}

export function stack(rows: Band[], radius: number) {
  const layers = rows.map((row) => smooth(row.values, radius))
  const heights = layers[0]?.map((_, i) => layers.reduce((sum, layer) => sum + (layer[i] ?? 0), 0)) ?? []
  const max = Math.max(...heights, 1)
  const base = heights.map((h) => (1 - h / max) / 2)
  return rows.map((row, j) => ({
    ...row,
    bounds: layers[j].map((v, i) => {
      if (v === null) return null
      const top = base[i]
      base[i] += v / max
      return [top, base[i]] as const
    }),
  }))
}

export function matrixScales(artists: readonly RankedArtist[], normalize: boolean) {
  const maxima = artists.map((row) => row.series.reduce<number>((max, value) => Math.max(max, value ?? 0), 0))
  const shared = Math.max(0, ...maxima)
  return maxima.map((max) => (normalize ? max : shared) || 1)
}

export function streamComposition(report: Report, featured?: RankedArtist[]) {
  const all = bands(report, featured)
  const named = all.filter((row) => row.id !== 'other')
  const value = named.reduce((sum, row) => sum + row.values.reduce<number>((s, n) => s + (n ?? 0), 0), 0)
  return { all, named, share: report.total ? value / report.total : null }
}

export function rankSeries(report: Report, featured: readonly RankedArtist[]) {
  return featured.map(({ id, name, series }) => ({
    id,
    name,
    series,
    ranks: report.ranks.map((ranks, index) =>
      report.months[index]?.coverage === 'unknown' ? null : (ranks.get(id) ?? null),
    ),
  }))
}

// Keep labels on month boundaries in short ranges and January in long ones.
export function profileTimeTicks(months: readonly Pick<Month, 'key'>[], width: number) {
  const pixelsPerMonth = width / months.length
  if (months.length <= 24) {
    const step = Math.max(1, Math.ceil(64 / pixelsPerMonth))
    return months.flatMap(({ key }, i) => (i % step === 0 ? [{ key, i, format: 'month' as const }] : []))
  }
  const minimumYears = Math.max(months.length >= 96 ? 2 : 1, Math.ceil(64 / (12 * pixelsPerMonth)))
  const yearStep = [1, 2, 3, 4, 5, 10, 15, 20].find((step) => step >= minimumYears) ?? minimumYears
  return months
    .flatMap(({ key }, i) => (key.endsWith('-01') ? [{ key, i, format: 'year' as const }] : []))
    .filter((_, i) => i % yearStep === 0)
}
