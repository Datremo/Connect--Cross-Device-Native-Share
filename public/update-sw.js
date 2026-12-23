/*
 * Connect: taking over from an older version (imported by the generated service worker).
 * A new worker waits until the open page agrees to switch (src/lib/util/appUpdate.ts), so
 * a running transfer is never cut off. Pages from before that existed don't answer, and
 * would keep the old version forever: then, or with no page open, switch at once.
 */
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const answers = await Promise.all(
        pages.map(
          (page) =>
            new Promise((resolve) => {
              const ch = new MessageChannel()
              ch.port1.onmessage = () => resolve(true)
              page.postMessage({ type: 'connect-update-ready' }, [ch.port2])
              setTimeout(() => resolve(false), 3000)
            }),
        ),
      )
      if (!answers.includes(true)) await self.skipWaiting()
    })(),
  )
})
