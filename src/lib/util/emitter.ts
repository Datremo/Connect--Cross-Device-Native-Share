/** Minimal external store primitive compatible with React's useSyncExternalStore. */
export class Emitter {
  private listeners = new Set<() => void>()
  private scheduled = false

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  /** Coalesces bursts (e.g. many chunk progress updates) into one notify per frame. */
  protected notify(): void {
    if (this.scheduled) return
    this.scheduled = true
    const run = () => {
      this.scheduled = false
      for (const fn of this.listeners) fn()
    }
    if (typeof requestAnimationFrame === 'function' && document.visibilityState === 'visible') {
      requestAnimationFrame(run)
    } else {
      queueMicrotask(run)
    }
  }
}
