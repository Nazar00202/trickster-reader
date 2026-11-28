import { Component, useEffect, useState } from 'react'
import Library from './components/Library'
import Reader from './components/Reader'
import Stats from './components/Stats'
import { useSettings } from './lib/settings'
import { Toaster } from './components/ui'
import { initLaunchQueue } from './lib/incoming'

initLaunchQueue()

// Простий роутинг через hash, щоб кнопка "назад" на телефоні працювала
function parseHash() {
  const m = location.hash.match(/^#\/book\/([^?]+)(?:\?h=(.+))?$/)
  if (m) return { name: 'reader', bookId: decodeURIComponent(m[1]), jumpTo: m[2] ? decodeURIComponent(m[2]) : null }
  if (location.hash === '#/stats') return { name: 'stats' }
  return { name: 'library' }
}

// Якщо щось впало — показуємо кнопку замість білого екрана
class ErrorBoundary extends Component {
  state = { error: null }
  static getDerivedStateFromError(error) { return { error } }
  componentDidCatch(error) { console.error(error) }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="reader-msg">
        <p>Щось пішло не так 😵<br /><small>{String(this.state.error?.message || this.state.error)}</small></p>
        <button className="btn primary" onClick={() => { location.hash = ''; location.reload() }}>До бібліотеки</button>
      </div>
    )
  }
}

export default function App() {
  const [view, setView] = useState(parseHash)
  const [settings, setSettings] = useSettings()

  useEffect(() => {
    const onHash = () => setView(parseHash())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme
  }, [settings.theme])

  const openBook = (id, highlightId) => {
    window.__openedFromLibrary = true
    location.hash = `#/book/${encodeURIComponent(id)}${highlightId ? `?h=${encodeURIComponent(highlightId)}` : ''}`
  }
  const openStats = () => { window.__openedFromLibrary = true; location.hash = '#/stats' }
  const closeBook = () => {
    if (window.__openedFromLibrary) { window.__openedFromLibrary = false; history.back() }
    else location.hash = ''
  }

  return (
    <ErrorBoundary key={view.name + (view.bookId || '')}>
      {view.name === 'reader'
        ? <Reader key={view.bookId} bookId={view.bookId} jumpTo={view.jumpTo} onClose={closeBook} settings={settings} setSettings={setSettings} />
        : view.name === 'stats'
          ? <Stats onClose={closeBook} onOpen={openBook} />
          : <Library onOpen={openBook} onStats={openStats} />}
      <Toaster />
    </ErrorBoundary>
  )
}
