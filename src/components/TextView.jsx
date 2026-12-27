import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { applyTranslation, collectUnits, renderBook, translationMap, unitStarts } from '../lib/bookText'
import { applyHighlights, offsetOf, rangeToOffsets } from '../lib/highlight'
import { bionify, unbionify } from '../lib/bionic'
import { flash, tapZone } from './readerUtils'

// Читалка для текстових форматів (FB2, EPUB, MOBI) і для перекладів, зокрема перекладу PDF.
// Два режими: безперервний скрол і сторінки (CSS-колонки + свайп з анімацією).
// Позиція зберігається як номер символу від початку книги — тому вона не
// злітає при зміні шрифту, режиму чи розміру екрана.

const BLOCKS = 'p, li, h1, h2, h3, h4, h5, h6, .img, td, dt, dd'
const PAD_TOP = 22
const PAD_BOTTOM = 36

function caretAt(x, y) {
  if (document.caretPositionFromPoint) {
    const p = document.caretPositionFromPoint(x, y)
    return p && { node: p.offsetNode, offset: p.offset }
  }
  if (document.caretRangeFromPoint) {
    const r = document.caretRangeFromPoint(x, y)
    return r && { node: r.startContainer, offset: r.startOffset }
  }
  return null
}

function rectOfChar(root, char) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let pos = 0, node
  while ((node = walker.nextNode())) {
    const len = node.nodeValue.length
    if (pos + len > char) {
      const r = document.createRange()
      const o = Math.max(0, char - pos)
      r.setStart(node, o)
      r.setEnd(node, Math.min(len, o + 1))
      const rect = r.getClientRects()[0] || r.getBoundingClientRect()
      if (rect && (rect.width || rect.height)) return rect
      return node.parentElement?.getBoundingClientRect() || null
    }
    pos += len
  }
  return null
}

/** Місце, збережене в іншій мові (або на сторінці PDF) → символ у цьому тексті */
function charFromOther(pos, { starts, total, pages }) {
  if (!pos || !starts.length) return null
  let i = pos.unit
  if (i == null) {
    if (!pages || !pos.page) return null
    i = pages.findIndex((p) => p >= pos.page)
    if (i < 0) i = starts.length - 1
    let n = i
    while (n < pages.length && pages[n] === pages[i]) n++
    if (pages[i] === pos.page) i = Math.min(n - 1, i + Math.floor((n - i) * (pos.offset || 0)))
    return starts[i]
  }
  if (i >= starts.length) return null
  return starts[i] + Math.floor(((starts[i + 1] ?? total) - starts[i]) * (pos.frac || 0))
}

/** Символ → номер абзацу і частка всередині нього */
function unitAt(char, { starts, total, pages }) {
  if (char == null || !starts.length || char < starts[0]) return {}
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1
    if (starts[m] <= char) lo = m
    else hi = m - 1
  }
  const len = (starts[lo + 1] ?? total) - starts[lo]
  const at = { unit: lo, frac: len > 0 ? Math.min(0.99, (char - starts[lo]) / len) : 0 }
  if (pages) {
    const a = pages.indexOf(pages[lo])
    at.page = pages[lo]
    at.offset = (lo - a) / (pages.lastIndexOf(pages[lo]) - a + 1)
  }
  return at
}

