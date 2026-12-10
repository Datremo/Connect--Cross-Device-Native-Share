/**
 * Background survival for an open session.
 *
 * - `startHeartbeat`: a steady tick from a dedicated worker, so connection checks keep
 *   their pace while the tab is in the background (falls back to setInterval).
 * - `holdSessionLock`: holds a shared Web Lock for as long as the session is open.
 *   Chrome does not freeze a background page that holds a Web Lock, so the tab keeps
 *   answering the other devices while you browse elsewhere. Released only when the
 *   session is left or ended on this device.
 */

export function startHeartbeat(onTick: () => void, ms: number): () => void {
  try {
    const worker = new Worker(new URL('./heartbeat.worker.ts', import.meta.url), { type: 'module', name: 'heartbeat' })
    worker.onmessage = () => onTick()
    worker.onerror = () => undefined
    worker.postMessage({ ms })
    return () => {
      worker.postMessage('stop')
      worker.terminate()
    }
  } catch {
    const t = setInterval(onTick, ms)
    return () => clearInterval(t)
  }
}

/** One lock per open session, so each can be released on its own. */
export const sessionLockName = (room: string): string => `connect-session-${room}`

export function holdSessionLock(name: string): () => void {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  if (!locks?.request) return () => undefined
  let release: (() => void) | null = null
  let released = false
  // shared: several tabs (or sessions) may hold it at once
  void locks
    .request(name, { mode: 'shared' }, () => {
      if (released) return
      return new Promise<void>((res) => {
        release = res
      })
    })
    .catch(() => undefined)
  return () => {
    released = true
    release?.()
    release = null
  }
}
