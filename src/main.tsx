import { ArtworkContext } from './components/Cover.tsx'
import { demoArtwork, offline, readDevelopmentArtwork } from './data/artwork.ts'
import type { ArtworkProvider } from './data/artwork.ts'
import { useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app/App.tsx'
import { generateLibrary } from './data/synthetic.ts'
import { reconcile } from './analytics/reconcile.ts'
import { loopbackHosts } from './data/local-history.ts'
import { openLocal, readDevelopmentHistory } from './data/snapshot.ts'
import type { History } from './domain/model.ts'
import './style.css'

const local = loopbackHosts.some((host) => host === location.hostname)
const demo = () => reconcile(generateLibrary()).history
const root = createRoot(document.getElementById('root')!)
function Root({
  initialHistory, initialArtwork = offline, initialStatus = '',
}: {
  initialHistory?: History
  initialArtwork?: ArtworkProvider
  initialStatus?: string
}) {
  const [privateData, setPrivate] = useState(Boolean(initialHistory))
  const [data, setData] = useState(() => initialHistory ?? demo())
  const artwork = useMemo(() => privateData
    ? (data === initialHistory ? initialArtwork : offline)
    : demoArtwork(data.albums), [privateData, data, initialHistory, initialArtwork])
  const [status, setStatus] = useState(initialStatus)
  async function load(file?: File) {
    if (!local || !file) return
    setStatus('')
    try {
      const history = await openLocal(file)
      setData(history)
      setPrivate(true)
    } catch {
      setStatus('Could not open this history. Choose the generated history.listenome.gz file.')
    }
  }
  return (
    <ArtworkContext.Provider value={artwork}>
      <App
        key={String(privateData)}
        data={data}
        privateData={privateData}
        status={status}
        open={local ? load : undefined}
        reset={() => {
          setData(demo())
          setPrivate(false)
        }}
      />
    </ArtworkContext.Provider>
  )
}
async function start() {
  if (import.meta.env.DEV && local && !new URLSearchParams(location.search).has('demo')) {
    root.render(
      <div className="app">
        <main className="layout">
          <div className="intro" role="status">
            Opening local history…
          </div>
        </main>
      </div>,
    )
    try {
      const history = await readDevelopmentHistory()
      const artwork = history ? await readDevelopmentArtwork(history.albums) : offline
      root.render(<Root initialHistory={history} initialArtwork={artwork} />)
    } catch {
      root.render(<Root initialStatus="Could not open the prepared history. Showing the demo." />)
    }
    return
  }
  root.render(<Root />)
}

void start()
