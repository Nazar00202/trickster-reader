import { unzipSync } from 'fflate'

// ---------- читання файлу (fb2 / fb2.zip, будь-яке кодування) ----------

function detectEncoding(bytes) {
  const head = new TextDecoder('ascii').decode(bytes.slice(0, 300))
  const m = head.match(/encoding\s*=\s*["']([^"']+)["']/i)
  return (m ? m[1] : 'utf-8').toLowerCase()
}

export async function loadFb2Xml(blob) {
  let bytes = new Uint8Array(await blob.arrayBuffer())
  // fb2.zip: "PK" на початку
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const files = unzipSync(bytes)
    const name = Object.keys(files).find((n) => n.toLowerCase().endsWith('.fb2')) || Object.keys(files)[0]
    if (!name) throw new Error('В архіві нема fb2')
    bytes = files[name]
  }
  let text
  try {
    text = new TextDecoder(detectEncoding(bytes)).decode(bytes)
  } catch {
    text = new TextDecoder('utf-8').decode(bytes)
  }
  const doc = new DOMParser().parseFromString(text, 'application/xml')
  if (doc.getElementsByTagName('parsererror').length) {
    // деякі fb2 мають криві символи — пробуємо як HTML-парсер (терпиміший)
    const loose = new DOMParser().parseFromString(text, 'text/html')
    return loose
  }
  return doc
}

// ---------- допоміжне ----------

const kids = (el, name) => Array.from(el?.children || []).filter((c) => c.localName === name)
const kid = (el, name) => kids(el, name)[0]
const first = (doc, name) => doc.getElementsByTagName(name)[0]

function hrefOf(el) {
  for (const a of Array.from(el.attributes)) {
    if (a.name === 'href' || a.name.endsWith(':href')) return a.value
  }
  return null
}

function binaryMap(doc) {
  const map = new Map()
  for (const b of Array.from(doc.getElementsByTagName('binary'))) {
    map.set(b.getAttribute('id'), b)
  }
  return map
}

function binaryToBlob(binEl) {
  const b64 = binEl.textContent.replace(/\s+/g, '')
  const raw = atob(b64)
  const arr = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i)
  return new Blob([arr], { type: binEl.getAttribute('content-type') || 'image/jpeg' })
}

// ---------- метадані ----------

