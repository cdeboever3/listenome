import type { Category } from './model.ts'

export type CoverageStatus = 'observed' | 'partial' | 'unknown'
export interface Month {
  key: string // YYYY-MM
  coverage: CoverageStatus
  value: number | null
}
export interface RankedTrack {
  id: string
  name: string
  album: string
  value: number
}
export interface RankedArtist {
  id: string
  name: string
  value: number
  share: number | null
  series: (number | null)[] // aligned to months
  tracks: RankedTrack[]
  firstDate: string
  peakMonth: Month | null
}
export interface Report {
  months: Month[]
  artists: RankedArtist[]
  selected: RankedArtist | null
  total: number | null
  count: number
  unknownDurationCount: number
  unknownTrackValue: number
  byCategory: Record<Category, number> // event counts before view filtering
}
