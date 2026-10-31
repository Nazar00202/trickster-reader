// Bionic Reading: перші ~40% літер кожного слова жирні.
// Кількість символів тексту не змінюється — тому маркер і позиція працюють як раніше.

const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu

function boldLen(len) {
  if (len <= 1) return 1
  if (len <= 3) return 1
  if (len <= 5) return 2
  return Math.ceil(len * 0.4)
}

export function bionify(el) {
  el.dataset.bio = '1'
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest('b.bio, .note-ref') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
  })
  const nodes = []
  let n
  while ((n = walker.nextNode())) nodes.push(n)
  for (const node of nodes) {
    const text = node.nodeValue
    if (!text.trim()) continue
    const frag = document.createDocumentFragment()
    let last = 0
    for (const m of text.matchAll(WORD)) {
      const w = m[0]
      const k = boldLen(w.length)
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)))
      const b = document.createElement('b')
      b.className = 'bio'
      b.textContent = w.slice(0, k)
      frag.appendChild(b)
      if (w.length > k) frag.appendChild(document.createTextNode(w.slice(k)))
      last = m.index + w.length
    }
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)))
    node.parentNode.replaceChild(frag, node)
  }
}

export function unbionify(root) {
  const parents = new Set()
  root.querySelectorAll('b.bio').forEach((b) => {
    parents.add(b.parentNode)
    b.replaceWith(document.createTextNode(b.textContent))
  })
  parents.forEach((p) => p.normalize())
  root.querySelectorAll('[data-bio]').forEach((el) => delete el.dataset.bio)
}
