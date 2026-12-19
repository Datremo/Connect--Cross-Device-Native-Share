import { useSyncExternalStore, type ReactNode } from 'react'
import {
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Laptop,
  Monitor,
  Package,
  Smartphone,
  Tablet,
  X,
  type LucideIcon,
} from 'lucide-react'
import { cn } from 'cn'
import { useBackClose } from './backStack'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'

export { cn }

/* ---------------------------------------------------------------- viewport */

const MOBILE_QUERY = '(max-width: 767.98px)'
const mql = typeof window !== 'undefined' ? window.matchMedia(MOBILE_QUERY) : null
const subscribeMql = (cb: () => void) => {
  mql?.addEventListener('change', cb)
  return () => mql?.removeEventListener('change', cb)
}
/** < 768px: phone layout (bottom drawers, floating composer). */
export function useIsMobile(): boolean {
  return useSyncExternalStore(subscribeMql, () => mql?.matches ?? false, () => false)
}

export const haptic = (ms = 10): void => {
  try {
    navigator.vibrate?.(ms)
  } catch {
    /* unsupported */
  }
}

/* ---------------------------------------------------------------- atoms */

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        'inline-flex h-[22px] min-w-[22px] items-center justify-center rounded-md border border-hairline-strong bg-surface px-1.5 font-sans text-[11.5px] font-medium text-ink-2 shadow-[0_1px_0_rgb(15_23_42/0.08)]',
        className,
      )}
    >
      {children}
    </kbd>
  )
}

/** Desktop hover/focus hint. Self-provided so it works in lazy islands too. */
export function Hint({ label, children, side = 'bottom' }: { label: ReactNode; children: ReactNode; side?: 'top' | 'bottom' | 'left' | 'right' }) {
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent side={side} className="hidden pointer-fine:inline-flex">
          {label}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

export function DeviceIcon({ device, mobile, size = 16, className }: { device: string; mobile?: boolean; size?: number; className?: string }) {
  let Icon: LucideIcon = Monitor
  if (device === 'android' || device === 'ios') Icon = mobile === false ? Tablet : Smartphone
  else if (device === 'mac' || device === 'chromeos') Icon = Laptop
  return <Icon size={size} strokeWidth={1.8} className={className} aria-hidden />
}

export type FileKind = 'image' | 'video' | 'audio' | 'package' | 'archive' | 'sheet' | 'code' | 'text' | 'other'

const FILE_ICONS: Record<FileKind, LucideIcon> = {
  image: FileImage,
  video: FileVideo,
  audio: FileAudio,
  package: Package,
  archive: FileArchive,
  sheet: FileSpreadsheet,
  code: FileCode,
  text: FileText,
  other: File,
}

/** Tinted badge colours per file kind: quiet, distinguishable, never the live green. */
const FILE_TONES: Record<FileKind, string> = {
  image: 'bg-[#e8f0fe] text-[#1557b0]',
  video: 'bg-[#f3e8ff] text-[#7e22ce]',
  audio: 'bg-[#fce7f3] text-[#be185d]',
  package: 'bg-[#e0f2fe] text-[#0369a1]',
  archive: 'bg-[#fef3c7] text-[#a16207]',
  sheet: 'bg-[#dcfce7] text-[#15803d]',
  code: 'bg-[#e2e8f0] text-[#334155]',
  text: 'bg-[#e0e7ff] text-[#4338ca]',
  other: 'bg-mist text-ink-2',
}

export function fileKind(type: string, name: string): FileKind {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  if (type.startsWith('image/')) return 'image'
  if (type.startsWith('video/')) return 'video'
  if (type.startsWith('audio/')) return 'audio'
  if (ext === 'apk' || ext === 'aab' || ext === 'exe' || ext === 'msi') return 'package'
  if (/^(zip|rar|7z|gz|tgz|bz2|xz|tar)$/.test(ext)) return 'archive'
  if (/^(xlsx?|csv|ods|tsv)$/.test(ext)) return 'sheet'
  if (/^(js|ts|tsx|jsx|py|go|rs|java|kt|c|cpp|h|cs|rb|php|sh|json|ya?ml|toml|xml|html|css|sql|md)$/.test(ext)) return 'code'
  if (type.startsWith('text/') || /^(txt|pdf|docx?|odt|rtf)$/.test(ext)) return 'text'
  return 'other'
}

export function FileTypeIcon({ type, name, size = 16, className }: { type: string; name: string; size?: number; className?: string }) {
  const Icon = FILE_ICONS[fileKind(type, name)]
  return <Icon size={size} strokeWidth={1.7} className={className} aria-hidden />
}

/** Rounded tinted tile holding a file-type glyph. */
export function FileBadge({ type, name, className }: { type: string; name: string; className?: string }) {
  const kind = fileKind(type, name)
  const ext = name.includes('.') ? name.split('.').pop()!.slice(0, 4).toUpperCase() : ''
  return (
    <span className={cn('relative grid size-12 shrink-0 place-items-center rounded-[14px]', FILE_TONES[kind], className)} aria-hidden>
      <FileTypeIcon type={type} name={name} size={22} />
      {ext && (
        <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 rounded-full bg-surface px-1.5 text-[9.5px] leading-[15px] font-semibold tracking-wide text-ink-2 ring-1 ring-hairline">
          {ext}
        </span>
      )}
    </span>
  )
}

/* ---------------------------------------------------------------- responsive sheet */

export interface SheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  children?: ReactNode
  footer?: ReactNode
  /** desktop width */
  size?: 'sm' | 'md' | 'lg' | 'xl'
  /** visually hide the header (title stays for screen readers) */
  bare?: boolean
  className?: string
}

