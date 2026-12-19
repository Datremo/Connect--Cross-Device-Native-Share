import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Minus, Plus } from 'lucide-react'

const MIN = 1
const MAX = 8
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/**
 * An image you can zoom: pinch (two fingers), Ctrl/trackpad or plain scroll wheel, double
 * click / double tap, and the − / + buttons. Drag to move around while zoomed. The point
 * under the cursor or between the fingers stays put while zooming. Keyed by src by its
 * caller, so a new image starts unzoomed. With `onSwipe`, a horizontal swipe while not zoomed
 * in moves to the next / previous image (album viewer); zoomed in, a drag still pans.
 */
export function ZoomImage({
  src,
  alt,
  onSwipe,
  fitClass = 'max-h-[calc(100dvh-9rem)]',
}: {
  src: string
  alt: string
  onSwipe?: (dir: -1 | 1) => void
  /** max-height of the unzoomed image */
  fitClass?: string
}) {
  const box = useRef<HTMLDivElement>(null)
  const [t, setT] = useState({ s: 1, x: 0, y: 0 })
  const tr = useRef(t)
  useLayoutEffect(() => {
    tr.current = t
  }, [t])
  const [touching, setTouching] = useState(false)
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const gesture = useRef<{ dist: number; s: number; mid: { x: number; y: number }; x: number; y: number } | null>(null)
  const lastTap = useRef(0)
  const swipe = useRef<{ x: number; y: number } | null>(null)

  /** zoom to `s` keeping the screen point (cx, cy) fixed */
  const zoomAt = (s: number, cx: number, cy: number, from = tr.current) => {
    const r = box.current!.getBoundingClientRect()
    const px = cx - r.left - r.width / 2
    const py = cy - r.top - r.height / 2
    const ns = clamp(s, MIN, MAX)
    const k = ns / from.s
    const next = ns === 1 ? { s: 1, x: 0, y: 0 } : { s: ns, x: px - (px - from.x) * k, y: py - (py - from.y) * k }
    setT(next)
  }

  // wheel needs a non-passive listener to keep the page (and the dialog) from scrolling
  useEffect(() => {
    const el = box.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const step = e.ctrlKey ? Math.exp(-e.deltaY * 0.01) : Math.exp(-e.deltaY * 0.0022)
      zoomAt(tr.current.s * step, e.clientX, e.clientY)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const onDown = (e: React.PointerEvent) => {
    try {
      box.current!.setPointerCapture(e.pointerId)
    } catch {
      /* pointer already gone (very quick tap): the gesture still works without capture */
    }
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    setTouching(true)
    swipe.current = pointers.current.size === 1 && tr.current.s === 1 ? { x: e.clientX, y: e.clientY } : null
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()] as [{ x: number; y: number }, { x: number; y: number }]
      gesture.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), s: tr.current.s, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, x: tr.current.x, y: tr.current.y }
    }
    // double tap / double click toggles 1× ↔ 2.5×
    if (e.pointerType !== 'mouse' || e.button === 0) {
      const now = Date.now()
      if (pointers.current.size === 1 && now - lastTap.current < 300) {
        zoomAt(tr.current.s > 1 ? 1 : 2.5, e.clientX, e.clientY)
        lastTap.current = 0
      } else lastTap.current = now
    }
  }

  const onMove = (e: React.PointerEvent) => {
    const prev = pointers.current.get(e.pointerId)
    if (!prev) return
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pointers.current.size >= 2 && gesture.current) {
      const [a, b] = [...pointers.current.values()] as [{ x: number; y: number }, { x: number; y: number }]
      const g = gesture.current
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      const s = g.s * (Math.hypot(a.x - b.x, a.y - b.y) / g.dist)
      const base = { s: g.s, x: g.x + (mid.x - g.mid.x), y: g.y + (mid.y - g.mid.y) }
      zoomAt(s, mid.x, mid.y, base)
    } else if (tr.current.s > 1) {
      setT((c) => ({ ...c, x: c.x + (e.clientX - prev.x), y: c.y + (e.clientY - prev.y) }))
    }
  }

  const onUp = (e: React.PointerEvent) => {
    const start = swipe.current
    if (start && onSwipe && pointers.current.size === 1 && tr.current.s === 1) {
      const dx = e.clientX - start.x
      const dy = e.clientY - start.y
      if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.5) onSwipe(dx < 0 ? 1 : -1)
    }
    swipe.current = null
    pointers.current.delete(e.pointerId)
    if (pointers.current.size < 2) gesture.current = null
    if (!pointers.current.size) setTouching(false)
  }

  const center = (s: number) => {
    const r = box.current!.getBoundingClientRect()
    zoomAt(s, r.left + r.width / 2, r.top + r.height / 2)
  }

  return (
    <div className="relative grid size-full min-h-0 place-items-center">
      <div
        ref={box}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        className="grid size-full touch-none place-items-center overflow-hidden select-none"
        style={{ cursor: t.s > 1 ? 'grab' : 'zoom-in' }}
      >
        <img
          src={src}
          alt={alt}
          draggable={false}
          className={`${fitClass} max-w-full rounded-[14px] object-contain will-change-transform`}
          style={{ transform: `translate(${t.x}px, ${t.y}px) scale(${t.s})`, transition: touching ? 'none' : 'transform 120ms ease-out' }}
        />
      </div>
      <div className="absolute bottom-2 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full bg-white/95 p-1 shadow-[0_8px_24px_-10px_rgb(17_26_53/0.4)] ring-1 ring-[#DFE6F7]">
        <button className="grid size-9 place-items-center rounded-full outline-none hover:bg-[#EEF3FF] focus-visible:ring-2 focus-visible:ring-[#2878F0] disabled:opacity-40" onClick={() => center(t.s / 1.5)} disabled={t.s <= MIN} aria-label="Zoom out">
          <Minus size={16} aria-hidden />
        </button>
        <button className="tabular h-9 min-w-14 rounded-full px-2 text-[13px] font-semibold outline-none hover:bg-[#EEF3FF] focus-visible:ring-2 focus-visible:ring-[#2878F0]" onClick={() => setT({ s: 1, x: 0, y: 0 })} aria-label="Reset zoom">
          {Math.round(t.s * 100)}%
        </button>
        <button className="grid size-9 place-items-center rounded-full outline-none hover:bg-[#EEF3FF] focus-visible:ring-2 focus-visible:ring-[#2878F0] disabled:opacity-40" onClick={() => center(t.s * 1.5)} disabled={t.s >= MAX} aria-label="Zoom in">
          <Plus size={16} aria-hidden />
        </button>
      </div>
    </div>
  )
}
