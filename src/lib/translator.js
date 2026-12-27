// Рушій перекладу. Порт «Перекладача» з NEXUS (resources/perekladach/perekladach.py):
// кілька безкоштовних рушіїв, частини до 1800 символів, повтори й перемикання при лімітах.

export const FROM_LANGS = { auto: 'Визначити', ru: 'Російська', en: 'Англійська', uk: 'Українська' }
export const TO_LANGS = { uk: 'Українська', en: 'Англійська' }
export const MAX_TEXT = 50_000

const MAX_CHUNK = 1800
const GET_LIMIT = 6000 // довжина закодованого тексту в адресі
const TIMEOUT = 25_000
const RETRIES = 5
const COOLDOWN = 10 * 60_000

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

let msToken = null
let msTime = 0
async function microsoft(texts, from, to, signal) {
  for (const attempt of [0, 1]) {
    if (attempt || !msToken || Date.now() - msTime > 8 * 60_000) {
      msToken = (await request('https://edge.microsoft.com/translate/auth', {}, signal)).trim()
      msTime = Date.now()
    }
    const q = new URLSearchParams({ ...(from === 'auto' ? {} : { from }), to, 'api-version': '3.0' })
    try {
      const raw = await request(`https://api-edge.cognitive.microsofttranslator.com/translate?${q}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${msToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(texts.map((Text) => ({ Text })))
      }, signal)
      const out = JSON.parse(raw).map((x) => x.translations[0].text.trim())
      if (out.length !== texts.length) throw new Mismatch()
      return out
    } catch (e) {
      if (e.status !== 401 || attempt) throw e
    }
  }
}

const ENGINES = { googlePost, googleGet, microsoft }
const cool = {}

function sleep(ms, signal) {
  return new Promise((res, rej) => {
    const stop = () => { clearTimeout(t); rej(new Stopped()) }
    const t = setTimeout(() => { signal?.removeEventListener('abort', stop); res() }, ms)
    if (signal?.aborted) stop()
    else signal?.addEventListener('abort', stop, { once: true })
  })
}

const explain = (e) => !navigator.onLine ? 'Нема інтернету'
  : e?.name === 'AbortError' ? 'Перекладач не відповідає'
    : e instanceof TypeError ? 'Не вдалось з\'єднатися з перекладачем'
      : `Перекладач: ${e?.message || 'помилка'}`

/** Перекладає список рядків (без \n усередині). Повертає список такої ж довжини. */
async function translateList(texts, { from, to, signal, onWait }) {
  let delay = 3000
  let last = null
  for (let attempt = 1; attempt <= RETRIES;) {
    const ready = Object.keys(ENGINES).filter((n) => (cool[n] || 0) <= Date.now())
    if (!ready.length) { // усі обмежили запити — чекаємо найближчий
      const ms = Math.max(1000, Math.min(...Object.values(cool)) - Date.now())
      onWait?.(`Перекладачі обмежили запити, чекаю ще ~${Math.ceil(ms / 60_000)} хв`)
      await sleep(Math.min(ms, 30_000), signal)
      continue
    }
    const broken = []
    for (const name of ready) {
      const run = (t) => ENGINES[name](t, from, to, signal)
      try {
        let out
        try { out = await run(texts) } catch (e) {
          if (!(e instanceof Mismatch)) throw e
          out = [] // рядки злиплися — по одному, щоб нічого не з'їхало
          for (const t of texts) {
            out.push((await run([t]).catch((x) => {
              if (x instanceof Mismatch) return [t]
              throw x
            }))[0])
          }
        }
        // хто не відповів, коли інший працює, — відпочиває, щоб не гальмувати кожну частину
        for (const b of broken) cool[b] = Date.now() + COOLDOWN
        onWait?.('')
        return out
      } catch (e) {
        if (e instanceof Stopped) throw e
        last = e
        if (e instanceof RateLimited) cool[name] = Date.now() + COOLDOWN
        else broken.push(name)
      }
    }
    if (attempt < RETRIES) {
      onWait?.(`${explain(last)}. Пробую ще раз…`)
      await sleep(delay, signal)
      delay = Math.min(delay * 2, 60_000)
    }
    attempt++
  }
  throw new Error(explain(last))
}

function splitLong(text) {
  const parts = []
  while (text.length > MAX_CHUNK) {
    let cut = -1
    for (const sep of ['. ', '! ', '? ', '; ', ', ', ' ']) {
      cut = text.lastIndexOf(sep, MAX_CHUNK)
      if (cut > MAX_CHUNK / 3) break
    }
    cut = cut > 0 ? cut + 1 : MAX_CHUNK
    parts.push(text.slice(0, cut).trim())
    text = text.slice(cut).trim()
  }
  if (text) parts.push(text)
  return parts
}

/** Групує номери рядків так, щоб група влазила в один запит (довгий рядок — окрема група) */
export function makeGroups(texts, indexes) {
  const groups = []
  let cur = []
  let size = 0
  for (const i of indexes) {
    const len = texts[i].length + 1
    if (cur.length && size + len > MAX_CHUNK) { groups.push(cur); cur = []; size = 0 }
    cur.push(i)
    size += len
  }
  if (cur.length) groups.push(cur)
  return groups
}

export async function translateGroup(texts, opts) {
  if (texts.length > 1 || texts[0].length <= MAX_CHUNK) return translateList(texts, opts)
  const out = []
  for (const part of splitLong(texts[0])) out.push((await translateList([part], opts))[0])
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
