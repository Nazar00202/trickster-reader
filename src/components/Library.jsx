import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getBooks, getShelves, putShelf, deleteShelf, uid, exportBackup, exportFull, restoreFrom, keepStorage, getAllHighlights } from '../lib/db'
import { dayKey, formatDuration, useStatsSummary } from '../lib/stats'
import { pluralBooks, pluralDays } from './Stats'
import { importFile, expandFiles, ACCEPT } from '../lib/importBook'
import { takeSharedFiles, onIncomingFiles, isTouchDevice } from '../lib/incoming'
import { usePersisted } from '../lib/settings'
import { Cover, Icon, IconButton, Sheet, toast } from './ui'
import BookSheet from './BookSheet'
import { TranslatorSheet } from './Translate'
import { isRunning, jobPercent, shownBook, useTranslateJob } from '../lib/translateBook'

const SORTS = {
  recent: 'Нещодавно відкриті',
  added: 'Нещодавно додані',
  title: 'За назвою',
  author: 'За автором',
  progress: 'За прогресом'
}

const SPECIAL = {
  all: 'Всі книги',
  reading: 'Читаю',
  finished: 'Прочитані'
}

function download(blob, name) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000)
}

export default function Library({ onOpen, onStats }) {
  const [books, setBooks] = useState([])
  const [allHl, setAllHl] = useState([])
  const [quoteShift, setQuoteShift] = useState(0)
  const [shelves, setShelves] = useState([])
  const [shelf, setShelf] = usePersisted('tr-shelf', 'all')
  const [sort, setSort] = usePersisted('tr-sort', 'recent')
  const [query, setQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [sortOpen, setSortOpen] = useState(false)
  const [active, setActive] = useState(null) // { id, mode }
  const [translatorOpen, setTranslatorOpen] = useState(false)
  const job = useTranslateJob()
  const activeBook = active && books.find((b) => b.id === active.id)
  const [shelfEdit, setShelfEdit] = useState(null) // {id?, name}
  const [busy, setBusy] = useState(null)
  const [drag, setDrag] = useState(false)
  const fileRef = useRef(null)
  const backupRef = useRef(null)

  const reload = useCallback(async () => {
    const [b, s, h] = await Promise.all([getBooks(), getShelves(), getAllHighlights()])
    setBooks(b)
    setShelves(s)
    setAllHl(h)
  }, [])

  useEffect(() => {
    reload()
    window.addEventListener('library-changed', reload)
    return () => window.removeEventListener('library-changed', reload)
  }, [reload])

  // якщо поличку видалили — повертаємось на "Всі"
  useEffect(() => {
    if (!SPECIAL[shelf] && shelves.length && !shelves.find((s) => s.id === shelf)) setShelf('all')
  }, [shelves, shelf, setShelf])

  const visible = useMemo(() => {
    let list = books.map(shownBook)
    if (shelf === 'reading') list = list.filter((b) => b.progress > 0 && !b.finished)
    else if (shelf === 'finished') list = list.filter((b) => b.finished)
    else if (shelf !== 'all') list = list.filter((b) => b.shelfIds?.includes(shelf))
    const q = query.trim().toLowerCase()
    if (q) list = list.filter((b) => {
      const o = books.find((x) => x.id === b.id) // шукаємо і за оригінальною назвою
      return `${b.title} ${b.author} ${o.title} ${o.author}`.toLowerCase().includes(q)
    })
    const cmp = {
      recent: (a, b) => (b.lastOpenedAt || b.addedAt) - (a.lastOpenedAt || a.addedAt),
      added: (a, b) => b.addedAt - a.addedAt,
      title: (a, b) => a.title.localeCompare(b.title, 'uk'),
      author: (a, b) => (a.author || '').localeCompare(b.author || '', 'uk') || a.title.localeCompare(b.title, 'uk'),
      progress: (a, b) => (b.progress || 0) - (a.progress || 0)
    }[sort]
    return [...list].sort(cmp)
  }, [books, shelf, query, sort])

  const counts = useMemo(() => {
    const c = { all: books.length, reading: 0, finished: 0 }
    for (const b of books) {
      if (b.finished) c.finished++
      else if (b.progress > 0) c.reading++
      for (const s of b.shelfIds || []) c[s] = (c[s] || 0) + 1
    }
    return c
  }, [books])

  async function handleFiles(fileList, { openSingle = false } = {}) {
    if (!fileList || !Array.from(fileList).length) return
    const target = SPECIAL[shelf] ? undefined : shelf
    setBusy('Читаю файли…')
    let files, skipped
    try {
      ({ files, skipped } = await expandFiles(fileList))
    } catch (e) {
      console.error(e)
      setBusy(null)
      toast('Не вдалось прочитати файли')
      return
    }
    const added = []
    const failed = []
    for (let i = 0; i < files.length; i++) {
      setBusy(`Додаю ${i + 1}/${files.length}: ${files[i].file.name}`)
      try {
        added.push(await importFile(files[i].file, { shelfId: target, format: files[i].format }))
      } catch (e) {
        console.error(e)
        failed.push({ name: files[i].file.name, msg: e?.message, full: e?.name === 'QuotaExceededError' })
      }
    }
    setBusy(null)
    await reload()
    if (added.length) keepStorage()
    if (failed.some((f) => f.full)) toast('На пристрої закінчилось місце: книга не збереглась')
    else if (failed.length === 1 && /DRM|HUFF/.test(failed[0].msg || '')) toast(`${failed[0].name}: ${failed[0].msg}`)
    else if (failed.length) toast(`Не вдалось відкрити: ${failed.map((f) => f.name).join(', ')}`)
    else if (skipped.length && !added.length) toast(`Формат не підтримується: ${skipped.join(', ')}`)
    else if (added.length) toast(added.length === 1 ? 'Книгу додано' : `Додано книг: ${added.length}${skipped.length ? ` (пропущено файлів: ${skipped.length})` : ''}`)
    if (openSingle && added.length === 1) onOpen(added[0].id)
  }

  // книги з "Поділитись" (Android) і "Відкрити за допомогою" (ПК)
  useEffect(() => {
    takeSharedFiles().then((files) => {
      if (location.hash === '#/shared') history.replaceState(null, '', location.pathname)
      if (files.length) handleFiles(files, { openSingle: true })
    })
    return onIncomingFiles((files) => handleFiles(files, { openSingle: true }))
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  async function saveShelf() {
    const name = shelfEdit.name.trim()
    if (!name) return
    const s = shelfEdit.id ? { ...shelves.find((x) => x.id === shelfEdit.id), name } : { id: uid(), name, createdAt: Date.now() }
    await putShelf(s)
    setShelfEdit(null)
    await reload()
    setShelf(s.id)
  }

  async function removeShelf(id) {
    if (!confirm('Видалити поличку? Книги залишаться в бібліотеці.')) return
    await deleteShelf(id)
    setShelfEdit(null)
    setShelf('all')
    reload()
  }

  async function doExport() {
    setMenuOpen(false)
    const data = await exportBackup()
    download(new Blob([JSON.stringify(data)], { type: 'application/json' }), `trickster-backup-${dayKey()}.json`)
  }

  async function doExportFull() {
    setMenuOpen(false)
    setBusy('Збираю копію з усіма книгами…')
    try {
      download(await exportFull(), `trickster-full-${dayKey()}.zip`)
    } catch (e) {
      console.error(e)
      toast('Не вистачило пам\'яті на копію з книгами. Збережи бекап без них')
    }
    setBusy(null)
  }

  async function doImportBackup(file) {
    if (!file) return
    setBusy('Відновлюю…')
    try {
      const n = await restoreFrom(file)
      toast(n ? `Відновлено, книг із файлами: ${n}` : 'Бекап відновлено')
      reload()
    } catch (e) {
      toast(e instanceof SyntaxError ? 'Файл бекапу пошкоджений' : e.message || 'Не вдалось прочитати бекап')
    }
    setBusy(null)
  }

  const currentShelf = shelves.find((s) => s.id === shelf)
  const summary = useStatsSummary([books])

  // цитата дня: стабільна протягом дня, кнопка "інша" перемикає
  const quote = useMemo(() => {
    const list = allHl.filter((h) => books.some((b) => b.id === h.bookId))
    if (!list.length) return null
    let seed = 0
    for (const ch of dayKey()) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0
    const h = list[(seed + quoteShift) % list.length]
    return { h, book: shownBook(books.find((b) => b.id === h.bookId)) }
  }, [allHl, books, quoteShift])

  return (
    <div
      className={`library${drag ? ' dragging' : ''}`}
      onDragOver={(e) => { e.preventDefault(); setDrag(true) }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDrag(false) }}
      onDrop={(e) => { e.preventDefault(); setDrag(false); handleFiles(e.dataTransfer.files) }}
    >
      <header className="topbar">
        {searchOpen ? (
          <>
            <IconButton icon="back" label="Закрити пошук" onClick={() => { setSearchOpen(false); setQuery('') }} />
            <input className="search-input" autoFocus placeholder="Назва або автор…" value={query} onChange={(e) => setQuery(e.target.value)} />
          </>
        ) : (
          <>
            <div className="brand"><Icon name="book" /> Trickster</div>
            <div className="spacer" />
            <IconButton icon="chart" label="Статистика" onClick={onStats} />
            <IconButton icon="search" label="Пошук" onClick={() => setSearchOpen(true)} />
            <IconButton icon="sort" label="Сортування" onClick={() => setSortOpen(true)} />
            <IconButton icon="dots" label="Меню" onClick={() => setMenuOpen(true)} />
          </>
        )}
      </header>

      {!searchOpen && books.length > 0 && summary && (
        <div className="widgets">
          <button className="today-card" onClick={onStats}>
            <div className={`streak${summary.streak ? ' on' : ''}`}>
              <Icon name="flame" size={26} />
              <b>{summary.streak}</b>
              <small>{pluralDays(summary.streak)}</small>
            </div>
            <div className="today-info">
              <div className="ti-row">
                <span>Сьогодні: <b>{formatDuration(summary.today.seconds)}</b></span>
                <Icon name="chart" size={18} />
              </div>
              {summary.goal ? (
                <>
                  <div className="ti-goal">Ціль {summary.year}: <b>{summary.finishedThisYear.length}</b> / {summary.goal} {pluralBooks(summary.goal)}</div>
                  <div className="goal-bar small"><div style={{ width: `${Math.min(100, (summary.finishedThisYear.length / summary.goal) * 100)}%` }} /></div>
                </>
              ) : <div className="ti-goal muted">Постав ціль на {summary.year} рік →</div>}
            </div>
          </button>
          {quote && (
            <div className="quote-card">
              <div className="qc-head">
                <span><Icon name="quote" size={16} /> Цитата дня</span>
                <IconButton icon="shuffle" label="Інша цитата" onClick={() => setQuoteShift((x) => x + 1)} />
              </div>
              <button className="qc-body" onClick={() => onOpen(quote.h.bookId, quote.h.id)}>
                <p className={`qc-text bar-${quote.h.color}`}>{quote.h.text}</p>
                {quote.h.note && <p className="qc-note">{quote.h.note}</p>}
                <span className="qc-book">{quote.book?.title}{quote.book?.author ? ` · ${quote.book.author}` : ''}</span>
              </button>
            </div>
          )}
        </div>
      )}

      <nav className="shelves">
        {Object.entries(SPECIAL).map(([id, name]) => (
          <button key={id} className={`chip${shelf === id ? ' on' : ''}`} onClick={() => setShelf(id)}>
            {name}<span className="count">{counts[id] || 0}</span>
          </button>
        ))}
        {shelves.map((s) => (
          <button key={s.id} className={`chip${shelf === s.id ? ' on' : ''}`}
            onClick={() => (shelf === s.id ? setShelfEdit({ id: s.id, name: s.name }) : setShelf(s.id))}
            title={shelf === s.id ? 'Натисни ще раз, щоб редагувати' : ''}>
            {s.name}<span className="count">{counts[s.id] || 0}</span>
          </button>
        ))}
        <button className="chip add" onClick={() => setShelfEdit({ name: '' })}>
          <Icon name="plus" size={16} /> Поличка
        </button>
      </nav>

      {currentShelf && (
        <div className="shelf-hint">
          Поличка «{currentShelf.name}» · <button className="link" onClick={() => setShelfEdit({ id: currentShelf.id, name: currentShelf.name })}>редагувати</button>
        </div>
      )}

      {busy && <div className="busy">{busy}</div>}
      {job && (
        <button className="busy tr-job" onClick={() => setActive({ id: job.bookId, mode: 'translate' })}>
          <Icon name="translate" size={18} />
          <span>{isRunning(job) ? `Перекладаю «${job.title}» · ${jobPercent(job)}%` : `Переклад «${job.title}» зупинився. Натисни, щоб продовжити`}</span>
        </button>
      )}

      {visible.length === 0 ? (
        <div className="empty">
          {books.length === 0 ? (
            <>
              <Icon name="book" size={48} />
              <h2>Бібліотека порожня</h2>
              <p>Додай книги: FB2, EPUB, MOBI, AZW3, PDF або ZIP-архів з книгами.<br />На ПК можна просто перетягнути файли у вікно.</p>
              <button className="btn primary" onClick={() => fileRef.current.click()}>
                <Icon name="plus" size={18} /> Додати книги
              </button>
            </>
          ) : (
            <p>Тут поки пусто.{SPECIAL[shelf] ? '' : ' Відкрий меню книги (⋮) → «Полички», щоб покласти її сюди.'}</p>
          )}
        </div>
      ) : (
        <main className="grid">
          {visible.map((b) => (
            <article key={b.id} className="tile">
              <button className="tile-cover" onClick={() => onOpen(b.id)} aria-label={`Читати ${b.title}`}>
                <Cover book={b} />
                {b.version && b.tr?.[b.version] && <span className="badge lang">{b.version === 'uk' ? 'УКР' : 'EN'}</span>}
                {b.finished ? <span className="badge done"><Icon name="check" size={14} /></span>
                  : b.progress > 0 ? <div className="progress"><div style={{ width: `${Math.round(b.progress * 100)}%` }} /></div> : null}
              </button>
              <div className="tile-info">
                <div className="tile-text" onClick={() => onOpen(b.id)}>
                  <div className="tile-title">{b.title}</div>
                  <div className="tile-author">{b.author || ' '}</div>
                </div>
                <IconButton icon="dots" label="Дії з книгою" onClick={() => setActive({ id: b.id, mode: 'main' })} />
              </div>
            </article>
          ))}
        </main>
      )}

      <button className="fab" onClick={() => fileRef.current.click()} aria-label="Додати книги">
        <Icon name="plus" size={28} />
      </button>

      <input ref={fileRef} type="file" hidden multiple accept={isTouchDevice() ? undefined : ACCEPT}
        onChange={(e) => { handleFiles(e.target.files); e.target.value = '' }} />
      <input ref={backupRef} type="file" hidden accept=".json,.zip,application/json,application/zip"
        onChange={(e) => { doImportBackup(e.target.files[0]); e.target.value = '' }} />

      {sortOpen && (
        <Sheet title="Сортування" onClose={() => setSortOpen(false)}>
          {Object.entries(SORTS).map(([k, v]) => (
            <button key={k} className={`row${sort === k ? ' on' : ''}`} onClick={() => { setSort(k); setSortOpen(false) }}>
              {v}{sort === k && <Icon name="check" size={18} />}
            </button>
          ))}
        </Sheet>
      )}

      {menuOpen && (
        <Sheet title="Меню" onClose={() => setMenuOpen(false)}>
          <button className="row" onClick={() => { setMenuOpen(false); fileRef.current.click() }}><Icon name="plus" /> Додати книги</button>
          <button className="row" onClick={() => { setMenuOpen(false); setShelfEdit({ name: '' }) }}><Icon name="shelf" /> Нова поличка</button>
          <button className="row" onClick={() => { setMenuOpen(false); setTranslatorOpen(true) }}><Icon name="translate" /> Перекладач</button>
          <button className="row" onClick={() => { setMenuOpen(false); onStats() }}><Icon name="chart" /> Статистика і ціль на рік</button>
          <button className="row" onClick={doExport}><Icon name="download" /> Бекап без книг (закладки, полички, прогрес)</button>
          <button className="row" onClick={doExportFull}><Icon name="download" /> Повна копія з книгами (ZIP)</button>
          <button className="row" onClick={() => { setMenuOpen(false); backupRef.current.click() }}><Icon name="upload" /> Відновити з бекапу</button>
          <p className="muted small">Все зберігається локально в цьому браузері. Щоб перейти на інший пристрій: збережи повну копію тут і відкрий її там через «Відновити з бекапу».</p>
        </Sheet>
      )}

      {shelfEdit && (
        <Sheet title={shelfEdit.id ? 'Поличка' : 'Нова поличка'} onClose={() => setShelfEdit(null)}>
          <form onSubmit={(e) => { e.preventDefault(); saveShelf() }} className="form">
            <input autoFocus className="input" placeholder="Назва полички" value={shelfEdit.name}
              onChange={(e) => setShelfEdit({ ...shelfEdit, name: e.target.value })} />
            <div className="actions">
              {shelfEdit.id && <button type="button" className="btn danger" onClick={() => removeShelf(shelfEdit.id)}><Icon name="trash" size={18} /> Видалити</button>}
              <div className="spacer" />
              <button type="submit" className="btn primary">Зберегти</button>
            </div>
          </form>
        </Sheet>
      )}

      {translatorOpen && (
        <TranslatorSheet books={books} onClose={() => setTranslatorOpen(false)}
          onPickBook={(b) => { setTranslatorOpen(false); setActive({ id: b.id, mode: 'translate' }) }} />
      )}

      {activeBook && (
        <BookSheet
          key={`${active.id}-${active.mode}`}
          initialMode={active.mode}
          book={activeBook}
          shelves={shelves}
          onClose={() => setActive(null)}
          onChanged={reload}
          onOpen={() => { setActive(null); onOpen(activeBook.id) }}
          onShelvesChanged={reload}
        />
      )}

      {drag && <div className="drop-overlay">Відпусти, щоб додати книги</div>}
    </div>
  )
}
