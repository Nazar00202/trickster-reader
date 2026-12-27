import { loadFb2Xml, renderFb2 } from './fb2'

// Текст книги для перекладу: з готової розмітки збираємо "шматки" (абзаци, рядки
// віршів, заголовки) і вміємо поставити на їх місце переклад. Рендер детермінований,
// тому шматок №N в оригіналі і в перекладі — той самий абзац. На цьому тримається
// збереження місця при перемиканні мови.

/** Рендер книги у DOM: { root, toc, cleanup }. Для PDF — з уже витягнутого тексту. */
export async function renderBook(book, blob, pdfText) {
  if (book.format === 'pdf') return renderPdfText(pdfText)
  if (book.format === 'epub') return (await import('./epub')).renderEpub(blob)
  if (book.format === 'mobi') return (await import('./mobi')).renderMobi(blob)
  return renderFb2(await loadFb2Xml(blob))
}

const BLOCK_TAGS = 'address,article,aside,blockquote,caption,center,dd,div,dl,dt,figcaption,figure,footer,h1,h2,h3,h4,h5,h6,header,hr,li,main,nav,ol,p,pre,section,table,tbody,td,tfoot,th,thead,tr,ul'
const BLOCKS = new Set(BLOCK_TAGS.split(','))
const SPLIT = `${BLOCK_TAGS},br,img`
const hasLetters = (s) => /\p{L}/u.test(s)
const squash = (s) => s.replace(/\s+/g, ' ').trim()
const isNote = (n) => n.nodeType === 1 && n.matches('a[data-note]')
const label = (a) => a.textContent.replace(/[[\]\s]/g, '')

/** Шматки тексту: кожен — кілька сусідніх вузлів, що разом складають абзац */
export function collectUnits(root) {
  const units = []
  const walk = (el) => {
    let run = []
    const flush = () => {
      const nodes = run
      run = []
      if (!nodes.some((n) => hasLetters(n.textContent))) return
      const real = nodes.filter((n) => n.nodeType === 1 || n.nodeValue.trim())
      // увесь абзац в одному тезі (курсив, посилання) — заходимо всередину, щоб тег лишився
      if (real.length === 1 && real[0].nodeType === 1 && !isNote(real[0])) walk(real[0])
      else units.push({ nodes, text: unitText(nodes) })
    }
    for (const c of Array.from(el.childNodes)) {
      if (c.nodeType === 3) { run.push(c); continue }
      if (c.nodeType !== 1) continue
      const tag = c.localName
      if (tag === 'br' || tag === 'img') flush()
      else if (BLOCKS.has(tag) || c.querySelector(SPLIT)) { flush(); walk(c) }
      else run.push(c)
    }
    flush()
  }
  walk(root)
  return units
}

function unitText(nodes) {
  const get = (n) => {
    if (n.nodeType === 3) return n.nodeValue
    if (n.nodeType !== 1) return ''
    if (isNote(n)) return ` [${label(n)}]`
    return Array.from(n.childNodes).map(get).join('')
  }
  return squash(nodes.map(get).join(''))
}

/** Ставить переклад замість шматка; посилання на примітки і якорі змісту лишаються живими */
function replaceUnit(unit, text) {
  const { nodes } = unit
  const els = nodes.filter((n) => n.nodeType === 1)
  const notes = els.flatMap((n) => (isNote(n) ? [n] : Array.from(n.querySelectorAll('a[data-note]'))))
  const frag = document.createDocumentFragment()
  for (const el of els.flatMap((n) => [n, ...n.querySelectorAll('[id]')])) {
    if (!el.id || notes.some((a) => a.contains(el))) continue
    const a = document.createElement('a')
    a.id = el.id
    frag.appendChild(a)
  }
  let rest = text
  const lost = []
  for (const a of notes) {
    const esc = label(a).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const m = rest.match(new RegExp(`\\s?\\[\\s*${esc}\\s*\\]`))
    if (!m) { lost.push(a); continue }
    frag.append(rest.slice(0, m.index), a)
    rest = rest.slice(m.index + m[0].length)
  }
  frag.append(rest, ...lost)
  nodes[0].parentNode.insertBefore(frag, nodes[0])
  for (const n of nodes) if (!notes.includes(n)) n.remove()
}

/** Словник "оригінал → переклад" із запису в базі */
export function translationMap(rec) {
  const map = new Map()
  rec.src.forEach((s, i) => { if (rec.out[i]) map.set(s, rec.out[i]) })
  return map
}

export function applyTranslation(units, toc, map) {
  for (const u of units) {
    const t = map.get(u.text)
    if (t) replaceUnit(u, t)
  }
  return toc.map((t) => ({ ...t, title: map.get(squash(t.title)) || t.title }))
}

/** Усі рядки книги для перекладу, без повторів */
export function sourceTexts(book, units, toc) {
  const list = [book.title, book.author, book.annotation, ...toc.map((t) => t.title), ...units.map((u) => u.text)]
  return [...new Set(list.map((s) => squash(s || '')).filter(hasLetters))]
}

