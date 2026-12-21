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
export type MonthDurationDetail = {
  estimatedMs: number
  unknownCount: number
  recordedDuration: boolean
}

export interface RankedArtist {
  id: string
  name: string
  value: number
  share: number | null
  series: (number | null)[] // aligned to months
  durationDetails?: ReadonlyMap<number, MonthDurationDetail> // months with estimates or unknown durations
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
  observedMs: number
  estimatedMs: number
  observedCount: number
  estimatedCount: number
  unknownDurationCount: number
  unknownTrackValue: number
  nonQualifyingCount: number // canonical events before view filtering
  rawCount: number // supporting observations before qualification and view filtering
  byCategory: Record<Category, number> // qualifying event counts before view filtering
}
