// Пошук обкладинок в інтернеті: Google Books + Open Library.
// Повертає список URL-ів картинок, які можна показати як варіанти.

async function fromGoogle(title, author) {
  const q = [title && `intitle:${title}`, author && `inauthor:${author}`].filter(Boolean).join('+')
  const url = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=20&printType=books`
  const res = await fetch(url)
  if (!res.ok) return []
  const data = await res.json()
  return (data.items || [])
    .map((it) => it.volumeInfo?.imageLinks?.thumbnail || it.volumeInfo?.imageLinks?.smallThumbnail)
    .filter(Boolean)
    .map((u) => u.replace(/^http:/, 'https:').replace('&edge=curl', '').replace(/zoom=\d/, 'zoom=1'))
}

async function fromOpenLibrary(title, author) {
  const p = new URLSearchParams({ limit: '20', fields: 'cover_i,title' })
  if (title) p.set('title', title)
  if (author) p.set('author', author)
  const res = await fetch(`https://openlibrary.org/search.json?${p}`)
  if (!res.ok) return []
  const data = await res.json()
  return (data.docs || [])
    .filter((d) => d.cover_i)
    .map((d) => `https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg`)
}

export async function searchCovers(title, author) {
  const tasks = [
    fromGoogle(title, author).catch(() => []),
    fromOpenLibrary(title, author).catch(() => [])
  ]
  // якщо з автором нічого — пробуємо тільки за назвою
  let [g, o] = await Promise.all(tasks)
  if (!g.length && !o.length && author) {
    ;[g, o] = await Promise.all([
      fromGoogle(title, '').catch(() => []),
      fromOpenLibrary(title, '').catch(() => [])
    ])
  }
  return [...new Set([...g, ...o])].slice(0, 24)
}

// Перший знайдений варіант — для автопідтягування при імпорті
export async function findCover(title, author) {
  if (!navigator.onLine) return null
  try {
    const list = await searchCovers(title, author)
    return list[0] || null
  } catch {
    return null
  }
}
