import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from 'motion/react'
import { ClipboardPaste, File, Folder, Image, Inbox, LayoutGrid, Loader2, MessageSquareText, Search, SearchX, ShieldCheck, Sparkles, X, type LucideIcon } from 'lucide-react'
import { useSession } from '../lib/session/store'
import type { ItemView } from '../lib/session/controller'
import type { ItemKind } from '../lib/transfers/items'
import { buildIndex, matchItem, queryWords, type SearchHit } from '../lib/transfers/search'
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

export function Feed() {
  const s = useSession()
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  // typing stays instant on large feeds: matching runs on the deferred value
  const deferred = useDeferredValue(query)
  const words = useMemo(() => queryWords(deferred), [deferred])
  const index = useMemo(() => buildIndex(s.items), [s.items])
  const { found, hits } = useMemo(() => {
    if (!words.length) return { found: s.items, hits: null }
    const hits = new Map<string, SearchHit>()
    const found = s.items.filter((it) => {
      const h = matchItem(index, it.meta.id, words)
      if (h) hits.set(it.meta.id, h)
      return !!h
    })
    return { found, hits }
  }, [s.items, index, words])
  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: found.length, text: 0, image: 0, file: 0, folder: 0 }
    for (const it of found) c[it.meta.kind]++
    return c
  }, [found])
  const shown: ItemView[] = filter === 'all' ? found : found.filter((i) => i.meta.kind === filter)
  const searching = words.length > 0
  const alone = s.devices.filter((d) => !d.self).length === 0
  const mobile = useIsMobile()

  return (
    <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)} className="gap-4 md:gap-5" aria-label="Shared items">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
        <div
          className={cn(
            'no-scrollbar -mx-3 -my-2 w-[calc(100%+1.5rem)] min-w-0 overflow-x-auto px-3 py-2 md:mx-0 md:w-auto md:shrink-0 md:overflow-visible md:px-0.5',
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
        {s.items.length > 0 && <SearchBox value={query} onChange={setQuery} />}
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
        <p className="sr-only" aria-live="polite">
          {searching ? `${shown.length} ${shown.length === 1 ? 'result' : 'results'} for ${deferred.trim()}` : ''}
        </p>
        {searching && shown.length > 0 && (
          <p className="-mt-1 mb-3 text-[13px] text-ink-2">
            <span className="tabular font-semibold text-ink">{shown.length}</span> {shown.length === 1 ? 'result' : 'results'} for “{deferred.trim()}”, newest first
          </p>
        )}
        {shown.length === 0 ? (
          searching ? (
            <NoMatches query={deferred.trim()} onClear={() => setQuery('')} />
          ) : alone && filter === 'all' ? (
            <PairPrompt />
          ) : (
            <Empty filter={filter} />
          )
        ) : (
          <CardLayout key={filter} items={shown} hits={hits} newest={s.items[0]?.meta.id} />
        )}
      </TabsContent>
    </Tabs>
  )
}

/** Row unit of the packed grid; every card spans as many units as its height (plus the gap) needs. */
const ROW = 4
const GAP_SM = 12
const GAP_MD = 20
/** Spans assumed before a card is measured (the first frame only). */
const SPAN_GUESS = 64

/**
 * Newest first, left to right: the latest item always sits at the start of the feed
 * (top-left on a wide screen, top on a phone) and everything older moves one place on.
 * The grid is packed: each card spans rows by its measured height and `grid-auto-flow: dense`
 * puts the next card in the highest free spot, so a short card slides up under a short one
 * instead of leaving a hole beside a tall image. Columns follow the window width.
 */
function CardLayout({
  items,
  hits,
  newest,
}: {
  items: ItemView[]
  hits: Map<string, SearchHit> | null
  /** the most recent item of the whole session (not of this tab or search), so the tag never marks an older card */
  newest: string | undefined
}) {
  const reduced = useReducedMotion()
  // remounted per filter: cards cascade in once, newest first; later arrivals have no delay
  const rank = new Map(items.map((it, i) => [it.meta.id, i]))
  const [spans, setSpans] = useState<Record<string, number>>({})
  const spansRef = useRef(spans)
  const els = useRef(new Set<HTMLElement>())
  const ro = useRef<ResizeObserver | null>(null)

  useLayoutEffect(() => {
    const wide = window.matchMedia('(min-width: 768px)')
    const measure = (list: Iterable<HTMLElement>) => {
      const gap = wide.matches ? GAP_MD : GAP_SM
      let next: Record<string, number> | null = null
      for (const el of list) {
        const id = el.dataset.id
        if (!id || !el.isConnected) continue
        const span = Math.max(1, Math.ceil((el.offsetHeight + gap) / ROW))
        if (spansRef.current[id] !== span) {
          next ??= { ...spansRef.current }
          next[id] = span
        }
      }
      if (!next) return
      spansRef.current = next
      const update = next
      flushSync(() => setSpans(update))
    }
    const obs = new ResizeObserver((entries) => measure(entries.map((e) => e.target as HTMLElement)))
    ro.current = obs
    for (const el of els.current) obs.observe(el)
    const onWidth = () => measure(els.current)
    wide.addEventListener('change', onWidth)
    return () => {
      wide.removeEventListener('change', onWidth)
      obs.disconnect()
      ro.current = null
    }
  }, [])

  // one stable ref callback for every card (its id comes from data-id), so re-renders do not re-observe
  const observe = useCallback((el: HTMLElement | null) => {
    if (!el) return
    els.current.add(el)
    ro.current?.observe(el)
    return () => {
      ro.current?.unobserve(el)
      els.current.delete(el)
    }
  }, [])

  return (
    <LayoutGroup id="feed">
      <motion.ul
        layout
        transition={LIQUID_LAYOUT}
        className="grid grid-flow-row-dense auto-rows-[4px] grid-cols-1 items-start gap-x-3 gap-y-0 md:grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] md:gap-x-5"
      >
        <AnimatePresence mode="popLayout">
          {items.map((item) => {
            const hit = hits?.get(item.meta.id)
            return (
              <motion.li
                key={item.meta.id}
                ref={observe}
                data-id={item.meta.id}
                layout="position"
                {...liquidPresence(reduced, Math.min(rank.get(item.meta.id) ?? 0, 8) * 0.035)}
                style={{ gridRowEnd: `span ${spans[item.meta.id] ?? SPAN_GUESS}` }}
                className="relative min-w-0"
              >
                {item.meta.id === newest && <NewestTag />}
                <ItemCard item={item} />
                {hit && hit.files.length > 0 && <FolderHits hit={hit} />}
              </motion.li>
            )
          })}
        </AnimatePresence>
      </motion.ul>
    </LayoutGroup>
  )
}

