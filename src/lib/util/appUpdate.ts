import { toast } from 'sonner'
import { NEWER_BUILD_EVENT } from './build'

/**
 * Keeps an installed app (or a tab left open for days) on the current version. Devices on
 * different versions may not understand each other, and a resumed app never navigates, so
 * the browser's own check for a new service worker may not happen for days.
 *
 * - Checks at launch, on return to the app, when back online, every 30 min, and at once
 *   when a connected device reports a newer build.
 * - A new version waits beside the running one (its files stay valid) until it can take
 *   over: by itself right after launch, or in the background when nothing would be lost;
 *   otherwise one tap on "Update now". Open sessions come back after the reload.
 */
const CHECK_EVERY_MS = 30 * 60_000
const CHECK_GAP_MS = 60_000
/** just launched: nobody is in the middle of anything yet */
const FRESH_MS = 10_000

export interface UpdateGuard {
  /** a session is open (and is restored after a reload) */
  hasSession: boolean
  /** reloading would lose a transfer, a large original, or typed text */
  busy: boolean
}

let guard: () => UpdateGuard = () => ({ hasSession: false, busy: false })
export function setUpdateGuard(fn: () => UpdateGuard): void {
  guard = fn
}

/** The page is reloading into a new version: no "leave this page?" question. */
export const updating = { now: false }

export async function initAppUpdates(): Promise<void> {
  if (!('serviceWorker' in navigator)) return
  const loadedAt = Date.now()
  let ready = false
  let applying = false
  let lastCheck = 0
  let reg: ServiceWorkerRegistration | undefined

  // public/update-sw.js asks whether a page here will handle the switch (older versions don't answer)
  navigator.serviceWorker.addEventListener('message', (e) => {
    if ((e.data as { type?: unknown } | null)?.type === 'connect-update-ready') e.ports[0]?.postMessage('page-handles-it')
  })
  navigator.serviceWorker.startMessages()

  const { registerSW } = await import('virtual:pwa-register')
  const apply = () => {
    if (applying) return
    applying = true
    updating.now = true
    toast.loading('Updating Connect…', { id: 'app-update', duration: Infinity, description: undefined, action: undefined })
    void update(true)
    // the new version normally takes over within a second; never leave the page half updated
    setTimeout(() => window.location.reload(), 5_000)
  }
  const settle = () => {
    if (!ready || applying) return
    const g = guard()
    const fresh = Date.now() - loadedAt < FRESH_MS
    const away = document.visibilityState === 'hidden' && g.hasSession
    if (!g.busy && (fresh || away)) return apply()
    toast('A new version of Connect is ready', {
      id: 'app-update',
      duration: Infinity,
      description: g.busy ? 'Update when your transfer is done. Your sessions stay open.' : 'Takes a few seconds. Your sessions stay open.',
      action: { label: 'Update now', onClick: apply },
    })
  }
  const check = () => {
    if (ready) return settle()
    if (!reg || !navigator.onLine || Date.now() - lastCheck < CHECK_GAP_MS) return
    lastCheck = Date.now()
    void reg.update().catch(() => undefined)
  }
  const update = registerSW({
    immediate: true,
    onNeedRefresh: () => {
      ready = true
      settle()
    },
    onRegisteredSW: (_url, r) => {
      reg = r
      check()
    },
  })
  document.addEventListener('visibilitychange', check)
  window.addEventListener('online', check)
  window.addEventListener(NEWER_BUILD_EVENT, check)
  setInterval(check, CHECK_EVERY_MS)

  // a part of the app that was deployed away can't load any more: get the current version, once
  window.addEventListener('vite:preloadError', (e) => {
    try {
      const last = Number(sessionStorage.getItem('cb.reloaded') ?? 0)
      if (Date.now() - last < 60_000) return
      sessionStorage.setItem('cb.reloaded', String(Date.now()))
    } catch {
      return
    }
    e.preventDefault()
    window.location.reload()
  })
}
