import { openDB } from 'idb'

// Усі дані лежать локально в IndexedDB браузера.
// Структура зроблена так, щоб потім легко додати синхронізацію (Firebase тощо):
// у кожного запису є id та updatedAt.
//
//  books      — метадані книги (назва, автор, обкладинка, прогрес, полички)
//  files      — сам файл книги (Blob), окремо щоб список книг вантажився швидко
//  shelves    — полички
//  highlights — виділення маркером + нотатки
//  journal    — щоденник думок до книги (без виділення)
//  stats      — статистика читання по днях: { date: 'YYYY-MM-DD', seconds, pages, books: {id: sec} }

const dbPromise = openDB('trickster-reader', 2, {
  upgrade(db, oldVersion) {
    if (oldVersion < 1) {
      db.createObjectStore('books', { keyPath: 'id' })
      db.createObjectStore('files')
      db.createObjectStore('shelves', { keyPath: 'id' })
      const hl = db.createObjectStore('highlights', { keyPath: 'id' })
      hl.createIndex('bookId', 'bookId')
    }
    if (oldVersion < 2) {
      const j = db.createObjectStore('journal', { keyPath: 'id' })
      j.createIndex('bookId', 'bookId')
      db.createObjectStore('stats', { keyPath: 'date' })
    }
  }
})

export const uid = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 8)

// ---------- книги ----------
export async function getBooks() {
  return (await dbPromise).getAll('books')
}
export async function getBook(id) {
  return (await dbPromise).get('books', id)
}
export async function putBook(book) {
  book.updatedAt = Date.now()
  return (await dbPromise).put('books', book)
}
export async function updateBook(id, patch) {
  const db = await dbPromise
  const book = await db.get('books', id)
  if (!book) return null
  // дата прочитання — для річної цілі
  if (patch.finished === true && !book.finished) patch.finishedAt = Date.now()
  if (patch.finished === false) patch.finishedAt = null
  Object.assign(book, patch, { updatedAt: Date.now() })
  await db.put('books', book)
  return book
}
export async function deleteBook(id) {
  const db = await dbPromise
  const tx = db.transaction(['books', 'files', 'highlights', 'journal'], 'readwrite')
  tx.objectStore('books').delete(id)
  tx.objectStore('files').delete(id)
  for (const store of ['highlights', 'journal']) {
    const keys = await tx.objectStore(store).index('bookId').getAllKeys(id)
    for (const key of keys) tx.objectStore(store).delete(key)
  }
  await tx.done
}

// ---------- файли ----------
export async function getFile(id) {
  return (await dbPromise).get('files', id)
}
export async function putFile(id, blob) {
  return (await dbPromise).put('files', blob, id)
}

// ---------- полички ----------
export async function getShelves() {
  const list = await (await dbPromise).getAll('shelves')
  return list.sort((a, b) => a.createdAt - b.createdAt)
}
export async function putShelf(shelf) {
  shelf.updatedAt = Date.now()
  return (await dbPromise).put('shelves', shelf)
}
export async function deleteShelf(id) {
  const db = await dbPromise
  await db.delete('shelves', id)
  // прибираємо поличку з усіх книг
  const books = await db.getAll('books')
  for (const b of books) {
    if (b.shelfIds?.includes(id)) {
      b.shelfIds = b.shelfIds.filter((s) => s !== id)
      b.updatedAt = Date.now()
      await db.put('books', b)
    }
  }
}

// ---------- виділення / закладки ----------
export async function getHighlights(bookId) {
  const list = await (await dbPromise).getAllFromIndex('highlights', 'bookId', bookId)
  return list.sort((a, b) => a.createdAt - b.createdAt)
}
export async function getAllHighlights() {
  return (await dbPromise).getAll('highlights')
}
export async function putHighlight(h) {
  h.updatedAt = Date.now()
  return (await dbPromise).put('highlights', h)
}
export async function deleteHighlight(id) {
  return (await dbPromise).delete('highlights', id)
}

// ---------- щоденник думок ----------
export async function getJournal(bookId) {
  const list = await (await dbPromise).getAllFromIndex('journal', 'bookId', bookId)
  return list.sort((a, b) => b.createdAt - a.createdAt)
}
export async function getAllJournal() {
  return (await dbPromise).getAll('journal')
}
export async function putJournal(entry) {
  entry.updatedAt = Date.now()
  return (await dbPromise).put('journal', entry)
}
export async function deleteJournal(id) {
  return (await dbPromise).delete('journal', id)
}

// ---------- статистика ----------
export async function getStats() {
  return (await dbPromise).getAll('stats')
}
export async function addStats(date, { seconds = 0, pages = 0, bookId }) {
  const db = await dbPromise
  const tx = db.transaction('stats', 'readwrite')
  const day = (await tx.store.get(date)) || { date, seconds: 0, pages: 0, books: {} }
  day.seconds += seconds
  day.pages += pages
  if (bookId) day.books[bookId] = (day.books[bookId] || 0) + seconds
  day.updatedAt = Date.now()
  await tx.store.put(day)
  await tx.done
}

// ---------- резервна копія (без файлів книг) ----------
async function blobToDataUrl(blob) {
  return new Promise((res, rej) => {
    const r = new FileReader()
    r.onload = () => res(r.result)
    r.onerror = rej
    r.readAsDataURL(blob)
  })
}

export async function exportBackup() {
  const books = await getBooks()
  const out = []
  for (const b of books) {
    const copy = { ...b }
    if (b.coverBlob instanceof Blob) copy.coverBlob = await blobToDataUrl(b.coverBlob)
    out.push(copy)
  }
  return {
    app: 'trickster-reader',
    version: 1,
    exportedAt: new Date().toISOString(),
    books: out,
    shelves: await getShelves(),
    highlights: await getAllHighlights(),
    journal: await getAllJournal(),
    stats: await getStats()
  }
}

export async function importBackup(data) {
  if (data?.app !== 'trickster-reader') throw new Error('Це не бекап Trickster Reader')
  const db = await dbPromise
  for (const s of data.shelves || []) await db.put('shelves', s)
  for (const h of data.highlights || []) await db.put('highlights', h)
  for (const j of data.journal || []) await db.put('journal', j)
  for (const st of data.stats || []) {
    const cur = await db.get('stats', st.date)
    // беремо більше значення, щоб не задвоювати при повторному імпорті
    if (!cur || st.seconds > cur.seconds) await db.put('stats', st)
  }
  for (const b of data.books || []) {
    const existing = await db.get('books', b.id)
    const book = { ...existing, ...b }
    if (typeof b.coverBlob === 'string') {
      book.coverBlob = await (await fetch(b.coverBlob)).blob()
    }
    // якщо файлу книги на цьому пристрої нема — книга буде в списку,
    // і при відкритті попросить завантажити файл
    await db.put('books', book)
  }
}
