import { memo, useEffect, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import {
  AlertCircle,
  ArrowUpRight,
  CloudUpload,
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  FileArchive,
  Folder,
  FolderTree,
  Globe,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  MessageSquareText,
  MoreVertical,
  Play,
  RadioTower,
  RotateCw,
  X,
  Trash2,
  WifiOff,
} from 'lucide-react'
import { toast } from 'sonner'
import type { FileView, ItemView, ReceiptView, StreamView } from '../lib/session/controller'
import { useController, useSession } from '../lib/session/store'
import { canWriteImage, writeImage, writeText } from '../lib/transfers/clipboard'
import { saveBlob, safeFileName } from '../lib/transfers/download'
import { safeHref } from '../lib/transfers/items'
import { formatBytes, formatTime, pluralize } from '../lib/util/format'
import { formatEta } from './streamFormat'
import { Button } from './ui/button'
import { Progress } from './ui/progress'
import { DeviceIcon, FileBadge, Hint, cn, haptic, useIsMobile } from './kit'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'
import { useBlobUrl, useCopied } from './useBlob'
import { isPreviewable, useArmed, useSaveFile } from './fileActions'
import { PULSE_EVENT } from './dispatch'
import { useSessionUi } from './sessionUi'
import { LIQUID_OPEN, LIQUID_PRESS } from './motion'
import { gradientBtn, softBtn, tonalBtn } from './look'

const morph = {
  initial: { opacity: 0, scale: 0.4, rotate: -45 },
  animate: { opacity: 1, scale: 1, rotate: 0 },
  exit: { opacity: 0, scale: 0.4, rotate: 45 },
  transition: { type: 'spring', stiffness: 600, damping: 30 },
} as const

/* Card actions share one size and shape so every card reads the same. */
const ACTION = 'h-10 rounded-full px-4 text-[14px] pointer-coarse:h-11'

/** `wide`: the card spans the full feed width (bento hero / balancing footer). */
export const ItemCard = memo(function ItemCard({ item, wide = false }: { item: ItemView; wide?: boolean }) {
  const { meta } = item
  const [flash, setFlash] = useCopied()
  const isText = meta.kind === 'text'
  const mobile = useIsMobile()
  const ref = useRef<HTMLElement>(null)

  // "Already in session": the composer asks the existing card to show itself
  useEffect(() => {
    const onPulse = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== meta.id) return
      ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      setFlash()
    }
    window.addEventListener(PULSE_EVENT, onPulse)
    return () => window.removeEventListener(PULSE_EVENT, onPulse)
  }, [meta.id, setFlash])

  return (
    <motion.article
      ref={ref}
      whileTap={isText ? LIQUID_PRESS : undefined}
      data-flash={flash || undefined}
      className={cn(
        'group/card card-sheen relative flex flex-col rounded-[24px] bg-white/95 text-[#111A35] ring-1 ring-[#DFE6F7]',
        'shadow-[0_14px_36px_-26px_rgb(40_70_160/0.4),0_1px_2px_rgb(17_26_53/0.04)]',
        'transition-[box-shadow,translate] duration-300 ease-out pointer-fine:hover:-translate-y-0.5 pointer-fine:hover:shadow-[0_22px_44px_-26px_rgb(40_70_160/0.5),0_1px_2px_rgb(17_26_53/0.05)]',
        'has-[[data-copy]:focus-visible]:ring-2 has-[[data-copy]:focus-visible]:ring-[#2878F0]',
        'data-[flash]:shadow-[0_0_0_3px_rgb(40_120_240/0.25),0_22px_44px_-26px_rgb(40_70_160/0.5)] data-[flash]:ring-[#2878F0]/70 data-[flash]:duration-100',
      )}
    >
      {mobile ? (
        <CompactBody item={item} onCopied={setFlash} />
      ) : (
        <>
          {meta.kind === 'text' && <TextBody item={item} onCopied={setFlash} />}
          {meta.kind === 'image' && <ImageBody item={item} wide={wide} />}
          {meta.kind === 'file' && <FileBody item={item} />}
          {meta.kind === 'folder' && <FolderBody item={item} />}
        </>
      )}
      {item.sending.length > 0 && <SendingRow item={item} />}
      {item.receipts.length > 0 && <ReceiptStrip receipts={item.receipts} compact={mobile} />}
    </motion.article>
  )
})

/* ------------------------------ shared card parts ------------------------------ */

/** Who sent it and when, plus an optional detail (size, length). */
function Meta({ item, detail }: { item: ItemView; detail?: ReactNode }) {
  const { meta } = item
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[13.5px] text-[#56627E]">
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <DeviceIcon device={meta.from.device} size={15} className="shrink-0 text-[#7896FF]" />
        <DeviceDot color={item.fromColor} />
        <span className="truncate font-medium text-[#3A4660]">{item.fromLabel}</span>
      </span>
      <Sep />
      <Stamp at={meta.createdAt} />
      {detail != null && (
        <>
          <Sep />
          <span className="tabular shrink-0">{detail}</span>
        </>
      )}
    </div>
  )
}

/** Small per-device colour dot, so who-did-what reads at a glance with several devices. */
function DeviceDot({ color }: { color: string }) {
  return <span aria-hidden className="size-2 shrink-0 rounded-full ring-2 ring-white" style={{ backgroundColor: color }} />
}

const fullStamp = (at: number) =>
  new Date(at).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })

/** Readable time; full date with seconds on hover. */
function Stamp({ at, className }: { at: number; className?: string }) {
  return (
    <time className={cn('tabular shrink-0', className)} dateTime={new Date(at).toISOString()} title={fullStamp(at)}>
      {formatTime(at)}
    </time>
  )
}

/* ------------------------------ copy / save receipts ------------------------------ */

const ACTION_WORD = { copied: 'Copied', saved: 'Saved' } as const

