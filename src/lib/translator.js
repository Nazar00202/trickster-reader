import { GEMINI_CHUNK, geminiKey, geminiList, resetGemini } from './gemini'

// Є ключ Gemini — перекладає він (офіційний ліміт, вистачає на книги). Без ключа — Google Translate.
// Рушій перекладу. Порт «Перекладача» з NEXUS (resources/perekladach/perekladach.py):
// частини до 1800 символів, рівний темп запитів, очікування при лімітах. Запасний рушій — вбудований у Chrome переклад на пристрої (ПК, Android з Chrome 161).
// Microsoft прибрано: edge.microsoft.com/translate/auth з літа 2026 віддає 404.

export const FROM_LANGS = { auto: 'Визначити', ru: 'Російська', en: 'Англійська', uk: 'Українська' }
export const TO_LANGS = { uk: 'Українська', en: 'Англійська' }
export const MAX_TEXT = 50_000

const MAX_CHUNK = 1800
const GET_LIMIT = 6000 // довжина закодованого тексту в адресі
const TIMEOUT = 25_000
const PACE = 700 // пауза між запитами, щоб Google не обмежував
const WAITS = [1, 3, 5, 10, 10, 10] // хвилини очікування, коли Google відмовляє

class RateLimited extends Error {}
class Mismatch extends Error {}
export class Stopped extends Error {}

/** ru | uk — за характерними літерами, інакше auto (визначить сам перекладач) */
export function detectLang(text) {
  const s = text.slice(0, 200_000)
  const n = (re) => (s.match(re) || []).length
  const ru = n(/[ыэъё]/gi)
  const uk = n(/[іїєґ]/gi)
  if (n(/[а-яіїєґё]/gi) < n(/[a-z]/gi) || ru + uk < 3) return 'auto'
  return ru > uk ? 'ru' : 'uk'
}

async function request(url, opts, signal) {
  const ctl = new AbortController()
  const abort = () => ctl.abort()
  if (signal?.aborted) throw new Stopped()
  signal?.addEventListener('abort', abort)
  const t = setTimeout(abort, TIMEOUT)
  try {
    const res = await fetch(url, { ...opts, signal: ctl.signal })
    if (res.status === 429) throw new RateLimited('429')
    if (!res.ok) throw Object.assign(new Error(`сервер відповів кодом ${res.status}`), { status: res.status })
    return await res.text()
  } catch (e) {
    if (signal?.aborted) throw new Stopped()
    throw e
  } finally {
    clearTimeout(t)
    signal?.removeEventListener('abort', abort)
  }
}

// ---------- рушії ----------
const G = 'https://translate.googleapis.com/translate_a/single'

function parseGoogle(raw, count) {
  const out = (JSON.parse(raw)[0] || []).map((s) => s?.[0] || '').join('').split('\n')
  if (out.length !== count) throw new Mismatch()
  return out.map((x) => x.trim())
}

async function googlePost(texts, from, to, signal) {
  const q = new URLSearchParams({ client: 'gtx', sl: from, tl: to, dt: 't' })
  const raw = await request(`${G}?${q}`, { method: 'POST', body: new URLSearchParams({ q: texts.join('\n') }) }, signal)
  return parseGoogle(raw, texts.length)
}

// той самий запит, що й у словнику; короткими порціями, бо текст іде в адресі
async function googleGet(texts, from, to, signal) {
  const out = []
  for (let i = 0; i < texts.length;) {
    let j = i
    let size = 0
    while (j < texts.length) {
      const len = encodeURIComponent(texts[j]).length + 3
      if (j > i && size + len > GET_LIMIT) break
      size += len
      j++
    }
    const part = texts.slice(i, j)
    const q = new URLSearchParams({ client: 'gtx', sl: from, tl: to, dt: 't', q: part.join('\n') })
    out.push(...parseGoogle(await request(`${G}?${q}`, {}, signal), part.length))
    i = j
  }
  return out
}

