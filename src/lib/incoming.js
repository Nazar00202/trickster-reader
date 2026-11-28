// Книги, які прилітають ззовні:
//  1) "Поділитись" → Trickster на Android (Web Share Target).
//     Service worker (public/share-target.js) кладе файли в Cache Storage,
//     а тут ми їх забираємо й імпортуємо.
//  2) "Відкрити за допомогою" на ПК, коли читалка встановлена як застосунок
//     (File Handling API → window.launchQueue).

const CACHE = 'trickster-shared-books'

export async function takeSharedFiles() {
  if (!('caches' in window)) return []
  try {
    if (!(await caches.has(CACHE))) return []
    const cache = await caches.open(CACHE)
    const files = []
    for (const req of await cache.keys()) {
      const res = await cache.match(req)
      if (res) {
        const name = decodeURIComponent(res.headers.get('x-file-name') || 'book')
        files.push(new File([await res.blob()], name, { type: res.headers.get('content-type') || '' }))
      }
      await cache.delete(req)
    }
    return files
  } catch (e) {
    console.warn('shared files', e)
    return []
  }
}

let queued = []
const listeners = new Set()

export function onIncomingFiles(fn) {
  listeners.add(fn)
  if (queued.length) { const f = queued; queued = []; fn(f) }
  return () => listeners.delete(fn)
}

function emit(files) {
  if (!files.length) return
  if (listeners.size) listeners.forEach((fn) => fn(files))
  else queued.push(...files)
}

export function initLaunchQueue() {
  if (!('launchQueue' in window)) return
  window.launchQueue.setConsumer(async (params) => {
    if (!params.files?.length) return
    const files = await Promise.all(params.files.map((h) => h.getFile()))
    if (location.hash) location.hash = ''
    emit(files)
  })
}

export const isTouchDevice = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
