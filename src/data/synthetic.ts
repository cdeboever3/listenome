import type {
  Account,
  Album,
  Artist,
  Coverage,
  ImportBatch,
  Library,
  Listener,
  Observation,
  Provider,
  Recording,
  Rule,
  Track,
} from '../domain/model.ts'

const minute = 60_000
const day = 1_440 * minute
const firstDate = '2015-01-01'
const endDate = '2026-01-01'

type Song = readonly [title: string, seconds: number]
type Release = readonly [title: string, ...songs: Song[]]
type ArtistDiscography = readonly [id: string, name: string, ...releases: Release[]]

const discographies: readonly ArtistDiscography[] = [
  [
    'velvet-coast',
    'Velvet Coast',
    ['Blue Hours', ['Saltlight', 226], ['Linen & Wire', 198], ['Warm Current', 261]],
    ['A Room Above the Water', ['High Windows', 233], ['Last Beach', 252], ['Against the Glass', 191]],
  ],
  [
    'miro-lane',
    'Miro Lane',
    ['Streetlights on Film', ['Passing Signal', 219], ['Soft Focus', 209], ['Low Bridge', 294]],
    ['Portraits in Transit', ['A Seat Facing Back', 203], ['Landline', 187], ['Miles in Reverse', 229]],
  ],
  [
    'sunroom-radio',
    'Sunroom Radio',
    ['Light Through Curtains', ['Kitchen Receiver', 215], ['Pale Yellow', 191], ['Station Break', 209]],
    ['The Quilt of Evening', ['Courtyard Echo', 246], ['Second Lamp', 198], ['Paper Moons', 211]],
  ],
  [
    'field-index',
    'Field Index',
    ['Common Ground', ['Marker Stones', 233], ['Rain Gauge', 177], ['An Acre of Sky', 302]],
    ['Surveys', ['North by Foot', 206], ['Drawing Lines', 221], ['Windfall Map', 247]],
  ],
  [
    'soft-meridian',
    'Soft Meridian',
    ['Hours of Departure', ['Half Light Home', 244], ['Blue Chalk', 198], ['Elsewhere by Morning', 283]],
    ['Small Mercies', ['One Forgiving Note', 216], ['Thimble of Water', 195], ['The Morning We Kept', 258]],
  ],
  [
    'canal-weather',
    'Canal Weather',
    ['Lockkeeping', ['Water at the Gates', 254], ['Tide Table', 221], ['Milepost 19', 186]],
    [
      'A Forecast for Bridges',
      ['Underfoot Thunder', 315],
      ['Scattered Light', 237],
      ['Downriver Again', 217],
    ],
  ],
  [
    'glass-orchard',
    'Glass Orchard',
    ['Greenhouse Songs', ['Spare Cutting', 204], ['Early Fruit', 189], ['The Distant Apiary', 275]],
    ['Clearings', ['Unfamiliar Birds', 211], ['Frost Line', 194], ['Sugarwood', 256]],
  ],
  [
    'night-ferry',
    'Night Ferry',
    ['Harbor Silence', ['Cabin Nine', 252], ['Red Beacon', 264], ['The Water Holds', 284]],
    ['All Runs Cancelled', ['Passenger in Blue', 226], ['Weather Notice', 247], ['A Thousand Knots', 312]],
  ],
  [
    'copper-alphabet',
    'Copper Alphabet',
    ['Letters from Mars', ['Loose Letter', 217], ['Oxygen Blue', 222], ['Postmark', 175]],
    ['Printed Matter', ['Carbon Copy', 196], ['Under the Fold', 208], ['Inkblot', 244]],
  ],
  [
    'fern-hotel',
    'Fern Hotel',
    ['Off Season', ['Room Key', 209], ['Linoleum', 182], ['Wake-up Call', 218]],
    ['Bathing Beach Closed', ['Diving Bell', 255], ['Floating Steps', 201], ['Changing Room', 198]],
  ],
  [
    'map-room',
    'Map Room',
    ['Cities of Fog', ['Little Compass', 196], ['Blank District', 239], ['Steps to the Market', 252]],
    ['Foldmarks', ['Ninth Avenue East', 191], ['Tracing Paper', 229], ['Old Borders', 293]],
  ],
  [
    'juniper-static',
    'Juniper Static',
    ['Air Rights', ['Transmission 04', 231], ['Open Antenna', 247], ['Signal Fire', 199]],
    ['Buried Wires', ['Blue Conduit', 218], ['Things in the Walls', 259], ['Amber Dial', 223]],
  ],
  [
    'lower-concourse',
    'Lower Concourse',
    ['The Through Train', ['Balcony Ticket', 196], ['Late Arrival', 204], ['Platform Paint', 194]],
    ['Lost Property Office', ['Umbrella Inventory', 216], ['Leather Glove', 211], ['Claim Check', 232]],
  ],
  [
    'sable-cinema',
    'Sable Cinema',
    ['After the Matinee', ['Seat in the Aisle', 205], ['Subtitles', 254], ['Projection Dust', 188]],
    ['Short Subjects', ['Soundstage', 195], ['Jump Cut', 185], ['Painted Horizon', 254]],
  ],
  [
    'penny-arc',
    'Penny Arc',
    ['Spare Change', ['The Quarter Turns', 168], ['A Tip for the Band', 198], ['Paper Crown', 215]],
    ['Use Exact Fare', ['Turnstile Heart', 226], ['Shoestring', 200], ['Gold Thread', 212]],
  ],
  [
    'heliotrope-society',
    'Heliotrope Society',
    ['A Year in the Conservatory', ['Brass Mister', 211], ['Softleaf', 233], ['Glass Roof', 196]],
    ['Survey of Garden Forms', ['Climbing Habit', 251], ['The Old Trellis', 263], ['Two Perennials', 192]],
  ],
  [
    'slate-library',
    'Slate Library',
    ['Quiet Index', ['Slip in the Spine', 231], ['Pencil Work', 195], ['The Reading Light', 203]],
    ['Past Due', ['Margin Note', 227], ['Closed Sunday', 197], ['Unknown Donor', 247]],
  ],
  [
    'twin-circuit',
    'Twin Circuit',
    ['Backlit', ['Phantom Current', 238], ['Sleep Signal', 192], ['Bus Interruption', 219]],
    ['Redundancy Test', ['Loopback', 213], ['Bright Error', 267], ['Both Sides Live', 243]],
  ],
  [
    'tin-roof-ensemble',
    'Tin Roof Ensemble',
    ['Courtyard Rehearsals', ['Loose Step', 250], ['April Waltz', 211], ['House Percussion', 185]],
    [
      'Winter at the Table',
      ['Cloves & Oranges', 182],
      ['Christmas Card for the Neighbours', 205],
      ['Snow from the Kitchen Window', 227],
    ],
  ],
  [
    'rainhouse',
    'Rainhouse',
    ['Weatherproofing', ['Tiny Leaks', 198], ['Loft Ladder', 217], ['A Door Left Open', 241]],
    ['Bright Damp Morning', ['Solstice Shower', 216], ['Unshuttered', 233], ['Slow Drip', 259]],
  ],
]
const debutMonths = [0, 7, 15, 26, 18, 33, 38, 0, 2, 6, 15, 26, 39, 52, 65, 78, 92, 101, 0, 119]

