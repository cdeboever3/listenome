import { Disc3 } from 'lucide-react'
import { createContext, useContext, useState } from 'react'
import { offline } from '../data/artwork.ts'

export const ArtworkContext = createContext(offline)

export type CoverAlbum = { id: string; name: string }

export function Cover({ album, className }: { album?: CoverAlbum; className?: string }) {
  const provider = useContext(ArtworkContext)
  const [failed, setFailed] = useState<string>()
  const art = album && provider.lookup(album.id)
  return <span className={className ? 'cover ' + className : 'cover'}>
    {art && art.image !== failed ?
      <img src={art.image} alt={'Cover of ' + album!.name} title={art.source + ' · ' + art.rights}
        loading="lazy" onError={() => setFailed(art.image)} /> :
      <Disc3 aria-label="Artwork unavailable" role="img" />}
  </span>
}

/**
 * Compact 1–3 cover composition for memories and artist highlights.
 * Renders nothing when no albums have verified local artwork.
 */
export function CoverStrip({ albums, className }: { albums: readonly CoverAlbum[]; className?: string }) {
  if (!albums.length) return null
  if (albums.length === 1) return <Cover album={albums[0]} className={className} />
  const items = albums.slice(0, 3)
  return (
    <span className={(className ? 'cover-strip ' + className : 'cover-strip') + ' cover-strip-' + items.length}>
      {items.map((album) => <Cover key={album.id} album={album} />)}
    </span>
  )
}
