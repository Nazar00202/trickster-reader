import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  addStats, deleteHighlight, deleteJournal, getBook, getFile, getHighlights, getJournal, getStats, getTranslation,
  putFile, putHighlight, putJournal, uid, updateBook
} from '../lib/db'
import { COLORS } from '../lib/highlight'
import { CHARS_PER_PAGE, dayKey, formatDuration, secPerPage } from '../lib/stats'
import { shownBook } from '../lib/translateBook'
import { notesToMarkdown } from '../lib/exportNotes'
import { Icon, IconButton, Sheet, toast } from './ui'
import { downloadBlob, safeName } from './readerUtils'
import TextView from './TextView'
import QuoteCard from './QuoteCard'
import Dictionary from './Dictionary'

const PdfView = lazy(() => import('./PdfView'))

const THEMES = { dark: 'Темна', black: 'Чорна', sepia: 'Сепія', light: 'Світла' }
const IDLE_MS = 2 * 60 * 1000 // без дій 2 хв — вважаємо, що не читаєш

export default function Reader({ bookId, jumpTo, onClose, settings, setSettings }) {
  const [book, setBook] = useState(null)
  const [blob, setBlob] = useState(null)
  const [translation, setTranslation] = useState(null)
  const [missing, setMissing] = useState(false)
  const [error, setError] = useState(null)
  const [highlights, setHighlights] = useState([])
  const [journal, setJournal] = useState([])
  const [toc, setToc] = useState([])
  const [bars, setBars] = useState(false)
  const [drawer, setDrawer] = useState(null) // null | 'toc' | 'notes' | 'journal'
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [pending, setPending] = useState(null) // виділений текст, ще не збережений
  const [editing, setEditing] = useState(null) // виділення, яке редагуємо
  const [footnote, setFootnote] = useState(null)
  const [dict, setDict] = useState(null)
  const [card, setCard] = useState(null)
  const [progress, setProgress] = useState({ p: 0, label: '', left: null, chapter: null })
  const apiRef = useRef(null)
  const bookRef = useRef(null)
  const versionRef = useRef('') // '' — оригінал, 'uk' / 'en' — переклад
  const sppRef = useRef(60)
  const saveTimer = useRef(null)
  const dirty = useRef(false)
  const fileRef = useRef(null)
  const activityRef = useRef(Date.now())
  const statRef = useRef({ seconds: 0, pages: 0, lastP: null })

  // ---------- завантаження ----------
  useEffect(() => {
    ;(async () => {
      const b = await getBook(bookId)
      if (!b) { setError('Книгу не знайдено'); return }
      // мова, вибрана на сторінці книги; якщо перекладу на пристрої нема — оригінал
      const tr = b.version ? await getTranslation(bookId, b.version) : null
      versionRef.current = tr ? b.version : ''
      setTranslation(tr || null)
      bookRef.current = b
      setBook(tr ? shownBook(b) : b)
      setProgress((x) => ({ ...x, p: b.progress || 0 }))
      const [hl, jr, stats] = await Promise.all([getHighlights(bookId), getJournal(bookId), getStats()])
      setHighlights(hl)
      setJournal(jr)
      sppRef.current = secPerPage(stats)
      const f = await getFile(bookId)
      if (f) setBlob(f)
      else setMissing(true)
      updateBook(bookId, { lastOpenedAt: Date.now() })
    })()
  }, [bookId])

  // ---------- статистика читання ----------
  const flushStats = useCallback(() => {
    const st = statRef.current
    if (st.seconds < 1 && st.pages < 0.01) return
    addStats(dayKey(), { seconds: st.seconds, pages: Math.round(st.pages * 100) / 100, bookId })
    st.seconds = 0
    st.pages = 0
  }, [bookId])

  useEffect(() => {
    const active = () => { activityRef.current = Date.now() }
    const evs = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll']
    evs.forEach((e) => window.addEventListener(e, active, { passive: true, capture: true }))
    const tick = setInterval(() => {
      if (document.visibilityState === 'visible' && Date.now() - activityRef.current < IDLE_MS) statRef.current.seconds += 5
    }, 5000)
    const fl = setInterval(flushStats, 30000)
    return () => {
      evs.forEach((e) => window.removeEventListener(e, active, { capture: true }))
      clearInterval(tick)
      clearInterval(fl)
      flushStats()
    }
  }, [flushStats])

  // ---------- прогрес ----------
  const flush = useCallback(() => {
    clearTimeout(saveTimer.current)
    if (!dirty.current || !apiRef.current) return
    dirty.current = false
    let pos = {}
    try { pos = apiRef.current.getPosition?.() || {} } catch { /* екран уже закрито */ }
    const p = pos.percent ?? 0
    const patch = { progress: p, position: pos, lastOpenedAt: Date.now() }
    if (p > 0.995) patch.finished = true
    updateBook(bookId, patch)
  }, [bookId])

  const onProgress = useCallback((p, label = '') => {
    activityRef.current = Date.now()
    const b = bookRef.current
    const pages = b?.pages || 0
    // сторінки для статистики: тільки рух вперед і без стрибків по змісту
    const st = statRef.current
    if (st.lastP != null && pages) {
      const d = (p - st.lastP) * pages
      if (d > 0 && d <= 3) st.pages += d
    }
    st.lastP = p
    const spp = sppRef.current
    const left = pages ? (1 - p) * pages * spp : null
    const chFrac = apiRef.current?.chapterLeft?.()
    const chapter = pages && chFrac != null ? chFrac * pages * spp : null
    setProgress({ p, label, left, chapter })
    dirty.current = true
    clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(flush, 1000)
  }, [flush])

  useEffect(() => {
    const onHide = () => { flush(); flushStats() }
    window.addEventListener('pagehide', onHide)
    document.addEventListener('visibilitychange', onHide)
    return () => {
      flush()
      window.removeEventListener('pagehide', onHide)
      document.removeEventListener('visibilitychange', onHide)
    }
  }, [flush, flushStats])

  const onReady = useCallback(({ chars, pages }) => {
    const b = bookRef.current
    const n = pages || Math.max(1, Math.round(chars / CHARS_PER_PAGE))
    if (b && b.pages !== n && !versionRef.current) {
      b.pages = n
      updateBook(b.id, { pages: n })
    }
    // перехід до конкретної цитати (з "цитати дня")
    if (jumpTo) {
      setTimeout(() => {
        getHighlights(bookId).then((list) => {
          const h = list.find((x) => x.id === jumpTo)
          if (h) goToHighlight(h)
        })
      }, 400)
    }
  }, [bookId, jumpTo])

  // цитата з іншої мови — переходимо приблизно, за відсотком книги
  function goToHighlight(h) {
    if ((h.version || '') === versionRef.current) apiRef.current?.goToHighlight(h)
    else apiRef.current?.goToPercent(h.percent || 0)
  }

  // ---------- виділення тексту ----------
  useEffect(() => {
    let t
    const check = () => {
      clearTimeout(t)
      t = setTimeout(() => {
        const sel = window.getSelection()
        if (!sel || sel.isCollapsed || !sel.rangeCount) { setPending(null); return }
        const anchor = apiRef.current?.anchorFromRange(sel.getRangeAt(0))
        setPending(anchor && anchor.text.trim() ? anchor : null)
      }, 200)
    }
    document.addEventListener('selectionchange', check)
    return () => { document.removeEventListener('selectionchange', check); clearTimeout(t) }
  }, [])

  const clearSelection = () => { window.getSelection()?.removeAllRanges(); setPending(null) }

  async function createHighlight(color, withNote = false) {
    if (!pending) return
    const h = {
      id: uid(),
      bookId,
      version: versionRef.current,
      color,
      start: pending.start,
      end: pending.end,
      page: pending.page ?? null,
      text: pending.text.trim(),
      note: '',
      percent: pending.percent ?? progress.p,
      createdAt: Date.now()
    }
    await putHighlight(h)
    clearSelection()
    setHighlights((list) => [...list, h])
    if (withNote) setEditing(h)
  }

  async function copySelection() {
    try { await navigator.clipboard.writeText(pending.text); toast('Скопійовано') } catch { /* */ }
    clearSelection()
  }

  async function saveEditing(patch) {
    const h = { ...editing, ...patch }
    await putHighlight(h)
    setHighlights((list) => list.map((x) => (x.id === h.id ? h : x)))
    setEditing(null)
  }

  async function removeEditing() {
    await deleteHighlight(editing.id)
    setHighlights((list) => list.filter((x) => x.id !== editing.id))
    setEditing(null)
  }

  async function attachFile(file) {
    if (!file) return
    await putFile(bookId, file)
    setMissing(false)
    setBlob(file)
  }

  const hlRef = useRef(highlights)
  hlRef.current = highlights
  const onMarkClick = useCallback((hid) => {
    const h = hlRef.current.find((x) => x.id === hid)
    if (h) setEditing(h)
  }, [])

  // ---------- щоденник ----------
  async function addJournal(text) {
    const pos = apiRef.current?.getPosition?.() || {}
    const entry = { id: uid(), bookId, version: versionRef.current, text, percent: pos.percent ?? progress.p, char: pos.char ?? null, page: pos.page ?? null, createdAt: Date.now() }
    await putJournal(entry)
    setJournal((j) => [entry, ...j])
  }
  async function removeJournal(id) {
    await deleteJournal(id)
    setJournal((j) => j.filter((x) => x.id !== id))
  }
  async function editJournal(entry, text) {
    const e = { ...entry, text }
    await putJournal(e)
    setJournal((j) => j.map((x) => (x.id === e.id ? e : x)))
  }

  // ---------- експорт ----------
  function exportMd() {
    const md = notesToMarkdown(book, highlights, journal)
    downloadBlob(new Blob([md], { type: 'text/markdown;charset=utf-8' }), `${safeName(book.title)} — цитати.md`)
    toast('Файл .md збережено')
  }
  async function copyMd() {
    try {
      await navigator.clipboard.writeText(notesToMarkdown(book, highlights, journal))
      toast('Скопійовано — встав у Notion')
    } catch { toast('Не вдалось скопіювати') }
  }

  // маркер малюємо лише в тій мові, де його поставили
  const shownHighlights = useMemo(() => highlights.filter((h) => (h.version || '') === versionRef.current), [highlights, book])
  const sortedNotes = [...highlights].sort((a, b) => (a.page ?? 0) - (b.page ?? 0) || a.start - b.start)

  if (error) {
    return (
      <div className="reader-msg">
        <p>{error}</p>
        <button className="btn" onClick={onClose}>До бібліотеки</button>
      </div>
    )
  }
  if (!book) return <div className="reader-msg">…</div>

  const version = versionRef.current
  const isText = book.format !== 'pdf' || !!version
  const viewProps = {
    blob, book, version, translation, highlights: shownHighlights, settings, apiRef, onProgress, onReady,
    onToc: setToc,
    onTap: () => setBars((v) => !v),
    onMarkClick,
    onNote: setFootnote,
    onError: setError
  }
  const pct = `${Math.round(progress.p * 100)}%`
  const timeLeft = progress.left != null ? `${formatDuration(progress.left)} до кінця` : ''
  const chapterLeft = progress.chapter != null && progress.chapter > 30 && Math.abs(progress.chapter - progress.left) > 60
    ? `${formatDuration(progress.chapter)} до кінця розділу` : ''

  return (
    <div className={`reader${bars ? ' bars' : ''}`}>
      <header className="reader-top">
        <IconButton icon="back" label="Назад" onClick={() => { flush(); onClose() }} />
        <div className="reader-title">
          <div>{book.title}</div>
          <small>{book.author}</small>
        </div>
        <IconButton icon="list" label="Зміст" onClick={() => setDrawer('toc')} />
        <IconButton icon="bookmark" label="Закладки" onClick={() => setDrawer('notes')} />
        <IconButton icon="pen" label="Думки" onClick={() => setDrawer('journal')} />
        <IconButton icon="font" label="Налаштування" onClick={() => setSettingsOpen(true)} />
      </header>

      {missing ? (
        <div className="reader-msg">
          <p>Файлу цієї книги нема на цьому пристрої.<br />Закладки й прогрес збережені — просто вибери файл.</p>
          <button className="btn primary" onClick={() => fileRef.current.click()}>Вибрати файл</button>
          <input ref={fileRef} type="file" hidden accept={/Android|iPhone|iPad/i.test(navigator.userAgent) ? undefined : ".fb2,.epub,.pdf,.mobi,.azw,.azw3,.prc,.zip"} onChange={(e) => attachFile(e.target.files[0])} />
        </div>
      ) : blob && (
        isText
          ? <TextView {...viewProps} />
          : <Suspense fallback={<div className="loading">Відкриваю PDF…</div>}><PdfView {...viewProps} /></Suspense>
      )}

      <footer className="reader-bottom">
        <div className="rb-row">
          <input type="range" min="0" max="1000" value={Math.round(progress.p * 1000)}
            onChange={(e) => apiRef.current?.goToPercent(Number(e.target.value) / 1000)} aria-label="Позиція в книзі" />
          <span className="pct">{progress.label || pct}</span>
        </div>
        {(timeLeft || chapterLeft) && (
          <div className="rb-time"><Icon name="clock" size={14} /> {[chapterLeft, timeLeft].filter(Boolean).join(' · ')}</div>
        )}
      </footer>

      {!bars && (
        <div className="mini-progress">
          {progress.label || pct}
          {(progress.chapter ?? progress.left) != null && ` · ${formatDuration(chapterLeft ? progress.chapter : progress.left)}`}
        </div>
      )}

      {/* панель маркера при виділенні */}
      {pending && !editing && (
        <div className="hl-bar" onMouseDown={(e) => e.preventDefault()}>
          <div className="hl-colors">
            {Object.keys(COLORS).map((c) => (
              <button key={c} className={`swatch hl-${c}`} aria-label={COLORS[c]} onClick={() => createHighlight(c)} />
            ))}
          </div>
          <div className="hl-actions">
            <button className="hl-action" onClick={() => createHighlight('yellow', true)}><Icon name="note" size={18} /> Нотатка</button>
            <button className="hl-action" onClick={() => { setDict(pending.text); clearSelection() }}><Icon name="dict" size={18} /> Словник</button>
            <button className="hl-action" onClick={() => { setCard(pending.text); clearSelection() }}><Icon name="card" size={18} /> Картка</button>
            <button className="hl-action" onClick={copySelection} aria-label="Копіювати"><Icon name="copy" size={18} /></button>
          </div>
        </div>
      )}

      {/* бокова шторка */}
      {drawer && (
        <div className="drawer-backdrop" onClick={(e) => e.target === e.currentTarget && setDrawer(null)}>
          <aside className="drawer">
            <div className="tabs">
              <button className={drawer === 'toc' ? 'on' : ''} onClick={() => setDrawer('toc')}>Зміст</button>
              <button className={drawer === 'notes' ? 'on' : ''} onClick={() => setDrawer('notes')}>
                Цитати {highlights.length > 0 && <span className="count">{highlights.length}</span>}
              </button>
              <button className={drawer === 'journal' ? 'on' : ''} onClick={() => setDrawer('journal')}>
                Думки {journal.length > 0 && <span className="count">{journal.length}</span>}
              </button>
              <IconButton icon="close" label="Закрити" onClick={() => setDrawer(null)} />
            </div>
            <div className="drawer-body">
              {drawer === 'toc' && (toc.length ? toc.map((t) => (
                <button key={t.id} className="toc-item" style={{ paddingLeft: 16 + t.depth * 16 }}
                  onClick={() => { apiRef.current?.goToToc(t); setDrawer(null) }}>
                  {t.title}
                </button>
              )) : <p className="muted pad">У книзі нема змісту</p>)}

              {drawer === 'notes' && (
                <>
                  {(highlights.length > 0 || journal.length > 0) && (
                    <div className="export-row">
                      <button className="btn" onClick={exportMd}><Icon name="download" size={16} /> .md</button>
                      <button className="btn" onClick={copyMd}><Icon name="copy" size={16} /> Для Notion</button>
                    </div>
                  )}
                  {sortedNotes.length ? sortedNotes.map((h) => (
                    <div key={h.id} className={`note-item bar-${h.color}`}>
                      <button className="note-main" onClick={() => { goToHighlight(h); setDrawer(null) }}>
                        <div className="note-quote">{h.text}</div>
                        {h.note && <div className="note-text">{h.note}</div>}
                        <div className="note-meta">{h.page ? `стор. ${h.page} · ` : ''}{new Date(h.createdAt).toLocaleDateString('uk-UA')}</div>
                      </button>
                      <div className="note-btns">
                        <IconButton icon="edit" label="Редагувати" onClick={() => setEditing(h)} />
                        <IconButton icon="card" label="Картка" onClick={() => setCard(h.text)} />
                      </div>
                    </div>
                  )) : (
                    <p className="muted pad">Цитат ще нема.<br />Виділи текст у книзі — з'явиться маркер.</p>
                  )}
                </>
              )}

              {drawer === 'journal' && (
                <JournalTab entries={journal} onAdd={addJournal} onRemove={removeJournal} onEdit={editJournal}
                  onJump={(j) => {
                    if (j.char != null && (j.version || '') === version && apiRef.current?.goToChar) apiRef.current.goToChar(j.char)
                    else apiRef.current?.goToPercent(j.percent || 0)
                    setDrawer(null)
                  }} />
              )}
            </div>
          </aside>
        </div>
      )}

      {editing && (
        <HighlightSheet h={editing} onClose={() => setEditing(null)} onSave={saveEditing} onDelete={removeEditing}
          onCard={() => { setCard(editing.text); setEditing(null) }} />
      )}

      {footnote && (
        <Sheet title="Примітка" onClose={() => setFootnote(null)}>
          <p className="footnote">{footnote}</p>
        </Sheet>
      )}

      {dict && <Dictionary text={dict} book={book} onClose={() => setDict(null)} />}
      {card && <QuoteCard text={card} book={book} onClose={() => setCard(null)} />}

      {settingsOpen && (
        <Sheet title="Вигляд" onClose={() => setSettingsOpen(false)}>
          <div className="set-row">
            {Object.entries(THEMES).map(([k, v]) => (
              <button key={k} className={`theme-btn t-${k}${settings.theme === k ? ' on' : ''}`} onClick={() => setSettings({ theme: k })}>{v}</button>
            ))}
          </div>
          {!isText ? (
            <Stepper label="Масштаб" value={`${Math.round(settings.pdfZoom * 100)}%`}
              onMinus={() => setSettings({ pdfZoom: Math.max(0.5, +(settings.pdfZoom - 0.1).toFixed(2)) })}
              onPlus={() => setSettings({ pdfZoom: Math.min(3, +(settings.pdfZoom + 0.1).toFixed(2)) })} />
          ) : (
            <>
              <div className="seg full">
                <button className={settings.pageMode !== 'pages' ? 'on' : ''} onClick={() => setSettings({ pageMode: 'scroll' })}>Скрол</button>
                <button className={settings.pageMode === 'pages' ? 'on' : ''} onClick={() => setSettings({ pageMode: 'pages' })}>Сторінки</button>
              </div>
              <Stepper label="Розмір шрифту" value={settings.fontSize}
                onMinus={() => setSettings({ fontSize: Math.max(12, settings.fontSize - 1) })}
                onPlus={() => setSettings({ fontSize: Math.min(40, settings.fontSize + 1) })} />
              <Stepper label="Міжрядковий" value={settings.lineHeight.toFixed(1)}
                onMinus={() => setSettings({ lineHeight: Math.max(1.1, +(settings.lineHeight - 0.1).toFixed(1)) })}
                onPlus={() => setSettings({ lineHeight: Math.min(2.4, +(settings.lineHeight + 0.1).toFixed(1)) })} />
              <Stepper label="Поля" value={settings.margin}
                onMinus={() => setSettings({ margin: Math.max(4, settings.margin - 4) })}
                onPlus={() => setSettings({ margin: Math.min(80, settings.margin + 4) })} />
              <div className="set-row">
                <button className={`theme-btn${settings.font === 'serif' ? ' on' : ''}`} style={{ fontFamily: 'Georgia, serif' }} onClick={() => setSettings({ font: 'serif' })}>З засічками</button>
                <button className={`theme-btn${settings.font === 'sans' ? ' on' : ''}`} style={{ fontFamily: 'system-ui, sans-serif' }} onClick={() => setSettings({ font: 'sans' })}>Без засічок</button>
              </div>
              <Toggle label="Bionic Reading" hint="Жирні початки слів — око читає швидше"
                checked={settings.bionic} onChange={(v) => setSettings({ bionic: v })} />
              <Toggle label="Фокус-режим" hint="Яскравий лише поточний абзац. Тап по абзацу — фокус на ньому"
                checked={settings.focus} onChange={(v) => setSettings({ focus: v })} />
            </>
          )}
          <p className="muted small">Тап зліва/справа — гортати, по центру — меню.{settings.pageMode === 'pages' && isText ? ' Можна гортати свайпом, колесом або стрілками.' : ''}</p>
        </Sheet>
      )}
    </div>
  )
}

