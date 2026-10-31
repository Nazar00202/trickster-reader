// Виділення зберігаються як зсуви в символах від початку контейнера
// (для FB2 — від початку книги, для PDF — від початку текстового шару сторінки).
// Рендер детермінований, тому зсуви завжди вказують на той самий текст.

export const COLORS = {
  yellow: 'Жовтий',
  green: 'Зелений',
  blue: 'Синій',
  pink: 'Рожевий',
  orange: 'Помаранчевий'
}

function textWalker(root) {
  return document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
}

/** Зсув точки (node, offset) від початку root у символах */
export function offsetOf(root, node, offset) {
  const r = document.createRange()
  r.setStart(root, 0)
  r.setEnd(node, offset)
  return r.toString().length
}

/** Перетворює виділення в {start, end, text} відносно root */
export function rangeToOffsets(root, range) {
  if (!root.contains(range.commonAncestorContainer)) return null
  const start = offsetOf(root, range.startContainer, range.startOffset)
  const end = offsetOf(root, range.endContainer, range.endOffset)
  if (end <= start) return null
  return { start, end, text: range.toString() }
}

/** Знімає всі мітки з root */
export function clearMarks(root) {
  root.querySelectorAll('mark.hl').forEach((m) => {
    const parent = m.parentNode
    while (m.firstChild) parent.insertBefore(m.firstChild, m)
    parent.removeChild(m)
    parent.normalize()
  })
}

/** Обгортає текст [start,end) у <mark> */
export function wrapRange(root, start, end, attrs) {
  const walker = textWalker(root)
  let pos = 0
  const pieces = []
  let node
  while ((node = walker.nextNode())) {
    const len = node.nodeValue.length
    const ns = pos
    const ne = pos + len
    pos = ne
    if (ne <= start) continue
    if (ns >= end) break
    const a = Math.max(start, ns) - ns
    const b = Math.min(end, ne) - ns
    // пропускаємо порожні проміжки між абзацами — інакше mark потрапить у таблиці тощо
    if (b > a && node.nodeValue.slice(a, b).trim() !== '') pieces.push({ node, a, b })
  }
  const marks = []
  for (const { node, a, b } of pieces) {
    let target = node
    if (a > 0) target = target.splitText(a)
    if (b - a < target.nodeValue.length) target.splitText(b - a)
    const mark = document.createElement('mark')
    mark.className = `hl hl-${attrs.color || 'yellow'}${attrs.note ? ' has-note' : ''}`
    mark.dataset.hid = attrs.id
    target.parentNode.insertBefore(mark, target)
    mark.appendChild(target)
    marks.push(mark)
  }
  return marks
}

/** Наносить список виділень на root */
export function applyHighlights(root, highlights) {
  clearMarks(root)
  for (const h of highlights) wrapRange(root, h.start, h.end, h)
}
