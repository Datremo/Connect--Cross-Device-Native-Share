import { useEffect, useRef } from 'react'
import { toast } from 'sonner'

/**
 * Phone Back button: closes the top sheet / dialog / menu / preview / Select mode instead of
 * leaving the app. Each open overlay pushes one history entry tagged with its depth (same URL,
 * no credentials); on Back every overlay deeper than the entry we land on closes. Closing an
 * overlay any other way steps back over its own entry. Depth tags (not counters) keep this
 * right even when the browser merges several quick back() calls into one.
 */
type Entry = { close: () => void; depth: number }
type St = { cb?: 'guard' | 'overlay'; depth?: number } | null
const stack: Entry[] = []
let guardArmed = false
let lastExitTry = 0
let installed = false
/** a step-back queued by a closing overlay; a remount in the same tick (StrictMode) reuses the entry */
let pending: { depth: number; t: ReturnType<typeof setTimeout> } | null = null

const depthNow = (): number => (history.state as St)?.depth ?? 0

function install(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  window.addEventListener('popstate', (e) => {
    const st = e.state as St
    const d = st?.depth ?? 0
    // close every overlay above where we landed (top first)
    for (let i = stack.length - 1; i >= 0; i--) {
      const en = stack[i]!
      if (en.depth > d) {
        stack.splice(i, 1)
        en.close()
      }
    }
    if (st?.cb || !guardArmed) return
    // went below the guard with nothing open: first Back warns, a second within 2 s leaves
    const now = Date.now()
    if (now - lastExitTry < 2000) {
      guardArmed = false
      history.back()
      return
    }
    lastExitTry = now
    history.pushState({ cb: 'guard', depth: 0 }, '')
    toast('Press back again to leave Connect', { id: 'back-exit', duration: 2000 })
  })
}

/** Close `open` overlays with the Back button. */
export function useBackClose(open: boolean, close: () => void): void {
  const fn = useRef(close)
  useEffect(() => {
    fn.current = close
  })
  useEffect(() => {
    if (!open) return
    install()
    let entry: Entry
    if (pending && pending.depth === depthNow()) {
      clearTimeout(pending.t)
      entry = { close: () => fn.current(), depth: pending.depth }
      pending = null
    } else {
      entry = { close: () => fn.current(), depth: depthNow() + 1 }
      history.pushState({ cb: 'overlay', depth: entry.depth }, '')
    }
    stack.push(entry)
    return () => {
      const i = stack.indexOf(entry)
      if (i < 0) return // closed by Back: its entry is already gone
      stack.splice(i, 1)
      // closed by its own button / Esc: step back over its entry if it is still on top
      if (pending) clearTimeout(pending.t)
      const depth = entry.depth
      pending = {
        depth,
        t: setTimeout(() => {
          pending = null
          if (depthNow() >= depth) history.back()
        }, 0),
      }
    }
  }, [open])
}

/** While a session is on screen: Back with nothing open asks before leaving the app. */
export function useBackGuard(on: boolean): void {
  useEffect(() => {
    if (!on || guardArmed) return
    install()
    guardArmed = true
    if ((history.state as St)?.cb !== 'guard') history.pushState({ cb: 'guard', depth: 0 }, '')
    return () => {
      guardArmed = false
    }
  }, [on])
}
