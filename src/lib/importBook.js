import { getBook, putBook, putFile } from './db'
import { loadFb2Xml, readFb2Meta } from './fb2'
import { findCover } from './covers'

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

export function detectFormat(name) {
  const n = name.toLowerCase()
  if (n.endsWith('.pdf')) return 'pdf'
  if (n.endsWith('.fb2') || n.endsWith('.fb2.zip')) return 'fb2'
  if (n.endsWith('.epub')) return 'epub'
  return null
}

/**
 * Імпорт одного файлу. Повертає книгу (нову або вже існуючу).
 * Якщо книга вже є (той самий файл) — просто оновлює файл на цьому пристрої.
 */
export async function importFile(file, { shelfId } = {}) {
  const format = detectFormat(file.name)
  if (!format) throw new Error(`Формат не підтримується: ${file.name}`)

  const id = await hashBlob(file)
  const existing = await getBook(id)
  await putFile(id, file)
  if (existing) {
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
  } else {
    const { readPdfMeta } = await import('./pdf')
    meta = await readPdfMeta(file, file.name)
  }

  const book = {
    id,
    format,
    fileName: file.name,
    size: file.size,
    title: meta.title || file.name.replace(/\.(fb2|pdf|zip|epub)+$/gi, ''),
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
