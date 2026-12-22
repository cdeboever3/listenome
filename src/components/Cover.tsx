import { Disc3 } from 'lucide-react'
import { createContext, useContext, useState } from 'react'
import { offline } from '../data/artwork.ts'

export const ArtworkContext = createContext(offline)

export function Cover({ album }: { album?: { id: string; name: string } }) {
  const provider = useContext(ArtworkContext)
  const [failed, setFailed] = useState<string>()
  const art = album && provider.lookup(album.id)
  return <span className="cover">
    {art && art.image !== failed ?
      <img src={art.image} alt={'Cover of ' + album!.name} title={art.source + ' · ' + art.rights}
        onError={() => setFailed(art.image)} /> :
      <Disc3 aria-label="Artwork unavailable" role="img" />}
  </span>
}