/** "Copied by Android · 5:29 AM", or "Copied by 2 devices" with a list of who did what and when. */
function ReceiptStrip({ receipts, compact }: { receipts: ReceiptView[]; compact: boolean }) {
  const [open, setOpen] = useState(false)
  const devices = new Set(receipts.map((r) => r.userId)).size
  const verb = new Set(receipts.map((r) => r.action)).size > 1 ? 'Copied or saved' : ACTION_WORD[receipts[0]!.action]
  const frame = cn('flex min-w-0 items-center gap-1.5 border-t border-[#E6ECF8] text-[12.5px] text-[#56627E]', compact ? 'mx-3 py-2' : 'mx-4 py-2.5 md:mx-5')
  if (devices === 1) {
    const r = receipts[0]!
    const both = receipts.length > 1
    return (
      <div className={frame}>
        <Check size={14} strokeWidth={2.4} className="shrink-0 text-[#16A06B]" aria-hidden />
        <DeviceDot color={r.color} />
        <span className="min-w-0 truncate">
          {both ? 'Copied and saved' : ACTION_WORD[r.action]} by <span className="font-medium text-[#3A4660]">{r.self ? 'you' : r.label}</span>
        </span>
        <Sep />
        <Stamp at={r.at} />
      </div>
    )
  }
  return (
    <div className={frame}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            className="relative z-10 -my-1 -ml-1.5 inline-flex h-8 min-w-0 items-center gap-1.5 rounded-full px-1.5 outline-none transition-[background-color] hover:bg-[#F2F4FA] focus-visible:ring-2 focus-visible:ring-[#2878F0] data-[state=open]:bg-[#EEF3FF]"
            onMouseEnter={() => !compact && setOpen(true)}
            aria-label={`${verb} by ${devices} devices. Show who and when`}
          >
            <Check size={14} strokeWidth={2.4} className="shrink-0 text-[#16A06B]" aria-hidden />
            <span className="truncate">
              {verb} by <span className="font-medium text-[#3A4660]">{devices} devices</span>
            </span>
            <span className="flex shrink-0 -space-x-0.5" aria-hidden>
              {[...new Map(receipts.map((r) => [r.userId, r.color])).entries()].slice(0, 4).map(([uid, c]) => (
                <DeviceDot key={uid} color={c} />
              ))}
            </span>
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-64 p-1.5" onMouseLeave={() => !compact && setOpen(false)}>
          <ul className="flex flex-col" aria-label="Who copied or saved this">
            {receipts.map((r) => (
              <li key={`${r.userId}:${r.action}`} className="flex h-9 items-center gap-2 rounded-[10px] px-2.5 text-[13px]">
                <DeviceDot color={r.color} />
                <span className="min-w-0 flex-1 truncate font-medium text-[#111A35]">{r.self ? 'You' : r.label}</span>
                <span className="shrink-0 text-[#56627E]">{ACTION_WORD[r.action]}</span>
                <Stamp at={r.at} className="w-[60px] text-right text-[#56627E]" />
              </li>
            ))}
          </ul>
        </PopoverContent>
      </Popover>
    </div>
  )
}

function Sep() {
  return (
    <span aria-hidden className="text-[#B3BDD3]">
      ·
    </span>
  )
}

/** Direction, only where the data says so: sent from this device, or fully received from another. */
function Direction({ item, small = false }: { item: ItemView; small?: boolean }) {
  const size = small ? 'h-6 gap-1 px-2 text-[11.5px]' : 'h-7 gap-1 px-2.5 text-[12.5px]'
  if (item.fromSelf && item.pendingSync)
    return (
      <span
        className={cn('inline-flex shrink-0 items-center rounded-full bg-[#FFF5E3] font-semibold whitespace-nowrap text-[#9A5B00]', size)}
        title="Kept on this device and sent as soon as the other devices reconnect"
        aria-label="Syncing once the other devices reconnect"
      >
        <CloudUpload size={small ? 13 : 14} aria-hidden className="motion-safe:animate-pulse" /> Syncing…
      </span>
    )
  if (item.fromSelf)
    return (
      <span className={cn('inline-flex shrink-0 items-center rounded-full bg-[#F2F4FA] font-semibold text-[#56627E]', size)}>
        <ArrowUpRight size={small ? 13 : 14} aria-hidden /> Sent
      </span>
    )
  if (item.state !== 'ready') return null
  return (
    <span className={cn('inline-flex shrink-0 items-center rounded-full bg-[#EAF1FF] font-semibold text-[#1F63D6]', size)}>
      <Download size={small ? 13 : 14} aria-hidden /> Received
    </span>
  )
}

/** Icon tile on the left of text, folder and link cards. */
function Tile({ children, tone }: { children: ReactNode; tone: string }) {
  return (
    <span aria-hidden className={cn('grid size-14 shrink-0 place-items-center rounded-[18px] shadow-[inset_0_1px_0_white] ring-1 md:size-[60px]', tone)}>
      {children}
    </span>
  )
}

const TONES = {
  text: 'bg-[linear-gradient(180deg,#F3F6FF,#E3EBFF)] text-[#2878F0] ring-[#DCE5FA]',
  link: 'bg-[linear-gradient(180deg,#EFFAFF,#DDF3FD)] text-[#0E8FC2] ring-[#C9EAF8]',
  code: 'bg-[linear-gradient(180deg,#F6F2FF,#EAE2FF)] text-[#7A55F0] ring-[#E2D8FF]',
  folder: 'bg-[linear-gradient(180deg,#FFF8EA,#FDEDC8)] text-[#B7791F] ring-[#F7E2B5]',
}

/** Two-tap delete from every device (unchanged behaviour), styled as the card's quiet last action. */
function DeleteAction({ id }: { id: string }) {
  const c = useController()
  const { canSend } = useSession()
  const [armed, fire] = useArmed()
  if (!canSend) return null
  return (
    <Hint label={armed ? 'Tap again to delete from every device' : 'Delete from every device'}>
      <button
        onClick={() => fire() && c.deleteItem(id)}
        aria-label={armed ? 'Confirm delete from every device' : 'Delete from every device'}
        className={cn(
          'relative z-10 inline-flex h-10 shrink-0 items-center justify-center gap-1 rounded-full px-2.5 text-[13px] font-semibold transition-[background-color,color,opacity] outline-none focus-visible:ring-2 focus-visible:ring-[#2878F0] pointer-coarse:h-11 pointer-coarse:min-w-11',
          armed
            ? 'bg-[#FFEEF0] text-[#D23A4B] opacity-100'
            : 'text-[#7C87A1] hover:bg-[#F2F4FA] hover:text-[#111A35] pointer-fine:opacity-60 pointer-fine:group-hover/card:opacity-100 pointer-fine:focus-visible:opacity-100',
        )}
      >
        <Trash2 size={16} aria-hidden />
        <AnimatePresence initial={false}>
          {armed && (
            <motion.span
              key="confirm"
              className="overflow-hidden whitespace-nowrap"
              initial={{ width: 0, opacity: 0 }}
              animate={{ width: 'auto', opacity: 1, transition: { ...LIQUID_OPEN, opacity: { duration: 0.15 } } }}
              exit={{ width: 0, opacity: 0, transition: { duration: 0.16, ease: [0.32, 0.72, 0, 1] } }}
            >
              Delete?
            </motion.span>
          )}
        </AnimatePresence>
      </button>
    </Hint>
  )
}

function Actions({ children, id }: { children?: ReactNode; id: string }) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {children}
      <DeleteAction id={id} />
    </div>
  )
}

/* ------------------------------ text: tap anywhere to copy ------------------------------ */

/**
 * One click on a text card's text opens the full-text reader. It stays closed only when the
 * click ended a real drag that selected text inside this card (so words can still be
 * highlighted right on the card), or hit a control. A pointer jiggle that selects a letter,
 * or a selection left somewhere else on the page, no longer swallows the click.
 */