/** Номер символу, з якого починається кожен шматок (marks — коментарі-мітки перед шматками) */
export function unitStarts(root, marks) {
  const starts = []
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_COMMENT)
  let pos = 0
  let n
  while ((n = w.nextNode())) {
    if (n === marks[starts.length]) starts.push(pos)
    else if (n.nodeType === 3) pos += n.nodeValue.length
  }
  return { starts, total: pos }
}

// ---------- PDF: текст → абзаци ----------

export async function extractPdf(blob, onPage) {
  const { openPdf } = await import('./pdf')
  const pdf = await openPdf(blob)
  try {
    const pages = []
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n)
      pages.push(pageLines((await page.getTextContent()).items))
      page.cleanup()
      onPage?.(n, pdf.numPages)
    }
    return { paras: linesToParas(dropRunning(pages)), toc: await pdfToc(pdf) }
  } finally {
    pdf.destroy()
  }
}

function pageLines(items) {
  const lines = []
  let cur = null
  for (const it of items) {
    if (typeof it.str !== 'string') continue
    const x = it.transform[4]
    const y = it.transform[5]
    const h = Math.abs(it.transform[3]) || it.height || 10
    if (it.str.trim()) {
      if (cur && Math.abs(cur.y - y) > Math.max(h, cur.h) * 0.6) cur = null
      if (!cur) lines.push(cur = { text: '', x, y, h, end: x })
      if (cur.text && x - cur.end > h * 0.15 && !/\s$/.test(cur.text)) cur.text += ' '
      cur.text += it.str
      cur.h = Math.max(cur.h, h)
      cur.end = x + it.width
    } else if (cur && it.str) cur.text += ' '
    if (it.hasEOL) cur = null
  }
  return lines.map((l) => ({ ...l, text: squash(l.text) })).filter((l) => l.text)
}

/** Прибирає номери сторінок і колонтитули (той самий рядок угорі чи внизу багатьох сторінок) */
function dropRunning(pages) {
  const key = (l) => l.text.replace(/\d+/g, '#').toLowerCase()
  const count = new Map()
  const edges = (p) => [...new Set([p[0], p[p.length - 1]])].filter(Boolean)
  for (const p of pages) for (const k of new Set(edges(p).map(key))) count.set(k, (count.get(k) || 0) + 1)
  const bad = (l) => /^[\s\d\-–—]{1,9}$/.test(l.text) || count.get(key(l)) >= Math.max(4, pages.length * 0.15)
  return pages.map((p) => { const e = edges(p); return p.filter((l) => !(e.includes(l) && bad(l))) })
}

const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1] || 0

function linesToParas(pages) {
  const body = median(pages.flat().map((l) => l.h))
  const paras = []
  pages.forEach((lines, pi) => {
    const left = median(lines.map((l) => l.x))
    const right = Math.max(0, ...lines.map((l) => l.end))
    const gap = median(lines.slice(1).map((l, i) => lines[i].y - l.y).filter((g) => g > 0))
    lines.forEach((l, i) => {
      const prev = lines[i - 1]
      const last = paras[paras.length - 1]
      const head = l.h > body * 1.2
      let fresh
      if (!last || head !== last.head) fresh = true
      else if (!prev) fresh = head || /[.!?…:»"”)]$/.test(last.t) || !/^[\p{Ll}\d,;—–-]/u.test(l.text)
      else {
        const d = prev.y - l.y
        fresh = d < 0 || d > Math.max(gap * 1.5, l.h * 1.1) ||
          (!head && l.x - left > l.h * 0.7 && l.x - prev.x > l.h * 0.5) ||
          (!head && /[.!?…:]$/.test(prev.text) && right - prev.end > (right - left) * 0.2)
      }
      if (fresh) paras.push({ t: l.text, p: pi + 1, head })
      else if (/\p{L}[-\u00AD\u2010]$/u.test(last.t) && /^\p{Ll}/u.test(l.text)) last.t = last.t.slice(0, -1) + l.text
      else last.t += ` ${l.text}`
    })
  })
  return paras
}

async function pdfToc(pdf) {
  const out = []
  const walk = async (items, depth) => {
    for (const it of items || []) {
      try {
        const dest = typeof it.dest === 'string' ? await pdf.getDestination(it.dest) : it.dest
        if (Array.isArray(dest)) {
          const idx = typeof dest[0] === 'object' ? await pdf.getPageIndex(dest[0]) : dest[0]
          out.push({ title: it.title, page: idx + 1, depth })
        }
      } catch { /* битий пункт змісту */ }
      await walk(it.items, depth + 1)
    }
  }
  try { await walk(await pdf.getOutline(), 0) } catch { /* без змісту */ }
  return out
}

function renderPdfText({ paras, toc }) {
  const root = document.createElement('article')
  root.className = 'fb2'
  paras.forEach(({ t, p, head }, i) => {
    const el = document.createElement(head ? 'h3' : 'p')
    el.id = `par-${i}`
    el.dataset.page = p
    el.textContent = t
    root.appendChild(el)
  })
  return {
    root,
    toc: toc.map((t) => ({ title: t.title, depth: t.depth, id: `par-${Math.max(0, paras.findIndex((x) => x.p >= t.page))}` })),
    cleanup() {}
  }
}
