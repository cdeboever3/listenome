export const localHistoryRoute = '/__listenome/local-history'
export const maxCompressedSnapshotBytes = 256 * 1024 * 1024
export const loopbackHosts = ['127.0.0.1', 'localhost', '[::1]'] as const

export const localArtworkRoute = '/__listenome/local-artwork'
export const maxArtworkManifestBytes = 32 * 1024 * 1024
export const maxArtworkImageBytes = 2 * 1024 * 1024
export const artworkImageName = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:-[0-9a-f]{16})?\.(jpg|png|webp)$/

export const localCompareRoute = '/__listenome/local-compare'
export const maxOverlayBytes = 48 * 1024 * 1024

export const localEditorialRoute = '/__listenome/local-editorial'
export const maxEditorialBytes = 8 * 1024 * 1024

export const localSavedRoute = '/__listenome/local-saved'
export const maxSavedPicks = 2000
export const maxSavedChangeBytes = 32 * 1024
