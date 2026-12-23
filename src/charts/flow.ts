import type { Slice } from '../analytics/chart.ts'

type Column = { sum: number; slices: Slice[] }
type Band = { top: number; bottom: number }
type Label = { x: number; y: number; width: number; badge: boolean; index: number }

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

export function flowShapes(columns: Column[], dx: number, height: number, centered: boolean, max: number, share: boolean, curved: boolean) {
  const width = columns.length * dx
  const labels: Label[] = []
  const context = document.createElement('canvas').getContext('2d')!
  context.font = '650 13px "DM Sans", sans-serif'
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
    return { id, name, path, bands, peaks, label: undefined as Label | undefined }
  })
  // Give each part of the history a first pass before labelling a second
  // peak in the same region. Prefer text inside the ribbon to a callout.
  const limit = Math.max(3, Math.round(width / 73))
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
    const length = Math.ceil(context.measureText(name).width) + 14
    if (length > width || labels.length >= limit) continue
    for (const badge of [false, true]) {
      for (const { i, thickness } of peaks) {
        if (thickness < (badge ? 34 : 21)) break
        const x = Math.max(length / 2, Math.min(width - length / 2, (i + 0.5) * dx))
        const left = Math.floor((x - length / 2) / dx)
        const right = Math.ceil((x + length / 2) / dx)
        if (columns.slice(left, right).some(c => !c.sum)) continue
        const padding = curved ? 1 : 0
        const span = badge ? [bands[i]] : bands.slice(Math.max(0, left - padding),
          right + padding)
        const top = Math.max(...span.map(b => b.top))
        const bottom = Math.min(...span.map(b => b.bottom))
        const y = (top + bottom) / 2
        if (bottom - top < 21 || labels.some(l => Math.abs(l.y - y) < 33 && Math.abs(l.x - x) < (l.width + length) / 2 + 5)) continue
        shape.label = { x, y, width: length, badge, index: i }
        labels.push(shape.label)
        break
      }
      if (shape.label) break
    }
  }
  return shapes.filter(s => s.path)
}
