import { COLORS } from './highlight'

const COLOR_EMOJI = { yellow: '🟨', green: '🟩', blue: '🟦', pink: '🟪', orange: '🟧' }

/** Markdown з усіма виділеннями, коментарями і думками до книги.
 *  Notion нормально приймає цей формат: Import → Markdown, або просто вставити текст. */
export function notesToMarkdown(book, highlights, journal) {
  const lines = []
  lines.push(`# ${book.title}`)
  if (book.author) lines.push(`**${book.author}**`)
  lines.push('')
  lines.push(`Експорт з Trickster Reader · ${new Date().toLocaleDateString('uk-UA')} · виділень: ${highlights.length}${journal.length ? `, думок: ${journal.length}` : ''}`)
  lines.push('')

  if (highlights.length) {
    lines.push('## Цитати')
    lines.push('')
    const sorted = [...highlights].sort((a, b) => (a.page ?? 0) - (b.page ?? 0) || a.start - b.start)
    for (const h of sorted) {
      const quote = h.text.replace(/\s*\n\s*/g, ' ').trim()
      lines.push(`> ${quote}`)
      lines.push('')
      if (h.note) {
        for (const l of h.note.split('\n')) lines.push(`💬 ${l}`)
        lines.push('')
      }
      const where = h.page ? `стор. ${h.page}` : `${Math.round((h.percent || 0) * 100)}%`
      lines.push(`${COLOR_EMOJI[h.color] || ''} ${COLORS[h.color] || ''} · ${where} · ${new Date(h.createdAt).toLocaleDateString('uk-UA')}`.trim())
      lines.push('')
      lines.push('---')
      lines.push('')
    }
  }

  if (journal.length) {
    lines.push('## Мої думки')
    lines.push('')
    for (const j of [...journal].sort((a, b) => a.createdAt - b.createdAt)) {
      lines.push(`### ${new Date(j.createdAt).toLocaleDateString('uk-UA')} · ${Math.round((j.percent || 0) * 100)}%`)
      lines.push('')
      lines.push(j.text)
      lines.push('')
    }
  }
  return lines.join('\n')
}
