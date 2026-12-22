// Only trusted, prepackaged art is eligible. The provider returns a local
// record or a cache miss, never a network location from the listening file.
export interface Artwork {
  image: string
  source: string
  releaseId: string
  confidence: 'verified-id' | 'reviewed'
  rights: string
}
export interface ArtworkProvider {
  lookup(albumId: string): Artwork | undefined
}

export const offline: ArtworkProvider = { lookup: () => undefined }

export function localArtwork(records: ReadonlyMap<string, Artwork>): ArtworkProvider {
  return {
    lookup(id) {
      const record = records.get(id)
      if (record?.rights && record.source && record.releaseId &&
        /^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/]+=*$/.test(record.image)) return record
    },
  }
}

// Original demo sleeves for fictional releases only.
export function demoArtwork(albums: readonly { id: string }[]) {
  const cache = new Map<string, Artwork>()
  const hues = ['#246260', '#d7533c', '#405189', '#924330', '#5b4b73']
  albums.forEach(({ id }, i) => {
    if (i % 9 === 8) return
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
      <rect width="200" height="200" fill="${hues[i % hues.length]}"/>
      <g transform="rotate(${i * 35 - 15} 100 100)">
        <circle cx="125" cy="65" r="47" fill="#ffbc63"/>
        ${Array.from({length: 16}, (_, j) =>
          `<path d="M-60 ${55+j*8} Q65 ${j*11} 105 ${95+j*8} T260 ${60+j*9}" fill="none" stroke="#ffefce" stroke-width="4"/>`).join('')}
      </g></svg>`
    cache.set(id, { image: 'data:image/svg+xml;base64,' + btoa(svg),
      source: 'Listenome demo', releaseId: id, confidence: 'verified-id', rights: 'Original synthetic illustration' })
  })
  return localArtwork(cache)
}
