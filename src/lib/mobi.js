// MOBI / AZW / AZW3 (Kindle) без сторонніх бібліотек.
//
// Файл = PalmDB: набір "записів". Запис 0 — заголовки (PalmDOC + MOBI + EXTH),
// далі записи з текстом (стиснення PalmDOC LZ77), потім картинки.
//  - MOBI6 (старий формат): HTML з <a filepos=…> і <img recindex=…>
//  - KF8 (AZW3): HTML-потік "склеєний" з частин; посилання kindle:pos:…, картинки kindle:embed:…
// Книги з DRM (куплені в Amazon) відкрити неможливо — це захист від копіювання.

const td = (enc) => new TextDecoder(enc)
const latin1 = td('latin1') // лише для ASCII-міток: це насправді windows-1252

// байти → рядок 1:1 (кожен байт = один символ), щоб рахувати зсуви filepos
function binStr(b) {
  let s = ''
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192))
  return s
}

class MobiError extends Error {}

function u16(b, o) { return (b[o] << 8) | b[o + 1] }
function u32(b, o) { return ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3] }

// ---------- PalmDB ----------
function readPdb(bytes) {
  const type = latin1.decode(bytes.slice(60, 68))
  if (!/^(BOOKMOBI|TEXtREAd)$/.test(type)) throw new MobiError('Це не MOBI/AZW файл')
  const n = u16(bytes, 76)
  const offsets = []
  for (let i = 0; i < n; i++) offsets.push(u32(bytes, 78 + i * 8))
  offsets.push(bytes.length)
  const record = (i) => (i >= 0 && i < n ? bytes.subarray(offsets[i], offsets[i + 1]) : null)
  return { n, record, type }
}

// ---------- заголовки ----------
function readHeader(rec0) {
  const h = {
    compression: u16(rec0, 0),
    textLength: u32(rec0, 4),
    textRecords: u16(rec0, 8),
    encryption: u16(rec0, 12),
    isMobi: latin1.decode(rec0.slice(16, 20)) === 'MOBI'
  }
  if (!h.isMobi) return { ...h, encoding: 'windows-1252', exth: {}, extraFlags: 0, firstImage: -1, version: 0 }
  const hl = u32(rec0, 20)
  h.headerLength = hl
  h.encoding = u32(rec0, 28) === 65001 ? 'utf-8' : 'windows-1252'
  h.version = u32(rec0, 36)
  h.firstNonBook = u32(rec0, 80)
  const nameOff = u32(rec0, 84), nameLen = u32(rec0, 88)
  h.firstImage = u32(rec0, 108)
  const exthFlags = u32(rec0, 128)
  h.extraFlags = hl >= 0xE4 ? u16(rec0, 0xF2) : 0
  h.fdst = hl >= 0xE4 ? u32(rec0, 0xC0) : 0xFFFFFFFF
  h.exth = {}
  if (exthFlags & 0x40) {
    let o = 16 + hl
    if (latin1.decode(rec0.slice(o, o + 4)) === 'EXTH') {
      const count = u32(rec0, o + 8)
      o += 12
      for (let i = 0; i < count && o + 8 <= rec0.length; i++) {
        const type = u32(rec0, o), len = u32(rec0, o + 4)
        const data = rec0.subarray(o + 8, o + len)
        ;(h.exth[type] ||= []).push(data)
        o += len
      }
    }
  }
  h.fullName = td(h.encoding).decode(rec0.subarray(nameOff, nameOff + nameLen)).trim()
  return h
}

const exthStr = (h, type) => (h.exth[type] || []).map((d) => td(h.encoding).decode(d).trim()).filter(Boolean)
const exthNum = (h, type) => {
  const d = h.exth[type]?.[0]
  return d && d.length >= 4 ? u32(d, 0) : null
}

