import { getBook, putBook, putFile } from './db'
import { loadFb2Xml, readFb2Meta } from './fb2'
import { findCover } from './covers'
import { unzipSync } from 'fflate'

async function hashBlob(blob) {
  const buf = await blob.arrayBuffer()
  if (crypto?.subtle) {
    const d = await crypto.subtle.digest('SHA-256', buf)
    return Array.from(new Uint8Array(d)).slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('')
  }
  // запасний варіант (http без https на телефоні): FNV-1a
  const bytes = new Uint8Array(buf)
  let h1 = 0x811c9dc5, h2 = 0x01000193
  for (let i = 0; i < bytes.length; i++) {
    h1 = Math.imul(h1 ^ bytes[i], 16777619)
    h2 = Math.imul(h2 ^ bytes[(bytes.length - 1 - i)], 2246822519)
  }
  return (h1 >>> 0).toString(16) + (h2 >>> 0).toString(16) + bytes.length.toString(16)
}

const KINDLE_EXT = /\.(mobi|azw3?|kf8|prc)$/i

export function detectFormat(name) {
  const n = name.toLowerCase()
  if (n.endsWith('.pdf')) return 'pdf'
  if (n.endsWith('.fb2') || n.endsWith('.fb2.zip')) return 'fb2'
  if (n.endsWith('.epub')) return 'epub'
  if (KINDLE_EXT.test(n)) return 'mobi'
  return null
}

export const ACCEPT = '.fb2,.epub,.pdf,.mobi,.azw,.azw3,.prc,.zip,application/pdf,application/epub+zip,application/x-mobipocket-ebook'

function zipEntries(bytes) {
  try {
    return unzipSync(bytes, { filter: (f) => !f.name.endsWith('/') && !/(^|\/)(__MACOSX|\.)/.test(f.name) })
  } catch { return null }
}

/** Визначаємо формат за вмістом — коли розширення нема або воно дивне (Telegram, "Завантаження") */
async function sniff(file) {
  const head = new Uint8Array(await file.slice(0, 1024).arrayBuffer())
  const ascii = new TextDecoder('latin1').decode(head)
  if (ascii.startsWith('%PDF')) return 'pdf'
  if (/^(BOOKMOBI|TEXtREAd)$/.test(ascii.slice(60, 68))) return 'mobi'
  if (ascii.startsWith('PK')) {
    if (ascii.includes('mimetypeapplication/epub+zip')) return 'epub'
    return 'zip'
  }
  if (/<FictionBook/i.test(ascii)) return 'fb2'
  return null
}

/**
 * Розгортає вибрані файли: архіви ZIP розпаковуються (можна кинути цілу
 * бібліотеку одним архівом), формат визначається навіть без розширення.
 * Повертає [{ file, format }] і список пропущених файлів.
 */
export async function expandFiles(fileList, depth = 0) {
  const out = []
  const skipped = []
  for (const file of Array.from(fileList || [])) {
    let format = detectFormat(file.name)
    const sniffed = await sniff(file)
    if (sniffed && sniffed !== 'zip') format = sniffed
    if (sniffed === 'zip' && !(format === 'fb2' || format === 'epub')) {
      const entries = depth < 2 ? zipEntries(new Uint8Array(await file.arrayBuffer())) : null
      if (!entries) { skipped.push(file.name); continue }
      const names = Object.keys(entries)
      // epub без правильного mimetype першим
      if (names.some((n) => n === 'META-INF/container.xml')) { out.push({ file, format: 'epub' }); continue }
      // .fb2.zip з однією книгою — лишаємо як є
      if (names.length === 1 && /\.fb2$/i.test(names[0])) { out.push({ file, format: 'fb2' }); continue }
      const inner = names.map((n) => new File([entries[n]], n.split('/').pop()))
      const res = await expandFiles(inner, depth + 1)
      out.push(...res.files)
      skipped.push(...res.skipped)
      continue
    }
    if (format) out.push({ file, format })
    else skipped.push(file.name)
  }
  return { files: out, skipped }
}

/**
 * Імпорт одного файлу. Повертає книгу (нову або вже існуючу).
 * Якщо книга вже є (той самий файл) — просто оновлює файл на цьому пристрої.
 */
export async function importFile(file, { shelfId, format } = {}) {
  format ||= detectFormat(file.name)
  if (!format) throw new Error(`Формат не підтримується: ${file.name}`)

  const id = await hashBlob(file)
  const existing = await getBook(id)
  if (existing) {
    await putFile(id, file)
    if (shelfId && !existing.shelfIds?.includes(shelfId)) {
      existing.shelfIds = [...(existing.shelfIds || []), shelfId]
      await putBook(existing)
    }
    return existing
  }

  let meta
  if (format === 'fb2') {
    const doc = await loadFb2Xml(file)
    meta = readFb2Meta(doc)
  } else if (format === 'epub') {
    const { readEpubMeta } = await import('./epub')
    meta = await readEpubMeta(file)
  } else if (format === 'mobi') {
    const { readMobiMeta } = await import('./mobi')
    meta = await readMobiMeta(file)
  } else {
    const { readPdfMeta } = await import('./pdf')
    meta = await readPdfMeta(file, file.name)
  }

  const book = {
    id,
    format,
    formatLabel: (file.name.match(/\.(mobi|azw3?|prc|kf8)$/i)?.[1] || format).toUpperCase(),
    fileName: file.name,
    size: file.size,
    title: meta.title || file.name.replace(/\.(fb2|pdf|zip|epub|mobi|azw3?|prc)+$/gi, ''),
    author: meta.author || '',
    annotation: meta.annotation || '',
    coverBlob: meta.coverBlob || null,
    coverUrl: null,
    shelfIds: shelfId ? [shelfId] : [],
    pages: meta.pages || null, // для FB2/EPUB порахується при першому відкритті
    progress: 0,
    position: null,
    addedAt: Date.now(),
    lastOpenedAt: null,
    finished: false
  }
  // файл зберігаємо лише тепер: якщо книга не розібралась, вона не займає місце в пам'яті
  await putFile(id, file)
  await putBook(book)

  // обкладинки нема у файлі — шукаємо в інтернеті (у фоні)
  if (!book.coverBlob) {
    findCover(book.title, book.author).then(async (url) => {
      if (!url) return
      const fresh = await getBook(id)
      if (fresh && !fresh.coverBlob && !fresh.coverUrl) {
        fresh.coverUrl = url
        fresh.coverSource = 'auto'
        await putBook(fresh)
        window.dispatchEvent(new CustomEvent('library-changed'))
      }
    })
  }
  return book
}
