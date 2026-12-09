/*
 * Connect: streamed downloads for large received files (imported by the generated
 * service worker). The page registers a stream over a MessageChannel, then opens
 * /__connect-dl/<id>/<name> in a hidden iframe; this worker answers with a
 * ReadableStream the page feeds chunk by chunk, so the browser's download manager
 * writes straight to disk. Nothing here is cached or stored: a stream exists only
 * in memory, is single-use, and expires after a minute if never opened.
 */
const connectStreams = new Map()

self.addEventListener('message', (event) => {
  const d = event.data
  const port = event.ports && event.ports[0]
  if (!d || d.type !== 'connect-stream' || !port || typeof d.id !== 'string') return
  connectStreams.set(d.id, { port, name: String(d.name || 'download'), size: Number(d.size) || 0 })
  port.postMessage({ type: 'ready' })
  setTimeout(() => {
    const s = connectStreams.get(d.id)
    if (s && s.port === port) connectStreams.delete(d.id)
  }, 60_000)
})

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin || !url.pathname.startsWith('/__connect-dl/')) return
  const id = url.pathname.split('/')[2] || ''
  const s = connectStreams.get(id)
  if (!s) {
    event.respondWith(new Response('This download has expired.', { status: 404, headers: { 'Cache-Control': 'no-store' } }))
    return
  }
  connectStreams.delete(id) // single use
  let owed = false
  const body = new ReadableStream(
    {
      start(ctrl) {
        s.port.onmessage = (m) => {
          const msg = m.data || {}
          if (msg.type === 'chunk') {
            ctrl.enqueue(new Uint8Array(msg.buf))
            if (ctrl.desiredSize > 0) s.port.postMessage({ type: 'ack' })
            else owed = true
          } else if (msg.type === 'end') {
            ctrl.close()
          } else if (msg.type === 'abort') {
            ctrl.error(new Error(msg.reason || 'aborted'))
          }
        }
      },
      pull() {
        if (owed) {
          owed = false
          s.port.postMessage({ type: 'ack' })
        }
      },
      cancel() {
        s.port.postMessage({ type: 'cancel' })
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: 4 * 1024 * 1024 }),
  )
  const headers = new Headers({
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(s.name),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  })
  if (s.size > 0) headers.set('Content-Length', String(s.size))
  event.respondWith(new Response(body, { headers }))
})
