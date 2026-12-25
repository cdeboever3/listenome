import { useContext, useMemo } from 'react'
import type { Overlay } from '../data/harmonization.ts'
import type { History } from '../domain/model.ts'
import { ArtworkContext } from './Cover.tsx'
import type { CoverAlbum } from './Cover.tsx'

/** Find a locally cached cover by release group, or any cover for an artist. */
export function useCovers(data: History, overlay: Overlay): (key: string) => CoverAlbum | undefined {
  const art = useContext(ArtworkContext)
  return useMemo(() => {
    const covers = new Map<string, CoverAlbum>()
    for (const album of data.albums) {
      if (!art.lookup(album.id)) continue
      for (const key of [overlay.album.get(album.id)?.key, overlay.artist.get(album.artistId)?.key])
        if (key && !covers.has(key)) covers.set(key, album)
    }
    return key => covers.get(key)
  }, [art, data, overlay])
}