type CoverageWindow = readonly [startDate: string, endDate: string, status?: Coverage['status']]
type Source = Readonly<{
  provider: Provider
  format: ImportBatch['format']
  windows: readonly CoverageWindow[]
}>
type Persona = Readonly<{
  listener: Listener
  sources: readonly Source[]
  sessionsPerDay: number
  preferred: readonly number[]
  unheard: readonly number[]
  phase: number
  late: boolean
}>

const personas: readonly Persona[] = [
  {
    listener: { id: 'mira-ellis', name: 'Mira Ellis', timeZone: 'America/Los_Angeles' },
    sources: [
      { provider: 'spotify', format: 'spotify-extended', windows: [[firstDate, endDate]] },
      {
        provider: 'lastfm',
        format: 'lastfm-pages',
        windows: [
          ['2017-04-01', '2020-10-01'],
          ['2021-02-01', '2023-01-01', 'uncertain'],
          ['2023-01-01', endDate],
        ],
      },
    ],
    sessionsPerDay: 1.7,
    preferred: [0, 1, 2, 3, 4, 5, 6, 7],
    unheard: [12, 17],
    phase: 0,
    late: false,
  },
  {
    listener: { id: 'rowan-vale', name: 'Rowan Vale', timeZone: 'Europe/London' },
    sources: [
      {
        provider: 'spotify',
        format: 'spotify-extended',
        windows: [
          ['2016-09-01', '2020-03-01'],
          ['2020-09-01', '2021-01-01', 'uncertain'],
          ['2021-01-01', endDate],
        ],
      },
    ],
    sessionsPerDay: 1.56,
    preferred: [3, 9, 10, 1, 17, 16, 7],
    unheard: [11, 15, 18],
    phase: 1,
    late: false,
  },
  {
    listener: { id: 'inez-marsh', name: 'Inez Marsh', timeZone: 'America/New_York' },
    sources: [
      {
        provider: 'lastfm',
        format: 'lastfm-pages',
        windows: [
          ['2015-02-01', '2018-06-01'],
          ['2019-01-01', '2024-04-01'],
          ['2024-04-01', '2025-10-01', 'uncertain'],
        ],
      },
    ],
    sessionsPerDay: 1.38,
    preferred: [7, 13, 11, 8, 12, 17, 5],
    unheard: [4, 10, 15],
    phase: 3,
    late: true,
  },
  {
    listener: { id: 'dev-sarin', name: 'Dev Sarin', timeZone: 'Australia/Melbourne' },
    sources: [
      {
        provider: 'spotify',
        format: 'spotify-standard',
        windows: [
          ['2018-04-01', '2022-02-01'],
          ['2022-02-01', '2022-08-01', 'uncertain'],
          ['2022-08-01', endDate],
        ],
      },
      {
        provider: 'lastfm',
        format: 'lastfm-pages',
        windows: [
          ['2015-11-01', '2018-07-01'],
          ['2019-01-01', '2021-07-01'],
        ],
      },
    ],
    sessionsPerDay: 1.52,
    preferred: [17, 11, 12, 5, 8, 19, 0],
    unheard: [1, 6, 13],
    phase: 4,
    late: true,
  },
  {
    listener: { id: 'noa-bennett', name: 'Noa Bennett', timeZone: 'Asia/Tokyo' },
    sources: [
      {
        provider: 'spotify',
        format: 'spotify-extended',
        windows: [
          ['2017-07-01', '2019-09-01'],
          ['2020-02-01', '2023-08-01'],
          ['2024-02-01', endDate],
        ],
      },
    ],
    sessionsPerDay: 1.24,
    preferred: [6, 15, 14, 2, 4, 19, 18],
    unheard: [11, 16, 17],
    phase: 6,
    late: false,
  },
]