export default function TextView({ blob, book, version = '', translation, highlights, settings, apiRef, onProgress, onToc, onTap, onMarkClick, onNote, onError, onReady }) {
  const scrollerRef = useRef(null)
  const clipRef = useRef(null)
  const contentRef = useRef(null)
  const [ready, setReady] = useState(false)
  const [tick, setTick] = useState(0) // зміна розміру вікна
  const paged = settings.pageMode === 'pages'

  const percentRef = useRef(book.position?.percent ?? book.progress ?? 0)
  const anchorRef = useRef((book.position?.version || '') === version ? book.position?.char ?? null : null) // символ на початку екрана
  const pageRef = useRef(0)
  const layoutRef = useRef({ step: 1, total: 1, tocPos: [] })
  const tocRef = useRef([])
  const unitsRef = useRef({ starts: [], total: 0, pages: null })
  const swipeRef = useRef(null)
  const suppressClickRef = useRef(false)
  const anchorTimer = useRef(null)
  const wheelRef = useRef(0)

  // ---------- завантаження ----------
  useEffect(() => {
    let cleanup = () => {}
    let cancelled = false
    ;(async () => {
      try {
        const res = await renderBook(book, blob, translation?.pdf)
        if (cancelled) { res.cleanup(); return }
        cleanup = res.cleanup
        // абзаци рахуємо в оригіналі, щоб номери збігались в обох мовах
        const units = collectUnits(res.root)
        const pages = book.format === 'pdf'
          ? units.map((u) => Number(u.nodes[0].parentElement.closest('[data-page]')?.dataset.page) || 1) : null
        const marks = units.map((u) => { const m = document.createComment(''); u.nodes[0].before(m); return m })
        if (translation) res.toc = applyTranslation(units, res.toc, translationMap(translation))
        unitsRef.current = { ...unitStarts(res.root, marks), pages }
        marks.forEach((m) => m.remove())
        if (anchorRef.current == null) anchorRef.current = charFromOther(book.position, unitsRef.current)
        contentRef.current.replaceChildren(res.root)
        tocRef.current = res.toc
        onToc(res.toc)
        setReady(true)
        onReady?.({ chars: res.root.textContent.length })
      } catch (e) {
        console.error(e)
        onError(e?.message && /DRM|HUFF|MOBI/.test(e.message) ? e.message : `Не вдалось відкрити ${(book.formatLabel || book.format).toUpperCase()}`)
      }
    })()
    return () => { cancelled = true; cleanup(); clearTimeout(anchorTimer.current) }
  }, [blob]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const ro = new ResizeObserver(() => setTick((t) => t + 1))
    ro.observe(scrollerRef.current)
    return () => ro.disconnect()
  }, [])

  // ---------- позиція ----------
  const charAtTop = useCallback(() => {
    const content = contentRef.current
    if (!content || !scrollerRef.current || !clipRef.current) return null
    const box = (paged ? clipRef.current : scrollerRef.current).getBoundingClientRect()
    const cr = content.getBoundingClientRect()
    const left = paged ? box.left + settings.margin : Math.max(cr.left, box.left)
    const top = box.top + PAD_TOP // туди ж goToRect ставить рядок, інакше місце сповзає вгору
    const lh = settings.fontSize * settings.lineHeight
    for (const dy of [lh * 0.5, lh * 1.5, lh * 3]) {
      for (const dx of [settings.fontSize * 2, 4, cr.width / 3]) {
        const c = caretAt(left + dx, top + dy)
        if (c && content.contains(c.node)) return offsetOf(content, c.node, c.offset)
      }
    }
    return null
  }, [paged, settings.margin, settings.fontSize, settings.lineHeight])

  const pageOfRect = (rect) => {
    const { step, total } = layoutRef.current
    const cr = contentRef.current.getBoundingClientRect()
    return Math.max(0, Math.min(total - 1, Math.floor((rect.left - cr.left + 2) / step)))
  }

  const emitProgress = useCallback(() => {
    const { total } = layoutRef.current
    if (paged) {
      const p = total > 1 ? pageRef.current / (total - 1) : 0
      percentRef.current = p
      onProgress(p, `${pageRef.current + 1} / ${total}`)
    } else {
      const s = scrollerRef.current
      const max = s.scrollHeight - s.clientHeight
      const p = max > 0 ? s.scrollTop / max : 0
      percentRef.current = p
      onProgress(p)
    }
  }, [paged, onProgress])

  const scheduleAnchor = useCallback(() => {
    clearTimeout(anchorTimer.current)
    anchorTimer.current = setTimeout(() => {
      const c = charAtTop()
      if (c != null) anchorRef.current = c
      if (settings.focus) autoFocus()
    }, 250)
  }, [charAtTop, settings.focus]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- сторінки ----------
  const setPage = useCallback((n, animate = true) => {
    const { total, step } = layoutRef.current
    n = Math.max(0, Math.min(total - 1, n))
    pageRef.current = n
    const c = contentRef.current
    c.style.transition = animate ? 'transform .3s cubic-bezier(.2,.7,.3,1)' : 'none'
    c.style.transform = `translate3d(${-n * step}px,0,0)`
    emitProgress()
    scheduleAnchor()
  }, [emitProgress, scheduleAnchor])

  const turn = useCallback((dir) => {
    if (paged) {
      if (dir > 0 && pageRef.current >= layoutRef.current.total - 1) return
      setPage(pageRef.current + dir)
    } else {
      const s = scrollerRef.current
      const step = s.clientHeight - settings.fontSize * settings.lineHeight * 1.5
      s.scrollBy(0, dir * step)
    }
  }, [paged, setPage, settings.fontSize, settings.lineHeight])

  const goToRect = useCallback((rect, block = 'start') => {
    if (!rect) return
    if (paged) { setPage(pageOfRect(rect), false); return }
    const s = scrollerRef.current
    const sr = s.getBoundingClientRect()
    const offset = block === 'center' ? s.clientHeight / 2 - rect.height / 2 : PAD_TOP
    s.scrollTop += rect.top - sr.top - offset
  }, [paged, setPage])

  const goToChar = useCallback((char) => {
    const rect = rectOfChar(contentRef.current, char)
    if (rect) { goToRect(rect); return true }
    return false
  }, [goToRect])

  const goToPercent = useCallback((p) => {
    if (paged) setPage(Math.round(p * (layoutRef.current.total - 1)), false)
    else {
      const s = scrollerRef.current
      s.scrollTop = p * (s.scrollHeight - s.clientHeight)
    }
  }, [paged, setPage])

  // ---------- розкладка (головне) ----------
  useLayoutEffect(() => {
    if (!ready) return
    const s = scrollerRef.current
    const clip = clipRef.current
    const c = contentRef.current
    const mx = settings.margin

    if (paged) {
      const W = s.clientWidth
      const H = s.clientHeight
      const pageW = Math.min(W, 820)
      const colW = pageW - 2 * mx
      clip.style.width = `${pageW}px`
      c.style.setProperty('--cw', `${colW}px`)
      c.style.setProperty('--ch', `${Math.max(100, H - PAD_TOP - PAD_BOTTOM)}px`)
      c.style.setProperty('--gap', `${2 * mx}px`)
      const step = pageW
      const total = Math.max(1, Math.round((c.scrollWidth + 2 * mx) / step))
      layoutRef.current = { step, total, tocPos: [] }
    } else {
      clip.style.width = ''
      c.style.transform = ''
      c.style.transition = ''
      layoutRef.current = { step: 1, total: 1, tocPos: [] }
    }

    // відновлюємо місце
    let restored = false
    if (anchorRef.current != null) restored = goToChar(anchorRef.current)
    if (!restored) goToPercent(percentRef.current)

    // позиції розділів (для "до кінця розділу")
    const sr = s.getBoundingClientRect()
    const max = s.scrollHeight - s.clientHeight
    layoutRef.current.tocPos = tocRef.current.map((t) => {
      const el = c.querySelector(`#${CSS.escape(t.id)}`)
      if (!el) return null
      const r = el.getBoundingClientRect()
      if (paged) return layoutRef.current.total > 1 ? pageOfRect(r) / (layoutRef.current.total - 1) : 0
      return max > 0 ? Math.min(1, Math.max(0, (r.top - sr.top + s.scrollTop - PAD_TOP) / max)) : 0
    }).filter((x) => x != null).sort((a, b) => a - b)

    emitProgress()
    s.focus({ preventScroll: true })
  }, [ready, paged, tick, settings.fontSize, settings.lineHeight, settings.font, settings.margin, settings.bionic]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- маркер ----------
  useEffect(() => {
    if (ready) applyHighlights(contentRef.current, highlights)
  }, [ready, highlights])

  // ---------- біонік: жирні початки слів (ліниво, тільки біля екрана) ----------
  useEffect(() => {
    if (!ready) return
    const c = contentRef.current
    if (!settings.bionic) { unbionify(c); return }
    let relayout
    const io = new IntersectionObserver((entries) => {
      let changed = false
      for (const en of entries) {
        if (en.isIntersecting && !en.target.dataset.bio) { bionify(en.target); changed = true; io.unobserve(en.target) }
      }
      if (changed && paged) {
        // жирний текст ширший — перераховуємо кількість сторінок, тримаючи місце
        clearTimeout(relayout)
        relayout = setTimeout(() => setTick((t) => t + 1), 400)
      }
    }, { root: scrollerRef.current, rootMargin: '200%' })
    c.querySelectorAll(BLOCKS).forEach((el) => !el.dataset.bio && io.observe(el))
    return () => { io.disconnect(); clearTimeout(relayout) }
  }, [ready, settings.bionic, paged])

  // ---------- фокус-режим ----------
  const setFocused = (el) => {
    const c = contentRef.current
    c.querySelectorAll('.focused').forEach((x) => x !== el && x.classList.remove('focused'))
    el?.classList.add('focused')
  }
  function autoFocus() {
    const s = scrollerRef.current
    if (!s || !contentRef.current) return
    const box = (paged ? clipRef.current : s).getBoundingClientRect()
    const x = box.left + box.width / 2
    const y = paged ? box.top + PAD_TOP + 20 : box.top + s.clientHeight * 0.35
    // elementsFromPoint — щоб бачити крізь відкриті шторки/панелі
    const hit = document.elementsFromPoint(x, y).find((e) => contentRef.current.contains(e))
    const el = hit?.closest(BLOCKS)
    if (el && contentRef.current.contains(el)) setFocused(el)
  }
  useEffect(() => {
    if (ready && settings.focus) autoFocus()
    if (!settings.focus) setFocused(null)
  }, [ready, settings.focus, paged]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- події ----------
  function handleScroll() {
    if (paged) return
    emitProgress()
    scheduleAnchor()
  }

  function handleClick(e) {
    if (suppressClickRef.current) { suppressClickRef.current = false; return }
    const sel = window.getSelection()
    if (sel && !sel.isCollapsed) return
    const mark = e.target.closest('mark.hl')
    if (mark) { onMarkClick(mark.dataset.hid); return }
    const note = e.target.closest('a[data-note]')
    if (note) {
      e.preventDefault()
      let target = contentRef.current.querySelector(`#${CSS.escape(note.dataset.note)}`)
      if (target && target.innerText.trim().length < 4) target = target.closest('p, li, aside') || target
      let text = target?.innerText.trim() || ''
      // порожній якір (MOBI: <a id="filepos…">) — беремо текст, що йде після нього
      for (let el = target; el && text.length < 4; ) {
        el = el.nextElementSibling || el.parentElement?.nextElementSibling
        if (!el || el.classList.contains('pagebreak')) break
        text = `${text} ${el.innerText.trim()}`.trim()
      }
      if (text) onNote(text.length > 1500 ? `${text.slice(0, 1500)}…` : text)
      return
    }
    const jump = e.target.closest('a[data-jump]')
    if (jump) {
      e.preventDefault()
      const el = contentRef.current.querySelector(`#${CSS.escape(jump.dataset.jump)}`)
      if (el) goToRect(el.getBoundingClientRect())
      return
    }
    if (e.target.closest('a')) return
    const zone = tapZone(e, scrollerRef.current, paged)
    if (zone === 'next') { turn(1); return }
    if (zone === 'prev') { turn(-1); return }
    if (settings.focus) {
      const block = e.target.closest(BLOCKS)
      if (block && !block.classList.contains('focused')) { setFocused(block); return }
    }
    onTap()
  }

  function handleKey(e) {
    if (!paged) return
    if (['ArrowRight', 'ArrowDown', 'PageDown', ' '].includes(e.key)) { e.preventDefault(); turn(1) }
    else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key)) { e.preventDefault(); turn(-1) }
    else if (e.key === 'Home') { e.preventDefault(); setPage(0) }
    else if (e.key === 'End') { e.preventDefault(); setPage(layoutRef.current.total - 1) }
  }

  function handleWheel(e) {
    if (!paged) return
    const now = Date.now()
    if (Math.abs(e.deltaY) + Math.abs(e.deltaX) < 20 || now - wheelRef.current < 350) return
    wheelRef.current = now
    turn((Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) > 0 ? 1 : -1)
  }

  // свайп пальцем у режимі сторінок
  useEffect(() => {
    const s = scrollerRef.current
    if (!paged || !ready) return
    const start = (e) => {
      const sel = window.getSelection()
      if (e.touches.length !== 1 || (sel && !sel.isCollapsed)) { swipeRef.current = null; return }
      swipeRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, moving: false, dx: 0 }
    }
    const move = (e) => {
      const st = swipeRef.current
      if (!st) return
      const sel = window.getSelection()
      if (sel && !sel.isCollapsed) { swipeRef.current = null; setPage(pageRef.current); return }
      const dx = e.touches[0].clientX - st.x
      const dy = e.touches[0].clientY - st.y
      if (!st.moving && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.3) st.moving = true
      if (st.moving) {
        st.dx = dx
        const c = contentRef.current
        c.style.transition = 'none'
        c.style.transform = `translate3d(${-pageRef.current * layoutRef.current.step + dx}px,0,0)`
      }
    }
    const end = () => {
      const st = swipeRef.current
      swipeRef.current = null
      if (!st?.moving) return
      suppressClickRef.current = true
      setTimeout(() => { suppressClickRef.current = false }, 350)
      if (st.dx < -50) turn(1)
      else if (st.dx > 50) turn(-1)
      else setPage(pageRef.current)
    }
    s.addEventListener('touchstart', start, { passive: true })
    s.addEventListener('touchmove', move, { passive: true })
    s.addEventListener('touchend', end)
    s.addEventListener('touchcancel', end)
    return () => {
      s.removeEventListener('touchstart', start)
      s.removeEventListener('touchmove', move)
      s.removeEventListener('touchend', end)
      s.removeEventListener('touchcancel', end)
    }
  }, [paged, ready, turn, setPage])

  // ---------- API для Reader ----------
  apiRef.current = {
    anchorFromRange(range) {
      const o = rangeToOffsets(contentRef.current, range)
      return o && { ...o, percent: percentRef.current }
    },
    getPosition() {
      const c = charAtTop()
      if (c != null) anchorRef.current = c
      return { version, char: anchorRef.current, percent: percentRef.current, ...unitAt(anchorRef.current, unitsRef.current) }
    },
    goToToc(item) {
      const el = contentRef.current.querySelector(`#${CSS.escape(item.id)}`)
      if (el) goToRect(el.getBoundingClientRect())
    },
    goToHighlight(h) {
      const mark = contentRef.current.querySelector(`mark[data-hid="${h.id}"]`)
      if (mark) { goToRect(mark.getBoundingClientRect(), 'center'); flash(contentRef.current, h.id) }
      else if (h.start != null) goToChar(h.start)
    },
    goToChar,
    goToPercent,
    /** частка книги до кінця поточного розділу */
    chapterLeft() {
      const p = percentRef.current
      const next = layoutRef.current.tocPos.find((x) => x > p + 1e-4)
      return (next ?? 1) - p
    },
    turn
  }

  const style = {
    '--fs': `${settings.fontSize}px`,
    '--lh': settings.lineHeight,
    '--mx': `${settings.margin}px`,
    '--ff': settings.font === 'sans'
      ? 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
      : '"Literata", Georgia, "Times New Roman", serif'
  }

  return (
    <div className={`scroller${paged ? ' paged' : ''}`} ref={scrollerRef} style={style} tabIndex={0}
      onScroll={handleScroll} onClick={handleClick} onKeyDown={handleKey} onWheel={handleWheel}>
      <div className="page-clip" ref={clipRef}>
        <div className={`fb2-content${settings.focus ? ' focus-mode' : ''}`} ref={contentRef} />
      </div>
      {!ready && <div className="loading">Відкриваю книгу…</div>}
    </div>
  )
}
