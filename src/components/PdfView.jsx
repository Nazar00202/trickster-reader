import { useEffect, useRef, useState } from 'react'
import 'pdfjs-dist/web/pdf_viewer.css'
import { openPdf, pdfjsLib } from '../lib/pdf'
import { applyHighlights, rangeToOffsets } from '../lib/highlight'
import { flash, tapZone } from './readerUtils'

// PDF рендериться сторінками: canvas (картинка) + прозорий текстовий шар зверху,
// по якому можна виділяти текст маркером. Сторінки малюються тільки коли
// наближаються до екрану, і стираються коли далеко — щоб не жерло пам'ять.

export default function PdfView({ blob, book, highlights, settings, apiRef, onProgress, onToc, onTap, onMarkClick, onError, onReady }) {
  const scrollerRef = useRef(null)
  const pagesRef = useRef(null)
  const pdfRef = useRef(null)
  const [numPages, setNumPages] = useState(0)
  const [baseSize, setBaseSize] = useState(null) // розмір 1-ї сторінки при scale=1
  const [width, setWidth] = useState(0)
  const highlightsRef = useRef(highlights)
  const renderedRef = useRef(new Map()) // page -> {task, textLayer}
  const posRef = useRef({ page: book.position?.page || 1, offset: book.position?.offset || 0 })
  const restoringRef = useRef(true)

  // відкриття файлу
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const pdf = await openPdf(blob)
        if (cancelled) { pdf.destroy(); return }
        pdfRef.current = pdf
        const p1 = await pdf.getPage(1)
        const vp = p1.getViewport({ scale: 1 })
        setBaseSize({ w: vp.width, h: vp.height })
        setNumPages(pdf.numPages)
        onReady?.({ pages: pdf.numPages })
        loadOutline(pdf).then(onToc)
      } catch (e) {
        console.error(e)
        onError('Не вдалось відкрити PDF')
      }
    })()
    return () => {
      cancelled = true
      pdfRef.current?.destroy()
      pdfRef.current = null
    }
  }, [blob]) // eslint-disable-line react-hooks/exhaustive-deps

  // ширина сторінки = ширина екрану * zoom
  useEffect(() => {
    const el = scrollerRef.current
    const measure = () => {
      const w = Math.min(el.clientWidth - 16, 1000) * (settings.pdfZoom || 1)
      setWidth(Math.max(200, Math.round(w)))
    }
    measure()
    let t
    const ro = new ResizeObserver(() => { clearTimeout(t); t = setTimeout(measure, 150) })
    ro.observe(el)
    return () => { ro.disconnect(); clearTimeout(t) }
  }, [settings.pdfZoom])

  const scale = baseSize && width ? width / baseSize.w : 0

  // при зміні масштабу — перемальовуємо все і повертаємось на ту ж сторінку
  useEffect(() => {
    if (!scale || !numPages) return
    for (const n of [...renderedRef.current.keys()]) unrender(n)
    restoringRef.current = true
    const pageEl = pageEl_(posRef.current.page)
    if (pageEl) scrollerRef.current.scrollTop = pageEl.offsetTop + posRef.current.offset * pageEl.offsetHeight
    requestAnimationFrame(() => { restoringRef.current = false })

    const io = new IntersectionObserver((entries) => {
      for (const en of entries) {
        const n = Number(en.target.dataset.page)
        if (en.isIntersecting) renderPage(n)
        else unrender(n)
      }
    }, { root: scrollerRef.current, rootMargin: '150% 0px' })
    pagesRef.current.querySelectorAll('.pdf-page').forEach((el) => io.observe(el))
    return () => io.disconnect()
  }, [scale, numPages]) // eslint-disable-line react-hooks/exhaustive-deps

  // маркер на вже намальованих сторінках
  useEffect(() => {
    highlightsRef.current = highlights
    for (const [n, r] of renderedRef.current) {
      if (r.textDiv && r.textReady) applyHighlights(r.textDiv, highlights.filter((h) => h.page === n))
    }
  }, [highlights])

  function pageEl_(n) {
    return pagesRef.current?.querySelector(`.pdf-page[data-page="${n}"]`)
  }

  async function renderPage(n) {
    const pdf = pdfRef.current
    if (!pdf || renderedRef.current.has(n)) return
    const el = pageEl_(n)
    if (!el) return
    const entry = { cancelled: false }
    renderedRef.current.set(n, entry)
    try {
      const page = await pdf.getPage(n)
      if (entry.cancelled) return
      const vp = page.getViewport({ scale })
      el.style.height = `${vp.height}px`
      el.style.setProperty('--scale-factor', vp.scale)
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5)
      const canvas = document.createElement('canvas')
      canvas.width = Math.floor(vp.width * dpr)
      canvas.height = Math.floor(vp.height * dpr)
      canvas.style.width = `${vp.width}px`
      canvas.style.height = `${vp.height}px`
      const textDiv = document.createElement('div')
      textDiv.className = 'textLayer'
      textDiv.dataset.page = n
      el.replaceChildren(canvas, textDiv)
      entry.textDiv = textDiv
      entry.task = page.render({
        canvasContext: canvas.getContext('2d'),
        viewport: vp,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null
      })
      const tl = new pdfjsLib.TextLayer({ textContentSource: page.streamTextContent(), container: textDiv, viewport: vp })
      entry.textLayer = tl
      await Promise.all([entry.task.promise, tl.render()])
      if (entry.cancelled) return
      entry.textReady = true
      applyHighlights(textDiv, highlightsRef.current.filter((h) => h.page === n))
    } catch (e) {
      if (e?.name !== 'RenderingCancelledException') console.warn('page', n, e)
    }
  }

  function unrender(n) {
    const r = renderedRef.current.get(n)
    if (!r) return
    r.cancelled = true
    try { r.task?.cancel() } catch { /* */ }
    try { r.textLayer?.cancel() } catch { /* */ }
    renderedRef.current.delete(n)
    const el = pageEl_(n)
    if (el) el.replaceChildren()
  }

  function currentPage() {
    const s = scrollerRef.current
    const mid = s.scrollTop + 1
    const pages = pagesRef.current.children
    // бінарний пошук сторінки по offsetTop
    let lo = 0, hi = pages.length - 1
    while (lo < hi) {
      const m = (lo + hi + 1) >> 1
      if (pages[m].offsetTop <= mid) lo = m
      else hi = m - 1
    }
    const el = pages[lo]
    return { page: lo + 1, offset: el ? Math.max(0, (mid - el.offsetTop) / el.offsetHeight) : 0 }
  }

  function handleScroll() {
    if (restoringRef.current || !numPages) return
    const s = scrollerRef.current
    const pos = currentPage()
    posRef.current = pos
    const max = s.scrollHeight - s.clientHeight
    const p = max > 0 ? s.scrollTop / max : 0
    onProgress(p, `${pos.page} / ${numPages}`)
  }

  function scrollToPage(n, offset = 0) {
    const el = pageEl_(n)
    if (el) scrollerRef.current.scrollTop = el.offsetTop + offset * el.offsetHeight
  }

  apiRef.current = {
    getPosition() {
      return { ...posRef.current, percent: numPages > 1 ? (posRef.current.page - 1 + posRef.current.offset) / numPages : 0 }
    },
    chapterLeft: () => null,
    turn(dir) {
      const s = scrollerRef.current
      s.scrollBy(0, dir * (s.clientHeight - 40))
    },
    anchorFromRange(range) {
      const startNode = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement
      const layer = startNode?.closest('.textLayer')
      if (!layer) return null
      let r = range
      if (!layer.contains(range.endContainer)) {
        // виділення переходить на іншу сторінку — обрізаємо до кінця цієї
        r = range.cloneRange()
        r.setEndAfter(layer.lastChild)
      }
      const o = rangeToOffsets(layer, r)
      if (!o) return null
      const page = Number(layer.dataset.page)
      return { ...o, page, percent: (page - 1) / Math.max(1, numPages - 1) }
    },
    async goToToc(item) {
      const pdf = pdfRef.current
      if (!pdf || item.dest == null) return
      try {
        let dest = item.dest
        if (typeof dest === 'string') dest = await pdf.getDestination(dest)
        if (!Array.isArray(dest)) return
        const idx = typeof dest[0] === 'object' ? await pdf.getPageIndex(dest[0]) : dest[0]
        scrollToPage(idx + 1)
      } catch (e) { console.warn(e) }
    },
    goToHighlight(h) {
      scrollToPage(h.page)
      // сторінка домалюється — тоді підсвітимо
      let tries = 0
      const tick = () => {
        const mark = pagesRef.current?.querySelector(`mark[data-hid="${h.id}"]`)
        if (mark) { mark.scrollIntoView({ block: 'center' }); flash(pagesRef.current, h.id) }
        else if (tries++ < 30) setTimeout(tick, 100)
      }
      tick()
    },
    goToPercent(p) {
      const s = scrollerRef.current
      s.scrollTop = p * (s.scrollHeight - s.clientHeight)
    }
  }

  function handleClick(e) {
    const sel = window.getSelection()
    if (sel && !sel.isCollapsed) return
    const mark = e.target.closest('mark.hl')
    if (mark) { onMarkClick(mark.dataset.hid); return }
    if (e.target.closest('a')) return
    const zone = tapZone(e, scrollerRef.current)
    const s = scrollerRef.current
    if (zone === 'next') s.scrollBy(0, s.clientHeight - 40)
    else if (zone === 'prev') s.scrollBy(0, -(s.clientHeight - 40))
    else onTap()
  }

  const placeholderH = baseSize && scale ? baseSize.h * scale : 0

  return (
    <div className="scroller pdf" ref={scrollerRef} onScroll={handleScroll} onClick={handleClick} tabIndex={0}>
      <div className="pdf-pages" ref={pagesRef}>
        {scale > 0 && Array.from({ length: numPages }, (_, i) => (
          <div key={`${i}-${width}`} className="pdf-page" data-page={i + 1}
            style={{ width: `${width}px`, height: `${placeholderH}px` }} />
        ))}
      </div>
      {!numPages && <div className="loading">Відкриваю PDF…</div>}
    </div>
  )
}

async function loadOutline(pdf) {
  try {
    const outline = await pdf.getOutline()
    const out = []
    const walk = (items, depth) => {
      for (const it of items || []) {
        out.push({ id: `${out.length}`, title: it.title, dest: it.dest, depth })
        walk(it.items, depth + 1)
      }
    }
    walk(outline, 0)
    return out
  } catch {
    return []
  }
}