/** Marks the most recent item, so the start of the feed reads as "latest". */
function NewestTag() {
  return (
    <span className="pointer-events-none absolute -top-2.5 left-4 z-10 inline-flex h-5 items-center gap-1 rounded-full bg-[#2878F0] px-2 text-[11px] font-semibold tracking-wide text-white shadow-[0_4px_10px_-4px_rgb(40_120_240/0.7)]">
      <Sparkles size={11} aria-hidden /> Newest
    </span>
  )
}

/** A folder matched because of files inside it: say which. */
function FolderHits({ hit }: { hit: SearchHit }) {
  return (
    <p className="mt-1.5 truncate px-2 text-[12.5px] text-ink-2" title={hit.files.join('\n')}>
      <Search size={12} className="mr-1 inline align-[-1px] text-[#2878F0]" aria-hidden />
      Inside: <span className="text-ink">{hit.files.join(', ')}</span>
      {hit.moreFiles > 0 && <span> and {hit.moreFiles} more</span>}
    </p>
  )
}

/** Searches everything in this session: text, links, code, file and folder names, files inside folders, types, senders. */
function SearchBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const ref = useRef<HTMLInputElement>(null)
  const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
  // Ctrl+K / ⌘K jumps to search from anywhere in the session
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
        e.preventDefault()
        ref.current?.focus()
        ref.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return (
    <div role="search" className="relative w-full md:w-auto md:max-w-[460px] md:min-w-[260px] md:flex-1">
      <Search size={17} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-[#2878F0]" aria-hidden />
      <input
        ref={ref}
        type="search"
        name="feed-search"
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && value) {
            e.preventDefault()
            onChange('')
          }
        }}
        placeholder="Search text, files, folders…"
        aria-label="Search everything shared in this session"
        className="h-11 w-full rounded-full bg-white/90 pr-20 pl-10 text-[14.5px] text-ink shadow-[0_1px_2px_rgb(17_26_53/0.04)] ring-1 ring-[#DFE6F7] outline-none transition-[box-shadow] placeholder:text-[#8A94AD] focus:ring-2 focus:ring-[#2878F0]/60 [&::-webkit-search-cancel-button]:appearance-none"
      />
      {value ? (
        <button
          type="button"
          onClick={() => {
            onChange('')
            ref.current?.focus()
          }}
          className="absolute top-1/2 right-1.5 grid size-8 -translate-y-1/2 place-items-center rounded-full text-ink-3 hover:bg-mist hover:text-ink pointer-coarse:size-10"
          aria-label="Clear search"
        >
          <X size={16} aria-hidden />
        </button>
      ) : (
        <span className="pointer-events-none absolute top-1/2 right-3 hidden -translate-y-1/2 items-center gap-0.5 md:flex" aria-hidden>
          <Kbd>{mac ? '⌘' : 'Ctrl'}</Kbd>
          <Kbd>K</Kbd>
        </span>
      )}
    </div>
  )
}

function NoMatches({ query, onClear }: { query: string; onClear: () => void }) {
  return (
    <div className="grid place-items-center rounded-[24px] border border-dashed border-[#C9D6F2] bg-white/50 px-6 py-14 text-center">
      <span className="mb-4 grid size-12 place-items-center rounded-full bg-[#EEF3FF] text-[#2878F0]">
        <SearchX size={22} aria-hidden />
      </span>
      <p className="text-[16px] font-medium text-ink">Nothing matches “{query}”</p>
      <p className="mt-1.5 text-[14px] text-ink-2">Search looks through text, links, code, file names, files inside folders and file types.</p>
      <button onClick={onClear} className="mt-4 h-10 rounded-full px-4 text-[14px] font-semibold text-[#2878F0] ring-1 ring-[#CFDDFB] hover:bg-[#F1F6FF]">
        Clear search
      </button>
    </div>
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
