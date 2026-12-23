import type { Slice } from '../analytics/chart.ts'

type Column = { sum: number; slices: Slice[] }
type Band = { top: number; bottom: number }
type Label = { font: number; x: number; y: number; width: number; badge: boolean; index: number }

// Quadratic segments share their endpoints and tangents. Averaging adjacent
// boundaries with identical weights preserves the order of the entire stack.
function edge(run: Band[], side: keyof Band, start: number, dx: number) {
  let path = 'L' + start + ',' + run[0][side]
  run.forEach((band, i) => {
    const y = band[side]
    const next = run[i + 1]?.[side] ?? y
    path += 'Q' + (start + dx * (i + 0.5)) + ',' + y + ' ' + (start + dx * (i + 1)) + ',' + ((y + next) / 2)
  })
  return path
}

// Compute the vertical space shared by the entire text footprint. For a
// callout only the anchor must be inside the band.
function labelSpace(bands: Band[], columns: Column[], curved: boolean, immersive: boolean,
  anchor: number | null, start: number, end: number) {
  const first = anchor ?? Math.max(0, Math.floor(start))
  const last = anchor ?? Math.min(columns.length - 1, Math.ceil(end) - 1)
  if (!immersive || !curved) {
    if (anchor !== null) return bands[anchor]
    const padding = curved ? 1 : 0
    const span = bands.slice(Math.max(0, first - padding), last + 1 + padding)
    return { top: Math.max(...span.map(b => b.top)), bottom: Math.min(...span.map(b => b.bottom)) }
  }

  // Check both ends and the vertex of each quadratic edge under the text.
  // This matters when a name occupies just a small part of a wide bin.
  let top = -Infinity, bottom = Infinity
  for (let j = first; j <= last; j++) {
    const from = anchor !== null ? 0.5 : Math.max(0, start - j)
    const to = anchor !== null ? 0.5 : Math.min(1, end - j)
    for (const side of ['top', 'bottom'] as const) {
      const y = bands[j][side]
      const a = columns[j - 1]?.sum ? (bands[j - 1][side] - y) / 2 : 0
      const b = columns[j + 1]?.sum ? (bands[j + 1][side] - y) / 2 : 0
      const vertex = a / (a + b)
      for (const t of [from, to, vertex]) {
        if (!(t >= from && t <= to)) continue
        const edge = y + a * (1 - t) ** 2 + b * t ** 2
        if (side === 'top') top = Math.max(top, edge)
        else bottom = Math.min(bottom, edge)
      }
    }
  }
  return { top, bottom }
}

export function flowShapes(columns: Column[], dx: number, height: number, centered: boolean, max: number, share: boolean, curved: boolean, immersive = false) {
  const width = columns.length * dx
  const labels: Label[] = []
  const context = document.createElement('canvas').getContext('2d')!
  const shapes = (columns[0]?.slices ?? []).map(({ id, name }, index) => {
    const bands = columns.map(({ slices, sum }) => {
      const { start, end } = slices[index]
      const scale = height / ((share ? max * sum : max || sum) || 1)
      const baseline = centered ? (height + (slices.at(-1)?.end ?? 0) * scale) / 2 : height
      return { top: baseline - end * scale, bottom: baseline - start * scale }
    })
    let path = ''
    for (let i = 0; i < bands.length;) {
      if (!columns[i].sum) { i++; continue }
      const start = i++
      if (curved) while (columns[i]?.sum) i++
      const run = bands.slice(start, i)
      if (run.some(b => b.bottom > b.top)) {
        path += edge(run, 'top', start * dx, dx).replace('L', 'M') + edge(run.reverse(), 'bottom', i * dx, -dx) + 'Z'
      }
    }
    const peaks = bands.map(({ top, bottom }, i) => ({ i, thickness: bottom - top }))
      .sort((a, b) => b.thickness - a.thickness)
    const peak = peaks[0].i
    const anchor = immersive && path ? labelSpace(bands, columns, curved, true, peak, 0, 0) : null
    const marker = anchor && { x: (peak + 0.5) * dx, y: (anchor.top + anchor.bottom) / 2, index: peak }
    return { id, name, path, bands, peaks, marker, label: undefined as Label | undefined }
  })
  // Give each part of the history a first pass before labelling a second
  // peak in the same region. Prefer text inside the ribbon to a callout.
  const limit = Math.max(3, Math.round(immersive ? width * height / 32500 : width / 73))
  const regions = new Map<number, number>()
  const priority = [...shapes].sort((a, b) => b.peaks[0].thickness - a.peaks[0].thickness)
    .map(shape => {
      const region = Math.floor(shape.peaks[0].i * limit / columns.length)
      const position = regions.get(region) ?? 0
      regions.set(region, position + 1)
      return { shape, position }
    }).sort((a, b) => a.position - b.position)
  for (const { shape } of priority) {
    const { bands, peaks, name } = shape
    if (labels.length >= limit) continue
    const fonts = immersive && width > 560 ? [21, 16, 13] : [13]
    for (const font of [...fonts, 0]) {
      const badge = font === 0
      context.font = '650 ' + (font || 13) + 'px "DM Sans", sans-serif'
      const length = Math.ceil(context.measureText(name).width) + 14
      if (length > width) continue
      for (const { i, thickness } of peaks) {
        if (thickness < (badge ? 34 : 21)) break
        const x = Math.max(length / 2, Math.min(width - length / 2, (i + 0.5) * dx))
        const left = Math.max(0, Math.floor((x - length / 2) / dx))
        const right = Math.min(columns.length, Math.ceil((x + length / 2) / dx))
        if (columns.slice(left, right).some(c => !c.sum)) continue
        const { top, bottom } = labelSpace(bands, columns, curved, immersive, badge ? i : null,
          (x - length / 2) / dx, (x + length / 2) / dx)
        const y = (top + bottom) / 2
        if (bottom - top < (font || 13) + 8 || labels.some(l => Math.abs(l.y - y) < 33 && Math.abs(l.x - x) < (l.width + length) / 2 + 5)) continue
        shape.label = { font: font || 13, x, y, width: length, badge, index: i }
        labels.push(shape.label)
        break
      }
      if (shape.label) break
    }
  }
  return shapes.filter(s => s.path)
}
