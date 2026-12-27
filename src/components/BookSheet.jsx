import { useRef, useState } from 'react'
import { deleteBook, patchTranslationInfo, putShelf, updateBook, uid } from '../lib/db'
import { Cover, Icon, Sheet, toast } from './ui'
import CoverPicker from './CoverPicker'
import { BookTranslate, VersionSwitch } from './Translate'
import { shownBook } from '../lib/translateBook'

export default function BookSheet({ book, shelves, onClose, onChanged, onOpen, onShelvesChanged, initialMode = 'main' }) {
  const [mode, setMode] = useState(initialMode) // main | shelves | edit | covers | translate
  const shown = shownBook(book) // назва й опис вибраною мовою
  const [form, setForm] = useState({ title: '', author: '' })
  const [newShelf, setNewShelf] = useState('')
  const imgRef = useRef(null)

  async function toggleShelf(id) {
    const has = book.shelfIds?.includes(id)
    await updateBook(book.id, {
      shelfIds: has ? book.shelfIds.filter((s) => s !== id) : [...(book.shelfIds || []), id]
    })
    onChanged()
  }

  async function addShelf(e) {
    e.preventDefault()
    const name = newShelf.trim()
    if (!name) return
    const s = { id: uid(), name, createdAt: Date.now() }
    await putShelf(s)
    await updateBook(book.id, { shelfIds: [...(book.shelfIds || []), s.id] })
    setNewShelf('')
    onShelvesChanged()
    onChanged()
  }

  async function setOwnCover(file) {
    if (!file) return
    await updateBook(book.id, { coverBlob: file, coverUrl: null, coverSource: 'own' })
    toast('Обкладинку змінено')
    onChanged()
  }

  async function removeCover() {
    await updateBook(book.id, { coverBlob: null, coverUrl: null, coverSource: 'none' })
    onChanged()
  }

  async function toggleFinished() {
    await updateBook(book.id, { finished: !book.finished, progress: book.finished ? book.progress : 1 })
    onChanged()
  }

  async function saveEdit(e) {
    e.preventDefault()
    const patch = { title: form.title.trim() || shown.title, author: form.author.trim() }
    if (shown !== book) await patchTranslationInfo(book.id, book.version, patch)
    else await updateBook(book.id, patch)
    setMode('main')
    onChanged()
  }

  async function pickVersion(version) {
    await updateBook(book.id, { version })
    onChanged()
  }

  async function remove() {
    if (!confirm(`Видалити «${shown.title}» разом із закладками?`)) return
    await deleteBook(book.id)
    onClose()
    window.dispatchEvent(new CustomEvent('library-changed'))
  }

  if (mode === 'covers') {
    return (
      <CoverPicker book={book} onClose={() => setMode('main')}
        onPick={async (url) => {
          await updateBook(book.id, { coverUrl: url, coverBlob: null, coverSource: 'web' })
          setMode('main')
          toast('Обкладинку змінено')
          onChanged()
        }} />
    )
  }

  return (
    <Sheet title={mode === 'shelves' ? 'Полички' : mode === 'edit' ? 'Редагувати' : mode === 'translate' ? 'Переклад книги' : shown.title} onClose={onClose}>
      {mode === 'main' && (
        <>
          <div className="book-head">
            <div className="book-head-cover"><Cover book={shown} /></div>
            <div>
              <div className="bh-title">{shown.title}</div>
              <div className="muted">{shown.author}</div>
              <div className="muted small">
                {(book.formatLabel || book.format).toUpperCase()} · {(book.size / 1024 / 1024).toFixed(1)} МБ · {Math.round((book.progress || 0) * 100)}%
              </div>
              {book.shelfIds?.length > 0 && (
                <div className="tags">
                  {book.shelfIds.map((id) => shelves.find((s) => s.id === id)).filter(Boolean).map((s) => (
                    <span key={s.id} className="tag">{s.name}</span>
                  ))}
                </div>
              )}
            </div>
          </div>
          <VersionSwitch book={book} onPick={pickVersion} />
          {shown.annotation && <p className="annotation-text">{shown.annotation}</p>}
          <button className="row" onClick={onOpen}><Icon name="book" /> Читати</button>
          <button className="row" onClick={() => setMode('translate')}><Icon name="translate" /> {book.tr && Object.keys(book.tr).length ? 'Переклад' : 'Перекласти'}</button>
          <button className="row" onClick={() => setMode('shelves')}><Icon name="shelf" /> Полички</button>
          <button className="row" onClick={() => setMode('covers')}><Icon name="globe" /> Знайти обкладинку в інтернеті</button>
          <button className="row" onClick={() => imgRef.current.click()}><Icon name="image" /> Поставити свою обкладинку</button>
          {(book.coverBlob || book.coverUrl) && (
            <button className="row" onClick={removeCover}><Icon name="close" /> Прибрати обкладинку</button>
          )}
          <button className="row" onClick={toggleFinished}><Icon name="check" /> {book.finished ? 'Позначити непрочитаною' : 'Позначити прочитаною'}</button>
          <button className="row" onClick={() => { setForm({ title: shown.title, author: shown.author }); setMode('edit') }}><Icon name="edit" /> Змінити назву / автора</button>
          <button className="row danger" onClick={remove}><Icon name="trash" /> Видалити книгу</button>
          <input ref={imgRef} type="file" hidden accept="image/*" onChange={(e) => { setOwnCover(e.target.files[0]); e.target.value = '' }} />
        </>
      )}

      {mode === 'shelves' && (
        <>
          {shelves.length === 0 && <p className="muted">Поличок ще нема — створи першу.</p>}
          {shelves.map((s) => {
            const on = book.shelfIds?.includes(s.id)
            return (
              <button key={s.id} className={`row check${on ? ' on' : ''}`} onClick={() => toggleShelf(s.id)}>
                <span className="box">{on && <Icon name="check" size={16} />}</span> {s.name}
              </button>
            )
          })}
          <form className="inline-form" onSubmit={addShelf}>
            <input className="input" placeholder="Нова поличка…" value={newShelf} onChange={(e) => setNewShelf(e.target.value)} />
            <button className="btn" type="submit"><Icon name="plus" size={18} /></button>
          </form>
          <button className="btn wide" onClick={() => setMode('main')}>Готово</button>
        </>
      )}

      {mode === 'translate' && (
        <>
          <div className="bh-title">{shown.title}</div>
          <BookTranslate book={book} />
          <button className="btn wide" onClick={() => setMode('main')}>До книги</button>
        </>
      )}

      {mode === 'edit' && (
        <form className="form" onSubmit={saveEdit}>
          <label>Назва<input className="input" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></label>
          <label>Автор<input className="input" value={form.author} onChange={(e) => setForm({ ...form, author: e.target.value })} /></label>
          <div className="actions">
            <button type="button" className="btn" onClick={() => setMode('main')}>Скасувати</button>
            <div className="spacer" />
            <button type="submit" className="btn primary">Зберегти</button>
          </div>
        </form>
      )}
    </Sheet>
  )
}
