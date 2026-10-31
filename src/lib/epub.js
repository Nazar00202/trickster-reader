import { unzipSync, strFromU8 } from 'fflate'

// EPUB = zip з XHTML-розділами. Збираємо всі розділи (spine) в одну
// безперервну "статтю", як і FB2, щоб маркер/прогрес/сторінки працювали однаково.

const parseXml = (text, type = 'application/xml') => {
  const doc = new DOMParser().parseFromString(text, type)
  if (doc.getElementsByTagName('parsererror').length && type !== 'text/html') {
    return new DOMParser().parseFromString(text, 'text/html')
  }
  return doc
}

const byLocal = (root, name) => Array.from(root.getElementsByTagName('*')).filter((e) => e.localName === name)

function resolvePath(base, rel) {
  if (!rel) return ''
  rel = decodeURIComponent(rel.split('#')[0])
  if (rel.startsWith('/')) return rel.slice(1)
  const parts = base.split('/').slice(0, -1)
  for (const seg of rel.split('/')) {
    if (seg === '..') parts.pop()
    else if (seg !== '.' && seg !== '') parts.push(seg)
  }
  return parts.join('/')
}

export async function openEpub(blob) {
  const files = unzipSync(new Uint8Array(await blob.arrayBuffer()))
  const get = (path) => files[path] || files[Object.keys(files).find((k) => k.toLowerCase() === path.toLowerCase())]
  const text = (path) => { const f = get(path); return f ? strFromU8(f) : null }

  const container = parseXml(text('META-INF/container.xml') || '')
  const opfPath = byLocal(container, 'rootfile')[0]?.getAttribute('full-path')
  if (!opfPath) throw new Error('Битий EPUB: нема OPF')
  const opf = parseXml(text(opfPath))

  const manifest = {}
  for (const item of byLocal(opf, 'item')) {
    manifest[item.getAttribute('id')] = {
      id: item.getAttribute('id'),
      href: resolvePath(opfPath, item.getAttribute('href')),
      type: item.getAttribute('media-type') || '',
      props: item.getAttribute('properties') || ''
    }
  }
  const spineEl = byLocal(opf, 'spine')[0]
  const spine = byLocal(opf, 'itemref')
    .filter((r) => r.getAttribute('linear') !== 'no')
    .map((r) => manifest[r.getAttribute('idref')])
    .filter(Boolean)

  const meta = (name) => byLocal(opf, name)[0]?.textContent.trim() || ''
  return { files, get, text, opf, opfPath, manifest, spine, spineEl, meta }
}

function findCoverItem(ep) {
  const items = Object.values(ep.manifest)
  let item = items.find((i) => i.props.includes('cover-image'))
  if (!item) {
    const metaCover = byLocal(ep.opf, 'meta').find((m) => m.getAttribute('name') === 'cover')
    if (metaCover) item = ep.manifest[metaCover.getAttribute('content')]
  }
  if (!item) item = items.find((i) => i.type.startsWith('image/') && /cover/i.test(i.id + i.href))
  return item && item.type.startsWith('image/') ? item : null
}

