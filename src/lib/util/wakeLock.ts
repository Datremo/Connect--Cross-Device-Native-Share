/**
 * Holds a screen wake lock while `want` is true and the page is visible.
 * Re-acquires after the tab returns to the foreground (the OS releases it on hide).
 */
let sentinel: WakeLockSentinel | null = null
let wanted = false
/** owners that currently want the lock (one per open session) */
const owners = new Set<string>()

async function acquire(): Promise<void> {
  if (!wanted || sentinel || document.visibilityState !== 'visible') return
  if (!('wakeLock' in navigator)) return
  try {
    sentinel = await navigator.wakeLock.request('screen')
    sentinel.addEventListener('release', () => {
      sentinel = null
    })
  } catch {
    sentinel = null // denied / battery saver: transfers still work, the screen may sleep
  }
}

export function setWakeLock(want: boolean, owner = 'default'): void {
  if (want) owners.add(owner)
  else owners.delete(owner)
  want = owners.size > 0
  wanted = want
  if (want) void acquire()
  else if (sentinel) {
    void sentinel.release().catch(() => undefined)
    sentinel = null
  }
}

export const wakeLockSupported = (): boolean => typeof navigator !== 'undefined' && 'wakeLock' in navigator

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void acquire()
  })
}
