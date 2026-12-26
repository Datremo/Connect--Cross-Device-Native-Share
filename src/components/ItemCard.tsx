import { lazy, memo, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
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
  Hourglass,
  Mail,
  MapPin,
  MessageCircle,
  Phone,
  Pin,
  PinOff,
  Send,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  MessageSquareText,
  MoreVertical,
  Pause,
  Play,
  QrCode,
  RadioTower,
  RotateCw,
  X,
  Trash2,
  WifiOff,
} from 'lucide-react'
import { toast } from 'sonner'
import type { FileView, ItemView, ReceiptView, StreamView } from '../lib/session/controller'
import { useController, useSession } from '../lib/session/store'
import { canWriteImage, writeImage, writeText, imageCopyError } from '../lib/transfers/clipboard'
import { saveBlob, safeFileName } from '../lib/transfers/download'
import { safeHref } from '../lib/transfers/items'
import { quickActions, type QuickAction } from '../lib/transfers/quickActions'
import { formatBytes, formatTime, pluralize } from '../lib/util/format'
import { formatEta } from './streamFormat'
import { Button } from './ui/button'
import { Progress } from './ui/progress'
import { FileBadge, cn, haptic, useIsMobile } from './kit'
import { useBackClose } from './backStack'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'
import { useBlobUrl, useCopied } from './useBlob'
import { isPreviewable, useArmed, useSaveFile } from './fileActions'
import { PULSE_EVENT } from './dispatch'
import { useSessionUi } from './sessionUi'
import { LIQUID_PRESS } from './motion'
import { gradientBtn, softBtn, tonalBtn } from './look'

const morph = {
  initial: { opacity: 0, scale: 0.4, rotate: -45 },
  animate: { opacity: 1, scale: 1, rotate: 0 },
  exit: { opacity: 0, scale: 0.4, rotate: 45 },
  transition: { type: 'spring', stiffness: 600, damping: 30 },
} as const

/* Card actions share one size and shape so every card reads the same. */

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
  const frame = cn('flex min-w-0 items-center gap-1.5 border-t border-[#E6ECF8] text-[12.5px] text-[#56627E]', compact ? 'mx-3 py-2' : 'mx-4 py-2.5')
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
  // small (card headers): a round icon, so the sender's name keeps the room
  if (item.fromSelf)
    return small ? (
      <span className="grid size-6 shrink-0 place-items-center rounded-full bg-[#F2F4FA] text-[#56627E]" title="Sent from this device" role="img" aria-label="Sent">
        <ArrowUpRight size={13} aria-hidden />
      </span>
    ) : (
      <span className={cn('inline-flex shrink-0 items-center rounded-full bg-[#F2F4FA] font-semibold text-[#56627E]', size)}>
        <ArrowUpRight size={14} aria-hidden /> Sent
      </span>
    )
  if (item.state !== 'ready') return null
  return small ? (
    <span className="grid size-6 shrink-0 place-items-center rounded-full bg-[#EAF1FF] text-[#1F63D6]" title="Received on this device" role="img" aria-label="Received">
      <Download size={13} aria-hidden />
    </span>
  ) : (
    <span className={cn('inline-flex shrink-0 items-center rounded-full bg-[#EAF1FF] font-semibold text-[#1F63D6]', size)}>
      <Download size={14} aria-hidden /> Received
    </span>
  )
}


