import { useEffect, useState } from 'react'
import { Sheet } from './ui'

// Словник: значення з Вікісловника + переклад через Google Translate.

const TARGETS = { uk: 'Українська', en: 'English', ru: 'Русский', pl: 'Polski', de: 'Deutsch' }

function guessWikiLangs(word, bookLang) {
  if (/[a-z]/i.test(word) && !/[а-яіїєґё]/i.test(word)) return ['en']
  if (/[іїєґ]/i.test(word)) return ['uk', 'ru']
  if (/[ыэъё]/i.test(word)) return ['ru', 'uk']
  return (bookLang || '').startsWith('ru') ? ['ru', 'uk'] : ['uk', 'ru']
}

async function wiktionary(word, langs) {
  for (const l of langs) {
    for (const w of [...new Set([word.toLowerCase(), word])]) {
      const url = `https://${l}.wiktionary.org/w/api.php?action=query&format=json&origin=*&prop=extracts&explaintext=1&redirects=1&titles=${encodeURIComponent(w)}`
      const res = await fetch(url)
      if (!res.ok) continue
      const data = await res.json()
      const page = Object.values(data?.query?.pages || {})[0]
      const text = page?.extract?.trim()
      if (text) {
        return {
          lang: l,
          title: page.title,
          text: text.replace(/\n{3,}/g, '\n\n').slice(0, 1800),
          url: `https://${l}.wiktionary.org/wiki/${encodeURIComponent(page.title)}`
        }
      }
    }
  }
  return null
}

async function translate(text, tl) {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${tl}&dt=t&dt=bd&q=${encodeURIComponent(text)}`
  const res = await fetch(url)
  if (!res.ok) throw new Error('translate')
  const data = await res.json()
  const main = (data[0] || []).map((s) => s[0]).join('')
  const alts = (data[1] || []).map((d) => ({ pos: d[0], terms: (d[1] || []).slice(0, 6) }))
  return { main, alts, from: data[2] }
}

export default function Dictionary({ text, book, onClose }) {
  const clean = text.trim().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
  const isWord = clean && !/\s/.test(clean) && clean.length < 40
  const [target, setTarget] = useState(() => { try { return localStorage.getItem('tr-translate-to') || 'uk' } catch { return 'uk' } })
  const [def, setDef] = useState(undefined)
  const [tr, setTr] = useState(undefined)

  useEffect(() => {
    if (!isWord) { setDef(null); return }
    setDef(undefined)
    wiktionary(clean, guessWikiLangs(clean, book.lang)).then(setDef).catch(() => setDef(null))
  }, [clean]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    try { localStorage.setItem('tr-translate-to', target) } catch { /* */ }
    setTr(undefined)
    translate(clean, target)
      .then(async (r) => {
        // якщо текст уже цією мовою — перекладаємо англійською (або українською)
        if (r.from === target) {
          const alt = target === 'en' ? 'uk' : 'en'
          return { ...(await translate(clean, alt)), auto: alt }
        }
        return r
      })
      .then(setTr)
      .catch(() => setTr(null))
  }, [clean, target])

  return (
    <Sheet title={isWord ? clean : 'Переклад'} onClose={onClose}>
      {!isWord && <blockquote className="quote">{text}</blockquote>}

      <div className="dict-block">
        <div className="dict-head">
          <span className="label">Переклад{tr?.auto ? ` → ${TARGETS[tr.auto]}` : ''}</span>
          <select className="mini-select" value={target} onChange={(e) => setTarget(e.target.value)}>
            {Object.entries(TARGETS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
        {tr === undefined && <p className="muted">Перекладаю…</p>}
        {tr === null && <p className="muted">Не вдалось перекласти (нема інтернету?)</p>}
        {tr && (
          <>
            <p className="dict-main">{tr.main}</p>
            {tr.alts.map((a) => (
              <p key={a.pos} className="dict-alt"><i>{a.pos}</i> {a.terms.join(', ')}</p>
            ))}
          </>
        )}
      </div>

      {isWord && (
        <div className="dict-block">
          <div className="label">Значення · Вікісловник</div>
          {def === undefined && <p className="muted">Шукаю…</p>}
          {def === null && <p className="muted">Не знайшов статті. Спробуй початкову форму слова.</p>}
          {def && <p className="dict-def">{def.text}</p>}
        </div>
      )}

      <div className="dict-links">
        {def && <a className="btn" href={def.url} target="_blank" rel="noopener">Вікісловник</a>}
        <a className="btn" target="_blank" rel="noopener"
          href={`https://translate.google.com/?sl=auto&tl=${target}&text=${encodeURIComponent(clean || text)}`}>Google Translate</a>
        {isWord && (
          <a className="btn" target="_blank" rel="noopener"
            href={`https://www.google.com/search?q=${encodeURIComponent(`${clean} значення слова`)}`}>Google</a>
        )}
      </div>
    </Sheet>
  )
}