const SIZES = { sm: 'sm:max-w-[400px]', md: 'sm:max-w-[460px]', lg: 'sm:max-w-[600px]', xl: 'sm:max-w-[840px]' }

/** Focus `[data-autofocus]` when present (e.g. Cancel on destructive confirms). */
const focusPreferred = (e: Event) => {
  const root = e.currentTarget as HTMLElement | null
  const el = root?.querySelector<HTMLElement>('[data-autofocus]')
  if (el) {
    e.preventDefault()
    el.focus()
  }
}

/**
 * Phones get a swipe-to-dismiss bottom drawer (with a visible close button as the
 * tap alternative); desktop gets a centred spring dialog. Esc closes both.
 */
export function Sheet({ open, onOpenChange, title, description, children, footer, size = 'md', bare, className }: SheetProps) {
  const mobile = useIsMobile()
  useBackClose(open, () => onOpenChange(false))
  if (mobile) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange} repositionInputs={false}>
        <DrawerContent onOpenAutoFocus={focusPreferred} className={className}>
          <DrawerHeader className={cn('relative pr-14', bare && 'sr-only')}>
            <DrawerTitle>{title}</DrawerTitle>
            {description ? <DrawerDescription>{description}</DrawerDescription> : <DrawerDescription className="sr-only">{title}</DrawerDescription>}
            <DrawerClose asChild>
              <Button variant="ghost" size="icon-sm" className="absolute top-1.5 right-3" aria-label="Close">
                <X />
              </Button>
            </DrawerClose>
          </DrawerHeader>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pt-1 pb-2">{children}</div>
          {footer && <DrawerFooter>{footer}</DrawerFooter>}
        </DrawerContent>
      </Drawer>
    )
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onOpenAutoFocus={focusPreferred} className={cn(SIZES[size], className)}>
        <DialogHeader className={cn(bare && 'sr-only')}>
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : <DialogDescription className="sr-only">{title}</DialogDescription>}
        </DialogHeader>
        {children}
        {footer && <DialogFooter>{footer}</DialogFooter>}
      </DialogContent>
    </Dialog>
  )
}

/** Bullet list for destructive confirmations. */
export function ConsequenceList({ items, tone = 'danger' }: { items: string[]; tone?: 'danger' | 'live' }) {
  return (
    <ul className="grid gap-2 text-[14px] text-ink">
      {items.map((t) => (
        <li key={t} className="flex items-start gap-2.5">
          <span className={cn('mt-[7px] size-1.5 shrink-0 rounded-full', tone === 'danger' ? 'bg-danger' : 'bg-live')} />
          {t}
        </li>
      ))}
    </ul>
  )
}
