// Підключається в service worker (workbox importScripts).
// Ловить POST від Android "Поділитись → Trickster", зберігає файли
// і відкриває читалку, яка їх імпортує.
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'POST' || !url.pathname.endsWith('/share-target')) return
  event.respondWith((async () => {
    const base = url.pathname.replace(/share-target$/, '')
    try {
      const form = await event.request.formData()
      const cache = await caches.open('trickster-shared-books')
      let i = 0
      for (const f of form.getAll('books')) {
        if (!(f instanceof File) || !f.size) continue
        await cache.put(`${base}__shared/${Date.now()}-${i++}`, new Response(f, {
          headers: { 'x-file-name': encodeURIComponent(f.name || 'book'), 'content-type': f.type || 'application/octet-stream' }
        }))
      }
    } catch (e) {
      console.warn('share-target', e)
    }
    return Response.redirect(`${base}#/shared`, 303)
  })())
})
