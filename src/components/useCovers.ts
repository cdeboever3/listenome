import { useContext, useMemo } from 'react'
import { groupArtworkId } from '../data/artwork.ts'
import type { Overlay } from '../data/harmonization.ts'
import type { History } from '../domain/model.ts'
import { ArtworkContext } from './Cover.tsx'
import type { CoverAlbum } from './Cover.tsx'

/**
 * Find a locally cached cover by release group, or any cover for an artist.
 * Pass the album title to include covers of albums outside the histories.
 */
export function useCovers(data: History, overlay: Overlay): (key: string, title?: string) => CoverAlbum | undefined {
  const art = useContext(ArtworkContext)
  return useMemo(() => {
    const covers = new Map<string, CoverAlbum>()
    for (const album of data.albums) {
      if (!art.lookup(album.id)) continue
      for (const key of [overlay.album.get(album.id)?.key, overlay.artist.get(album.artistId)?.key])
        if (key && !covers.has(key)) covers.set(key, album)
    }
    return (key, title) => {
      const id = groupArtworkId(key)
      return covers.get(key) ?? (title && art.lookup(id) ? { id, name: title } : undefined)
    }
  }, [art, data, overlay])
}