const TONES = {
  text: 'bg-[linear-gradient(180deg,#F3F6FF,#E3EBFF)] text-[#2878F0] ring-[#DCE5FA]',
  link: 'bg-[linear-gradient(180deg,#EFFAFF,#DDF3FD)] text-[#0E8FC2] ring-[#C9EAF8]',
  code: 'bg-[linear-gradient(180deg,#F6F2FF,#EAE2FF)] text-[#7A55F0] ring-[#E2D8FF]',
  folder: 'bg-[linear-gradient(180deg,#FFF8EA,#FDEDC8)] text-[#B7791F] ring-[#F7E2B5]',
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

/* ------------------------------ card anatomy (desktop) ------------------------------ */

/** Footer buttons: one size for every card, so rows line up across the grid. */
const QrSheet = lazy(() => import('./QrSheet'))

const BTN = 'h-9 rounded-full px-3.5 text-[13.5px] font-semibold pointer-coarse:h-11 [&_svg]:size-4'
type MenuItem = { icon: typeof Copy; label: string; run: () => void }

/** Small header marks: pinned, sent to chosen devices only, and time left before it deletes itself. */
function Badges({ item }: { item: ItemView }) {
  return (
    <>
      {item.pinned && (
        <span className="inline-flex shrink-0 items-center text-[#2878F0]" title="Pinned on this device">
          <Pin size={13} className="fill-current" aria-label="Pinned" />
        </span>
      )}
      {item.toLabels && (
        <span className="inline-flex min-w-0 items-center gap-1 rounded-full bg-[#F2F4FA] px-1.5 text-[11.5px] font-semibold text-[#3A4660]" title={`Only ${item.toLabels.join(', ')} received this`}>
          <Send size={11} aria-hidden className="shrink-0" /> <span className="truncate">{item.toLabels.join(', ')}</span>
        </span>
      )}
      {item.meta.expiresAt && <Countdown at={item.meta.expiresAt} />}
    </>
  )
}

function Countdown({ at }: { at: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const left = Math.max(0, at - now)
  const m = Math.floor(left / 60_000)
  const label = left >= 3_600_000 ? `${Math.round(left / 3_600_000)}h` : m >= 1 ? `${m}m` : `${Math.ceil(left / 1000)}s`
  return (
    <span className="tabular inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[#FFF5E3] px-1.5 text-[11.5px] font-semibold text-[#9A5B00]" title="Deletes itself from every device when the time is up">
      <Hourglass size={11} aria-hidden /> {label}
    </span>
  )
}

const QUICK_ICON = { phone: Phone, whatsapp: MessageCircle, mail: Mail, map: MapPin } as const

/** Call / WhatsApp / copy code / email / Maps, read from the text itself. */
function QuickRow({ item }: { item: ItemView }) {
  const c = useController()
  const actions: QuickAction[] = item.meta.kind === 'text' && item.meta.textFormat !== 'url' ? quickActions(item.meta.text ?? '') : []
  if (!actions.length) return null
  const chip = 'relative z-10 inline-flex h-8 items-center gap-1.5 rounded-full bg-[#EEF3FF] px-3 text-[13px] font-semibold text-[#1F63D6] outline-none transition-[background-color] hover:bg-[#E2EBFF] focus-visible:ring-2 focus-visible:ring-[#2878F0] pointer-coarse:h-10 [&_svg]:size-3.5'
  return (
    <div className="flex flex-wrap gap-2">
      {actions.map((a) =>
        a.kind === 'code' ? (
          <button
            key="code"
            className={chip}
            onClick={async () => {
              try {
                await writeText(a.value)
                haptic()
                c.markReceipt(item.meta.id, 'copied')
                toast.success(`Code ${a.value} copied`, { id: 'copied', duration: 1400 })
              } catch {
                toast.error('Couldn’t copy. Select the code and copy it manually.')
              }
            }}
          >
            <Copy aria-hidden /> {a.label}
          </button>
        ) : (
          (() => {
            const Icon = QUICK_ICON[a.icon]
            return (
              <a key={a.label} href={a.href} target={a.icon === 'phone' || a.icon === 'mail' ? undefined : '_blank'} rel="noopener noreferrer nofollow" className={chip}>
                <Icon aria-hidden /> {a.label}
              </a>
            )
          })()
        ),
      )}
    </div>
  )
}

/** Top row of every card: who sent it and when, its direction, and the ⋯ menu (which holds delete). */
function CardHead({ item, menu }: { item: ItemView; menu: MenuItem[] }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px] text-[#56627E]">
        <DeviceDot color={item.fromColor} />
        <span className="truncate font-medium text-[#3A4660]">{item.fromLabel}</span>
        <Sep />
        <Stamp at={item.meta.createdAt} />
        <Badges item={item} />
      </div>
      <Direction item={item} small />
      <div className="-mr-2 -my-1">
        <CardMenu item={item} items={menu} />
      </div>
    </div>
  )
}

/** Bottom row of every card: plain facts on the left, at most two actions on the right. */
function CardFoot({ facts, children }: { facts: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
      <span className="tabular min-w-0 truncate text-[13px] text-[#56627E]">{facts}</span>
      <div className="ml-auto flex shrink-0 items-center gap-2">{children}</div>
    </div>
  )
}

function Facts({ size, item }: { size: number; item: ItemView }) {
  const note = speedNote(item)
  return (
    <>
      {formatBytes(size)}
      {item.meta.packed ? <span title="A folder, sent as one ZIP. Unzip it after saving."> · {pluralize(item.meta.packed, 'file')}</span> : null}
      {note && (
        <span className="text-[#7C87A1]" title="How the last download went">
          {' '}
          · {note}
        </span>
      )}
    </>
  )
}

function CopyButton({ copied, onClick, label, stretch = false }: { copied: boolean; onClick: () => void; label: string; stretch?: boolean }) {
  return (
    <button
      data-copy
      onClick={onClick}
      aria-label={copied ? 'Copied' : label}
      className={cn(
        'inline-flex items-center gap-1.5 transition-[background-color,color,filter] outline-none',
        BTN,
        stretch && "after:absolute after:inset-0 after:rounded-[24px] after:content-['']",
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
}

/* ------------------------------ text, link, code ------------------------------ */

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
  const [fullLink, setFullLink] = useState(false)

  const copy = async () => {
    try {
      await writeText(text)
      markCopied()
      onCopied()
      haptic()
      c.markReceipt(item.meta.id, 'copied')
      toast.success('Copied', { id: 'copied', duration: 1400 })
    } catch {
      toast.error('Couldn’t copy. Select the text and copy it manually.', { action: { label: 'Try again', onClick: () => void copy() } })
    }
  }

  return (
    <div className="flex flex-col gap-3 p-4">
      <CardHead item={item} menu={href ? [{ icon: Maximize2, label: 'Show full link', run: () => ui.openText(item.meta.id) }] : [{ icon: Maximize2, label: 'Open full text', run: () => ui.openText(item.meta.id) }]} />
      {href ? (
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[#56627E]" translate="no">
            <Globe size={14} aria-hidden className="shrink-0 text-[#0E8FC2]" /> <span className="truncate">{host}</span>
          </div>
          <button
            type="button"
            onClick={() => setFullLink((v) => !v)}
            aria-expanded={fullLink}
            title={fullLink ? 'Show less' : 'Show the full link'}
            className={cn('relative z-10 mt-1 block w-full cursor-pointer text-left text-[15px] leading-snug font-medium break-all text-[#1F63D6] outline-none focus-visible:ring-2 focus-visible:ring-[#2878F0] rounded-[6px]', !fullLink && 'line-clamp-3')}
          >
            {text.trim()}
          </button>
        </div>
      ) : fmt === 'code' ? (
        <pre
          translate="no"
          {...openReader}
          className={cn(
            'relative z-10 cursor-pointer rounded-[14px] bg-[#F5F7FC] px-3.5 py-3 font-mono text-[13px] leading-relaxed break-words whitespace-pre-wrap text-[#111A35] select-text ring-1 ring-[#E6ECF8]',
            long && 'max-h-52 overflow-hidden [mask-image:linear-gradient(to_bottom,black_70%,transparent)]',
          )}
        >
          <code>{text}</code>
        </pre>
      ) : (
        <p
          {...openReader}
          className={cn(
            'relative z-10 cursor-pointer break-words whitespace-pre-wrap select-text [overflow-wrap:anywhere]',
            // short snippets read as a headline; longer pastes as body text
            text.length <= 140 && lines <= 2 ? 'text-[17px] leading-[1.45] font-semibold tracking-[-0.01em]' : 'text-[15px] leading-[1.6] font-medium text-[#1E2944]',
            long && 'line-clamp-7',
          )}
        >
          {text}
        </p>
      )}
      <QuickRow item={item} />
      <CardFoot facts={fmt === 'code' ? pluralize(lines, 'line') : href ? 'Link' : pluralize(text.length, 'character')}>
        {href ? (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className={cn('relative z-10 inline-flex items-center gap-1.5 transition-[background-color]', BTN, softBtn)}
          >
            Open <ExternalLink aria-hidden className="text-[#2878F0]" />
          </a>
        ) : (
          <Button variant="ghost" className={cn('relative z-10 text-[#1F63D6] hover:bg-[#EEF3FF]', BTN)} onClick={() => ui.openText(item.meta.id)} aria-haspopup="dialog">
            <Maximize2 aria-hidden /> {long ? 'Show all' : 'Expand'}
          </Button>
        )}
        {/* Links: a stretched button (its ::after covers the card), so a tap anywhere copies.
            Text and code: the text opens the reader instead, and stays selectable. */}
        <CopyButton copied={copied} onClick={() => void copy()} label={`Copy ${href ? 'link' : fmt === 'code' ? 'code' : 'text'}`} stretch={!!href} />
      </CardFoot>
    </div>
  )
}

/* ------------------------------ transfer status ------------------------------ */

/** Pause / Resume for a download in progress (the chunks already here stay). */
function PauseButton({ item }: { item: ItemView }) {
  const c = useController()
  return (
    <button
      onClick={() => (item.paused ? c.resumeItem(item.meta.id) : c.pauseItem(item.meta.id))}
      aria-label={item.paused ? 'Resume download' : 'Pause download'}
      className="relative z-10 inline-flex h-7 items-center gap-1 rounded-full px-2 text-[12.5px] font-semibold text-[#1F63D6] outline-none hover:bg-[#EEF3FF] focus-visible:ring-2 focus-visible:ring-[#2878F0] pointer-coarse:h-9"
    >
      {item.paused ? <Play size={13} className="fill-current" aria-hidden /> : <Pause size={13} className="fill-current" aria-hidden />}
      {item.paused ? 'Resume' : 'Pause'}
    </button>
  )
}

const SPEED_PATH = { lan: 'direct (LAN)', p2p: 'direct', relayed: 'relayed', edge: 'edge tunnel', unknown: '' } as Record<string, string>

/** "85 MB in 12 s · 7.1 MB/s, direct": how the last download went. */
function speedNote(item: ItemView): string | null {
  const sp = item.speed
  // tiny files finish before a rate means anything
  if (!sp || sp.bytes < 1024 * 1024) return null
  const secs = sp.ms / 1000
  const rate = Math.round(sp.bytes / secs)
  const path = sp.path ? SPEED_PATH[sp.path] : ''
  // a resumed download only timed its last part: say how much that was, so the numbers add up
  const part = sp.bytes < item.meta.totalSize * 0.95 ? `last ${formatBytes(sp.bytes)} ` : ''
  return `${part}in ${secs < 10 ? secs.toFixed(1) : Math.round(secs)} s (${formatBytes(rate)}/s${path ? `, ${path}` : ''})`
}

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
  if (item.paused) {
    return (
      <div className="flex flex-col gap-1.5" role="status">
        <Progress value={pct} tone="caution" aria-label="Download paused" className="h-2 bg-[#EEF3FF]" />
        <div className="tabular flex items-center justify-between gap-2 text-[12.5px]">
          <span className="text-[#9A5B00]">Paused at {pct}%. What’s here is kept.</span>
          <PauseButton item={item} />
        </div>
      </div>
    )
  }
  if (item.state === 'fetching' || item.state === 'stalled') {
    const stalled = item.state === 'stalled'
    return (
      <div className="flex flex-col gap-1.5" role="status">
        <Progress value={pct} tone={stalled ? 'caution' : 'brand'} aria-label={stalled ? 'Transfer paused' : 'Receiving'} className="h-2 bg-[#EEF3FF]" />
        <div className="tabular flex items-center justify-between gap-2 text-[12.5px]">
          <span className={stalled ? 'text-[#9A5B00]' : 'text-[#56627E]'}>{stalled ? `Waiting for ${item.fromLabel} to come back…` : 'Receiving…'}</span>
          <span className="flex items-center gap-1.5">
            <span className="font-semibold text-[#111A35]">{pct}%</span>
            <PauseButton item={item} />
          </span>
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
      await writeImage(c.ensureBlob(item.meta.id, 0))
      markCopied()
      haptic()
      c.markReceipt(item.meta.id, 'copied')
      toast.success('Image copied', { id: 'copied', duration: 1400 })
    } catch (e) {
      toast.error(imageCopyError(e))
    }
  }
  const menu: MenuItem[] = f.complete ? [{ icon: Maximize2, label: 'View photo', run: () => ui.openPreview({ itemId: item.meta.id, idx: 0 }) }] : []

  return (
    <div className="flex flex-col gap-3 p-4">
      <CardHead item={item} menu={menu} />
      <button
        onClick={() => f.complete && ui.openPreview({ itemId: item.meta.id, idx: 0 })}
        className={cn(
          'group/img relative z-10 block w-full overflow-hidden rounded-[14px] bg-[#EEF3FF] outline-none focus-visible:ring-2 focus-visible:ring-[#2878F0]',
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
      <h3 className="truncate text-[15px] font-semibold tracking-[-0.01em]" title={f.entry.name} translate="no">
        {f.entry.name}
      </h3>
      <TransferStatus item={item} onFetch={() => void c.fetchItem(item.meta.id)} />
      <CardFoot facts={<Facts size={item.meta.totalSize} item={item} />}>
        {f.complete ? (
          <>
            {imgCopy && (
              <Button variant="secondary" onClick={() => void copyImage()} className={cn(BTN, copied ? gradientBtn : softBtn)}>
                {copied ? <Check aria-hidden /> : <Copy aria-hidden className="text-[#2878F0]" />} {copied ? 'Copied' : 'Copy'}
              </Button>
            )}
            <Button variant="secondary" onClick={() => void save(item.meta.id, 0, f.entry.name)} className={cn(BTN, tonalBtn)}>
              <Download aria-hidden /> Save
            </Button>
          </>
        ) : (
          item.state === 'remote' &&
          !item.paused &&
          !f.stream &&
          (f.live ? (
            <Button onClick={() => void save(item.meta.id, 0, f.entry.name)} className={cn(BTN, gradientBtn)}>
              <Download aria-hidden /> Save to disk
            </Button>
          ) : (
            <Button onClick={() => void c.fetchItem(item.meta.id)} className={cn(BTN, gradientBtn)}>
              <Download aria-hidden /> Fetch photo
            </Button>
          ))
        )}
      </CardFoot>
    </div>
  )
}

/* ------------------------------ file ------------------------------ */

function FileBody({ item }: { item: ItemView }) {
  const c = useController()
  const ui = useSessionUi()
  const save = useSaveFile()
  const f = item.files[0]!
  const video = f.entry.type.startsWith('video/')
  const audio = f.entry.type.startsWith('audio/')
  const preview = f.complete && (video || (isPreviewable(f.entry) && !audio))
  return (
    <div className="flex flex-col gap-3 p-4">
      <CardHead item={item} menu={[]} />
      <div className="flex min-w-0 items-center gap-3">
        <FileBadge type={f.entry.type} name={f.entry.name} className="size-12 shrink-0 rounded-[14px] shadow-[inset_0_1px_0_white] [&>svg]:size-5" />
        <div className="min-w-0 flex-1">
          <h3 className="line-clamp-2 text-[15.5px] leading-snug font-semibold tracking-[-0.01em] [overflow-wrap:anywhere]" title={f.entry.name} translate="no">
            {f.entry.name}
          </h3>
          <p className="truncate text-[13px] text-[#7C87A1]" translate="no">
            {f.entry.type || 'File'}
          </p>
        </div>
      </div>
      {item.live && (
        <div>
          <LivePill item={item} />
        </div>
      )}
      <TransferStatus item={item} onFetch={() => void c.fetchItem(item.meta.id)} />
      {f.complete && audio && <AudioPlayer item={item} />}
      <CardFoot facts={<Facts size={f.entry.size} item={item} />}>
        {f.complete ? (
          <>
            {preview && (
              <Button variant="secondary" onClick={() => ui.openPreview({ itemId: item.meta.id, idx: 0 })} className={cn(BTN, softBtn)}>
                {video ? <Play aria-hidden className="fill-[#2878F0] text-[#2878F0]" /> : <Maximize2 aria-hidden className="text-[#2878F0]" />} {video ? 'Play' : 'Preview'}
              </Button>
            )}
            <Button variant="secondary" onClick={() => void save(item.meta.id, 0, f.entry.name)} className={cn(BTN, tonalBtn)}>
              <Download aria-hidden /> Save
            </Button>
          </>
        ) : (
          item.state === 'remote' &&
          !item.paused &&
          !f.stream &&
          (f.live ? (
            <Button onClick={() => void save(item.meta.id, 0, f.entry.name)} className={cn(BTN, gradientBtn)}>
              <Download aria-hidden /> Save to disk
            </Button>
          ) : (
            <Button onClick={() => void c.fetchItem(item.meta.id)} className={cn(BTN, gradientBtn)}>
              <Download aria-hidden /> Fetch
            </Button>
          ))
        )}
      </CardFoot>
    </div>
  )
}

/* ------------------------------ folder ------------------------------ */

function FolderBody({ item }: { item: ItemView }) {
  const c = useController()
  const ui = useSessionUi()
  const doneFiles = item.files.filter((f) => f.complete).length
  const zipping = item.zipping !== null
  const remote = item.state === 'remote'

  const zip = async () => {
    try {
      const blob = await c.zipFolder(item.meta.id)
      saveBlob(blob, `${safeFileName(item.meta.name ?? 'folder')}.zip`)
      c.markReceipt(item.meta.id, 'saved')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t build the ZIP. Try again.')
    }
  }
  // remote: Fetch all + Browse on the card, ZIP in the menu; local: Browse + ZIP on the card
  const menu: MenuItem[] = remote && !zipping ? [{ icon: FileArchive, label: 'Download .zip', run: () => void zip() }] : []

  return (
    <div className="flex flex-col gap-3 p-4">
      <CardHead item={item} menu={menu} />
      <div className="flex min-w-0 items-center gap-3">
        <span aria-hidden className={cn('grid size-12 shrink-0 place-items-center rounded-[14px] shadow-[inset_0_1px_0_white] ring-1', TONES.folder)}>
          <Folder size={22} strokeWidth={1.7} className="fill-[#FBD87F]/60" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="line-clamp-2 text-[15.5px] leading-snug font-semibold tracking-[-0.01em] [overflow-wrap:anywhere]" title={item.meta.name ?? 'Folder'} translate="no">
            {item.meta.name ?? 'Folder'}
          </h3>
          <p className="tabular truncate text-[13px] text-[#7C87A1]">
            {pluralize(item.files.length, 'file')}
            {doneFiles > 0 && doneFiles < item.files.length && `, ${doneFiles} on this device`}
          </p>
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
      <CardFoot facts={<Facts size={item.meta.totalSize} item={item} />}>
        {remote && !item.paused && (
          <Button onClick={() => void c.fetchItem(item.meta.id)} className={cn(BTN, gradientBtn)}>
            <Download aria-hidden /> Fetch all
          </Button>
        )}
        <Button variant="secondary" onClick={() => ui.openFolder(item.meta.id)} className={cn(BTN, softBtn)}>
          <FolderTree aria-hidden className="text-[#2878F0]" /> Browse
        </Button>
        {!remote && (
          <Button variant="secondary" onClick={() => void zip()} disabled={zipping} className={cn(BTN, tonalBtn)}>
            {zipping ? <Loader2 className="animate-spin" aria-hidden /> : <FileArchive aria-hidden />} .zip
          </Button>
        )}
      </CardFoot>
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
      await writeImage(c.ensureBlob(meta.id, 0))
      haptic()
      c.markReceipt(meta.id, 'copied')
      toast.success('Image copied', { id: 'copied', duration: 1400 })
    } catch (e) {
      toast.error(imageCopyError(e))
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
      item.state === 'remote' && !item.paused ? (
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
    } else if (item.state === 'remote' && !streaming && !item.paused) {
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
  if (href) {
    menu.push({ icon: ExternalLink, label: 'Open link', run: () => window.open(href, '_blank', 'noopener,noreferrer') })
    menu.push({ icon: Maximize2, label: 'Show full link', run: () => ui.openText(meta.id) })
  }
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
            <Badges item={item} />
          </div>
          <Direction item={item} small />
          <div className="-mr-1.5">
            <CardMenu item={item} items={menu.filter((m) => m.icon !== Maximize2)} />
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
        <QuickRow item={item} />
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
            {meta.kind !== 'text' && (
              <>
                <Sep />
                <span className="tabular shrink-0 font-semibold text-[#34405E]">{formatBytes(meta.totalSize)}</span>
              </>
            )}
            {speedNote(item) && (
              <span className="tabular min-w-0 truncate text-[#7C87A1]" title="How the last download went">
                {speedNote(item)}
              </span>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center">
          <div className="-mr-1 flex items-center">
            {primary}
            <CardMenu item={item} items={menu} />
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
function CardMenu({ item, items: own }: { item: ItemView; items: { icon: typeof Copy; label: string; run: () => void }[] }) {
  const c = useController()
  const { canSend } = useSession()
  const [open, setOpen] = useState(false)
  useBackClose(open, () => setOpen(false))
  const [armed, fire] = useArmed()
  const id = item.meta.id
  const [qr, setQr] = useState(false)
  const qrText = item.meta.kind === 'text' && new TextEncoder().encode(item.meta.text ?? '').length <= 1500 ? (item.meta.text ?? '').trim() : ''
  const items = [
    { icon: item.pinned ? PinOff : Pin, label: item.pinned ? 'Unpin' : 'Pin to top', run: () => c.togglePin(id) },
    ...(qrText ? [{ icon: QrCode, label: 'Show as QR code', run: () => setQr(true) }] : []),
    ...own,
  ]
  return (
    <>
    {qr && (
      <Suspense fallback={null}>
        <QrSheet text={qrText} open={qr} onOpenChange={setQr} />
      </Suspense>
    )}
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
    </>
  )
}

/* ------------------------------ sender-side delivery ------------------------------ */

function SendingRow({ item }: { item: ItemView }) {
  return (
    <div className="mx-4 flex flex-col gap-2 border-t border-[#E6ECF8] py-3">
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

/* ------------------------------ album: photos sent together ------------------------------ */

function AlbumThumb({ item, onOpen, more }: { item: ItemView; onOpen: () => void; more?: number }) {
  const f = item.files[0]!
  const url = useBlobUrl(item.meta.id, 0, f.complete)
  return (
    <button
      onClick={onOpen}
      aria-label={more ? `View ${f.entry.name} and ${more} more` : `View ${f.entry.name}`}
      className="relative z-10 aspect-square overflow-hidden rounded-[12px] bg-[#EEF3FF] outline-none focus-visible:ring-2 focus-visible:ring-[#2878F0]"
    >
      {url ? (
        <img src={url} alt="" className="size-full object-cover" loading="lazy" decoding="async" draggable={false} />
      ) : (
        <span className="absolute inset-0 grid place-items-center text-[#7896FF]">
          {item.state === 'fetching' ? <Loader2 className="animate-spin" aria-hidden /> : <ImageIcon size={22} strokeWidth={1.6} aria-hidden />}
        </span>
      )}
      {more ? <span className="tabular absolute inset-0 grid place-items-center bg-[#111A35]/55 text-[20px] font-semibold text-white">+{more}</span> : null}
    </button>
  )
}

/** Several photos sent in one go, shown as one card: a thumbnail grid, Save all, Fetch all, delete all. */
export function AlbumCard({ items: feedOrder }: { items: ItemView[] }) {
  // the feed is newest first; an album reads in the order the photos were sent
  const items = [...feedOrder].reverse()
  const c = useController()
  const ui = useSessionUi()
  const save = useSaveFile()
  const { canSend } = useSession()
  const [armed, fire] = useArmed()
  const first = items[0]!
  const total = items.reduce((n, i) => n + i.meta.totalSize, 0)
  const ready = items.filter((i) => i.files[0]?.complete)
  const remote = items.some((i) => i.state === 'remote')
  const shownThumbs = items.slice(0, 4)
  return (
    <article className="group/card relative flex flex-col rounded-[24px] bg-white/95 text-[#111A35] ring-1 ring-[#DFE6F7] shadow-[0_14px_36px_-26px_rgb(40_70_160/0.4),0_1px_2px_rgb(17_26_53/0.04)]">
      <div className="flex flex-col gap-3 p-4">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px] text-[#56627E]">
            <DeviceDot color={first.fromColor} />
            <span className="truncate font-medium text-[#3A4660]">{first.fromLabel}</span>
            <Sep />
            <Stamp at={first.meta.createdAt} />
            <Badges item={first} />
          </div>
          <Direction item={first} small />
        </div>
        <div className={cn('grid gap-1.5', shownThumbs.length === 1 ? 'grid-cols-1' : 'grid-cols-2')}>
          {shownThumbs.map((it, i) => (
            <AlbumThumb
              key={it.meta.id}
              item={it}
              more={i === 3 && items.length > 4 ? items.length - 4 : undefined}
              onOpen={() => ui.openPreview({ itemId: it.meta.id, idx: 0, album: items.map((x) => x.meta.id) })}
            />
          ))}
        </div>
        <CardFoot facts={`${pluralize(items.length, 'photo')} · ${formatBytes(total)}`}>
          {remote && (
            <Button onClick={() => items.forEach((i) => void c.fetchItem(i.meta.id))} className={cn(BTN, gradientBtn)}>
              <Download aria-hidden /> Fetch all
            </Button>
          )}
          {ready.length > 0 && (
            <Button
              variant="secondary"
              onClick={async () => {
                for (const i of ready) await save(i.meta.id, 0, i.files[0]!.entry.name)
              }}
              className={cn(BTN, tonalBtn)}
            >
              <Download aria-hidden /> Save all
            </Button>
          )}
          {canSend && (
            <Button
              variant="ghost"
              onClick={() => fire() && items.forEach((i) => c.deleteItem(i.meta.id))}
              className={cn(BTN, armed ? 'bg-[#FFEEF0] text-[#D23A4B]' : 'text-[#56627E] hover:bg-[#FFEEF0] hover:text-[#D23A4B]')}
              aria-label={armed ? 'Tap again to delete every photo everywhere' : 'Delete album from every device'}
            >
              <Trash2 aria-hidden /> {armed ? 'Sure?' : ''}
            </Button>
          )}
        </CardFoot>
      </div>
    </article>
  )
}