// ---------- переклад на пристрої (Chrome Translator API) ----------
const local = {}

/** Викликати з натискання кнопки: перше завантаження моделі браузер дозволяє лише так */
export function prepareLocal(from, to) {
  if (!('Translator' in self) || from === 'auto' || from === to) return null
  const key = `${from}-${to}`
  local[key] ||= (async () => {
    const pair = { sourceLanguage: from, targetLanguage: to }
    if (await self.Translator.availability(pair) === 'unavailable') return null
    return self.Translator.create(pair)
  })().catch(() => { delete local[key]; return null })
  return local[key]
}

const quiet = (p) => { p.catch(() => {}); return p }

async function onDevice(texts, from, to, signal) {
  // модель може вантажитись довго або зависнути — зупинка й таймаут працюють завжди
  const timer = new AbortController()
  const limit = (promise, ms) => Promise.race([promise, quiet(sleep(ms, timer.signal).then(() => null))])
  const stop = () => timer.abort()
  if (signal?.aborted) throw new Stopped()
  signal?.addEventListener('abort', stop)
  try {
    const tr = await limit(prepareLocal(from, to), 60_000)
    if (!tr) return null
    const out = []
    for (const t of texts) {
      const res = await limit(tr.translate(t), 60_000)
      if (typeof res !== 'string') return null
      out.push(res.replace(/\s+/g, ' ').trim())
    }
    return out
  } finally {
    signal?.removeEventListener('abort', stop)
    timer.abort()
  }
}

export function sleep(ms, signal) {
  return new Promise((res, rej) => {
    const stop = () => { clearTimeout(t); rej(new Stopped()) }
    const t = setTimeout(() => { signal?.removeEventListener('abort', stop); res() }, ms)
    if (signal?.aborted) stop()
    else signal?.addEventListener('abort', stop, { once: true })
  })
}

// ---------- Google: темп і ліміти ----------
let nextAt = 0
let blockedUntil = 0
let strikes = 0
let postBroken = false

export const googleBlocked = () => blockedUntil > Date.now()
/** Нова спроба вручну — не чекаємо попередньої паузи */
export function resetLimits() { blockedUntil = 0; strikes = 0; resetGemini() }
const chunk = () => (geminiKey() ? GEMINI_CHUNK : MAX_CHUNK)

async function google(texts, from, to, signal) {
  const at = Math.max(Date.now(), nextAt)
  nextAt = at + PACE
  if (at > Date.now()) await sleep(at - Date.now(), signal)
  const run = async (list) => {
    if (!postBroken) {
      try { return await googlePost(list, from, to, signal) } catch (e) {
        if (!(e instanceof TypeError)) throw e // TypeError — браузер не отримав відповіді
      }
    }
    const out = await googleGet(list, from, to, signal)
    postBroken = true
    return out
  }
  try { return await run(texts) } catch (e) {
    if (!(e instanceof Mismatch)) throw e
    const out = [] // рядки злиплися — по одному, щоб нічого не з'їхало
    for (const t of texts) {
      await sleep(PACE / 2, signal)
      out.push((await run([t]).catch((x) => {
        if (x instanceof Mismatch) return [t]
        throw x
      }))[0])
    }
    return out
  }
}

const clock = (ms) => new Date(ms).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' })

/** Абзац, від якого Gemini відмовився: пробуємо Google Translate, інакше лишаємо оригінал */
async function rescue(text, from, to, signal) {
  if (googleBlocked()) return text
  try {
    const out = []
    for (const part of splitLong(text, MAX_CHUNK)) out.push((await google([part], from, to, signal))[0])
    return out.join(' ')
  } catch (e) {
    if (e instanceof Stopped) throw e
    return text
  }
}

/** Перекладає список рядків (без \n усередині). Повертає список такої ж довжини.
 *  patient — чекати, поки Google знову відповість (для книг), інакше одразу помилка. */
