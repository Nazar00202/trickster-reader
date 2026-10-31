import { useEffect, useMemo, useRef, useState } from 'react'
import { dayKey, formatDuration, parseDay, setGoal, useStatsSummary } from '../lib/stats'
import { Cover, Icon, IconButton, Sheet } from './ui'

const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд']
const MONTHS = ['січ', 'лют', 'бер', 'кві', 'тра', 'чер', 'лип', 'сер', 'вер', 'жов', 'лис', 'гру']

function level(sec) {
  const m = sec / 60
  if (m <= 0.5) return 0
  if (m < 10) return 1
  if (m < 30) return 2
  if (m < 60) return 3
  return 4
}

export function pluralBooks(n) {
  const a = n % 10, b = n % 100
  if (a === 1 && b !== 11) return 'книга'
  if (a >= 2 && a <= 4 && (b < 12 || b > 14)) return 'книги'
  return 'книг'
}
export function pluralDays(n) {
  const a = n % 10, b = n % 100
  if (a === 1 && b !== 11) return 'день'
  if (a >= 2 && a <= 4 && (b < 12 || b > 14)) return 'дні'
  return 'днів'
}

/** Графік активності як на GitHub: 53 тижні × 7 днів */
function Heatmap({ byDate }) {
  const ref = useRef(null)
  const { weeks, months } = useMemo(() => {
    const today = new Date()
    const start = new Date(today)
    start.setDate(start.getDate() - 7 * 52)
    // до понеділка
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7))
    const weeks = []
    const months = []
    const d = new Date(start)
    let w = 0
    while (d <= today) {
      const col = []
      for (let i = 0; i < 7; i++) {
        const k = dayKey(d)
        col.push(d <= today ? { k, sec: byDate[k]?.seconds || 0, pages: byDate[k]?.pages || 0 } : null)
        if (d.getDate() === 1) months.push({ w, label: MONTHS[d.getMonth()] })
        d.setDate(d.getDate() + 1)
      }
      weeks.push(col)
      w++
    }
    return { weeks, months }
  }, [byDate])

  useEffect(() => { if (ref.current) ref.current.scrollLeft = ref.current.scrollWidth }, [weeks])

  return (
    <div className="heatmap-wrap" ref={ref}>
      <div className="heatmap" style={{ '--weeks': weeks.length }}>
        <div className="hm-months">
          {months.map((m) => <span key={`${m.w}-${m.label}`} style={{ gridColumn: m.w + 1 }}>{m.label}</span>)}
        </div>
        <div className="hm-days">{WEEKDAYS.map((d, i) => <span key={d}>{i % 2 === 0 ? d : ''}</span>)}</div>
        <div className="hm-grid">
          {weeks.map((col, wi) => (
            <div key={wi} className="hm-col">
              {col.map((c, di) => c
                ? <i key={di} className={`hm-cell l${level(c.sec)}`} title={`${parseDay(c.k).toLocaleDateString('uk-UA')}: ${formatDuration(c.sec)}${c.pages >= 1 ? `, ${Math.round(c.pages)} стор.` : ''}`} />
                : <i key={di} className="hm-cell empty" />)}
            </div>
          ))}
        </div>
      </div>
      <div className="hm-legend">менше {[0, 1, 2, 3, 4].map((l) => <i key={l} className={`hm-cell l${l}`} />)} більше</div>
    </div>
  )
}

