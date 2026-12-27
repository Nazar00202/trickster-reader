import { useEffect, useState } from 'react'

// ---------- іконки (inline SVG) ----------
const P = {
  back: 'M15 18l-6-6 6-6',
  menu: 'M4 6h16M4 12h16M4 18h16',
  dots: 'M12 5.5v.01M12 12v.01M12 18.5v.01',
  search: 'M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14zM21 21l-5-5',
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M18 6L6 18',
  font: 'M4 19L9 5l5 14M6 14h6M15 19l3-8 3 8M16 16.5h4',
  bookmark: 'M6 4h12v17l-6-4-6 4z',
  list: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  note: 'M5 4h14v12l-4 4H5zM15 20v-4h4',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  image: 'M4 5h16v14H4zM4 15l4-4 4 4 3-3 5 5M15 9.5h.01',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18',
  shelf: 'M4 20h16M6 20V6h3v14M11 20V4h3v16M16 20l-1.5-12 3-.5L19 20',
  check: 'M5 12l5 5L20 7',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
  copy: 'M9 9h11v11H9zM5 15V4h11',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  upload: 'M12 20V9M7 14l5-5 5 5M5 4h14',
  sort: 'M7 4v16M3 16l4 4 4-4M17 20V4M13 8l4-4 4 4',
  book: 'M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h11',
  share: 'M12 15V4M8 8l4-4 4 4M5 13v6h14v-6',
  chart: 'M4 20h16M7 16v-5M12 16V7M17 16v-8',
  flame: 'M12 21c-4 0-7-2.8-7-6.6 0-3.4 2.6-5.6 4-8.4.6 2 1.8 3 3 3.4C12 6 13 4 15 3c0 3.6 4 5.6 4 10.6C19 17.6 16 21 12 21z',
  dict: 'M4 5h7v14H4zM13 5h7v14h-7M7 9h1.5M16 9h1.5',
  pen: 'M15 4l5 5L9 20H4v-5zM13 6l5 5',
  card: 'M4 5h16v14H4zM8 10h1M8 10c0 2-1 3-2 3.5M13 10h1M13 10c0 2-1 3-2 3.5',
  target: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 12h.01',
  quote: 'M7 8h4v5c0 2-1.5 3.5-4 4M14 8h4v5c0 2-1.5 3.5-4 4',
  shuffle: 'M4 7h4l8 10h4M4 17h4l2.5-3M14 10l2-3h4M17 4l3 3-3 3M17 14l3 3-3 3',
  translate: 'M3 6h10M8 3v3M11 6c-1 4-4 7-7 9M5 9c1 3 3 5 6 6M12 21l4.5-11L21 21M13.5 17.5h6',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2'
}

export function Icon({ name, size = 22 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={P[name]} />
    </svg>
  )
}

export function IconButton({ icon, label, onClick, active, ...rest }) {
  return (
    <button className={`icon-btn${active ? ' active' : ''}`} onClick={onClick} aria-label={label} title={label} {...rest}>
      <Icon name={icon} />
    </button>
  )
}

// ---------- нижня шторка / модалка ----------
export function Sheet({ title, onClose, children, wide }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`sheet${wide ? ' wide' : ''}`} role="dialog" aria-label={title}>
        <div className="sheet-head">
          <h3>{title}</h3>
          <IconButton icon="close" label="Закрити" onClick={onClose} />
        </div>
        <div className="sheet-body">{children}</div>
      </div>
    </div>
  )
}

// ---------- обкладинка ----------
function useObjectUrl(blob) {
  const [url, setUrl] = useState(null)
  useEffect(() => {
    if (!(blob instanceof Blob)) { setUrl(null); return }
    const u = URL.createObjectURL(blob)
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [blob])
  return url
}

function hue(str) {
  let h = 0
  for (const c of str || '') h = (h * 31 + c.charCodeAt(0)) % 360
  return h
}

export function Cover({ book }) {
  const blobUrl = useObjectUrl(book.coverBlob)
  const [broken, setBroken] = useState(false)
  const src = blobUrl || (!broken && book.coverUrl) || null
  useEffect(() => setBroken(false), [book.coverUrl])
  if (src) {
    return <img className="cover-img" src={src} alt="" loading="lazy" onError={() => setBroken(true)} referrerPolicy="no-referrer" />
  }
  const h = hue(book.title + book.author)
  return (
    <div className="cover-fallback" style={{ '--h': h }}>
      <div className="cf-author">{book.author}</div>
      <div className="cf-title">{book.title}</div>
      <div className="cf-format">{(book.formatLabel || book.format)?.toUpperCase()}</div>
    </div>
  )
}

// ---------- тост ----------
let toastFn = null
export function toast(msg) { toastFn?.(msg) }
export function Toaster() {
  const [msg, setMsg] = useState(null)
  useEffect(() => {
    toastFn = (m) => { setMsg(m); clearTimeout(toastFn.t); toastFn.t = setTimeout(() => setMsg(null), 2600) }
    return () => { toastFn = null }
  }, [])
  return msg ? <div className="toast">{msg}</div> : null
}