type Peak = readonly [centerMonth: number, width: number, weight: number]

// Overlapping phases keep earlier favorites audible as new ones arrive.
const miraEras: readonly (readonly Peak[])[] = [
  [
    [7, 8.5, 6.7],
    [43, 6, 1.6],
    [83, 10, 3.8],
    [120, 8, 1.6],
  ],
  [
    [20, 8.5, 6.9],
    [54, 6.5, 1.1],
    [102, 8, 4.4],
  ],
  [
    [33, 9.2, 6.7],
    [63, 9, 1.8],
    [116, 9.5, 4.3],
  ],
  [
    [46, 8.2, 6.9],
    [76, 8, 2.8],
    [111, 5.5, 1.2],
  ],
  [
    [24, 6.5, 2.4],
    [64, 8.2, 7.3],
    [103, 7, 1.8],
  ],
  [
    [12, 8, 1.4],
    [55, 6, 2.6],
    [88, 8.8, 6.7],
    [125, 6, 2.3],
  ],
  [
    [39, 9.5, 2.2],
    [74, 7.5, 1.9],
    [107, 9.5, 7.1],
  ],
  [
    [5, 8, 2.3],
    [57, 8, 3.7],
    [94, 7.5, 2.1],
    [128, 8.8, 6.8],
  ],
]

