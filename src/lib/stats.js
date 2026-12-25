import { useEffect, useState } from 'react'
import { getBooks, getStats } from './db.js'

// Дата в локальному часовому поясі: 'YYYY-MM-DD'
export function dayKey(d = new Date()) {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function parseDay(key) {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, m - 1, d)
}

export const MIN_STREAK_SECONDS = 60 // день зараховується, якщо читав хоча б хвилину
export const DEFAULT_SEC_PER_PAGE = 60 // ~250 слів на хвилину
export const CHARS_PER_PAGE = 1500 // "умовна сторінка" для FB2/EPUB

/** Серія днів поспіль (сьогодні ще можна не читати — серія не згорає до кінця дня) */
export function calcStreak(statsByDate) {
  let streak = 0
  const d = new Date()
  const today = statsByDate[dayKey(d)]
  if (!today || today.seconds < MIN_STREAK_SECONDS) d.setDate(d.getDate() - 1)
  for (;;) {
    const s = statsByDate[dayKey(d)]
    if (!s || s.seconds < MIN_STREAK_SECONDS) break
    streak++
    d.setDate(d.getDate() - 1)
  }
  return streak
}

export function calcBestStreak(stats) {
  const days = stats.filter((s) => s.seconds >= MIN_STREAK_SECONDS).map((s) => s.date).sort()
  let best = 0, cur = 0, prev = null
  for (const k of days) {
    if (prev) {
      const p = parseDay(prev); p.setDate(p.getDate() + 1)
      cur = dayKey(p) === k ? cur + 1 : 1
    } else cur = 1
    best = Math.max(best, cur)
    prev = k
  }
  return best
}

/** Секунд на сторінку — з усієї історії читання */
export function secPerPage(stats) {
  let sec = 0, pages = 0
  for (const s of stats) { sec += s.seconds; pages += s.pages }
  if (pages < 5) return DEFAULT_SEC_PER_PAGE
  return Math.min(300, Math.max(15, sec / pages))
}

export function formatDuration(sec) {
  sec = Math.max(0, Math.round(sec))
  // спершу округлюємо до хвилин, інакше 59:50 показувалось як «60 хв»
  const total = Math.round(sec / 60)
  const h = Math.floor(total / 60)
  const m = total % 60
  if (h && m) return `${h} год ${m} хв`
  if (h) return `${h} год`
  if (m) return `${m} хв`
  return sec > 0 ? '<1 хв' : '0 хв'
}

// ---------- річна ціль ----------
const GOAL_KEY = 'tr-goal'
export function getGoal(year = new Date().getFullYear()) {
  try { return JSON.parse(localStorage.getItem(GOAL_KEY) || '{}')[year] || 0 } catch { return 0 }
}
export function setGoal(count, year = new Date().getFullYear()) {
  try {
    const all = JSON.parse(localStorage.getItem(GOAL_KEY) || '{}')
    all[year] = count
    localStorage.setItem(GOAL_KEY, JSON.stringify(all))
  } catch { /* */ }
}

/** Хук: зведена статистика для бібліотеки та екрану статистики */
export function useStatsSummary(deps = []) {
  const [data, setData] = useState(null)
  useEffect(() => {
    let alive = true
    ;(async () => {
      const [stats, books] = await Promise.all([getStats(), getBooks()])
      const byDate = Object.fromEntries(stats.map((s) => [s.date, s]))
      const year = new Date().getFullYear()
      const finishedThisYear = books.filter((b) => b.finished && b.finishedAt && new Date(b.finishedAt).getFullYear() === year)
      const today = byDate[dayKey()] || { seconds: 0, pages: 0 }
      if (alive) {
        setData({
          stats, byDate, books, year, today,
          streak: calcStreak(byDate),
          bestStreak: calcBestStreak(stats),
          goal: getGoal(year),
          finishedThisYear,
          secPerPage: secPerPage(stats)
        })
      }
    })()
    return () => { alive = false }
  }, deps) // eslint-disable-line react-hooks/exhaustive-deps
  return data
}
