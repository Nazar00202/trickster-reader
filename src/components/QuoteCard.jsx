import { useEffect, useRef, useState } from 'react'
import { Icon, Sheet, toast } from './ui'
import { downloadBlob, safeName, shareOrDownload } from './readerUtils'

// Картка-цитата для Instagram / Telegram: малюємо на canvas і віддаємо PNG.

const FORMATS = {
  post: { w: 1080, h: 1350, label: 'Пост 4:5' },
  story: { w: 1080, h: 1920, label: 'Сторіз 9:16' },
  square: { w: 1080, h: 1080, label: 'Квадрат' }
}

const THEMES = {
  night: { label: 'Ніч', bg: ['#1b1e27', '#0e1015'], fg: '#efe9dc', sub: '#a7a299', accent: '#e8b04a' },
  paper: { label: 'Папір', bg: ['#f6ecd8', '#e9dbbd'], fg: '#2f2416', sub: '#7a6a52', accent: '#a8641c' },
  ink: { label: 'Чорнило', bg: ['#000000', '#000000'], fg: '#ffffff', sub: '#9a9a9a', accent: '#ffffff' },
  sunset: { label: 'Захід', bg: ['#ff7e5f', '#7b3fe4'], fg: '#ffffff', sub: 'rgba(255,255,255,.8)', accent: '#ffe08a' },
  forest: { label: 'Ліс', bg: ['#1f3b2f', '#0f1f19'], fg: '#e8f1e8', sub: '#9fb8a8', accent: '#9fe2a0' }
}

const SERIF = 'Georgia, "Noto Serif", "Times New Roman", serif'
const SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'

function wrap(ctx, text, maxW) {
  const out = []
  for (const para of text.split(/\n+/)) {
    let line = ''
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const test = line ? `${line} ${word}` : word
      if (ctx.measureText(test).width > maxW && line) { out.push(line); line = word }
      else line = test
    }
    if (line) out.push(line)
  }
  return out
}

async function draw(canvas, { text, book, format, theme, showCover }) {
  const F = FORMATS[format]
  const T = THEMES[theme]
  canvas.width = F.w
  canvas.height = F.h
  const ctx = canvas.getContext('2d')

  const g = ctx.createLinearGradient(0, 0, F.w * 0.4, F.h)
  g.addColorStop(0, T.bg[0]); g.addColorStop(1, T.bg[1])
  ctx.fillStyle = g
  ctx.fillRect(0, 0, F.w, F.h)

  const pad = 96
  const maxW = F.w - pad * 2
  const footerH = 260
  const top = format === 'story' ? 300 : 170
  const boxH = F.h - top - footerH - (format === 'story' ? 160 : 40)

  // лапки
  ctx.fillStyle = T.accent
  ctx.font = `bold 220px ${SERIF}`
  ctx.textBaseline = 'alphabetic'
  ctx.fillText('“', pad - 14, top + 30)

  // підбираємо розмір шрифту, щоб текст влазив
  let quote = text.replace(/\s+/g, ' ').trim()
  if (quote.length > 700) quote = `${quote.slice(0, 690).replace(/\s+\S*$/, '')}…`
  let size = 76, lines
  for (; size >= 30; size -= 2) {
    ctx.font = `${size}px ${SERIF}`
    lines = wrap(ctx, quote, maxW)
    if (lines.length * size * 1.42 <= boxH) break
  }
  const lh = size * 1.42
  const textH = lines.length * lh
  let y = top + 70 + Math.max(0, (boxH - textH) / 2 - 40)
  ctx.fillStyle = T.fg
  ctx.textBaseline = 'top'
  for (const l of lines) { ctx.fillText(l, pad, y); y += lh }

  // підвал: обкладинка + назва + автор
  const fy = F.h - footerH - (format === 'story' ? 120 : 0)
  ctx.fillStyle = T.accent
  ctx.fillRect(pad, fy, 80, 6)
  let tx = pad
  if (showCover && book.coverBlob instanceof Blob) {
    try {
      const bmp = await createImageBitmap(book.coverBlob)
      const ch = 168, cw = Math.round(ch * (bmp.width / bmp.height))
      const cy = fy + 44
      ctx.save()
      ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = 24; ctx.shadowOffsetY = 8
      ctx.beginPath(); ctx.roundRect(pad, cy, Math.min(cw, 130), ch, 10); ctx.clip()
      ctx.drawImage(bmp, pad, cy, Math.min(cw, 130), ch)
      ctx.restore()
      tx = pad + Math.min(cw, 130) + 36
    } catch { /* без обкладинки */ }
  }
  const tw = F.w - tx - pad
  ctx.textBaseline = 'top'
  ctx.fillStyle = T.fg
  ctx.font = `bold 44px ${SERIF}`
  const titleLines = wrap(ctx, book.title, tw).slice(0, 2)
  let ty = fy + 52
  for (const l of titleLines) { ctx.fillText(l, tx, ty); ty += 54 }
  if (book.author) {
    ctx.fillStyle = T.sub
    ctx.font = `36px ${SANS}`
    ctx.fillText(wrap(ctx, book.author, tw)[0], tx, ty + 6)
  }
  // бренд
  ctx.fillStyle = T.sub
  ctx.globalAlpha = 0.7
  ctx.font = `600 28px ${SANS}`
  ctx.textBaseline = 'bottom'
  ctx.textAlign = 'right'
  ctx.fillText('Trickster Reader', F.w - pad + 20, F.h - 54)
  ctx.textAlign = 'left'
  ctx.globalAlpha = 1
}

