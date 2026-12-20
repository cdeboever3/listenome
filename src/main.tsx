import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app/App.tsx'
import { generateLibrary } from './data/synthetic.ts'
import { reconcile } from './analytics/reconcile.ts'
import { openLocal } from './data/snapshot.ts'
import type { History } from './domain/model.ts'
import './style.css'

const local = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)
function Root() {
  const [privateData, setPrivate] = useState(false)
  const [data, setData] = useState<History>(() => reconcile(generateLibrary()).history)
  const [status, setStatus] = useState('')
  const [atlas, setAtlas] = useState(false)
  async function load(file?: File) {
    if (!local || !file) return
    setStatus('Opening local file…')
    try {
      const history = await openLocal(file)
      setData(history)
      setPrivate(true)
      setStatus('')
    } catch {
      setStatus('Could not open this history. Choose the generated history.listenome.gz file.')
    }
  }
  return (
    <App
      key={String(privateData)}
      data={data}
      atlas={atlas}
      setAtlas={setAtlas}
      privateData={privateData}
      status={status}
      open={local ? load : undefined}
      reset={() => {
        setData(reconcile(generateLibrary()).history)
        setPrivate(false)
      }}
    />
  )
}
createRoot(document.getElementById('root')!).render(<Root />)
