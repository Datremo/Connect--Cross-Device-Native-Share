/**
 * Items shared to the installed app from another Android app's share sheet.
 * public/share-sw.js receives the share_target POST and holds the files in
 * memory; the app was redirected to /?share=1 and collects them here once.
 */
export interface SharedPayload {
  files: File[]
  text: string
}

/** True when this launch came from the share sheet; strips the marker from the URL. */
export function consumeShareLaunch(): boolean {
  try {
    const url = new URL(window.location.href)
    if (!url.searchParams.has('share')) return false
    url.searchParams.delete('share')
    history.replaceState(null, '', url.pathname + url.search + url.hash)
    return true
  } catch {
    return false
  }
}

/** Collects the shared items from the service worker (single use). */
export async function takeSharedPayload(timeoutMs = 4_000): Promise<SharedPayload | null> {
  if (!('serviceWorker' in navigator)) return null
  try {
    const reg = await Promise.race([navigator.serviceWorker.ready, new Promise<null>((r) => setTimeout(() => r(null), timeoutMs))])
    const sw = navigator.serviceWorker.controller ?? reg?.active
    if (!sw) return null
    const ch = new MessageChannel()
    const reply = new Promise<unknown>((resolve) => {
      ch.port1.onmessage = (e) => resolve(e.data)
      setTimeout(() => resolve(null), timeoutMs)
    })
    sw.postMessage({ type: 'connect-share-take' }, [ch.port2])
    const d = (await reply) as { files?: unknown; text?: unknown } | null
    ch.port1.close()
    if (!d) return null
    const files = Array.isArray(d.files) ? d.files.filter((f): f is File => f instanceof File) : []
    const text = typeof d.text === 'string' ? d.text : ''
    return files.length || text.trim() ? { files, text } : null
  } catch {
    return null
  }
}

export const sharedCount = (p: SharedPayload | null): number => (p ? p.files.length + (p.text.trim() ? 1 : 0) : 0)
