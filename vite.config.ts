import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { localHistoryPlugin } from './scripts/local-history.ts'

export default defineConfig({
  plugins: [react(), localHistoryPlugin()],
  base: './',
  server: { fs: { strict: true, allow: ['.'] } },
})