const bedtimeTrackId = 'sunroom-radio-2-3'
const bedtimeStart = '2019-09-01'
const bedtimeEnd = '2022-07-01'
const winterAlbumId = 'tin-roof-ensemble-2'
const mira = personas[0].listener

function makeRules(): Rule[] {
  const scope = { listenerId: mira.id, accountId: `${mira.id}-spotify` }
  const rules: Rule[] = [
    {
      ...scope,
      id: 'mira-bedtime',
      priority: 100,
      trackId: bedtimeTrackId,
      startDate: bedtimeStart,
      endDate: bedtimeEnd,
      minutes: [1_200, 1_350],
      category: 'child',
    },
  ]
  for (let year = 2015; year <= 2025; year++) {
    rules.push({
      ...scope,
      id: `mira-winter-${year}`,
      priority: 50,
      albumId: winterAlbumId,
      startDate: `${year}-12-01`,
      endDate: year === 2025 ? endDate : `${year + 1}-01-03`,
      category: 'shared',
    })
  }
  return rules
}

// Artists only one listener plays, so Compare has something new to find. A separate random stream and
// catalog positions after the main discographies keep every other fictional history unchanged.
const guests: readonly (readonly [listenerId: string, plays: number, artist: ArtistDiscography])[] = [
  ['rowan-vale', 1_450, ['quartz-avenue', 'Quartz Avenue',
    ['Corner Booth', ['Second Set', 341], ['Brass Tacks', 288], ['Loose Change Shuffle', 305]],
    ['Live Wire Supper Club', ['Table for Nine', 402], ['Last Call Theme', 267]]]],
  ['rowan-vale', 860, ['hollow-pier', 'Hollow Pier',
    ['Salt in the Hinges', ['Undertow Waltz', 251], ['The Keeper’s Daughter', 233], ['Nine Bells', 274]],
    ['Winter Moorings', ['Slack Water', 298], ['Harbor Without Boats', 241]]]],
  ['rowan-vale', 640, ['ana-calloway', 'Ana Calloway',
    ['Unlit Rooms', ['Cedar Smoke', 212], ['What the River Kept', 239], ['Plain Speech', 187]]]],
  ['rowan-vale', 520, ['low-tide-assembly', 'Low Tide Assembly',
    ['Shallow Maps', ['Estuary', 318], ['Grey Heron', 264], ['Driftline', 291]]]],
  ['rowan-vale', 410, ['paper-lighthouse', 'Paper Lighthouse',
    ['Slow Correspondence', ['Dear Meridian', 356], ['Folded Twice', 322], ['Return Address', 287]]]],
]

function randomSource(seed: number): () => number {
  let state = seed | 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), state | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32
  }
}

