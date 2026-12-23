import type { Category } from './model.ts'

export type Aggregation = 'week' | 'quarter' | 'month' | 'year'
export type CoverageStatus = 'observed' | 'partial' | 'unknown'
export interface Month {
  key: string // Local calendar key at the requested resolution
  coverage: CoverageStatus
  value: number | null
}
export interface ListeningProfile {
  count: number
  observedMs: number
  estimatedMs: number
  unknownDurationCount: number
  firstDate: string
  lastDate: string
}
export interface RankedTrack extends ListeningProfile {
  id: string
  name: string
  albumId: string
  album: string
  artistId: string
  artistName: string
  value: number
}
export interface RankedAlbum extends ListeningProfile {
  id: string
  name: string
  artistId: string
  artistName: string
  value: number
}
export type MonthDurationDetail = {
  estimatedMs: number
  unknownCount: number
  recordedDuration: boolean
}

export interface RankedArtist extends ListeningProfile {
  id: string
  name: string
  value: number
  share: number | null
  series: (number | null)[] // aligned to months
  durationDetails?: ReadonlyMap<number, MonthDurationDetail> // months with estimates or unknown durations
  tracks: RankedTrack[]
  albums: RankedAlbum[]
  peakMonth: Month | null
}
export interface Report {
  aggregation: Aggregation
  ranks: ReadonlyMap<string, number>[]
  albums: RankedAlbum[]
  tracks: RankedTrack[]
  days: Month[]
  monthly: Month[]
  monthlyArtists: Map<string, { value: number; plays: number }>[]
  yearly: Month[]
  rhythm: (number | null)[][] // Monday-first local weekdays by hour
  months: Month[]
  artists: RankedArtist[]
  selected: RankedArtist | null
  getArtistProfile: (artistId: string) => RankedArtist | null
  getAlbumProfile: (albumId: string) => RankedAlbum | null
  getTrackProfile: (trackId: string) => RankedTrack | null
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
