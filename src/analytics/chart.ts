import type { Month, RankedArtist, Report } from '../domain/report.ts'

export type Slice = { observed?: number | null; id: string; name: string; value: number; start: number; end: number }

// Rank maps are built over the complete eligible population. Keep the stack
// order stable across bins even as the membership changes.
export function composition(report: Report, membership: number | readonly RankedArtist[], other: boolean) {
  const order = new Map(report.artists.map(({ id }, i) => [id, i]))
  const volume = new Map<string, number>()
  let hasOther = false
  const columns = report.months.map(({ value }, index) => {
    const slices: Slice[] = []
    let sum = 0
    function add(id: string, name: string, quantity: number) {
      if (quantity > 0) {
        slices.push({ id, name, value: quantity, start: sum, end: sum + quantity })
        volume.set(id, (volume.get(id) ?? 0) + quantity)
        sum += quantity
      }
    }
    if (value) {
      const rows = typeof membership === 'number'
        ? Array.from(report.ranks[index]).filter(([, rank]) => rank <= membership)
          .map(([id]) => order.get(id)!).sort((a, b) => a - b).map(i => report.artists[i])
        : membership
      for (const row of rows) add(row.id, row.name, row.series[index] ?? 0)
      if (value > sum) {
        hasOther = true
        if (other) add('other', 'Other', value - sum)
      }
    }
    return { sum, slices }
  })
  const leaders = Array.from(volume.keys()).filter(id => id !== 'other')
    .sort((a, b) => volume.get(b)! - volume.get(a)!).slice(0, 6)
  return { columns, hasOther, leaders }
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

export function matrixScales(artists: readonly RankedArtist[], normalize: boolean) {
  const maxima = artists.map((row) => row.series.reduce<number>((max, value) => Math.max(max, value ?? 0), 0))
  const shared = Math.max(0, ...maxima)
  return maxima.map((max) => (normalize ? max : shared) || 1)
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