function Toggle({ label, hint, checked, onChange }) {
  return (
    <label className="switch-row">
      <span>
        <b>{label}</b>
        {hint && <small>{hint}</small>}
      </span>
      <input type="checkbox" className="switch" checked={!!checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  )
}

function Stepper({ label, value, onMinus, onPlus }) {
  return (
    <div className="stepper">
      <span>{label}</span>
      <div>
        <button className="btn" onClick={onMinus}>−</button>
        <b>{value}</b>
        <button className="btn" onClick={onPlus}>+</button>
      </div>
    </div>
  )
}

function HighlightSheet({ h, onClose, onSave, onDelete, onCard }) {
  const [color, setColor] = useState(h.color)
  const [note, setNote] = useState(h.note || '')
  return (
    <Sheet title="Цитата" onClose={onClose}>
      <blockquote className={`quote bar-${color}`}>{h.text}</blockquote>
      <div className="set-row">
        {Object.keys(COLORS).map((c) => (
          <button key={c} className={`swatch hl-${c}${color === c ? ' on' : ''}`} aria-label={COLORS[c]} onClick={() => setColor(c)} />
        ))}
        <div className="spacer" />
        <button className="btn" onClick={onCard}><Icon name="card" size={18} /> Картка</button>
      </div>
      <textarea className="input" rows={4} placeholder="Твій коментар…" value={note} autoFocus={!h.note}
        onChange={(e) => setNote(e.target.value)} />
      <div className="actions">
        <button className="btn danger" onClick={onDelete}><Icon name="trash" size={18} /> Видалити</button>
        <div className="spacer" />
        <button className="btn primary" onClick={() => onSave({ color, note: note.trim() })}>Зберегти</button>
      </div>
    </Sheet>
  )
}

function JournalTab({ entries, onAdd, onRemove, onEdit, onJump }) {
  const [text, setText] = useState('')
  const [editId, setEditId] = useState(null)
  const [editText, setEditText] = useState('')
  return (
    <div className="journal">
      <form className="journal-form" onSubmit={(e) => { e.preventDefault(); if (text.trim()) { onAdd(text.trim()); setText('') } }}>
        <textarea className="input" rows={3} placeholder="Що думаєш про прочитане? Запиши думку — вона прив'яжеться до цього місця в книзі."
          value={text} onChange={(e) => setText(e.target.value)} />
        <button className="btn primary wide" type="submit" disabled={!text.trim()}>Додати думку</button>
      </form>
      {entries.length === 0 && <p className="muted pad">Тут буде твій щоденник по книзі.</p>}
      {entries.map((j) => (
        <div key={j.id} className="journal-item">
          {editId === j.id ? (
            <>
              <textarea className="input" rows={4} value={editText} autoFocus onChange={(e) => setEditText(e.target.value)} />
              <div className="actions">
                <button className="btn danger" onClick={() => { if (confirm('Видалити думку?')) onRemove(j.id) }}><Icon name="trash" size={16} /></button>
                <div className="spacer" />
                <button className="btn" onClick={() => setEditId(null)}>Скасувати</button>
                <button className="btn primary" onClick={() => { onEdit(j, editText.trim()); setEditId(null) }}>Зберегти</button>
              </div>
            </>
          ) : (
            <>
              <button className="journal-main" onClick={() => onJump(j)}>
                <div className="journal-text">{j.text}</div>
                <div className="note-meta">{new Date(j.createdAt).toLocaleString('uk-UA', { dateStyle: 'medium', timeStyle: 'short' })} · {Math.round((j.percent || 0) * 100)}%</div>
              </button>
              <IconButton icon="edit" label="Редагувати" onClick={() => { setEditId(j.id); setEditText(j.text) }} />
            </>
          )}
        </div>
      ))}
    </div>
  )
}
