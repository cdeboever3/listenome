import { useLayoutEffect, useRef, useState } from 'react'
import type { Query } from '../domain/model.ts'
import type { Month } from '../domain/report.ts'

export type Point = readonly [number, number]
export type Bounds = (Point | null)[]

function curve(points: Point[]) {
  return points
    .map(([x, y], i) => {
      if (!i) return `M${x},${y}`
      const [px, py] = points[i - 1]
      const before = points[i - 2]?.[1] ?? py
      const after = points[i + 1]?.[1] ?? y
      const dx = (x - px) / 3
      const slope = (a: number, b: number) => (a * b <= 0 ? 0 : (2 * a * b) / (a + b))
      return `C${px + dx},${py + slope(py - before, y - py) / 3} ${x - dx},${y - slope(y - py, after - y) / 3} ${x},${y}`
    })
    .join('')
}

export function area(bounds: Bounds, width: number, height: number) {
  const dx = width / bounds.length
  let path = ''
  let top: Point[] = [],
    bottom: Point[] = []
  bounds.forEach((pair, i) => {
    if (!pair) return
    if (!top.length) {
      top.push([dx * i, pair[0] * height])
      bottom.push([dx * i, pair[1] * height])
    }
    top.push([dx * (i + 0.5), pair[0] * height])
    bottom.push([dx * (i + 0.5), pair[1] * height])
    if (!bounds[i + 1]) {
      top.push([dx * (i + 1), pair[0] * height])
      bottom.push([dx * (i + 1), pair[1] * height])
      path += curve(top) + curve(bottom.reverse()).replace('M', 'L') + 'Z'
      top = []
      bottom = []
    }
  })
  return path
}

export function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(1000)
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(ref.current!)
    return () => observer.disconnect()
  }, [])
  return { ref, width }
}

export function TimeGrid({
  months,
  ticks,
  dx,
  height,
  shadePartial = true,
}: {
  months: Month[]
  ticks: readonly { i: number }[]
  dx: number
  height: number
  shadePartial?: boolean
}) {
  return (
    <g aria-hidden="true" pointerEvents="none">
      {months.map(({ coverage, value, key }, i) =>
        value === null || (shadePartial && coverage === 'partial') ? (
          <rect
            key={key}
            x={i * dx}
            width={dx}
            height={height}
            className={value === null ? 'time-gap' : 'time-partial'}
          />
        ) : null,
      )}
      {ticks.map(({ i }) => (
        <line key={i} x1={i * dx + 0.5} x2={i * dx + 0.5} y2={height} className="gridline" />
      ))}
      {months.map(({ key, coverage }, i) =>
        coverage === 'partial' ? (
          <rect key={key} x={i * dx} y={height + 1} width={dx} height={2} className="partial-mark" />
        ) : null,
      )}
    </g>
  )
}

const tickLabel = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 3 })
const MS_PER_HOUR = 3_600_000

export function quantityAxis(values: readonly (number | null)[], metric: Query['metric']) {
  const unitSize = metric === 'duration' ? MS_PER_HOUR : 1
  const peak = Math.max(0, ...values.map((value) => (value ?? 0) / unitSize))
  if (!peak) return { max: unitSize, ticks: [{ value: 0, label: '0' }] }
  const targetStep = peak / 3
  const magnitude = 10 ** Math.floor(Math.log10(targetStep))
  const step = Math.max(
    metric === 'count' ? 1 : 0.001,
    ([1, 2, 5, 10].find((n) => n * magnitude >= targetStep) ?? 10) * magnitude,
  )
  const steps = Math.ceil(peak / step)
  return {
    max: steps * step * unitSize,
    ticks: Array.from({ length: steps + 1 }, (_, i) => ({
      value: i * step * unitSize,
      label: tickLabel.format(i * step),
    })),
  }
}