// ---------- розпакування тексту ----------
function trailingSize(data, flags) {
  let num = 0
  const size = data.length
  for (let f = flags >> 1; f; f >>= 1) {
    if (f & 1) {
      // число змінної довжини, читається з кінця
      let pos = size - num, result = 0, bit = 0
      for (;;) {
        const v = data[pos - 1]
        result |= (v & 0x7f) << bit
        bit += 7
        pos--
        if ((v & 0x80) || bit >= 28 || pos === 0) break
      }
      num += result
    }
  }
  if (flags & 1) num += (data[size - num - 1] & 3) + 1
  return num
}

function palmdoc(data) {
  const out = new Uint8Array(data.length * 8 + 16)
  let o = 0
  for (let i = 0; i < data.length;) {
    const c = data[i++]
    if (c >= 1 && c <= 8) { for (let k = 0; k < c && i < data.length; k++) out[o++] = data[i++] }
    else if (c < 0x80) out[o++] = c
    else if (c >= 0xc0) { out[o++] = 0x20; out[o++] = c ^ 0x80 }
    else {
      const pair = (c << 8) | data[i++]
      const dist = (pair >> 3) & 0x7ff
      const len = (pair & 7) + 3
      for (let k = 0; k < len; k++) { out[o] = out[o - dist]; o++ }
    }
  }
  return out.subarray(0, o)
}

function readText(pdb, start, h) {
  if (h.encryption) throw new MobiError('Книга захищена DRM (куплена в Amazon) — її неможливо відкрити в жодній сторонній читалці')
  if (h.compression === 17480) throw new MobiError('Цей Kindle-файл стиснутий HUFF/CDIC — такий варіант поки не підтримується. Сконвертуй у EPUB (напр. Calibre)')
  const parts = []
  let total = 0
  for (let i = 1; i <= h.textRecords; i++) {
    let rec = pdb.record(start + i)
    if (!rec) break
    rec = rec.subarray(0, rec.length - trailingSize(rec, h.extraFlags))
    const out = h.compression === 2 ? palmdoc(rec) : rec
    parts.push(out)
    total += out.length
  }
  const all = new Uint8Array(total)
  let o = 0
  for (const p of parts) { all.set(p, o); o += p.length }
  return h.textLength && h.textLength < all.length ? all.subarray(0, h.textLength) : all
}