function makeCatalog() {
  const artists: Artist[] = []
  const albums: Album[] = []
  const tracks: Track[] = []
  const recordings: Recording[] = []
  const add = ([artistId, name, ...releases]: ArtistDiscography) => {
    artists.push({ id: artistId, name })
    return releases.map(([title, ...songs], albumIndex) => {
      const albumId = `${artistId}-${albumIndex + 1}`
      albums.push({ id: albumId, name: title, artistId })
      return songs.map(([title, seconds], index) => {
        const id = `${albumId}-${index + 1}`
        const recordingId = `recording-${id}`
        recordings.push({ id: recordingId, name: title, artistId, durationMs: seconds * 1000 })
        tracks.push({ id, name: title, albumId, recordingId, artistId })
        return { id, ms: seconds * 1_000 }
      })
    })
  }
  const music = discographies.map(add)
  const visits = guests.map(([listenerId, plays, artist]) => ({ listenerId, plays, songs: add(artist).flat() }))
  return { artists, albums, recordings, tracks, music, visits }
}

type SongChoice = Readonly<{ id: string; ms: number }>
type LocalOffset = (instant: number) => number

function localOffset(timeZone: string): LocalOffset {
  const formatter = new Intl.DateTimeFormat('en', { timeZone, timeZoneName: 'longOffset' })
  return (instant) => {
    const offset = formatter.formatToParts(instant).find(({ type }) => type === 'timeZoneName')?.value ?? ''
    if (offset === 'GMT') return 0
    const sign = offset.startsWith('GMT-') ? -1 : 1
    return sign * (Number(offset.slice(4, 6)) * 60 + Number(offset.slice(7, 9))) * minute
  }
}

function toInstant(localTime: number, offset: LocalOffset): number {
  const candidate = localTime - offset(localTime)
  return localTime - offset(candidate)
}

function peak(month: number, center: number, width: number): number {
  return Math.exp(-(((month - center) / width) ** 2) / 2)
}

function cumulativeTastes(persona: Persona, month: number): number[] {
  const isMira = persona.listener.id === mira.id
  const weights = discographies.map((_, index) => {
    const preference = persona.preferred.indexOf(index)
    const introduction = Math.min(1, Math.max(0, (month - debutMonths[index]) / 6))
    if (persona.unheard.includes(index) || introduction === 0) return 0
    if (preference < 0) return introduction * (0.7 + 0.28 * Math.sin(month / 12 + index * 2))
    if (isMira) {
      return (
        introduction *
        miraEras[preference].reduce(
          (weight, [center, width, strength]) => weight + strength * peak(month, center, width),
          0.44,
        )
      )
    }
    const position = (preference * 18 + persona.phase * 11) % 130
    return (
      introduction * (1.1 + 4.6 * peak(month, position, 11) + 2.4 * peak(month, (position + 61) % 130, 8))
    )
  })
  if (isMira) {
    const core = weights.slice(0, miraEras.length).reduce((total, weight) => total + weight, 0)
    const tail = weights.slice(miraEras.length).reduce((total, weight) => total + weight, 0)
    const tailShare = 0.15 + 0.022 * Math.sin(month / 9)
    for (let index = miraEras.length; index < weights.length; index++) {
      weights[index] *= ((core / tail) * tailShare) / (1 - tailShare)
    }
  }
  let cumulative = 0
  return weights.map((weight) => (cumulative += weight))
}

function chooseArtist(tastes: readonly number[], random: () => number): number {
  const draw = random() * tastes[tastes.length - 1]
  return tastes.findIndex((cumulative) => draw < cumulative)
}

type RecordingSource = Readonly<{
  account: Account
  batch: ImportBatch
  windows: Source['windows']
}>

