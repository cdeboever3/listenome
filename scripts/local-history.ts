import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import { resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { Plugin } from 'vite'
import { localHistoryRoute, loopbackHosts, maxCompressedSnapshotBytes } from '../src/data/local-history.ts'

const isLoopbackAddress = (address?: string) => address === '127.0.0.1' || address === '::1'

async function sendHistory(path: string, response: ServerResponse) {
  try {
    await using file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = await file.stat()
    if (!info.isFile() || info.size > maxCompressedSnapshotBytes) {
      response.writeHead(422).end()
      return
    }
    response.writeHead(200, {
      'Content-Type': 'application/gzip',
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

export function localHistoryPlugin(snapshotPath?: string): Plugin {
  return {
    name: 'listenome-local-history',
    configureServer(server) {
      const path = snapshotPath ?? resolve(server.config.root, '../listenome-private/history.listenome.gz')
      server.middlewares.use((request, response, next) => {
        if (request.url !== localHistoryRoute) {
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
          request.method !== 'GET' ||
          request.headers['sec-fetch-site'] !== 'same-origin' ||
          request.headers['sec-fetch-mode'] !== 'same-origin' ||
          request.headers['sec-fetch-dest'] !== 'empty'
        ) {
          response.writeHead(204).end()
          return
        }
        void sendHistory(path, response)
      })
    },
  }
}