async function translateList(texts, { from, to, signal, onWait, patient }) {
  for (;;) {
    // ключ могли додати, поки чекали на Google, тому перевіряємо щоразу
    if (geminiKey()) {
      const out = await geminiList(texts, { from, to, signal, onWait })
      for (let i = 0; i < out.length; i++) {
        if (out[i] == null) out[i] = await rescue(texts[i], from, to, signal)
      }
      return out
    }
    if (!googleBlocked()) {
      const started = Date.now()
      try {
        const out = await google(texts, from, to, signal)
        strikes = 0
        onWait?.('')
        return out
      } catch (e) {
        if (e instanceof Stopped) throw e
        if (!navigator.onLine) {
          if (!patient) throw new Error('Нема інтернету')
          onWait?.('Нема інтернету. Продовжу, коли з\'явиться')
          await sleep(5000, signal)
          continue
        }
        console.warn('google translate', e)
        // відмова 429 приходить без дозволу читати її, тому для браузера це теж TypeError.
        // Одна серія відмов паралельних запитів рахується один раз.
        if (blockedUntil < started) {
          if (strikes >= WAITS.length) throw new Error('Google Translate не відповідає вже довго. Спробуй пізніше: перекладене збережено')
          blockedUntil = Date.now() + WAITS[strikes++] * 60_000
        }
      }
    }
    const out = await onDevice(texts, from, to, signal).catch((e) => { if (e instanceof Stopped) throw e; return null })
    if (out) {
      onWait?.('Google тимчасово обмежив запити, перекладаю на самому пристрої')
      return out
    }
    if (!patient) throw new Error('Google тимчасово обмежив запити. Спробуй за кілька хвилин або вимкни VPN')
    onWait?.(`Google тимчасово обмежив запити. Спробую сам о ${clock(blockedUntil)}. Якщо ввімкнено VPN, вимкни його і натисни «Зупинити», потім «Продовжити»`)
    await sleep(Math.min(5000, Math.max(500, blockedUntil - Date.now())), signal)
  }
}

function splitLong(text, max) {
  const parts = []
  while (text.length > max) {
    let cut = -1
    for (const sep of ['. ', '! ', '? ', '; ', ', ', ' ']) {
      cut = text.lastIndexOf(sep, max)
      if (cut > max / 3) break
    }
    cut = cut > 0 ? cut + 1 : max
    parts.push(text.slice(0, cut).trim())
    text = text.slice(cut).trim()
  }
  if (text) parts.push(text)
  return parts
}

/** Групує номери рядків так, щоб група влазила в один запит (довгий рядок — окрема група) */
export function makeGroups(texts, indexes) {
  const max = chunk()
  const groups = []
  let cur = []
  let size = 0
  for (const i of indexes) {
    const len = texts[i].length + 1
    if (cur.length && size + len > max) { groups.push(cur); cur = []; size = 0 }
    cur.push(i)
    size += len
  }
  if (cur.length) groups.push(cur)
  return groups
}

export async function translateGroup(texts, opts) {
  const max = chunk()
  if (texts.length > 1 || texts[0].length <= max) return translateList(texts, opts)
  const out = []
  for (const part of splitLong(texts[0], max)) out.push((await translateList([part], opts))[0])
  return [out.join(' ')]
}

/** Переклад довільного тексту зі збереженням рядків */
export async function translateText(text, opts) {
  const from = opts.from === 'auto' ? detectLang(text) : opts.from
  const lines = text.split(/\r?\n/)
  const idx = lines.map((l, i) => (l.trim() ? i : -1)).filter((i) => i >= 0)
  for (const g of makeGroups(lines, idx)) {
    const res = await translateGroup(g.map((i) => lines[i].trim()), { ...opts, from })
    g.forEach((i, k) => { lines[i] = res[k] })
  }
  return lines.join('\n')
}