function emit(
  observations: Observation[],
  sources: readonly RecordingSource[],
  startMs: number,
  song: SongChoice,
  durationMs: number,
  platform: string,
  shuffle: boolean,
  random: () => number,
): void {
  const skipped = durationMs < song.ms
  const spotifyActive = sources.some(({ account }) => account.provider === 'spotify')
  for (const { account, batch } of sources) {
    const provenance = {
      id: `${account.id}:${observations.length + 1}`,
      accountId: account.id,
      importId: batch.id,
    }
    if (account.provider === 'lastfm') {
      const recorded = spotifyActive ? 0.64 : 0.95
      if (durationMs < Math.min(240_000, song.ms / 2) || random() >= recorded) continue
      observations.push({
        ...provenance,
        kind: 'scrobble',
        timestamp: 'reported',
        precision: 'second',
        atMs: Math.floor(startMs / 1_000) * 1_000,
        trackId: song.id,
        duration: { kind: 'unknown' },
      })
      continue
    }
    const extended = batch.format === 'spotify-extended'
    const precisionMs = extended ? 1_000 : minute
    observations.push({
      ...provenance,
      kind: 'playback',
      timestamp: 'end',
      precision: extended ? 'second' : 'minute',
      atMs: Math.floor((startMs + durationMs) / precisionMs) * precisionMs,
      trackId: random() < 0.012 ? null : song.id,
      duration: { kind: 'observed', ms: durationMs },
      context: extended
        ? { platform, shuffle, skipped, endReason: skipped ? 'fwdbtn' : 'trackdone' }
        : undefined,
    })
  }
}

function listen(
  persona: Persona,
  sources: readonly RecordingSource[],
  music: SongChoice[][][],
  observations: Observation[],
  offset: LocalOffset,
  scale: number,
  random: () => number,
): void {
  const isMira = persona.listener.id === mira.id
  const bedtime = music[2][1][2]
  const winter = music[18][1]
  const lastDay = Date.parse(endDate)
  for (let localDay = Date.parse(firstDate); localDay < lastDay; localDay += day) {
    const date = new Date(localDay)
    const dateString = date.toISOString().slice(0, 10)
    const active = sources.filter(({ windows }) =>
      windows.some(([start, end]) => start <= dateString && dateString < end),
    )
    if (!active.length) continue
    const yearMonth = date.getUTCMonth()
    const dayOfMonth = date.getUTCDate()
    const month = (date.getUTCFullYear() - 2015) * 12 + yearMonth + (dayOfMonth - 0.5) / 30.5
    const tastes = cumulativeTastes(persona, month)
    const weekend = date.getUTCDay() === 0 || date.getUTCDay() === 6
    const annual = 0.11 * Math.cos(((month - persona.phase - 1) * Math.PI) / 6)
    const era = isMira
      ? 0.71 + 0.39 * peak(month, 21, 10) + 0.69 * peak(month, 69, 9) + 0.44 * peak(month, 109, 9)
      : 0.87 + 0.18 * Math.sin(month / 11 + persona.phase)
    const sessions = persona.sessionsPerDay * scale * (era + annual) * (weekend ? 0.85 : 1.06)
    const sessionCount = Math.floor(sessions + random())
    // Sessions begin after local morning transitions and finish before midnight.
    const daytimeOffset = offset(localDay + 12 * 60 * minute)
    const startOfDaytime = localDay - daytimeOffset
    const firstSlot = Math.floor(random() * 3)
    for (let session = 0; session < sessionCount; session++) {
      const slot = (session + firstSlot) % 3
      const startMinute = [420, 745, persona.late ? 1_218 : 1_065][slot] + Math.floor(random() * 110)
      let startMs = startOfDaytime + startMinute * minute
      const trackCount = 4 + Math.floor(random() * 9)
      const platform = slot === 0 ? 'mobile' : slot === 1 ? 'desktop' : 'speaker'
      const shuffle = random() < 0.65
      let artistIndex = chooseArtist(tastes, random)
      let albumIndex = Math.floor(random() * music[artistIndex].length)
      for (let position = 0; position < trackCount; position++) {
        if (shuffle && position > 0 && random() < 0.42) {
          artistIndex = chooseArtist(tastes, random)
          albumIndex = Math.floor(random() * music[artistIndex].length)
        }
        const album = music[artistIndex][albumIndex]
        const song = album[shuffle ? Math.floor(random() * album.length) : position % album.length]
        const completion = random()
        const durationMs =
          completion < 0.004
            ? 0
            : completion < 0.13
              ? 3_000 + Math.floor(random() * (song.ms - 3_000))
              : song.ms
        if (startMs + durationMs >= startOfDaytime + day) break
        emit(observations, active, startMs, song, durationMs, platform, shuffle, random)
        startMs += durationMs + Math.floor(random() * 5_000)
      }
    }
    if (!isMira) continue
    if (bedtimeStart <= dateString && dateString < bedtimeEnd && random() < 0.55 * scale) {
      let startMs = startOfDaytime + (1_235 + Math.floor(random() * 30)) * minute
      const repeats = 2 + Math.floor(random() * 4)
      for (let repeat = 0; repeat < repeats; repeat++) {
        emit(observations, active, startMs, bedtime, bedtime.ms, 'speaker', false, random)
        startMs += bedtime.ms + 3_000
      }
    }
    if (
      (yearMonth === 11 || (yearMonth === 0 && dayOfMonth <= 2 && dateString > '2015-01-02')) &&
      random() < 0.37 * scale
    ) {
      let startMs = startOfDaytime + (960 + Math.floor(random() * 95)) * minute
      for (const song of winter) {
        emit(observations, active, startMs, song, song.ms, 'speaker', false, random)
        startMs += song.ms + 2_000
      }
    }
  }
}

