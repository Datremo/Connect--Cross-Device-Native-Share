import { lazy, Suspense, useMemo, useState } from 'react'
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from 'motion/react'
import { ClipboardPaste, File, Folder, Image, Inbox, LayoutGrid, Loader2, MessageSquareText, ShieldCheck, type LucideIcon } from 'lucide-react'
import { useSession } from '../lib/session/store'
import type { ItemView } from '../lib/session/controller'
import type { ItemKind } from '../lib/transfers/items'
import { ItemCard } from './ItemCard'
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs'
import { Kbd, cn, useIsMobile } from './kit'
import { LIQUID_LAYOUT, liquidPresence } from './motion'
import { GRADIENT } from './look'

const PairPanel = lazy(() => import('./PairPanel'))

type Filter = 'all' | ItemKind
const FILTERS: { id: Filter; label: string; empty: string; icon: LucideIcon }[] = [
  { id: 'all', label: 'All', empty: 'Nothing shared yet', icon: LayoutGrid },
  { id: 'text', label: 'Text', empty: 'No text yet', icon: MessageSquareText },
  { id: 'image', label: 'Photos', empty: 'No photos yet', icon: Image },
  { id: 'file', label: 'Files', empty: 'No files yet', icon: File },
  { id: 'folder', label: 'Folders', empty: 'No folders yet', icon: Folder },
]

const spring = { type: 'spring', stiffness: 420, damping: 34 } as const

/** Rough visual height of a card, in "short text card" units. */
function weight(it: ItemView): number {
  const m = it.meta
  let w: number
  if (m.kind === 'image') w = 2.4
  else if (m.kind === 'folder') w = 1.8
  else if (m.kind === 'file') w = 1.2
  else {
    const t = m.text ?? ''
    const lines = t.split('\n').length
    w = m.textFormat === 'code' || t.length > 240 || lines > 4 ? 1.8 : 1
  }
  return it.sending.length ? w + 0.3 : w
}

interface Bento {
  cols: [ItemView[], ItemView[]]
  wide: ItemView | null
}

/**
 * Height-balanced two-column packing. Items are placed oldest-first into the
 * shorter column, so a new item never moves the ones already on screen; each
 * column then renders newest-first. The oldest item (bottom of the feed) spans
 * the full width when the columns are already nearly even, so there is never a
 * lone card beside a blank column. One item is therefore always a full-width hero.
 */
function pack(items: ItemView[]): Bento {
  const cols: [ItemView[], ItemView[]] = [[], []]
  const h: [number, number] = [0, 0]
  const oldestFirst = [...items].reverse()
  const [oldest, ...rest] = oldestFirst
  for (const it of rest) {
    const i = h[0] <= h[1] ? 0 : 1
    cols[i].push(it)
    h[i] += weight(it)
  }
  let wide: ItemView | null = null
  if (oldest) {
    const w = weight(oldest)
    if (Math.abs(h[0] - h[1]) < w * 0.6) wide = oldest
    else {
      const i = h[0] <= h[1] ? 0 : 1
      cols[i].push(oldest)
    }
  }
  // stored oldest-first; render newest-first (oldest pushed last when placed in a column)
  const order = new Map(items.map((it, i) => [it.meta.id, i]))
  for (const c of cols) c.sort((a, b) => order.get(a.meta.id)! - order.get(b.meta.id)!)
  return { cols, wide }
}