export function readFb2Meta(doc) {
  const info = first(doc, 'title-info')
  const title = kid(info, 'book-title')?.textContent.trim() || ''
  const authorEl = kid(info, 'author')
  let author = ''
  if (authorEl) {
    const parts = ['first-name', 'middle-name', 'last-name']
      .map((n) => kid(authorEl, n)?.textContent.trim())
      .filter(Boolean)
    author = parts.length ? parts.join(' ') : kid(authorEl, 'nickname')?.textContent.trim() || ''
    // прибираємо по-батькові для коротшого відображення, якщо є 3 частини
    if (parts.length === 3) author = `${parts[0]} ${parts[2]}`
  }
  const annotation = kid(info, 'annotation')?.textContent.trim().replace(/\s+/g, ' ') || ''
  const lang = kid(info, 'lang')?.textContent.trim() || ''

  let coverBlob = null
  const coverImg = kid(kid(info, 'coverpage'), 'image')
  if (coverImg) {
    const id = (hrefOf(coverImg) || '').replace(/^#/, '')
    const bin = binaryMap(doc).get(id)
    if (bin) {
      try { coverBlob = binaryToBlob(bin) } catch { /* битий base64 */ }
    }
  }
  return { title, author, annotation, lang, coverBlob }
}

// ---------- рендер у HTML ----------

const SIMPLE = {
  p: 'p', emphasis: 'em', strong: 'strong', strikethrough: 's', sub: 'sub', sup: 'sup',
  code: 'code', table: 'table', tr: 'tr', td: 'td', th: 'th'
}

/**
 * Перетворює fb2 у DOM-дерево для читання.
 * Повертає { root: HTMLElement, toc: [{id, title, depth}], cleanup() }
 */
export function renderFb2(doc) {
  const bins = binaryMap(doc)
  const urls = []
  const toc = []
  let secCounter = 0
  let inNotes = false

  const imgUrl = (id) => {
    const bin = bins.get(id)
    if (!bin) return null
    if (!bin._url) {
      try {
        bin._url = URL.createObjectURL(binaryToBlob(bin))
        urls.push(bin._url)
      } catch { return null }
    }
    return bin._url
  }

  function convertChildren(src, dst, depth) {
    for (const node of Array.from(src.childNodes)) {
      if (node.nodeType === 3) {
        dst.appendChild(document.createTextNode(node.nodeValue))
      } else if (node.nodeType === 1) {
        const out = convert(node, depth)
        if (out) dst.appendChild(out)
      }
    }
  }

  function convert(el, depth) {
    const name = el.localName
    let out
    switch (name) {
      case 'section': {
        out = document.createElement('section')
        const id = el.getAttribute('id') || `sec-${++secCounter}`
        out.id = id
        const t = kid(el, 'title')
        if (t && !inNotes) {
          const title = t.textContent.trim().replace(/\s+/g, ' ')
          if (title) toc.push({ id, title, depth })
        }
        convertChildren(el, out, depth + 1)
        return out
      }
      case 'title': {
        out = document.createElement('div')
        out.className = `title h${Math.min(depth + 1, 4)}`
        convertChildren(el, out, depth)
        return out
      }
      case 'subtitle':
        out = document.createElement('p'); out.className = 'subtitle'; break
      case 'epigraph':
        out = document.createElement('blockquote'); out.className = 'epigraph'; break
      case 'cite':
        out = document.createElement('blockquote'); out.className = 'cite'; break
      case 'poem':
        out = document.createElement('div'); out.className = 'poem'; break
      case 'stanza':
        out = document.createElement('div'); out.className = 'stanza'; break
      case 'v':
        out = document.createElement('p'); out.className = 'v'; break
      case 'text-author':
        out = document.createElement('p'); out.className = 'text-author'; break
      case 'annotation':
        out = document.createElement('div'); out.className = 'annotation'; break
      case 'empty-line':
        out = document.createElement('div'); out.className = 'empty-line'; return out
      case 'image': {
        const src = imgUrl((hrefOf(el) || '').replace(/^#/, ''))
        if (!src) return null
        const img = document.createElement('img')
        img.src = src
        img.alt = ''
        img.loading = 'lazy'
        const wrap = document.createElement('div')
        wrap.className = 'img'
        wrap.appendChild(img)
        return wrap
      }
      case 'a': {
        out = document.createElement('a')
        const href = hrefOf(el) || ''
        if (href.startsWith('#')) {
          out.setAttribute('href', href)
          out.dataset.note = href.slice(1)
          if (el.getAttribute('type') === 'note') out.className = 'note-ref'
        } else if (/^https?:/i.test(href)) {
          out.setAttribute('href', href)
          out.target = '_blank'
          out.rel = 'noopener'
        }
        break
      }
      case 'binary':
      case 'description':
        return null
      default:
        out = document.createElement(SIMPLE[name] || 'span')
    }
    convertChildren(el, out, depth)
    return out
  }

  const root = document.createElement('article')
  root.className = 'fb2'
  const bodies = Array.from(doc.getElementsByTagName('body'))
  bodies.forEach((body, i) => {
    const isNotes = i > 0 && body.getAttribute('name')
    inNotes = Boolean(isNotes)
    const wrap = document.createElement('div')
    wrap.className = isNotes ? 'body notes' : 'body'
    if (isNotes) {
      const id = `notes-${i}`
      wrap.id = id
      toc.push({ id, title: kid(body, 'title')?.textContent.trim() || 'Примітки', depth: 0 })
    }
    for (const child of Array.from(body.children)) {
      const out = convert(child, 0)
      if (out) wrap.appendChild(out)
    }
    root.appendChild(wrap)
  })

  return {
    root,
    toc,
    cleanup: () => urls.forEach((u) => URL.revokeObjectURL(u))
  }
}