export function generateLibrary({
  seed = 517_201,
  scale = 1,
}: { seed?: number; scale?: number } = {}): Library {
  if (!Number.isFinite(scale) || scale < 0) throw new RangeError('scale must be finite and nonnegative')
  const { music, artists, albums, recordings, tracks, visits } = makeCatalog()
  const later: (() => void)[] = []
  const random = randomSource(seed)
  const accounts: Account[] = []
  const imports: ImportBatch[] = []
  const coverage: Coverage[] = []
  const observations: Observation[] = []
  for (const persona of personas) {
    const { id, timeZone } = persona.listener
    const offset = localOffset(timeZone)
    const sources = persona.sources.map(({ provider, format, windows }) => {
      const account = { id: `${id}-${provider}`, listenerId: id, provider }
      const batch = {
        id: `${account.id}-synthetic`,
        accountId: account.id,
        format,
        version: '1',
        synthetic: true,
      }
      accounts.push(account)
      imports.push(batch)
      for (const [start, end, status = 'observed'] of windows) {
        coverage.push({
          accountId: account.id,
          startMs: toInstant(Date.parse(start), offset),
          endMs: toInstant(Date.parse(end), offset),
          status,
        })
      }
      return { account, batch, windows }
    })
    if (scale > 0) listen(persona, sources, music, observations, offset, scale, random)
    for (const visit of visits.filter(v => v.listenerId === id)) later.push(() => {
      const draw = randomSource(seed + visit.songs.length * 7_919 + visit.plays)
      const account = sources.filter(s => s.account.provider === 'spotify')
      const windows = account.flatMap(s => s.windows).filter(([, , status]) => !status)
      for (let i = 0; i < Math.round(visit.plays * scale); i++) {
        const [start, end] = windows[Math.floor(draw() * windows.length)]
        const localDay = Date.parse(start) + Math.floor(draw() * (Date.parse(end) - Date.parse(start)) / day) * day
        const song = visit.songs[Math.floor(draw() ** 1.4 * visit.songs.length)]
        emit(observations, account, toInstant(localDay + (600 + Math.floor(draw() * 100)) * minute, offset), song, song.ms,
          'desktop', false, draw)
      }
    })
  }
  for (const visit of later) visit()
  observations.sort((a, b) => a.atMs - b.atMs)
  return {
    listeners: personas.map(({ listener }) => listener),
    accounts,
    imports,
    coverage,
    artists,
    albums,
    recordings,
    tracks,
    observations,
    rules: makeRules(),
  }
}
