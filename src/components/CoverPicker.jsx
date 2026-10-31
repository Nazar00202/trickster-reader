import { useEffect, useState } from 'react'
import { searchCovers } from '../lib/covers'
import { Sheet } from './ui'

export default function CoverPicker({ book, onPick, onClose }) {
  const [title, setTitle] = useState(book.title)
  const [author, setAuthor] = useState(book.author)
  const [results, setResults] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)

  async function search(e) {
    e?.preventDefault()
    setLoading(true)
    setError(null)
    try {
      setResults(await searchCovers(title.trim(), author.trim()))
    } catch {
      setError('Немає інтернету або сервіс недоступний')
    }
    setLoading(false)
  }

  useEffect(() => { search() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Sheet title="Обкладинка з інтернету" onClose={onClose} wide>
      <form className="cover-search" onSubmit={search}>
        <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Назва" />
        <input className="input" value={author} onChange={(e) => setAuthor(e.target.value)} placeholder="Автор" />
        <button className="btn primary" type="submit" disabled={loading}>{loading ? '…' : 'Шукати'}</button>
      </form>
      {error && <p className="muted">{error}</p>}
      {results && !results.length && !loading && (
        <p className="muted">Нічого не знайдено. Спробуй змінити назву (наприклад, без підзаголовка) або прибрати автора.</p>
      )}
      <div className="cover-results">
        {results?.map((url) => (
          <button key={url} className="cover-option" onClick={() => onPick(url)}>
            <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer"
              onError={(e) => { e.currentTarget.parentElement.style.display = 'none' }} />
          </button>
        ))}
      </div>
    </Sheet>
  )
}