function imageMime(b) {
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg'
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png'
  if (b[0] === 0x47 && b[1] === 0x49) return 'image/gif'
  if (b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp'
  return null
}

// ---------- відкриття ----------
async function openMobi(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const pdb = readPdb(bytes)
  const h0 = readHeader(pdb.record(0))
  // комбінований файл (MOBI6 + KF8): беремо MOBI6 — у ньому працюють посилання
  const boundary = exthNum(h0, 121)
  let kf8 = null
  if (h0.version >= 8 && (boundary == null || boundary === 0xffffffff)) kf8 = { start: 0, h: h0 }
  const resource = (idx) => {
    if (h0.firstImage == null || h0.firstImage === 0xffffffff) return null
    const rec = pdb.record(h0.firstImage + idx)
    return rec && imageMime(rec) ? new Blob([rec], { type: imageMime(rec) }) : null
  }
  return { bytes, pdb, h: h0, kf8, resource }
}

export async function readMobiMeta(blob) {
  const m = await openMobi(blob)
  const h = m.h
  const title = exthStr(h, 503)[0] || h.fullName || ''
  const author = exthStr(h, 100).join(', ')
  const annotation = (exthStr(h, 103)[0] || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  const lang = exthStr(h, 524)[0] || ''
  let coverBlob = null
  const coverIdx = exthNum(h, 201) ?? exthNum(h, 202)
  if (coverIdx != null && coverIdx !== 0xffffffff) coverBlob = m.resource(coverIdx)
  if (h.encryption) throw new MobiError('Книга захищена DRM (куплена в Amazon) — її неможливо відкрити в жодній сторонній читалці')
  return { title, author, annotation, lang, coverBlob }
}

// ---------- HTML → чистий DOM ----------
const DROP = new Set(['script', 'style', 'link', 'meta', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'head', 'title', 'noscript', 'guide', 'reference'])
const RENAME = { font: 'span', center: 'div', 'mbp:pagebreak': 'hr', 'mbp:nu': 'span', 'mbp:section': 'div', 'mbp:frameset': 'div', 'mbp:slave-frame': 'div' }

function cleanInto(src, out, ctx) {
  for (const child of Array.from(src.childNodes)) {
    if (child.nodeType === 3) { out.appendChild(document.createTextNode(child.nodeValue)); continue }
    if (child.nodeType !== 1) continue
    const raw = child.nodeName.toLowerCase()
    if (DROP.has(raw)) continue
    let name = RENAME[raw] || raw
    if (name.includes(':') || !/^[a-z][a-z0-9]*$/.test(name)) name = 'span'
    // HTML-парсер не знає, що <mbp:pagebreak/> порожній, і "загортає" в нього решту книги
    if (raw === 'mbp:pagebreak') {
      const hr = document.createElement('div'); hr.className = 'pagebreak'; out.appendChild(hr)
      cleanInto(child, out, ctx)
      continue
    }
    const el = document.createElement(name)
    const id = child.getAttribute('id')
    if (id) el.id = id
    if (name === 'img') {
      const u = ctx.img(child)
      if (!u) continue
      el.src = u
      el.alt = ''
      el.loading = 'lazy'
      const wrap = document.createElement('span')
      wrap.className = 'img'
      wrap.appendChild(el)
      out.appendChild(wrap)
      continue
    }
    if (name === 'a') {
      const href = child.getAttribute('href') || ''
      if (/^https?:/i.test(href)) { el.href = href; el.target = '_blank'; el.rel = 'noopener' }
      else if (href.startsWith('#')) {
        el.setAttribute('href', href)
        const text = child.textContent.trim()
        if (/^\[?\*?\d{1,3}\]?$/.test(text)) { el.dataset.note = href.slice(1); el.className = 'note-ref' } else el.dataset.jump = href.slice(1)
      }
    }
    for (const a of ['colspan', 'rowspan']) if (child.hasAttribute(a)) el.setAttribute(a, child.getAttribute(a))
    // старий MOBI: заголовки — це <font size=7><b>, вирівнювання — align=
    const align = (child.getAttribute('align') || '').toLowerCase()
    if (/^(center|right)$/.test(align) && name !== 'img') { el.style.textAlign = align; el.style.textIndent = '0' }
    if (raw === 'font') {
      const size = parseInt(child.getAttribute('size'), 10)
      const map = { 7: '1.6em', 6: '1.4em', 5: '1.2em', 4: '1.08em', 2: '.85em', 1: '.75em' }
      if (map[size]) { el.style.fontSize = map[size]; if (size >= 5) el.style.lineHeight = '1.3' }
    }
    cleanInto(child, el, ctx)
    out.appendChild(el)
  }
}

// ---------- MOBI6 ----------
function renderMobi6(m, urls) {
  const raw = readText(m.pdb, 0, m.h)
  // filepos — зсув у БАЙТАХ тексту. Вставляємо якорі ще до декодування.
  let s = binStr(raw)
  const targets = new Set()
  for (const x of s.matchAll(/filepos=['"]?0*(\d+)/gi)) targets.add(Number(x[1]))
  const tocRef = s.match(/<reference[^>]*type=['"]?toc['"]?[^>]*filepos=['"]?0*(\d+)/i)
  const sorted = [...targets].filter((p) => p <= s.length).sort((a, b) => b - a)
  for (const p of sorted) {
    // не вставляти посеред тегу
    let q = p
    const lt = s.lastIndexOf('<', q - 1), gt = s.lastIndexOf('>', q - 1)
    if (lt > gt) q = lt
    s = `${s.slice(0, q)}<a id="filepos${p}"></a>${s.slice(q)}`
  }
  s = s.replace(/filepos=['"]?0*(\d+)['"]?/gi, 'href="#filepos$1"')
  const bytes = Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff)
  const html = td(m.h.encoding).decode(bytes)
  const doc = new DOMParser().parseFromString(html, 'text/html')

  const root = document.createElement('article')
  root.className = 'fb2 epub mobi'
  const imgCache = new Map()
  cleanInto(doc.body, root, {
    img(el) {
      const ri = el.getAttribute('recindex') || el.getAttribute('hirecindex') || el.getAttribute('lorecindex')
      if (!ri) return null
      const idx = parseInt(ri, 10) - 1
      if (!imgCache.has(idx)) {
        const b = m.resource(idx)
        const u = b ? URL.createObjectURL(b) : null
        if (u) urls.push(u)
        imgCache.set(idx, u)
      }
      return imgCache.get(idx)
    }
  })

  // зміст: сторінка "Зміст" з гіда, інакше — заголовки
  let toc = []
  if (tocRef) {
    const start = root.querySelector(`#filepos${tocRef[1]}`)
    if (start) {
      const seen = new Set()
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT)
      walker.currentNode = start
      let el, count = 0
      while ((el = walker.nextNode()) && count < 400) {
        if (el.classList?.contains('pagebreak') && toc.length) break
        if (el.tagName === 'A' && el.dataset.jump?.startsWith('filepos')) {
          const t = el.textContent.trim().replace(/\s+/g, ' ')
          if (t && !seen.has(el.dataset.jump)) {
            seen.add(el.dataset.jump)
            toc.push({ id: el.dataset.jump, title: t, depth: 0 })
          }
          count++
        }
      }
    }
  }
  if (toc.length < 2) toc = headingsToc(root)
  return { root, toc }
}

// ---------- KF8 (AZW3) ----------
function renderKf8(m, urls) {
  const { pdb, kf8 } = m
  const h = kf8.h
  let raw = readText(pdb, kf8.start, h)
  // FDST: потік 0 — це HTML, решта — CSS/SVG
  if (h.fdst != null && h.fdst !== 0xffffffff) {
    const f = pdb.record(kf8.start + h.fdst)
    if (f && latin1.decode(f.slice(0, 4)) === 'FDST') {
      const count = u32(f, 8)
      if (count > 0) raw = raw.subarray(u32(f, 12), u32(f, 16))
    }
  }
  const html = td(h.encoding).decode(raw)
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const root = document.createElement('article')
  root.className = 'fb2 epub mobi'
  const cache = new Map()
  cleanInto(doc.body, root, {
    img(el) {
      const src = el.getAttribute('src') || ''
      const mm = src.match(/kindle:embed:([0-9A-V]+)/i)
      if (!mm) return null
      const idx = parseInt(mm[1], 32) - 1
      if (!cache.has(idx)) {
        const b = m.resource(idx)
        const u = b ? URL.createObjectURL(b) : null
        if (u) urls.push(u)
        cache.set(idx, u)
      }
      return cache.get(idx)
    }
  })
  return { root, toc: headingsToc(root) }
}

function headingsToc(root) {
  const toc = []
  let n = 0
  root.querySelectorAll('h1, h2, h3').forEach((el) => {
    const t = el.textContent.trim().replace(/\s+/g, ' ')
    if (!t || t.length > 120) return
    if (!el.id) el.id = `mh-${++n}`
    toc.push({ id: el.id, title: t, depth: Number(el.tagName[1]) - 1 })
  })
  return toc
}

export async function renderMobi(blob) {
  const m = await openMobi(blob)
  const urls = []
  const res = m.kf8 ? renderKf8(m, urls) : renderMobi6(m, urls)
  return { ...res, cleanup: () => urls.forEach((u) => URL.revokeObjectURL(u)) }
}

export function isMobiBytes(b) {
  return b.length > 68 && /^(BOOKMOBI|TEXtREAd)$/.test(latin1.decode(b.slice(60, 68)))
}