export async function readEpubMeta(blob) {
  const ep = await openEpub(blob)
  const cover = findCoverItem(ep)
  let coverBlob = null
  if (cover) {
    const bytes = ep.get(cover.href)
    if (bytes) coverBlob = new Blob([bytes], { type: cover.type })
  }
  const annotation = (ep.meta('description') || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  return {
    title: ep.meta('title'),
    author: byLocal(ep.opf, 'creator').map((c) => c.textContent.trim()).filter(Boolean).join(', '),
    annotation,
    lang: ep.meta('language'),
    coverBlob
  }
}

// ---------- рендер ----------

const DROP = new Set(['script', 'style', 'link', 'meta', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'head', 'title', 'noscript'])
const KEEP_ATTR = new Set(['href', 'src', 'alt', 'colspan', 'rowspan', 'id'])

export async function renderEpub(blob) {
  const ep = await openEpub(blob)
  const urls = []
  const urlCache = new Map()
  const imgUrl = (path) => {
    if (urlCache.has(path)) return urlCache.get(path)
    const bytes = ep.get(path)
    if (!bytes) return null
    const item = Object.values(ep.manifest).find((i) => i.href === path)
    const u = URL.createObjectURL(new Blob([bytes], { type: item?.type || 'image/jpeg' }))
    urls.push(u)
    urlCache.set(path, u)
    return u
  }

  // мапа: шлях розділу -> номер, для внутрішніх посилань
  const chapterIndex = new Map(ep.spine.map((it, i) => [it.href, i]))
  const idFor = (chapter, id) => `c${chapter}-${id}`

  const root = document.createElement('article')
  root.className = 'fb2 epub'

  ep.spine.forEach((item, ci) => {
    const src = ep.text(item.href)
    if (!src) return
    const doc = parseXml(src, item.type.includes('html') && !item.type.includes('xhtml') ? 'text/html' : 'application/xhtml+xml')
    const body = doc.getElementsByTagName('body')[0] || doc.documentElement
    const section = document.createElement('section')
    section.id = `ch-${ci}`
    section.className = 'epub-chapter'

    const clean = (node, out) => {
      for (const child of Array.from(node.childNodes)) {
        if (child.nodeType === 3) { out.appendChild(document.createTextNode(child.nodeValue)); continue }
        if (child.nodeType !== 1) continue
        const name = child.localName.toLowerCase()
        if (DROP.has(name)) continue
        // svg-обкладинки: <svg><image xlink:href>
        if (name === 'svg') {
          const im = byLocal(child, 'image')[0]
          const href = im && (im.getAttribute('href') || im.getAttribute('xlink:href') || im.getAttributeNS('http://www.w3.org/1999/xlink', 'href'))
          const u = href && imgUrl(resolvePath(item.href, href))
          if (u) {
            const wrap = document.createElement('div'); wrap.className = 'img'
            const img = document.createElement('img'); img.src = u; img.alt = ''
            wrap.appendChild(img); out.appendChild(wrap)
          }
          continue
        }
        let el
        try { el = document.createElement(/^[a-z][a-z0-9]*$/.test(name) ? name : 'span') } catch { el = document.createElement('span') }
        for (const a of Array.from(child.attributes)) {
          const an = a.localName.toLowerCase()
          if (!KEEP_ATTR.has(an)) continue
          if (an === 'id') { el.id = idFor(ci, a.value); continue }
          if (an === 'src') {
            const u = imgUrl(resolvePath(item.href, a.value))
            if (u) el.src = u
            continue
          }
          if (an === 'href' && name === 'a') {
            const v = a.value
            if (/^https?:/i.test(v)) { el.href = v; el.target = '_blank'; el.rel = 'noopener'; continue }
            const [path, hash] = v.split('#')
            const targetChapter = path ? chapterIndex.get(resolvePath(item.href, path)) : ci
            if (targetChapter == null) continue
            const target = hash ? idFor(targetChapter, hash) : `ch-${targetChapter}`
            el.setAttribute('href', `#${target}`)
            const epubType = child.getAttribute('epub:type') || child.getAttributeNS('http://www.idpf.org/2007/ops', 'type') || ''
            const looksLikeNote = /noteref/.test(epubType) || /^\[?\*?\d{1,3}\]?$/.test(child.textContent.trim())
            if (looksLikeNote) { el.dataset.note = target; el.className = 'note-ref' } else el.dataset.jump = target
            continue
          }
          el.setAttribute(an, a.value)
        }
        if (name === 'img') {
          if (!el.src) continue
          el.loading = 'lazy'
        }
        clean(child, el)
        out.appendChild(el)
      }
    }
    clean(body, section)
    root.appendChild(section)
  })

  return { root, toc: await readToc(ep, chapterIndex, idFor), cleanup: () => urls.forEach((u) => URL.revokeObjectURL(u)) }
}

async function readToc(ep, chapterIndex, idFor) {
  const toc = []
  const target = (base, href) => {
    const [path, hash] = (href || '').split('#')
    const ci = chapterIndex.get(resolvePath(base, path))
    if (ci == null) return null
    return hash ? idFor(ci, hash) : `ch-${ci}`
  }
  // EPUB3: nav.xhtml
  const nav = Object.values(ep.manifest).find((i) => i.props.includes('nav'))
  if (nav) {
    const doc = parseXml(ep.text(nav.href) || '', 'application/xhtml+xml')
    const navEl = byLocal(doc, 'nav').find((n) => /toc/.test(n.getAttribute('epub:type') || n.getAttribute('type') || n.getAttribute('id') || '')) || byLocal(doc, 'nav')[0]
    const walk = (ol, depth) => {
      for (const li of Array.from(ol?.children || []).filter((e) => e.localName === 'li')) {
        const a = Array.from(li.children).find((e) => e.localName === 'a' || e.localName === 'span')
        const id = a && target(nav.href, a.getAttribute('href'))
        if (a && id) toc.push({ id, title: a.textContent.trim().replace(/\s+/g, ' '), depth })
        walk(Array.from(li.children).find((e) => e.localName === 'ol'), depth + 1)
      }
    }
    if (navEl) walk(Array.from(navEl.children).find((e) => e.localName === 'ol'), 0)
    if (toc.length) return toc
  }
  // EPUB2: toc.ncx
  const tocId = ep.spineEl?.getAttribute('toc')
  const ncx = (tocId && ep.manifest[tocId]) || Object.values(ep.manifest).find((i) => i.type === 'application/x-dtbncx+xml')
  if (ncx) {
    const doc = parseXml(ep.text(ncx.href) || '')
    const walk = (parent, depth) => {
      for (const np of Array.from(parent.children).filter((e) => e.localName === 'navPoint')) {
        const label = byLocal(np, 'text')[0]?.textContent.trim()
        const src = byLocal(np, 'content')[0]?.getAttribute('src')
        const id = target(ncx.href, src)
        if (label && id) toc.push({ id, title: label, depth })
        walk(np, depth + 1)
      }
    }
    const map = byLocal(doc, 'navMap')[0]
    if (map) walk(map, 0)
  }
  return toc
}
