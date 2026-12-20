export interface Interval {
  startMs: number
  endMs: number
}

export interface OffsetInterval extends Interval {
  offsetMs: number
}

export const DAY_MS = 86_400_000

export function parseCivilDate(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN
  const ms = Date.parse(`${value}T00:00:00.000Z`)
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? ms : NaN
}

// Within each UTC interval the local civil clock is UTC plus a constant offset.
// Reuse those offsets for all events and for the coverage of each civil month.
export function offsetIntervals(startMs: number, endMs: number, timeZone: string): OffsetInterval[] {
  const formatter = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
  if (formatter.resolvedOptions().timeZone === 'UTC') return [{ startMs, endMs, offsetMs: 0 }]

  function offsetAt(ms: number): number {
    const zone = formatter.formatToParts(ms).find((part) => part.type === 'timeZoneName')?.value
    if (!zone || zone === 'GMT') return 0
    const [hours, minutes, seconds = 0] = zone.slice(4).split(':').map(Number)
    const sign = zone[3] === '-' ? -1 : 1
    return sign * (hours * 3600 + minutes * 60 + seconds) * 1000
  }

  const intervals: OffsetInterval[] = []
  let intervalStart = startMs
  let offsetMs = offsetAt(startMs)
  // IANA offset changes are spaced farther apart than the sampling interval.
  // Binary search finds the exact transition when consecutive samples differ.
  const step = DAY_MS / 2
  for (let at = startMs; at < endMs;) {
    const next = Math.min(at + step, endMs)
    const nextOffset = offsetAt(next)
    if (nextOffset !== offsetMs) {
      let left = at
      let right = next
      while (right - left > 1) {
        const middle = Math.floor((left + right) / 2)
        if (offsetAt(middle) === offsetMs) left = middle
        else right = middle
      }
      intervals.push({ startMs: intervalStart, endMs: right, offsetMs })
      intervalStart = right
      offsetMs = nextOffset
    }
    at = next
  }
  if (intervalStart < endMs) intervals.push({ startMs: intervalStart, endMs, offsetMs })
  return intervals
}

export function civilTime(atMs: number, offsets: readonly OffsetInterval[]): number {
  let left = 0
  let right = offsets.length - 1
  while (left < right) {
    const middle = Math.floor((left + right) / 2)
    if (atMs < offsets[middle].endMs) right = middle
    else left = middle + 1
  }
  return atMs + offsets[left].offsetMs
}

export function utcIntervals(startMs: number, endMs: number, offsets: readonly OffsetInterval[]): Interval[] {
  const intervals: Interval[] = []
  for (const offset of offsets) {
    const start = Math.max(offset.startMs, startMs - offset.offsetMs)
    const end = Math.min(offset.endMs, endMs - offset.offsetMs)
    if (start < end) intervals.push({ startMs: start, endMs: end })
  }
  return intervals
}