export function Feed() {
  const s = useSession()
  const [filter, setFilter] = useState<Filter>('all')
  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: s.items.length, text: 0, image: 0, file: 0, folder: 0 }
    for (const it of s.items) c[it.meta.kind]++
    return c
  }, [s.items])
  const shown: ItemView[] = filter === 'all' ? s.items : s.items.filter((i) => i.meta.kind === filter)
  const alone = s.devices.filter((d) => !d.self).length === 0
  const mobile = useIsMobile()

  return (
    <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)} className="gap-4 md:gap-5" aria-label="Shared items">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
        <div
          className={cn(
            'no-scrollbar -mx-3 -my-2 w-[calc(100%+1.5rem)] min-w-0 overflow-x-auto px-3 py-2 md:mx-0 md:w-auto md:flex-1 md:px-0.5',
            // phone: underlined tab strip on a hairline, as in the reference
            mobile && 'mb-1 border-b border-[#DFE6F7] pb-2.5',
          )}
        >
          <LayoutGroup id="filters">
            <TabsList variant="pills" aria-label="Filter shared items" className={cn('w-max', mobile ? 'gap-1' : 'gap-2')}>
              {FILTERS.map((f) => {
                const on = filter === f.id
                const Icon = f.icon
                if (mobile) {
                  return (
                    <TabsTrigger
                      key={f.id}
                      value={f.id}
                      className="h-11! gap-2 rounded-[16px]! bg-transparent! px-4! text-[15.5px]! font-semibold text-[#3B4664]! shadow-none! ring-0! data-active:text-[#1F63D6]!"
                    >
                      {on && (
                        <motion.span layoutId="filter-tab" className="absolute inset-0" transition={spring} aria-hidden>
                          <span className="absolute inset-0 rounded-[16px] bg-[linear-gradient(180deg,#F1F6FF,#E3ECFF)] ring-1 ring-[#CFDDFB]" />
                          <span className="absolute inset-x-1.5 -bottom-[11px] h-[3px] rounded-full bg-[#2878F0]" />
                        </motion.span>
                      )}
                      <span className="relative">{f.label}</span>
                      <span
                        className={cn(
                          'tabular relative min-w-5 rounded-full px-1.5 text-[13px] leading-5 font-semibold transition-[background-color,color]',
                          on ? 'text-[#1F63D6]' : 'bg-[#EEF3FF] text-[#56627E]',
                        )}
                      >
                        {counts[f.id]}
                      </span>
                    </TabsTrigger>
                  )
                }
                return (
                  <TabsTrigger
                    key={f.id}
                    value={f.id}
                    className={cn(
                      'h-10! gap-2 px-4! text-[14.5px]! font-semibold text-[#111A35]! data-active:text-white! pointer-coarse:h-11!',
                      on ? 'ring-0' : 'bg-white/80 shadow-[0_1px_2px_rgb(17_26_53/0.04)] ring-1 ring-[#DFE6F7] hover:bg-white',
                    )}
                  >
                    {on && (
                      <motion.span
                        layoutId="filter-pill"
                        className={cn('absolute inset-0 rounded-full shadow-[0_8px_20px_-10px_rgb(40_120_240/0.75)]', GRADIENT)}
                        transition={spring}
                        aria-hidden
                      />
                    )}
                    <Icon aria-hidden className={cn('relative size-4', on ? 'text-white' : 'text-[#2878F0]')} strokeWidth={2} />
                    <span className="relative">{f.label}</span>
                    <span
                      className={cn(
                        'tabular relative min-w-5 rounded-full px-1.5 text-[12px] leading-5 font-semibold transition-[background-color,color]',
                        on ? 'bg-white/25 text-white' : 'bg-[#EEF3FF] text-[#56627E]',
                      )}
                    >
                      {counts[f.id]}
                    </span>
                  </TabsTrigger>
                )
              })}
            </TabsList>
          </LayoutGroup>
        </div>
        {s.restoredCount > 0 && (
          <span className="inline-flex min-h-9 max-w-full items-center gap-2 rounded-full bg-[#ECFBF4] px-3.5 py-1.5 text-[13px] font-medium text-[#0B6B47] ring-1 ring-[#16B879]/25">
            <ShieldCheck size={16} aria-hidden className="text-[#16B879]" />
            <span>
              <span className="tabular font-semibold">{s.restoredCount}</span> restored from this device’s encrypted copy
            </span>
          </span>
        )}
      </div>

      <TabsContent value={filter} forceMount>
        {shown.length === 0 ? (
          alone && filter === 'all' ? <PairPrompt /> : <Empty filter={filter} />
        ) : (
          <CardLayout key={filter} items={shown} />
        )}
      </TabsContent>
    </Tabs>
  )
}

function CardLayout({ items }: { items: ItemView[] }) {
  const mobile = useIsMobile()
  const reduced = useReducedMotion()
  const bento = useMemo(() => (mobile ? null : pack(items)), [items, mobile])
  // remounted per filter: cards cascade in once, newest first; later arrivals have no delay
  const rank = new Map(items.map((it, i) => [it.meta.id, i]))

  const card = (item: ItemView, wide = false) => (
    <motion.li key={item.meta.id} layout="position" {...liquidPresence(reduced, Math.min(rank.get(item.meta.id) ?? 0, 8) * 0.035)}>
      <ItemCard item={item} wide={wide} />
    </motion.li>
  )

  if (!bento) {
    // phone: one tight, rhythmic stack
    return (
      <motion.ul layout transition={LIQUID_LAYOUT} className="flex flex-col gap-3">
        <AnimatePresence mode="popLayout">
          {items.map((it) => card(it))}
        </AnimatePresence>
      </motion.ul>
    )
  }

  const hasCols = bento.cols[0].length + bento.cols[1].length > 0
  return (
    <LayoutGroup id="bento">
      <div className="flex flex-col gap-5">
        {hasCols && (
          <div className="grid grid-cols-2 items-start gap-5">
            {bento.cols.map((col, i) => (
              <motion.ul key={i} layout transition={LIQUID_LAYOUT} className="flex min-w-0 flex-col gap-5">
                <AnimatePresence mode="popLayout">
                  {col.map((it) => card(it))}
                </AnimatePresence>
              </motion.ul>
            ))}
          </div>
        )}
        <AnimatePresence mode="popLayout">
          {bento.wide && (
            <motion.ul key="wide" layout transition={LIQUID_LAYOUT}>
              {card(bento.wide, true)}
            </motion.ul>
          )}
        </AnimatePresence>
      </div>
    </LayoutGroup>
  )
}

function PairPrompt() {
  return (
    <Suspense
      fallback={
        <div className="grid min-h-[320px] place-items-center rounded-[24px] bg-surface shadow-whisper ring-1 ring-hairline">
          <Loader2 className="animate-spin text-ink-3" aria-label="Loading QR code…" />
        </div>
      }
    >
      <PairPanel layout="inline" />
    </Suspense>
  )
}

function Empty({ filter }: { filter: Filter }) {
  const label = FILTERS.find((f) => f.id === filter)!
  return (
    <div className="grid place-items-center rounded-[24px] border border-dashed border-[#C9D6F2] bg-white/50 px-6 py-14 text-center">
      <span className="mb-4 grid size-12 place-items-center rounded-full bg-[#EEF3FF] text-[#2878F0]">
        <Inbox size={22} aria-hidden />
      </span>
      <p className="text-[16px] font-medium text-ink">{label.empty}</p>
      <p className="mt-1.5 hidden items-center gap-1 text-[14px] text-ink-2 md:flex">
        Paste with <Kbd>Ctrl</Kbd> <Kbd>V</Kbd>, drop files or folders anywhere, or type above.
      </p>
      <p className="mt-1.5 flex items-center gap-1.5 text-[14px] text-ink-2 md:hidden">
        Tap <ClipboardPaste size={15} aria-hidden /> Paste above, or Files to add some.
      </p>
    </div>
  )
}
