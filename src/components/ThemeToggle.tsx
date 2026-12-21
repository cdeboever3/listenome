import { useState, useSyncExternalStore } from 'react'
import { Moon, Sun } from 'lucide-react'

type Theme = 'light' | 'dark'
const systemTheme = window.matchMedia('(prefers-color-scheme: dark)')
const isSystemDark = () => systemTheme.matches

function subscribeToSystemTheme(update: () => void) {
  systemTheme.addEventListener('change', update)
  return () => systemTheme.removeEventListener('change', update)
}

function activeOverride(): Theme | undefined {
  const theme = document.documentElement.dataset.theme
  if (theme === 'light' || theme === 'dark') return theme
}

export function ThemeToggle() {
  const systemDark = useSyncExternalStore(subscribeToSystemTheme, isSystemDark)
  const [override, setOverride] = useState(activeOverride)
  const dark = override ? override === 'dark' : systemDark

  function toggle() {
    const next = dark ? 'light' : 'dark'
    document.documentElement.dataset.theme = next
    setOverride(next)
    try {
      localStorage.setItem('listenome-theme', next)
    } catch {
      // The active theme still works if browser storage is unavailable.
    }
  }

  return (
    <button
      className="theme-toggle"
      aria-label="Dark mode"
      aria-pressed={dark}
      title={dark ? 'Switch to light mode' : 'Switch to dark mode'}
      onClick={toggle}
    >
      {dark ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
    </button>
  )
}
