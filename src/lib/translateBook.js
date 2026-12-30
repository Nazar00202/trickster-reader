import { useSyncExternalStore } from 'react'
import { deleteTranslation, getBook, getFile, getTranslation, patchTranslationInfo, putTranslation, updateBook } from './db'
import { collectUnits, extractPdf, renderBook, sourceTexts, translationMap } from './bookText'
import { Stopped, detectLang, googleBlocked, makeGroups, prepareLocal, resetLimits, translateGroup } from './translator'
import { geminiKey } from './gemini'
import { toast } from '../components/ui'

// Переклад цілої книги. Іде у фоні, поки застосунок відкритий (можна читати далі),
// одночасно — одна книга. Перекладене зберігається, тож після зупинки продовжує з місця.

const WORKERS = 2
const SAVE_MS = 8000

let job = null // { bookId, title, to, phase: prep|work|error, done, total, note, startedAt, startDone }
let ctl = null
const subs = new Set()
const set = (patch) => { job = patch && { ...job, ...patch }; subs.forEach((f) => f()) }
const subscribe = (f) => { subs.add(f); return () => subs.delete(f) }
const changed = () => window.dispatchEvent(new CustomEvent('library-changed'))

export const useTranslateJob = () => useSyncExternalStore(subscribe, () => job)
export const isRunning = (j) => !!j && j.phase !== 'error'
export const jobPercent = (j) => (j?.total ? Math.floor((j.done / j.total) * 100) : 0)

/** Книга з назвою, автором і описом вибраної мови */
export function shownBook(book) {
  const t = book?.version && book.tr?.[book.version]
  return t ? { ...book, title: t.title || book.title, author: t.author || book.author, annotation: t.annotation || book.annotation } : book
}

export function stopTranslation() { ctl?.abort() }

export async function removeTranslation(bookId, to) {
  if (job?.bookId === bookId && job.to === to) { if (isRunning(job)) return; set(null) }
  await deleteTranslation(bookId, to)
  changed()
}

export async function startTranslation(book, from, to) {
  if (isRunning(job)) { toast('Зачекай: вже перекладається інша книга'); return }
  if (googleBlocked() && !geminiKey()) {
    // Google щойно відмовляв: готуємо переклад на пристрої, поки діє натискання кнопки
    const known = book.tr?.[to]?.from
    prepareLocal(from !== 'auto' ? from : known || (/[а-яіїєґ]/i.test(book.title) ? (to === 'uk' ? 'ru' : 'uk') : 'en'), to)
  }
  resetLimits()
  ctl = new AbortController()
  const { signal } = ctl
  job = null
  set({ bookId: book.id, title: book.title, to, phase: 'prep', done: 0, total: 0, note: 'Готую текст…' })
  const unlock = keepAwake()
  try {
    await run(book.id, from, to, signal)
    set(null)
    toast('Переклад готовий')
  } catch (e) {
    if (e instanceof Stopped || signal.aborted) set(null)
    else {
      console.error(e)
      set({ phase: 'error', note: e?.message || 'Не вдалось перекласти' })
    }
  } finally {
    unlock()
    changed()
  }
}

async function run(bookId, from, to, signal) {
  const book = await getBook(bookId)
  const blob = await getFile(bookId)
  if (!book || !blob) throw new Error('Файлу цієї книги нема на цьому пристрої')
  const old = await getTranslation(bookId, to)

  let pdf = old?.pdf || null
  if (book.format === 'pdf' && !pdf) {
    pdf = await extractPdf(blob, (n, all) => {
      if (signal.aborted) throw new Stopped()
      if (n % 10 === 0) set({ note: `Читаю PDF: ${n} з ${all} стор.` })
    })
    if (!pdf.paras.some((p) => /\p{L}/u.test(p.t))) throw new Error('У цьому PDF нема тексту, лише скановані сторінки')
  }
  const res = await renderBook(book, blob, pdf)
  const src = sourceTexts(book, collectUnits(res.root), res.toc)
  res.cleanup()
  if (from === 'auto') from = detectLang(src.join('\n'))
  if (from === to) throw new Error('Книга вже цією мовою')

  const known = old ? translationMap(old) : new Map()
  const rec = { src, out: src.map((s) => known.get(s) || null), pdf }
  const sum = (idx) => idx.reduce((n, i) => n + src[i].length, 0)
  const todo = src.map((_, i) => i).filter((i) => !rec.out[i])
  const total = sum(src.map((_, i) => i))
  let done = total - sum(todo)
  set({ phase: 'work', done, startDone: done, total, note: '', startedAt: Date.now() })

  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim()
  const save = async () => {
    const map = translationMap(rec)
    const alive = await patchTranslationInfo(bookId, to, {
      from,
      pct: done >= total ? 100 : Math.min(99, Math.floor((done / total) * 100)),
      title: map.get(clean(book.title)) || '',
      author: map.get(clean(book.author)) || '',
      annotation: map.get(clean(book.annotation)) || ''
    })
    if (!alive) { ctl.abort(); throw new Stopped() } // книгу видалили
    await putTranslation(bookId, to, rec)
  }

  const groups = makeGroups(src, todo)
  const inner = new AbortController() // помилка одного потоку зупиняє решту
  const stop = () => inner.abort()
  signal.addEventListener('abort', stop)
  let next = 0
  let failure = null
  let saved = Date.now()
  let saving = null
  const worker = async () => {
    while (next < groups.length && !inner.signal.aborted) {
      const g = groups[next++]
      const out = await translateGroup(g.map((i) => src[i]), {
        from, to, patient: true, signal: inner.signal, onWait: (note) => { if (job.note !== note) set({ note }) }
      })
      g.forEach((i, k) => { rec.out[i] = out[k] || src[i] })
      done += sum(g)
      set({ done })
      if (!saving && Date.now() - saved > SAVE_MS) {
        saving = save()
        try { await saving } finally { saving = null; saved = Date.now() }
      }
    }
  }
  await Promise.all(Array.from({ length: WORKERS }, () => worker().catch((e) => { failure ||= e; stop() })))
  signal.removeEventListener('abort', stop)
  if (done > 0) await save()
  if (failure) throw failure
  if (signal.aborted) throw new Stopped()
  await updateBook(bookId, { version: to })
}

/** Екран не гасне, поки йде переклад: інакше телефон заморожує застосунок */
function keepAwake() {
  let lock = null
  let off = false
  const get = async () => {
    if (document.visibilityState !== 'visible') return
    try {
      lock = await navigator.wakeLock?.request('screen')
      if (off) lock?.release()
    } catch { /* не підтримується або економія батареї */ }
  }
  get()
  document.addEventListener('visibilitychange', get)
  return () => { off = true; document.removeEventListener('visibilitychange', get); lock?.release().catch(() => {}) }
}
