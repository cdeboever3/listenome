import { amount, ribbonLabelColor, unit } from '../app/format.ts'
import type { Query } from '../domain/model.ts'

// Separate neutral zero from the sequential teal ramp. CSS chooses the theme
// for both the fill and its paired high-contrast text, including system changes.
const light = ['#eeeae1','#c5e6dd','#a1d7ca','#7bc6b9','#56b2a7','#379c93','#24847e','#146a67','#0a504e','#053633']
const dark = ['#363630','#204842','#235d56','#28736a','#338a7d','#45a293','#60bbab','#83d2bf','#a7e6d4','#d1f8eb']
export function heat(value: number | null, maximum: number) {
  if (value === null) return {}
  const i = value && maximum ? 1 + Math.round(8 * Math.sqrt(value / maximum)) : 0
  const pair = (a: string, b: string) => 'light-dark(' + a + ', ' + b + ')'
  return {
    backgroundColor: pair(light[i], dark[i]),
    color: pair(ribbonLabelColor(light[i]), ribbonLabelColor(dark[i])),
  }
}

export function HeatLegend({ metric, maximum, peak = false }: { metric: Query['metric']; maximum: number; peak?: boolean }) {
  return <div className="heat-key">
    <span style={heat(0, 1)}>0</span>
    {maximum > 0 && <>
      <div aria-hidden="true">{light.slice(1).map((_, i) => <i key={i} style={heat(((i || 0.1) / 8) ** 2, 1)} />)}</div>
      {peak ? '100% of row peak' : amount(maximum, metric) + ' ' + unit(metric)}
      <small>square root</small>
    </>}
    <span data-gap /> Unavailable
  </div>
}