function useOpenReader(itemId: string) {
  const ui = useSessionUi()
  const down = useRef<{ x: number; y: number } | null>(null)
  return {
    onPointerDown: (e: React.PointerEvent) => {
      down.current = { x: e.clientX, y: e.clientY }
    },
    onClick: (e: React.MouseEvent<HTMLElement>) => {
      if ((e.target as HTMLElement).closest('a,button,input,textarea,[role="menu"]')) return
      const start = down.current
      down.current = null
      const dragged = !!start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8
      const sel = window.getSelection()
      const selectedHere = !!sel && !sel.isCollapsed && sel.toString().trim() !== '' && e.currentTarget.contains(sel.anchorNode)
      if (dragged && selectedHere) return
      ui.openText(itemId)
    },
  }
}

function TextBody({ item, onCopied }: { item: ItemView; onCopied: () => void }) {
  const c = useController()
  const ui = useSessionUi()
  const text = item.meta.text ?? ''
  const [copied, markCopied] = useCopied()
  const openReader = useOpenReader(item.meta.id)
  const lines = text.split('\n').length
  const long = text.length > 420 || lines > 8
  const fmt = item.meta.textFormat
  const href = fmt === 'url' ? safeHref(text) : null
  const host = href ? new URL(href).host.replace(/^www\./, '') : null

  const copy = async () => {
    try {
      await writeText(text)
      markCopied()
      onCopied()
      haptic()
      c.markReceipt(item.meta.id, 'copied')
      toast.success('Copied', { id: 'copied', duration: 1400 })
    } catch {
      toast.error('Couldn’t copy. Select the text and copy it manually.')
    }
  }

  return (
    <div className="flex gap-4 p-4 md:p-5">
      <Tile tone={href ? TONES.link : fmt === 'code' ? TONES.code : TONES.text}>
        {href ? <Globe size={24} strokeWidth={1.8} /> : fmt === 'code' ? <Code2 size={24} strokeWidth={1.8} /> : <MessageSquareText size={24} strokeWidth={1.8} />}
      </Tile>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
          <div
            className={cn('min-w-0 flex-1 basis-[10rem]', !href && 'relative z-10 cursor-pointer select-text')}
            onPointerDown={href ? undefined : openReader.onPointerDown}
            onClick={href ? undefined : openReader.onClick}
          >
            {href ? (
              <>
                <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[#56627E]" translate="no">
                  {host}
                </div>
                <div className="mt-0.5 line-clamp-3 text-[15.5px] leading-snug font-medium break-all text-[#1F63D6]">{text.trim()}</div>
              </>
            ) : fmt === 'code' ? (
              <pre
                translate="no"
                className={cn(
                  'rounded-[14px] bg-[#F5F7FC] px-3.5 py-3 font-mono text-[13px] leading-relaxed break-words whitespace-pre-wrap text-[#111A35] ring-1 ring-[#E6ECF8]',
                  long && 'max-h-52 overflow-hidden [mask-image:linear-gradient(to_bottom,black_70%,transparent)]',
                )}
              >
                <code>{text}</code>
              </pre>
            ) : (
              <p
                className={cn(
                  'break-words whitespace-pre-wrap [overflow-wrap:anywhere]',
                  // short snippets read as a headline; longer pastes as body text
                  text.length <= 140 && lines <= 2 ? 'text-[16px] leading-[1.5] font-semibold tracking-[-0.01em]' : 'text-[15px] leading-[1.6] font-medium text-[#1E2944]',
                  long && 'line-clamp-7',
                )}
              >
                {text}
              </p>
            )}
          </div>
          <div className="ml-auto shrink-0">
            <Direction item={item} />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Meta item={item} detail={fmt === 'code' ? pluralize(lines, 'line') : href ? 'Link' : pluralize(text.length, 'character')} />
          {!href && (
            <Button variant="ghost" size="sm" className="relative z-10 h-8 px-2.5 text-[#1F63D6]" onClick={() => ui.openText(item.meta.id)} aria-haspopup="dialog">
              <Maximize2 aria-hidden /> {long ? 'Show all' : 'Expand'}
            </Button>
          )}
          <div className="ml-auto">
            <Actions id={item.meta.id}>
              {href && (
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  className={cn('relative z-10 inline-flex items-center gap-1.5 font-semibold transition-[background-color]', ACTION, softBtn)}
                >
                  Open <ExternalLink size={15} aria-hidden className="text-[#2878F0]" />
                </a>
              )}
              {/* Links: a stretched button (its ::after covers the card), so a tap anywhere copies.
                  Text and code: the text opens the reader instead, and stays selectable. */}
              <button
                data-copy
                onClick={() => void copy()}
                aria-label={copied ? 'Copied' : `Copy ${href ? 'link' : fmt === 'code' ? 'code' : 'text'}`}
                className={cn(
                  'inline-flex items-center gap-1.5 transition-[background-color,color,filter] outline-none',
                  ACTION,
                  href && "after:absolute after:inset-0 after:rounded-[24px] after:content-['']",
                  copied ? cn('font-semibold', gradientBtn) : tonalBtn,
                )}
              >
                <span className="relative grid size-4 place-items-center" aria-hidden>
                  <AnimatePresence initial={false} mode="popLayout">
                    {copied ? (
                      <motion.span key="check" {...morph} className="absolute">
                        <Check size={16} strokeWidth={2.4} />
                      </motion.span>
                    ) : (
                      <motion.span key="copy" {...morph} className="absolute">
                        <Copy size={16} />
                      </motion.span>
                    )}
                  </AnimatePresence>
                </span>
                {copied ? 'Copied' : 'Copy'}
              </button>
            </Actions>
          </div>
        </div>
      </div>
    </div>
  )
}

/* ------------------------------ transfer status ------------------------------ */

function TransferStatus({ item, onFetch, compact = false }: { item: ItemView; onFetch: () => void; compact?: boolean }) {
  const streamed = item.files.findIndex((f) => f.stream)
  if (streamed >= 0) return <StreamStatus item={item} idx={streamed} file={item.files[streamed]!} />
  if (item.orphan) {
    return (
      <p className="text-[13px] text-[#56627E]">
        The original isn’t open on this device anymore (large files stream from the open page and aren’t kept). Send it again to share it.
      </p>
    )
  }
  if (item.state === 'ready') return null
  const pct = Math.floor(item.progress * 100)
  if (item.state === 'fetching' || item.state === 'stalled') {
    const stalled = item.state === 'stalled'
    return (
      <div className="flex flex-col gap-1.5" role="status">
        <Progress value={pct} tone={stalled ? 'caution' : 'brand'} aria-label={stalled ? 'Transfer paused' : 'Receiving'} className="h-2 bg-[#EEF3FF]" />
        <div className="tabular flex justify-between text-[12.5px]">
          <span className={stalled ? 'text-[#9A5B00]' : 'text-[#56627E]'}>{stalled ? `Waiting for ${item.fromLabel} to come back…` : 'Receiving…'}</span>
          <span className="font-semibold text-[#111A35]">{pct}%</span>
        </div>
      </div>
    )
  }
  if (item.state === 'error') {
    const err = item.files.find((f) => f.error)?.error
    return (
      <div className="flex items-center gap-2.5 rounded-[14px] bg-[#FFF5E3] px-3 py-2 text-[13px] ring-1 ring-[#F0A928]/25" role="alert">
        {err?.includes('offline') ? <WifiOff size={15} className="shrink-0 text-[#B26A00]" aria-hidden /> : <AlertCircle size={15} className="shrink-0 text-[#B26A00]" aria-hidden />}
        <span className="flex-1">{err ?? 'The transfer stopped.'}</span>
        <Button size="sm" variant="outline" className={cn('h-8 rounded-full', softBtn)} onClick={onFetch}>
          <RotateCw aria-hidden /> Retry
        </Button>
      </div>
    )
  }
  if (compact) return null // the card's own Fetch / Save button says it
  if (item.live && item.files.every((f) => f.live)) {
    return <p className="text-[13px] text-[#56627E]">Streams from {item.fromLabel} straight to your disk when you save. Nothing is kept in this browser.</p>
  }
  return (
    <p className="text-[13px] text-[#56627E]">
      Still on {item.fromLabel}. Fetch it to view or save.
      {item.progress > 0 && <span className="tabular"> {pct}% already here.</span>}
    </p>
  )
}

const PATH_LABEL: Record<StreamView['path'], string> = {
  lan: 'Direct P2P · LAN',
  p2p: 'Direct P2P',
  relayed: 'Relayed (TURN)',
  edge: 'Encrypted Edge · Port 443',
  unknown: '',
}
/** 12.4 MB/s · 99 Mbps */
const speed = (bps: number) => `${formatBytes(bps)}/s · ${Math.round((bps * 8) / 1_000_000)} Mbps`

/** Live progress of a large file being written to disk: %, speed, connection path, ETA, cancel. */
function StreamStatus({ item, idx, file }: { item: ItemView; idx: number; file: FileView }) {
  const c = useController()
  const save = useSaveFile()
  const st = file.stream!
  const pct = st.total ? Math.floor((st.written / st.total) * 100) : 0
  if (st.phase === 'done') {
    return (
      <div role="status" className="flex items-center gap-2 rounded-[14px] bg-[#E9FBF3] px-3 py-2 text-[13px] font-medium text-[#0B7A50] ring-1 ring-[#16B879]/25">
        <Check size={15} strokeWidth={2.4} className="shrink-0" aria-hidden />
        <span className="min-w-0 flex-1">Saved to disk and verified, {formatBytes(st.total)}</span>
      </div>
    )
  }
  if (st.phase === 'error') {
    return (
      <div className="flex items-center gap-2.5 rounded-[14px] bg-[#FFF5E3] px-3 py-2 text-[13px] ring-1 ring-[#F0A928]/25" role="alert">
        <AlertCircle size={15} className="shrink-0 text-[#B26A00]" aria-hidden />
        <span className="flex-1">{st.error ?? 'The transfer stopped.'}</span>
        <Button size="sm" variant="outline" className={cn('relative z-10 h-8 rounded-full', softBtn)} onClick={() => void save(item.meta.id, idx, file.entry.name)}>
          <RotateCw aria-hidden /> Retry
        </Button>
      </div>
    )
  }
  const label =
    st.phase === 'opening'
      ? st.sink === null
        ? 'Choose where to save…'
        : 'Starting…'
      : st.phase === 'verifying'
        ? 'Verifying integrity…'
        : file.stalled
          ? `Waiting for ${item.fromLabel} to come back…`
          : st.bytesPerSec > 0
            ? `${speed(st.bytesPerSec)}${PATH_LABEL[st.path] ? ` · ${PATH_LABEL[st.path]}` : ''}${st.etaSec !== null ? ` · ${formatEta(st.etaSec)}` : ''}`
            : 'Streaming to disk…'
  return (
    <div className="flex flex-col gap-1.5" role="status">
      <Progress value={pct} tone={file.stalled ? 'caution' : 'brand'} aria-label="Saving to disk" className="h-2 bg-[#EEF3FF]" />
      <div className="tabular flex items-center justify-between gap-3 text-[12.5px]">
        <span className={cn('min-w-0 truncate', file.stalled ? 'text-[#9A5B00]' : 'text-[#56627E]')}>{label}</span>
        <span className="shrink-0 text-[#56627E]">
          {formatBytes(st.written)} of {formatBytes(st.total)} <span className="font-semibold text-[#111A35]">{pct}%</span>
        </span>
      </div>
      {st.phase !== 'verifying' && (
        <button
          onClick={() => c.cancelStream(item.meta.id, idx)}
          className="relative z-10 inline-flex h-8 items-center gap-1 self-start rounded-full px-2.5 text-[12.5px] font-semibold text-[#56627E] hover:bg-[#F2F4FA] hover:text-[#111A35]"
        >
          <X size={14} aria-hidden /> Cancel
        </button>
      )}
    </div>
  )
}

/** Large files never sit in memory: they stream from the sender's open page. */
function LivePill({ item }: { item: ItemView }) {
  if (!item.live) return null
  return (
    <span className="inline-flex h-6 items-center gap-1 rounded-full bg-[#F3EEFF] whitespace-nowrap px-2 text-[11.5px] font-semibold text-[#6A4FE0] ring-1 ring-[#875BFF]/20">
      <RadioTower size={12} aria-hidden /> {item.fromSelf ? 'Streams live from this device' : 'Streams live from sender'}
    </span>
  )
}

/** Inline player for a received audio file (object URL from the registry, revoked on delete and wipe). */
function AudioPlayer({ item }: { item: ItemView }) {
  const url = useBlobUrl(item.meta.id, 0, item.files[0]!.complete)
  if (!url) return null
  return <audio src={url} controls preload="metadata" className="relative z-10 h-10 w-full" aria-label={`Play ${item.files[0]!.entry.name}`} />
}

/* ------------------------------ image ------------------------------ */

function ImageBody({ item, wide }: { item: ItemView; wide: boolean }) {
  const c = useController()
  const ui = useSessionUi()
  const save = useSaveFile()
  const [copied, markCopied] = useCopied()
  const f = item.files[0]!
  const url = useBlobUrl(item.meta.id, 0, f.complete)
  const [imgCopy] = useState(canWriteImage)

  const copyImage = async () => {
    try {
      await writeImage(await c.ensureBlob(item.meta.id, 0))
      markCopied()
      haptic()
      c.markReceipt(item.meta.id, 'copied')
      toast.success('Image copied', { id: 'copied', duration: 1400 })
    } catch {
      toast.error('This browser can’t copy images. Use Save instead.')
    }
  }

  return (
    <div className="flex flex-col">
      <div className="p-2 pb-0">
        <button
          onClick={() => f.complete && ui.openPreview({ itemId: item.meta.id, idx: 0 })}
          className={cn(
            'group/img relative block w-full overflow-hidden rounded-[18px] bg-[#EEF3FF] outline-none focus-visible:ring-2 focus-visible:ring-[#2878F0]',
            wide ? 'aspect-[4/3] md:aspect-[21/9]' : 'aspect-[4/3]',
          )}
          aria-label={`View ${f.entry.name}`}
          disabled={!f.complete}
        >
          {url ? (
            <img
              src={url}
              alt={f.entry.name}
              width={800}
              height={600}
              className="h-full w-full object-cover transition-transform duration-500 ease-out pointer-fine:group-hover/img:scale-[1.02]"
              loading="lazy"
              decoding="async"
              draggable={false}
            />
          ) : (
            <span className="absolute inset-0 grid place-items-center text-[#7896FF]">
              {item.state === 'fetching' ? <Loader2 className="animate-spin" aria-hidden /> : <ImageIcon size={32} strokeWidth={1.5} aria-hidden />}
            </span>
          )}
          {url && (
            <span
              className="absolute right-3 bottom-3 grid size-9 place-items-center rounded-full bg-white/90 text-[#111A35] opacity-0 shadow-[0_4px_12px_-4px_rgb(17_26_53/0.3)] transition-opacity group-hover/img:opacity-100 group-focus-visible/img:opacity-100"
              aria-hidden
            >
              <Maximize2 size={15} />
            </span>
          )}
        </button>
      </div>
      <div className="flex flex-col gap-3 p-4 md:px-5">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="line-clamp-2 text-[16px] font-semibold tracking-[-0.01em] [overflow-wrap:anywhere]" title={f.entry.name} translate="no">
              {f.entry.name}
            </h3>
            <div className="mt-1">
              <Meta item={item} />
            </div>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1.5">
            <Direction item={item} />
            <span className="tabular text-[14.5px] font-semibold">{formatBytes(item.meta.totalSize)}</span>
          </div>
        </div>
        <TransferStatus item={item} onFetch={() => void c.fetchItem(item.meta.id)} />
        <Actions id={item.meta.id}>
          {f.complete ? (
            <>
              {imgCopy && (
                <Button variant="secondary" onClick={() => void copyImage()} className={cn(ACTION, copied ? gradientBtn : softBtn, 'font-semibold')}>
                  {copied ? <Check aria-hidden /> : <Copy aria-hidden className="text-[#2878F0]" />} {copied ? 'Copied' : 'Copy image'}
                </Button>
              )}
              <Button variant="secondary" onClick={() => void save(item.meta.id, 0, f.entry.name)} className={cn(ACTION, tonalBtn)}>
                <Download aria-hidden /> Save
              </Button>
            </>
          ) : (
            item.state === 'remote' &&
            !f.stream &&
            (f.live ? (
              <Button onClick={() => void save(item.meta.id, 0, f.entry.name)} className={cn(ACTION, 'font-semibold', gradientBtn)}>
                <Download aria-hidden /> Save to disk
              </Button>
            ) : (
              <Button onClick={() => void c.fetchItem(item.meta.id)} className={cn(ACTION, 'font-semibold', gradientBtn)}>
                <Download aria-hidden /> Fetch photo
              </Button>
            ))
          )}
        </Actions>
      </div>
    </div>
  )
}

/* ------------------------------ file ------------------------------ */

function FileBody({ item }: { item: ItemView }) {
  const c = useController()
  const ui = useSessionUi()
  const save = useSaveFile()
  const f = item.files[0]!
  return (
    <div className="flex gap-4 p-4 md:p-5">
      <FileBadge type={f.entry.type} name={f.entry.name} className="size-14 rounded-[18px] shadow-[inset_0_1px_0_white] md:size-[60px] [&>svg]:size-6" />
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="line-clamp-2 text-[16.5px] font-semibold tracking-[-0.01em] [overflow-wrap:anywhere]" title={f.entry.name} translate="no">
              {f.entry.name}
            </h3>
            <p className="truncate text-[13px] text-[#7C87A1]" translate="no">
              {f.entry.type || 'File'}
            </p>
            <div className="mt-1">
              <Meta item={item} />
            </div>
            {item.live && (
              <div className="mt-2">
                <LivePill item={item} />
              </div>
            )}
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1.5">
            <Direction item={item} />
            <span className="tabular text-[15px] font-semibold">{formatBytes(f.entry.size)}</span>
          </div>
        </div>
        <TransferStatus item={item} onFetch={() => void c.fetchItem(item.meta.id)} />
        {f.complete && f.entry.type.startsWith('audio/') && <AudioPlayer item={item} />}
        <Actions id={item.meta.id}>
          {f.complete ? (
            <>
              {f.entry.type.startsWith('video/') ? (
                <Button variant="secondary" onClick={() => ui.openPreview({ itemId: item.meta.id, idx: 0 })} className={cn(ACTION, 'font-semibold', softBtn)}>
                  <Play aria-hidden className="fill-[#2878F0] text-[#2878F0]" /> Play
                </Button>
              ) : (
                isPreviewable(f.entry) &&
                !f.entry.type.startsWith('audio/') && (
                  <Button variant="secondary" onClick={() => ui.openPreview({ itemId: item.meta.id, idx: 0 })} className={cn(ACTION, 'font-semibold', softBtn)}>
                    <Maximize2 aria-hidden className="text-[#2878F0]" /> Preview
                  </Button>
                )
              )}
              <Button variant="secondary" onClick={() => void save(item.meta.id, 0, f.entry.name)} className={cn(ACTION, tonalBtn)}>
                <Download aria-hidden /> Save
              </Button>
            </>
          ) : (
            item.state === 'remote' &&
            !f.stream &&
            (f.live ? (
              <Button onClick={() => void save(item.meta.id, 0, f.entry.name)} className={cn(ACTION, 'font-semibold', gradientBtn)}>
                <Download aria-hidden /> Save to disk
              </Button>
            ) : (
              <Button onClick={() => void c.fetchItem(item.meta.id)} className={cn(ACTION, 'font-semibold', gradientBtn)}>
                <Download aria-hidden /> Fetch <span className="tabular opacity-85">{formatBytes(f.entry.size)}</span>
              </Button>
            ))
          )}
        </Actions>
      </div>
    </div>
  )
}

/* ------------------------------ folder ------------------------------ */

function FolderBody({ item }: { item: ItemView }) {
  const c = useController()
  const ui = useSessionUi()
  const doneFiles = item.files.filter((f) => f.complete).length
  const zipping = item.zipping !== null

  const zip = async () => {
    try {
      const blob = await c.zipFolder(item.meta.id)
      saveBlob(blob, `${safeFileName(item.meta.name ?? 'folder')}.zip`)
      c.markReceipt(item.meta.id, 'saved')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t build the ZIP. Try again.')
    }
  }

  return (
    <div className="flex gap-4 p-4 md:p-5">
      <Tile tone={TONES.folder}>
        <Folder size={26} strokeWidth={1.7} className="fill-[#FBD87F]/60" />
      </Tile>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="line-clamp-2 text-[16.5px] font-semibold tracking-[-0.01em] [overflow-wrap:anywhere]" title={item.meta.name ?? 'Folder'} translate="no">
              {item.meta.name ?? 'Folder'}
            </h3>
            <p className="tabular text-[13px] text-[#7C87A1]">
              {pluralize(item.files.length, 'file')}
              {doneFiles > 0 && doneFiles < item.files.length && `, ${doneFiles} on this device`}
            </p>
            <div className="mt-1">
              <Meta item={item} />
            </div>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1.5">
            <Direction item={item} />
            <span className="tabular text-[15px] font-semibold">{formatBytes(item.meta.totalSize)}</span>
          </div>
        </div>
        <TransferStatus item={item} onFetch={() => void c.fetchItem(item.meta.id)} />
        {zipping && (
          <div className="flex flex-col gap-1.5" role="status">
            <Progress value={(item.state === 'ready' ? item.zipping! : item.progress) * 100} aria-label="Preparing ZIP" className="h-2 bg-[#EEF3FF]" />
            <div className="tabular flex justify-between text-[12.5px] text-[#56627E]">
              <span>{item.state === 'ready' ? 'Building ZIP…' : 'Fetching files for the ZIP…'}</span>
              <span className="font-semibold text-[#111A35]">{Math.floor((item.state === 'ready' ? item.zipping! : item.progress) * 100)}%</span>
            </div>
          </div>
        )}
        <Actions id={item.meta.id}>
          {item.state === 'remote' && (
            <Button variant="ghost" onClick={() => void c.fetchItem(item.meta.id)} className={cn(ACTION, 'font-semibold text-[#1F63D6] hover:bg-[#EEF3FF]')}>
              <Download aria-hidden /> Fetch all
            </Button>
          )}
          <Button variant="secondary" onClick={() => ui.openFolder(item.meta.id)} className={cn(ACTION, 'font-semibold', softBtn)}>
            <FolderTree aria-hidden className="text-[#2878F0]" /> Browse files
          </Button>
          <Button variant="secondary" onClick={() => void zip()} disabled={zipping} className={cn(ACTION, tonalBtn)}>
            {zipping ? <Loader2 className="animate-spin" aria-hidden /> : <FileArchive aria-hidden />} Download .zip
          </Button>
        </Actions>
      </div>
    </div>
  )
}

/* ------------------------------ phone: compact row card ------------------------------ */

const CHIP = 'relative z-10 h-9 shrink-0 gap-1.5 rounded-full px-3 text-[13.5px] font-semibold [&_svg]:size-4'

/**
 * Phone layout of every card kind: icon tile, title and source on the left; direction,
 * size and the main action on the right; everything else in the ⋯ menu. Same handlers
 * as the desktop bodies.
 */
function CompactBody({ item, onCopied }: { item: ItemView; onCopied: () => void }) {
  const c = useController()
  const ui = useSessionUi()
  const save = useSaveFile()
  const [copied, markCopied] = useCopied()
  const [imgCopy] = useState(canWriteImage)
  const { meta } = item
  const openReader = useOpenReader(meta.id)
  const f = item.files[0]
  const url = useBlobUrl(meta.id, 0, meta.kind === 'image' && !!f?.complete)
  const text = meta.text ?? ''
  const fmt = meta.textFormat
  const href = meta.kind === 'text' && fmt === 'url' ? safeHref(text) : null
  const host = href ? new URL(href).host.replace(/^www\./, '') : null
  const long = text.length > 140 || text.split('\n').length > 3
  const fetch = () => void c.fetchItem(meta.id)
  const streaming = item.files.some((x) => x.stream && x.stream.phase !== 'done' && x.stream.phase !== 'error')

  const copyText = async () => {
    try {
      await writeText(text)
      markCopied()
      onCopied()
      haptic()
      c.markReceipt(item.meta.id, 'copied')
      toast.success('Copied', { id: 'copied', duration: 1400 })
    } catch {
      toast.error('Couldn’t copy. Select the text and copy it manually.')
    }
  }
  const copyImage = async () => {
    try {
      await writeImage(await c.ensureBlob(meta.id, 0))
      haptic()
      c.markReceipt(meta.id, 'copied')
      toast.success('Image copied', { id: 'copied', duration: 1400 })
    } catch {
      toast.error('This browser can’t copy images. Use Save instead.')
    }
  }
  const zip = async () => {
    try {
      const blob = await c.zipFolder(meta.id)
      saveBlob(blob, `${safeFileName(meta.name ?? 'folder')}.zip`)
      c.markReceipt(meta.id, 'saved')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t build the ZIP. Try again.')
    }
  }

  /* ---- left tile ---- */
  let tile: ReactNode
  if (meta.kind === 'image') {
    tile = (
      <button
        onClick={() => f?.complete && ui.openPreview({ itemId: meta.id, idx: 0 })}
        disabled={!f?.complete}
        aria-label={`View ${f?.entry.name ?? 'photo'}`}
        className="relative z-10 grid size-12 shrink-0 place-items-center overflow-hidden rounded-[15px] bg-[#EEF3FF] text-[#7896FF] ring-1 ring-[#DCE5FA] outline-none focus-visible:ring-2 focus-visible:ring-[#2878F0]"
      >
        {url ? (
          <img src={url} alt="" width={104} height={104} className="size-full object-cover" decoding="async" draggable={false} />
        ) : item.state === 'fetching' ? (
          <Loader2 size={20} className="animate-spin" aria-hidden />
        ) : (
          <ImageIcon size={22} strokeWidth={1.7} aria-hidden />
        )}
      </button>
    )
  } else if (meta.kind === 'file' && f) {
    tile = <FileBadge type={f.entry.type} name={f.entry.name} className="size-12 shrink-0 rounded-[15px] shadow-[inset_0_1px_0_white] [&>svg]:size-5" />
  } else if (meta.kind === 'folder') {
    tile = (
      <CompactTile tone={TONES.folder}>
        <Folder size={22} strokeWidth={1.7} className="fill-[#FBD87F]/60" />
      </CompactTile>
    )
  } else {
    tile = (
      <CompactTile tone={href ? TONES.link : fmt === 'code' ? TONES.code : TONES.text}>
        {href ? <Globe size={21} strokeWidth={1.8} /> : fmt === 'code' ? <Code2 size={21} strokeWidth={1.8} /> : <MessageSquareText size={21} strokeWidth={1.8} />}
      </CompactTile>
    )
  }

  /* ---- title ---- */
  let title: ReactNode
  if (meta.kind === 'text') {
    title = href ? (
      <>
        <span className="block truncate text-[12.5px] font-semibold text-[#56627E]" translate="no">
          {host}
        </span>
        <span className="line-clamp-1 text-[14px] leading-snug font-medium break-all text-[#1F63D6]">{text.trim()}</span>
      </>
    ) : fmt === 'code' ? (
      <code className={cn('block font-mono text-[13px] leading-snug break-words whitespace-pre-wrap line-clamp-2')} translate="no">
        {text}
      </code>
    ) : (
      <span className={cn('block text-[15px] leading-snug font-semibold tracking-[-0.01em] break-words whitespace-pre-wrap line-clamp-2')}>{text}</span>
    )
  } else {
    const name = meta.kind === 'folder' ? (meta.name ?? 'Folder') : (f?.entry.name ?? item.title)
    title = (
      <span className="block truncate text-[15px] leading-snug font-semibold tracking-[-0.01em]" title={name} translate="no">
        {name}
      </span>
    )
  }
  const detail =
    meta.kind === 'text'
      ? fmt === 'code'
        ? pluralize(text.split('\n').length, 'line')
        : href
          ? 'Link'
          : pluralize(text.length, 'character')
      : meta.kind === 'folder'
        ? pluralize(item.files.length, 'file')
        : <Stamp at={meta.createdAt} />

  /* ---- primary action ---- */
  let primary: ReactNode = null
  if (meta.kind === 'text') {
    primary = (
      <button
        data-copy
        onClick={() => void copyText()}
        aria-label={copied ? 'Copied' : `Copy ${href ? 'link' : fmt === 'code' ? 'code' : 'text'}`}
        className={cn(
          'inline-flex items-center gap-1.5 transition-[background-color,color,filter] outline-none',
          CHIP,
          href && "after:absolute after:inset-0 after:rounded-[22px] after:content-['']",
          copied ? gradientBtn : tonalBtn,
        )}
      >
        <span className="relative grid size-4 place-items-center" aria-hidden>
          <AnimatePresence initial={false} mode="popLayout">
            {copied ? (
              <motion.span key="check" {...morph} className="absolute">
                <Check size={16} strokeWidth={2.4} />
              </motion.span>
            ) : (
              <motion.span key="copy" {...morph} className="absolute">
                <Copy size={16} />
              </motion.span>
            )}
          </AnimatePresence>
        </span>
        {copied ? 'Copied' : 'Copy'}
      </button>
    )
  } else if (meta.kind === 'folder') {
    primary =
      item.state === 'remote' ? (
        <Button onClick={fetch} className={cn(CHIP, gradientBtn)}>
          <Download aria-hidden /> Fetch
        </Button>
      ) : (
        <Button variant="secondary" onClick={() => ui.openFolder(meta.id)} className={cn(CHIP, tonalBtn)}>
          <FolderTree aria-hidden /> Browse
        </Button>
      )
  } else if (f) {
    if (f.complete) {
      primary = (
        <Button variant="secondary" onClick={() => void save(meta.id, 0, f.entry.name)} className={cn(CHIP, tonalBtn)}>
          <Download aria-hidden /> Save
        </Button>
      )
    } else if (item.state === 'remote' && !streaming) {
      primary = f.live ? (
        <Button onClick={() => void save(meta.id, 0, f.entry.name)} className={cn(CHIP, gradientBtn)}>
          <Download aria-hidden /> Save
        </Button>
      ) : (
        <Button onClick={fetch} className={cn(CHIP, gradientBtn)}>
          <Download aria-hidden /> Fetch
        </Button>
      )
    }
  }

  /* ---- ⋯ menu ---- */
  const menu: { icon: typeof Copy; label: string; run: () => void }[] = []
  if (href) menu.push({ icon: ExternalLink, label: 'Open link', run: () => window.open(href, '_blank', 'noopener,noreferrer') })
  if (meta.kind === 'text' && !href) menu.push({ icon: Maximize2, label: 'Open full text', run: () => ui.openText(meta.id) })
  if (meta.kind === 'image' && f?.complete) {
    menu.push({ icon: Maximize2, label: 'View photo', run: () => ui.openPreview({ itemId: meta.id, idx: 0 }) })
    if (imgCopy) menu.push({ icon: Copy, label: 'Copy image', run: () => void copyImage() })
  }
  if (meta.kind === 'file' && f?.complete) {
    if (f.entry.type.startsWith('video/')) menu.push({ icon: Play, label: 'Play video', run: () => ui.openPreview({ itemId: meta.id, idx: 0 }) })
    else if (isPreviewable(f.entry) && !f.entry.type.startsWith('audio/')) menu.push({ icon: Maximize2, label: 'Preview', run: () => ui.openPreview({ itemId: meta.id, idx: 0 }) })
  }
  if (meta.kind === 'folder') {
    if (item.state === 'remote') menu.push({ icon: FolderTree, label: 'Browse files', run: () => ui.openFolder(meta.id) })
    if (item.zipping === null) menu.push({ icon: FileArchive, label: 'Download .zip', run: () => void zip() })
  }

  // Plain text and code read best at full card width: header (source, direction, menu),
  // the text itself, then a footer with its size, Show all and Copy.
  if (meta.kind === 'text' && !href) {
    const brief = !long && text.length <= 90
    return (
      <div className="flex flex-col gap-2 p-3 pt-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span aria-hidden className={cn('grid size-8 shrink-0 place-items-center rounded-[10px] shadow-[inset_0_1px_0_white] ring-1', fmt === 'code' ? TONES.code : TONES.text)}>
            {fmt === 'code' ? <Code2 size={16} strokeWidth={1.9} /> : <MessageSquareText size={16} strokeWidth={1.9} />}
          </span>
          <div className="flex min-w-0 flex-1 items-center gap-x-1.5 text-[12.5px] leading-[1.35] text-[#56627E]">
            <DeviceDot color={item.fromColor} />
            <span className="truncate font-medium text-[#3A4660]">{item.fromLabel}</span>
            <Sep />
            <Stamp at={meta.createdAt} />
          </div>
          <Direction item={item} small />
          <div className="-mr-1.5">
            <CardMenu id={meta.id} items={menu.filter((m) => m.icon !== Maximize2)} />
          </div>
        </div>
        {fmt === 'code' ? (
          <pre
            translate="no"
            {...openReader}
            className={cn(
              'relative z-10 cursor-pointer rounded-[14px] bg-[#F5F7FC] px-3 py-2.5 font-mono text-[12.5px] leading-[1.55] break-words whitespace-pre-wrap text-[#111A35] select-text ring-1 ring-[#E6ECF8]',
              long && 'max-h-40 overflow-hidden [mask-image:linear-gradient(to_bottom,black_65%,transparent)]',
            )}
          >
            <code>{text}</code>
          </pre>
        ) : (
          <p
            {...openReader}
            className={cn(
              'relative z-10 cursor-pointer px-0.5 break-words whitespace-pre-wrap select-text [overflow-wrap:anywhere]',
              brief ? 'text-[16px] leading-snug font-semibold tracking-[-0.01em]' : 'text-[14.5px] leading-[1.55] font-medium text-[#1E2944]',
              long && 'line-clamp-6',
            )}
          >
            {text}
          </p>
        )}
        <div className="flex min-w-0 items-center gap-2 pt-0.5">
          <span className="tabular shrink-0 px-0.5 text-[12.5px] text-[#56627E]">{detail}</span>
          <button
            onClick={() => ui.openText(meta.id)}
            aria-haspopup="dialog"
            className="relative z-10 -my-1 inline-flex h-9 items-center gap-1 rounded-full px-2.5 text-[13px] font-semibold text-[#1F63D6] outline-none active:bg-[#EEF3FF] focus-visible:ring-2 focus-visible:ring-[#2878F0]"
          >
            <Maximize2 size={14} aria-hidden /> {long ? 'Show all' : 'Expand'}
          </button>
          <div className="ml-auto">{primary}</div>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-3 p-3">
        {tile}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="min-w-0">{title}</div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-[12.5px] leading-[1.35] text-[#56627E]">
            <DeviceDot color={item.fromColor} />
            <span className="max-w-full min-w-0 truncate">{item.fromLabel}</span>
            <Sep />
            <span className="tabular shrink-0">{detail}</span>
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-end justify-between gap-1 self-stretch">
          <Direction item={item} small />
          {meta.kind !== 'text' && <span className="tabular text-[12.5px] leading-4 font-semibold text-[#111A35]">{formatBytes(meta.totalSize)}</span>}
          <div className="-mr-1 flex items-center">
            {primary}
            <CardMenu id={meta.id} items={menu} />
          </div>
        </div>
      </div>
      {item.live && (
        <div className="-mt-1 px-3 pb-3 pl-[72px]">
          <LivePill item={item} />
        </div>
      )}
      {(item.state !== 'ready' || item.files.some((x) => x.stream) || item.orphan) && (
        <TransferSlot>
          <TransferStatus item={item} onFetch={fetch} compact />
        </TransferSlot>
      )}
      {meta.kind === 'folder' && item.zipping !== null && (
        <div className="flex flex-col gap-1.5 px-3 pb-3" role="status">
          <Progress value={(item.state === 'ready' ? item.zipping : item.progress) * 100} aria-label="Preparing ZIP" className="h-2 bg-[#EEF3FF]" />
          <span className="tabular text-[12.5px] text-[#56627E]">{item.state === 'ready' ? 'Building ZIP…' : 'Fetching files for the ZIP…'}</span>
        </div>
      )}
      {meta.kind === 'file' && f?.complete && f.entry.type.startsWith('audio/') && (
        <div className="px-3 pb-3">
          <AudioPlayer item={item} />
        </div>
      )}
    </div>
  )
}

/** Renders its child only when the child renders something (TransferStatus may return null). */
function TransferSlot({ children }: { children: ReactNode }) {
  return <div className="px-3 pb-3 empty:hidden">{children}</div>
}

function CompactTile({ children, tone }: { children: ReactNode; tone: string }) {
  return (
    <span aria-hidden className={cn('grid size-12 shrink-0 place-items-center rounded-[15px] shadow-[inset_0_1px_0_white] ring-1', tone)}>
      {children}
    </span>
  )
}

/** The card's ⋯ menu: secondary actions plus the same two-tap delete as desktop. */
function CardMenu({ id, items }: { id: string; items: { icon: typeof Copy; label: string; run: () => void }[] }) {
  const c = useController()
  const { canSend } = useSession()
  const [open, setOpen] = useState(false)
  const [armed, fire] = useArmed()
  if (!items.length && !canSend) return null
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          aria-label="More actions"
          className="relative z-10 grid size-9 place-items-center rounded-full text-[#56627E] pointer-coarse:size-10 outline-none transition-[background-color,color] active:bg-[#EEF3FF] focus-visible:ring-2 focus-visible:ring-[#2878F0] data-[state=open]:bg-[#EEF3FF] data-[state=open]:text-[#111A35]"
        >
          <MoreVertical size={18} aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-60 p-1.5">
        {items.map(({ icon: Icon, label, run }) => (
          <button
            key={label}
            onClick={() => {
              setOpen(false)
              run()
            }}
            className="flex h-11 w-full items-center gap-3 rounded-[12px] px-3 text-left text-[14.5px] font-medium text-[#111A35] transition-[background-color] active:bg-[#EEF3FF]"
          >
            <Icon size={17} className="text-[#2878F0]" aria-hidden /> {label}
          </button>
        ))}
        {canSend && (
          <button
            onClick={() => {
              if (fire()) {
                setOpen(false)
                c.deleteItem(id)
              }
            }}
            className={cn(
              'flex h-11 w-full items-center gap-3 rounded-[12px] px-3 text-left text-[14.5px] font-medium transition-[background-color,color]',
              armed ? 'bg-[#FFEEF0] text-[#D23A4B]' : 'text-[#D23A4B] active:bg-[#FFEEF0]',
            )}
          >
            <Trash2 size={17} aria-hidden /> {armed ? 'Tap again to delete everywhere' : 'Delete from every device'}
          </button>
        )}
      </PopoverContent>
    </Popover>
  )
}

/* ------------------------------ sender-side delivery ------------------------------ */

function SendingRow({ item }: { item: ItemView }) {
  return (
    <div className="mx-4 flex flex-col gap-2 border-t border-[#E6ECF8] py-3 md:mx-5">
      {item.sending.map((s) => (
        <div key={s.userId} className="flex items-center gap-3 text-[12.5px]">
          <span className="w-32 shrink-0 truncate text-[#56627E] sm:w-40">To {s.label}</span>
          {s.delivered ? (
            <span className="flex items-center gap-1 font-semibold text-[#1F63D6]">
              <Check size={14} strokeWidth={2.4} aria-hidden /> Delivered
            </span>
          ) : (
            <>
              <Progress value={s.progress * 100} className="h-2 flex-1 bg-[#EEF3FF]" aria-label={`Sending to ${s.label}`} />
              <span className="tabular w-9 text-right font-semibold text-[#111A35]">{Math.floor(s.progress * 100)}%</span>
            </>
          )}
        </div>
      ))}
    </div>
  )
}
