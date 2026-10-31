// Зони тапу як у звичайних читалках:
// ліва третина — назад, права третина — вперед, центр — показати/сховати меню.
// У режимі скролу на широкому екрані (ПК) гортання тапом вимкнене — там є колесо/клавіші.
export function tapZone(e, el, paged = false) {
  const rect = el.getBoundingClientRect()
  if (!paged && rect.width > 900) return 'center'
  const x = (e.clientX - rect.left) / rect.width
  const edge = paged && rect.width > 900 ? 0.2 : 0.28
  if (x < edge) return 'prev'
  if (x > 1 - edge) return 'next'
  return 'center'
}

export function flash(root, hid) {
  root.querySelectorAll(`mark[data-hid="${hid}"]`).forEach((m) => {
    m.classList.remove('flash')
    void m.offsetWidth
    m.classList.add('flash')
  })
}

/** Завантажити файл у браузері */
export function downloadBlob(blob, name) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}

/** Поділитись файлом (телефон) або завантажити (ПК) */
export async function shareOrDownload(blob, name, title) {
  const file = new File([blob], name, { type: blob.type })
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title }); return 'shared' } catch (e) {
      if (e?.name === 'AbortError') return 'cancelled'
    }
  }
  downloadBlob(blob, name)
  return 'downloaded'
}

export const safeName = (s) => (s || 'book').replace(/[\\/:*?"<>|]+/g, '').slice(0, 80).trim()
