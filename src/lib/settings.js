import { useCallback, useEffect, useState } from 'react'

const KEY = 'trickster-settings'
export const DEFAULTS = {
  theme: 'dark', // dark | black | sepia | light
  fontSize: 19,
  lineHeight: 1.6,
  font: 'serif', // serif | sans
  margin: 20,
  pdfZoom: 1,
  pageMode: 'scroll', // scroll | pages
  bionic: false,
  focus: false
}

function load() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') } } catch { return { ...DEFAULTS } }
}

export function useSettings() {
  const [s, setS] = useState(load)
  useEffect(() => {
    try { localStorage.setItem(KEY, JSON.stringify(s)) } catch { /* приватний режим */ }
  }, [s])
  const update = useCallback((patch) => setS((prev) => ({ ...prev, ...patch })), [])
  return [s, update]
}

// дрібниця для інших місць: збереження вибраної полички / сортування
export function usePersisted(key, initial) {
  const [v, setV] = useState(() => {
    try { const raw = localStorage.getItem(key); return raw == null ? initial : JSON.parse(raw) } catch { return initial }
  })
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(v)) } catch { /* ignore */ }
  }, [key, v])
  return [v, setV]
}
