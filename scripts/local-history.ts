import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, readFile, realpath } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { dirname, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { Plugin } from 'vite'
import {
  artworkImageName, localCompareRoute, localEditorialRoute, maxEditorialBytes, maxOverlayBytes, localArtworkRoute, localHistoryRoute, loopbackHosts,
  maxArtworkImageBytes, maxArtworkManifestBytes, maxCompressedSnapshotBytes, localSavedRoute,
} from '../src/data/local-history.ts'
import { changeSaved, readChange, readSaved } from './saved-picks.ts'

const isLoopbackAddress = (address?: string) => address === '127.0.0.1' || address === '::1'

async function sendPrivateFile(
  path: string, response: ServerResponse, contentType: string, maxBytes: number, checkDirectory = false,
) {
  try {
    if (checkDirectory && await realpath(dirname(path)) !== dirname(path)) {
      response.writeHead(204).end()
      return
    }
    await using file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = await file.stat()
    if (!info.isFile() || info.size > maxBytes) {
      response.writeHead(422).end()
      return
    }
    response.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': info.size,
    })
    await pipeline(file.createReadStream({ autoClose: false }), response)
  } catch (error) {
    if (response.destroyed) return
    if (response.headersSent) {
      response.destroy()
    } else {
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT'
      response.writeHead(missing ? 204 : 500).end()
    }
  }
}

/** Follow the pointer to the published collection. Anything missing or altered counts as no collection. */
async function sendEditorial(root: string, response: ServerResponse) {
  try {
    if (await realpath(root) !== root) throw Error('Unexpected location')
    const pointer = JSON.parse(await readFile(resolve(root, 'current.json'), 'utf8')) as { release_id: string; sha256: string }
    if (!/^[0-9a-f]{16}$/.test(pointer.release_id)) throw Error('Unknown release')
    await using file = await open(resolve(root, 'releases', pointer.release_id + '.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = await file.stat()
    if (!info.isFile() || info.size > maxEditorialBytes) throw Error('Unexpected file')
    const bytes = await file.readFile()
    if (createHash('sha256').update(bytes).digest('hex') !== pointer.sha256) throw Error('Altered release')
    response.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': bytes.length }).end(bytes)
  } catch {
    response.writeHead(204).end()
  }
}

async function sendSaved(path: string, request: IncomingMessage, response: ServerResponse) {
  try {
    const picks = request.method === 'POST' ? await changeSaved(path, await readChange(request)) : await readSaved(path)
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(picks))
  } catch {
    if (!response.headersSent) response.writeHead(422).end()
  }
}

export function localHistoryPlugin(snapshotPath?: string): Plugin {
  return {
    name: 'listenome-local-history',
    configureServer(server) {
      const path = snapshotPath ?? resolve(server.config.root, '../listenome-private/history.listenome.gz')
      const cache = resolve(dirname(path), 'artwork')
      server.middlewares.use((request, response, next) => {
        const url = request.url ?? ''
        const manifest = url === localArtworkRoute
        const image = url.startsWith(localArtworkRoute + '/')
          ? artworkImageName.exec(url.slice(localArtworkRoute.length + 1))
          : null
        const compare = url === localCompareRoute
        const editorial = url === localEditorialRoute
        const saved = url === localSavedRoute
        const change = saved && request.method === 'POST'
        if (!compare && !editorial && !saved && url !== localHistoryRoute && !manifest && !image) {
          next()
          return
        }

        response.setHeader('Cache-Control', 'no-store')
        response.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
        response.setHeader('X-Content-Type-Options', 'nosniff')

        // Check the actual bind address. A loopback request to a LAN-bound server
        // must not enable the private route, even if its Host header is local.
        const address = server.httpServer?.address()
        if (
          !address ||
          typeof address === 'string' ||
          !isLoopbackAddress(address.address) ||
          !isLoopbackAddress(request.socket.remoteAddress) ||
          !loopbackHosts.some((host) => request.headers.host === `${host}:${address.port}`) ||
          (request.method !== 'GET' && !change) ||
          // Only this page may change the list. Browsers always name the origin of a POST.
          (change && (request.headers.origin !== 'http://' + request.headers.host || request.headers['content-type'] !== 'application/json')) ||
          request.headers['sec-fetch-site'] !== 'same-origin' ||
          request.headers['sec-fetch-mode'] !== (image ? 'no-cors' : 'same-origin') ||
          request.headers['sec-fetch-dest'] !== (image ? 'image' : 'empty')
        ) {
          response.writeHead(204).end()
          return
        }
        if (compare) {
          if (snapshotPath) return response.writeHead(204).end()
          execFile(process.env.LISTENOME_PYTHON || 'python', ['-m', 'catalog.compare'], {
            cwd: server.config.root, maxBuffer: maxOverlayBytes, encoding: 'buffer', timeout: 30000,
          }, (error, bytes) => {
            if (error) return response.writeHead(204).end()
            response.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Length': bytes.length }).end(bytes)
          })
        } else if (saved) {
          void sendSaved(resolve(dirname(path), 'saved-recommendations.json'), request, response)
        } else if (editorial) {
          void sendEditorial(resolve(dirname(path), 'recommendations'), response)
        } else if (manifest) {
          void sendPrivateFile(resolve(cache, 'artwork.json'), response, 'application/json', maxArtworkManifestBytes, true)
        } else if (image) {
          const extension = image[2] === 'jpg' ? 'jpeg' : image[2]
          void sendPrivateFile(resolve(cache, 'images', image[0]), response, 'image/' + extension, maxArtworkImageBytes, true)
        } else {
          void sendPrivateFile(path, response, 'application/gzip', maxCompressedSnapshotBytes)
        }
      })
    },
  }
}