export default function QuoteCard({ text, book, onClose }) {
  const canvasRef = useRef(null)
  const [format, setFormat] = useState(() => { try { return localStorage.getItem('tr-card-format') || 'post' } catch { return 'post' } })
  const [theme, setTheme] = useState(() => { try { return localStorage.getItem('tr-card-theme') || 'night' } catch { return 'night' } })
  const [showCover, setShowCover] = useState(true)

  useEffect(() => {
    draw(canvasRef.current, { text, book, format, theme, showCover })
    try { localStorage.setItem('tr-card-format', format); localStorage.setItem('tr-card-theme', theme) } catch { /* */ }
  }, [text, book, format, theme, showCover])

  const getBlob = () => new Promise((r) => canvasRef.current.toBlob(r, 'image/png'))
  const name = `${safeName(book.title)} — цитата.png`

  return (
    <Sheet title="Картка-цитата" onClose={onClose} wide>
      <div className="card-layout">
        <div className={`card-preview f-${format}`}><canvas ref={canvasRef} /></div>
        <div className="card-controls">
          <div className="label">Формат</div>
          <div className="seg">
            {Object.entries(FORMATS).map(([k, v]) => (
              <button key={k} className={format === k ? 'on' : ''} onClick={() => setFormat(k)}>{v.label}</button>
            ))}
          </div>
          <div className="label">Стиль</div>
          <div className="theme-dots">
            {Object.entries(THEMES).map(([k, v]) => (
              <button key={k} className={theme === k ? 'on' : ''} title={v.label} aria-label={v.label}
                style={{ background: `linear-gradient(135deg, ${v.bg[0]}, ${v.bg[1]})`, color: v.accent }} onClick={() => setTheme(k)}>“</button>
            ))}
          </div>
          {book.coverBlob && (
            <label className="toggle-row">
              <input type="checkbox" checked={showCover} onChange={(e) => setShowCover(e.target.checked)} /> Показати обкладинку
            </label>
          )}
          <button className="btn primary wide" onClick={async () => {
            const res = await shareOrDownload(await getBlob(), name, book.title)
            if (res === 'downloaded') toast('Картинку збережено')
          }}><Icon name="share" size={18} /> Поділитись</button>
          <button className="btn wide" onClick={async () => { downloadBlob(await getBlob(), name); toast('Картинку збережено') }}>
            <Icon name="download" size={18} /> Завантажити PNG
          </button>
        </div>
      </div>
    </Sheet>
  )
}
