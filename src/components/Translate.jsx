import { useEffect, useRef, useState } from 'react'
import { usePersisted } from '../lib/settings'
import { FROM_LANGS, MAX_TEXT, TO_LANGS, Stopped, resetLimits, translateText } from '../lib/translator'
import { checkGeminiKey, geminiKey, setGeminiKey } from '../lib/gemini'
import { isRunning, jobPercent, removeTranslation, shownBook, startTranslation, stopTranslation, useTranslateJob } from '../lib/translateBook'
import { formatDuration } from '../lib/stats'
import { Icon, Sheet, toast } from './ui'

function useLangs() {
  const [v, setV] = usePersisted('tr-langs', { from: 'auto', to: 'uk' })
  return [v, (p) => setV({ ...v, ...p })]
}

function Langs({ value, onChange, disabled }) {
  const { from, to } = value
  return (
    <div className="tr-langs">
      <select className="input" aria-label="З мови" value={from} disabled={disabled}
        onChange={(e) => { const f = e.target.value; onChange({ from: f, to: f === to ? (to === 'uk' ? 'en' : 'uk') : to }) }}>
        {Object.entries(FROM_LANGS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      <span aria-hidden="true">→</span>
      <select className="input" aria-label="На мову" value={to} disabled={disabled}
        onChange={(e) => { const t = e.target.value; onChange({ to: t, from: from === t ? 'auto' : from }) }}>
        {Object.entries(TO_LANGS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
    </div>
  )
}

/** Ключ Gemini: з ним книги перекладаються без лімітів Google Translate */
function GeminiKey({ gemini, onChange }) {
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function save(e) {
    e.preventDefault()
    const k = value.replace(/\s+/g, '')
    if (!k || busy) return
    setBusy(true)
    setError('')
    try {
      await checkGeminiKey(k)
      setGeminiKey(k)
      setValue('')
      setOpen(false)
      onChange(true)
      toast('Gemini підключено')
    } catch (x) { setError(x.message) }
    setBusy(false)
  }

  if (gemini) {
    return (
      <div className="tr-key on">
        <span><Icon name="check" size={18} /> Перекладає Gemini</span>
        <button className="btn" onClick={() => { if (confirm('Прибрати ключ Gemini з цього пристрою?')) { setGeminiKey(''); onChange(false) } }}>Прибрати ключ</button>
      </div>
    )
  }
  if (!open) return <button className="btn wide" onClick={() => setOpen(true)}>Підключити Gemini, щоб не було лімітів</button>
  return (
    <form className="tr-key" onSubmit={save}>
      <p className="small">1. <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">Відкрий Google AI Studio</a>, увійди в Google і створи ключ (Create API key). Це безкоштовно.</p>
      <p className="small">2. Скопіюй ключ і встав сюди. Він зберігається лише на цьому пристрої.</p>
      <input className="input" type="password" autoComplete="off" aria-label="Ключ Gemini" placeholder="Ключ Gemini" value={value} onChange={(e) => setValue(e.target.value)} />
      {error && <p className="tr-error">{error}</p>}
      <button className="btn primary wide" type="submit" disabled={!value.trim() || busy}>{busy ? 'Перевіряю…' : 'Зберегти ключ'}</button>
    </form>
  )
}

/** Переклад однієї книги: запуск, прогрес, продовження, видалення */
export function BookTranslate({ book }) {
  const job = useTranslateJob()
  const [langs, setLangs] = useLangs()
  const [gemini, setGemini] = useState(() => !!geminiKey())
  const mine = job?.bookId === book.id ? job : null
  const running = isRunning(mine)
  const other = isRunning(job) && !mine
  const to = running ? mine.to : langs.to
  const info = book.tr?.[to]
  const pct = running && mine.total ? jobPercent(mine) : info?.pct || 0
  const spent = running && mine.startedAt ? (Date.now() - mine.startedAt) / 1000 : 0
  const left = running && mine.done > mine.startDone && spent > 5
    ? (spent / (mine.done - mine.startDone)) * (mine.total - mine.done) : null

  return (
    <div className="tr-book">
      <Langs value={running ? { from: langs.from, to } : langs} onChange={setLangs} disabled={running} />
      <GeminiKey gemini={gemini} onChange={setGemini} />
      {(running || info) && (
        <>
          <div className="goal-bar"><div style={{ width: `${pct}%` }} /></div>
          <p className="muted small">
            {pct === 100 && !running ? 'Перекладено повністю' : `Перекладено ${pct}%`}
            {left != null && ` · лишилось ~${formatDuration(left)}`}
          </p>
        </>
      )}
      {mine?.note && <p className={mine.phase === 'error' ? 'tr-error' : 'muted small'}>{mine.note}</p>}
      {running ? (
        <button className="btn wide" onClick={stopTranslation}>Зупинити</button>
      ) : pct < 100 && (
        <button className="btn primary wide" disabled={other} onClick={() => startTranslation(book, langs.from, to)}>
          {info || mine?.phase === 'error' ? 'Продовжити переклад' : 'Перекласти книгу'}
        </button>
      )}
      {other && <p className="muted small">Зараз перекладається «{job.title}». Дочекайся або зупини.</p>}
      {info && !running && (
        <button className="row danger" onClick={() => {
          if (confirm(`Видалити переклад (${TO_LANGS[to].toLowerCase()})? Оригінал залишиться.`)) removeTranslation(book.id, to)
        }}><Icon name="trash" /> Видалити цей переклад</button>
      )}
      <p className="muted small">
        Можна читати далі, але не закривай застосунок. Якщо переклад перерветься, він продовжиться з того ж місця. {gemini ? 'Текст книги йде в Google Gemini. На безкоштовному ключі Google може використовувати його для покращення своїх сервісів.' : 'Текст книги йде на сервери Google Translate.'}
        {book.format === 'pdf' && ' Переклад PDF буде звичайним текстом, без картинок і верстки сторінок.'}
      </p>
    </div>
  )
}

/** Перемикач мови книги: одна книга в бібліотеці, різні версії тексту */
export function VersionSwitch({ book, onPick }) {
  const list = Object.keys(TO_LANGS).filter((k) => book.tr?.[k])
  if (!list.length) return null
  return (
    <div className="seg full" role="group" aria-label="Мова книги">
      {['', ...list].map((k) => (
        <button key={k} aria-pressed={(book.version || '') === k} className={(book.version || '') === k ? 'on' : ''} onClick={() => onPick(k)}>
          {k ? TO_LANGS[k] : 'Оригінал'}{k && book.tr[k].pct < 100 ? ` ${book.tr[k].pct}%` : ''}
        </button>
      ))}
    </div>
  )
}

/** Меню → Перекладач: книга з бібліотеки або вставлений текст */
export function TranslatorSheet({ books, onPickBook, onClose }) {
  const [tab, setTab] = useState('book')
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const list = books
    .filter((b) => `${b.title} ${b.author}`.toLowerCase().includes(q))
    .sort((a, b) => (b.lastOpenedAt || b.addedAt) - (a.lastOpenedAt || a.addedAt))
  return (
    <Sheet title="Перекладач" onClose={onClose}>
      <div className="seg full">
        <button className={tab === 'book' ? 'on' : ''} onClick={() => setTab('book')}>Книга</button>
        <button className={tab === 'text' ? 'on' : ''} onClick={() => setTab('text')}>Текст</button>
      </div>
      {tab === 'text' ? <TextTranslate /> : (
        <>
          {books.length > 6 && <input className="input" placeholder="Знайти книгу…" value={query} onChange={(e) => setQuery(e.target.value)} />}
          {!list.length && <p className="muted">{books.length ? 'Нічого не знайдено' : 'Спершу додай книгу в бібліотеку.'}</p>}
          {list.map((b) => {
            const done = Object.keys(TO_LANGS).filter((k) => b.tr?.[k]).map((k) => `${TO_LANGS[k]} ${b.tr[k].pct}%`)
            return (
              <button key={b.id} className="row" onClick={() => onPickBook(b)}>
                <Icon name="book" />
                <span className="tr-item"><b>{shownBook(b).title}</b><small>{[b.author, ...done].filter(Boolean).join(' · ')}</small></span>
              </button>
            )
          })}
        </>
      )}
    </Sheet>
  )
}

function TextTranslate() {
  const [langs, setLangs] = useLangs()
  const [src, setSrc] = useState('')
  const [out, setOut] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const ctl = useRef(null)
  useEffect(() => () => ctl.current?.abort(), [])

  async function go() {
    ctl.current = new AbortController()
    setBusy(true)
    setNote('')
    resetLimits()
    try {
      setOut(await translateText(src, { ...langs, signal: ctl.current.signal, onWait: setNote }))
    } catch (e) {
      if (!(e instanceof Stopped)) setNote(e.message)
    }
    setBusy(false)
  }
  async function copy() {
    try { await navigator.clipboard.writeText(out); toast('Скопійовано') } catch { toast('Не вдалось скопіювати') }
  }
  return (
    <div className="tr-book">
      <Langs value={langs} onChange={setLangs} disabled={busy} />
      <textarea className="input" rows={6} maxLength={MAX_TEXT} placeholder="Встав текст…" value={src} onChange={(e) => setSrc(e.target.value)} />
      <button className="btn primary wide" disabled={!src.trim() || busy} onClick={go}>{busy ? 'Перекладаю…' : 'Перекласти'}</button>
      {note && <p className="muted small">{note}</p>}
      {out && (
        <>
          <textarea className="input" rows={6} readOnly aria-label="Переклад" value={out} />
          <button className="btn wide" onClick={copy}><Icon name="copy" size={18} /> Копіювати</button>
        </>
      )}
    </div>
  )
}
