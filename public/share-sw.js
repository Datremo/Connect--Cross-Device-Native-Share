/*
 * Connect: Android share sheet ("Share → Connect"), imported by the generated
 * service worker. The manifest's share_target POSTs the shared files / text to
 * /share-target. There is no server, so this worker answers that POST itself: it
 * keeps the File objects in memory, redirects the app to /?share=1, and hands
 * them to the page when it asks (single use, dropped after 5 minutes). Nothing
 * is written to Cache Storage or any other storage.
 */
let connectShared = null

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin || url.pathname !== '/share-target') return
  if (event.request.method !== 'POST') {
    event.respondWith(Response.redirect('/', 303))
    return
  }
  event.respondWith(
    (async () => {
      try {
        const form = await event.request.formData()
        const files = form.getAll('files').filter((f) => typeof f === 'object' && f !== null && 'size' in f && 'name' in f)
        const parts = ['title', 'text', 'url']
          .map((k) => form.get(k))
          .filter((v) => typeof v === 'string' && v.trim())
          .map((v) => v.trim())
        // apps often send the link in both text and url: keep each line once
        const text = [...new Set(parts)].join('\n')
        connectShared = { files, text, at: Date.now() }
        const at = connectShared.at
        setTimeout(() => {
          if (connectShared && connectShared.at === at) connectShared = null
        }, 5 * 60_000)
      } catch {
        connectShared = null
      }
      return Response.redirect('/?share=1', 303)
    })(),
  )
})

self.addEventListener('message', (event) => {
  const d = event.data
  const port = event.ports && event.ports[0]
  if (!d || d.type !== 'connect-share-take' || !port) return
  const shared = connectShared
  connectShared = null
  port.postMessage(shared ? { files: shared.files, text: shared.text } : null)
})
