import { createRoot } from 'react-dom/client'
import { App } from './app/App.tsx'
import { generateLibrary } from './data/synthetic.ts'
import './style.css'

const library = generateLibrary()
createRoot(document.getElementById('root')!).render(<App data={library} />)