export default function Stats({ onClose, onOpen }) {
  const [rev, setRev] = useState(0)
  const s = useStatsSummary([rev])
  const [goalEdit, setGoalEdit] = useState(null)

  const week = useMemo(() => {
    if (!s) return []
    const out = []
    const d = new Date()
    d.setDate(d.getDate() - 6)
    for (let i = 0; i < 7; i++) {
      const k = dayKey(d)
      out.push({ k, label: WEEKDAYS[(d.getDay() + 6) % 7], sec: s.byDate[k]?.seconds || 0, pages: s.byDate[k]?.pages || 0 })
      d.setDate(d.getDate() + 1)
    }
    return out
  }, [s])

  const topBooks = useMemo(() => {
    if (!s) return []
    const totals = {}
    for (const day of s.stats) for (const [id, sec] of Object.entries(day.books || {})) totals[id] = (totals[id] || 0) + sec
    return Object.entries(totals)
      .map(([id, sec]) => ({ book: s.books.find((b) => b.id === id), sec }))
      .filter((x) => x.book)
      .sort((a, b) => b.sec - a.sec)
      .slice(0, 5)
  }, [s])

  if (!s) return <div className="reader-msg">…</div>

  const weekSec = week.reduce((a, x) => a + x.sec, 0)
  const weekPages = week.reduce((a, x) => a + x.pages, 0)
  const totalSec = s.stats.reduce((a, x) => a + x.seconds, 0)
  const totalPages = s.stats.reduce((a, x) => a + x.pages, 0)
  const maxWeek = Math.max(60, ...week.map((x) => x.sec))
  const done = s.finishedThisYear.length
  const goalPct = s.goal ? Math.min(100, (done / s.goal) * 100) : 0
  // очікуваний темп: скільки книг мало бути прочитано на сьогодні
  const yearFrac = (Date.now() - new Date(s.year, 0, 1)) / (new Date(s.year + 1, 0, 1) - new Date(s.year, 0, 1))
  const expected = s.goal * yearFrac
  const pace = s.goal ? (done >= expected ? 'Йдеш з випередженням графіка' : `Відставання ~${Math.ceil(expected - done)} ${pluralBooks(Math.ceil(expected - done))}`) : ''

  return (
    <div className="stats-page">
      <header className="topbar">
        <IconButton icon="back" label="Назад" onClick={onClose} />
        <div className="brand">Статистика</div>
      </header>

      <div className="stats-cards">
        <div className="stat-card accent">
          <Icon name="flame" />
          <b>{s.streak}</b>
          <span>{pluralDays(s.streak)} поспіль</span>
          <small>рекорд: {s.bestStreak}</small>
        </div>
        <div className="stat-card">
          <Icon name="clock" />
          <b>{formatDuration(s.today.seconds)}</b>
          <span>сьогодні</span>
          <small>{Math.round(s.today.pages)} стор.</small>
        </div>
        <div className="stat-card">
          <Icon name="chart" />
          <b>{formatDuration(weekSec)}</b>
          <span>за 7 днів</span>
          <small>{Math.round(weekPages)} стор.</small>
        </div>
        <div className="stat-card">
          <Icon name="book" />
          <b>{Math.round(totalSec / 3600)} год</b>
          <span>всього</span>
          <small>{Math.round(totalPages)} стор. · {Math.round(s.secPerPage)} с/стор.</small>
        </div>
      </div>

      <section className="stats-section">
        <div className="section-head">
          <h3><Icon name="target" size={20} /> Ціль на {s.year}</h3>
          <button className="btn" onClick={() => setGoalEdit(String(s.goal || 24))}>{s.goal ? 'Змінити' : 'Поставити ціль'}</button>
        </div>
        {s.goal ? (
          <>
            <div className="goal-line"><b>{done}</b> / {s.goal} {pluralBooks(s.goal)}<span className="muted">{pace}</span></div>
            <div className="goal-bar"><div style={{ width: `${goalPct}%` }} /><i style={{ left: `${Math.min(100, yearFrac * 100)}%` }} title="Де треба бути зараз" /></div>
          </>
        ) : <p className="muted">Скільки книг хочеш прочитати цього року? Книга зараховується, коли дочитаєш до кінця або позначиш прочитаною.</p>}
        {s.finishedThisYear.length > 0 && (
          <div className="finished-row">
            {s.finishedThisYear.sort((a, b) => a.finishedAt - b.finishedAt).map((b) => (
              <button key={b.id} className="finished-cover" title={b.title} onClick={() => onOpen(b.id)}><Cover book={b} /></button>
            ))}
          </div>
        )}
      </section>

      <section className="stats-section">
        <h3>Активність за рік</h3>
        <Heatmap byDate={s.byDate} />
      </section>

      <section className="stats-section">
        <h3>Останні 7 днів</h3>
        <div className="week-bars">
          {week.map((d) => (
            <div key={d.k} className={`wb${d.k === dayKey() ? ' today' : ''}`}>
              <small>{d.sec >= 60 ? Math.round(d.sec / 60) : ''}</small>
              <div className="wb-bar"><div style={{ height: `${(d.sec / maxWeek) * 100}%` }} /></div>
              <span>{d.label}</span>
            </div>
          ))}
        </div>
        <p className="muted small">хвилин на день</p>
      </section>

      {topBooks.length > 0 && (
        <section className="stats-section">
          <h3>Найбільше часу</h3>
          {topBooks.map(({ book, sec }) => (
            <button key={book.id} className="top-book" onClick={() => onOpen(book.id)}>
              <div className="tb-cover"><Cover book={book} /></div>
              <div className="tb-info">
                <div className="tile-title">{book.title}</div>
                <div className="tile-author">{book.author}</div>
              </div>
              <b>{formatDuration(sec)}</b>
            </button>
          ))}
        </section>
      )}

      {goalEdit != null && (
        <Sheet title={`Ціль на ${s.year}`} onClose={() => setGoalEdit(null)}>
          <form className="form" onSubmit={(e) => { e.preventDefault(); setGoal(Math.max(0, parseInt(goalEdit, 10) || 0), s.year); setGoalEdit(null); setRev((r) => r + 1) }}>
            <label>Скільки книг прочитати
              <input className="input" type="number" min="0" max="500" inputMode="numeric" autoFocus value={goalEdit} onChange={(e) => setGoalEdit(e.target.value)} />
            </label>
            <div className="set-row">
              {[12, 24, 36, 52].map((n) => <button type="button" key={n} className="btn" onClick={() => setGoalEdit(String(n))}>{n}</button>)}
            </div>
            <button className="btn primary" type="submit">Зберегти</button>
          </form>
        </Sheet>
      )}
    </div>
  )
}
