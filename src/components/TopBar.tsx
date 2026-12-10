import { useState, type ReactNode } from 'react'
import { Check, ChevronDown, CloudDownload, LogOut, MoreHorizontal, MoreVertical, Pencil, Power, QrCode, Radio, X, type LucideIcon } from 'lucide-react'
import { buildJoinLink } from '../lib/p2p/credentials'
import { useController, useSession } from '../lib/session/store'
import type { ConnStatus, DeviceView, PeerView } from '../lib/session/controller'
import { Button } from './ui/button'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'
import { Separator } from './ui/separator'
import { ConsequenceList, DeviceIcon, Hint, Sheet, cn, useIsMobile } from './kit'
import { softBtn } from './look'
import { useSessionUi } from './sessionUi'
import { SafetyCode } from './SafetyCode'

/* ------------------------------------------------------------------ status */

const STATUS: Record<ConnStatus, { label: string; dot: string; badge: 'live' | 'caution' | 'secondary' }> = {
  starting: { label: 'Starting…', dot: 'bg-ink-3', badge: 'secondary' },
  waiting: { label: 'Waiting for a device', dot: 'bg-[#F0A928]', badge: 'caution' },
  live: { label: 'Live', dot: 'bg-[#16B879] animate-live-ring', badge: 'live' },
  reconnecting: { label: 'Reconnecting…', dot: 'bg-caution-dot animate-pulse', badge: 'caution' },
  offline: { label: 'Offline', dot: 'bg-ink-3', badge: 'secondary' },
  ended: { label: 'Ended', dot: 'bg-ink-3', badge: 'secondary' },
}

const TONE = {
  live: { pill: 'bg-[#E9FBF3] text-[#0B7A50] ring-[#16B879]/25', text: 'text-[#0B7A50]' },
  caution: { pill: 'bg-[#FFF5E3] text-[#9A5B00] ring-[#F0A928]/35', text: 'text-[#9A5B00]' },
  secondary: { pill: 'bg-[#EEF3FF] text-[#56627E] ring-[#DFE6F7]', text: 'text-[#56627E]' },
} as const

/** Radar rings while waiting; when live, a pulse wave each time an item is sent or received. */
function StatusDot({ status, className }: { status: ConnStatus; className?: string }) {
  const { items } = useSession()
  const count = items.length
  const [pulse, setPulse] = useState({ count, n: 0 })
  if (count !== pulse.count) setPulse({ count, n: count > pulse.count ? pulse.n + 1 : pulse.n })
  return (
    <span
      className={cn('relative inline-block size-2 shrink-0 rounded-full', STATUS[status].dot, status === 'waiting' && 'radar-dot', className)}
      aria-hidden
    >
      {status === 'live' && pulse.n > 0 && <span key={pulse.n} className="live-burst" />}
    </span>
  )
}

function statusLine(status: ConnStatus, remote: DeviceView[]): string {
  if (status === 'live' && remote.length) return remote.length === 1 ? `Live with ${remote[0]!.label}` : `Live with ${remote.length} devices`
  return STATUS[status].label
}

export function pathLabel(p: PeerView): { text: string; tone: string } {
  switch (p.path) {
    case 'lan':
      return { text: 'Direct, same network', tone: 'text-live-ink' }
    case 'p2p':
      return { text: 'Direct', tone: 'text-live-ink' }
    case 'relayed':
      return { text: 'Relayed via TURN', tone: 'text-caution' }
    default:
      return { text: 'Connecting…', tone: 'text-ink-2' }
  }
}

/* ------------------------------------------------------------------ bar */

type Confirm = 'end' | 'leave' | null

export function TopBar() {
  const s = useSession()
  const mobile = useIsMobile()
  const [confirm, setConfirm] = useState<Confirm>(null)
  const [menuOpen, setMenuOpen] = useState(false)

  return (
    <header
      className={cn(
        'z-30 pt-[env(safe-area-inset-top)]',
        // phone: brand row + session card scroll with the page, as in the reference; desktop: sticky glass bar
        mobile ? 'relative' : 'sticky top-0 border-b border-[#DFE6F7]/70 bg-white/70 backdrop-blur-xl backdrop-saturate-150',
      )}
    >
      {mobile ? (
        <MobileBar onMenu={() => setMenuOpen(true)} onConfirm={setConfirm} />
      ) : (
        <DesktopBar onConfirm={setConfirm} />
      )}
      {mobile && (
        <SessionMenuSheet
          open={menuOpen}
          onOpenChange={setMenuOpen}
          onConfirm={(c) => {
            setMenuOpen(false)
            setConfirm(c)
          }}
        />
      )}
      <ConfirmEnd kind={confirm} onClose={() => setConfirm(null)} hasPeers={s.devices.some((d) => !d.self)} />
    </header>
  )
}

const circleBtn =
  'grid size-10 shrink-0 place-items-center rounded-full bg-white/90 text-[#111A35] shadow-[0_6px_16px_-10px_rgb(40_70_160/0.45),0_1px_2px_rgb(17_26_53/0.05)] ring-1 ring-[#DFE6F7] outline-none transition-[background-color,scale] duration-200 ease-spring active:scale-95 active:bg-[#EEF3FF] focus-visible:ring-2 focus-visible:ring-[#2878F0]'

function MobileBar({ onMenu, onConfirm }: { onMenu: () => void; onConfirm: (c: Confirm) => void }) {
  const s = useSession()
  const ui = useSessionUi()
  const remote = s.devices.filter((d) => !d.self)
  const self = s.devices.find((d) => d.self)
  const canShare = typeof navigator.share === 'function'

  const share = () => {
    if (!canShare) return ui.openPair()
    void navigator.share({ title: 'Join my Connect session', url: buildJoinLink({ room: s.room, key: s.passcode }) }).catch(() => undefined)
  }

  return (
    <div className="px-3 pt-2 sm:px-4">
      <div className="flex h-12 items-center gap-2.5 px-1">
        <Logo className="size-10 rounded-[12px]" />
        <span className="text-[23px] font-bold tracking-[-0.035em] text-[#111A35]" translate="no">
          Connect
        </span>
        <button onClick={onMenu} aria-label="Session menu" className={cn(circleBtn, 'ml-auto')}>
          <MoreVertical size={20} aria-hidden />
        </button>
      </div>

      <div className="mt-2 flex items-center gap-2 rounded-[22px] bg-white/85 p-2 pr-2.5 shadow-[0_16px_40px_-28px_rgb(40_70_160/0.45),0_1px_2px_rgb(17_26_53/0.04)] ring-1 ring-[#DFE6F7] backdrop-blur-xl">
        <button
          onClick={share}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-[18px] p-0.5 text-left outline-none transition-[background-color] active:bg-[#F2F5FD] focus-visible:ring-2 focus-visible:ring-[#2878F0]"
          aria-label={`Session ${s.room}, ${statusLine(s.status, remote)}. ${canShare ? 'Share join link' : 'Show QR code and link'}`}
        >
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-[linear-gradient(180deg,#F3F6FF,#E3EBFF)] text-[#2878F0] shadow-[inset_0_1px_0_white] ring-1 ring-[#DCE5FA]">
            <DeviceIcon device={self?.device ?? 'unknown'} mobile={self?.mobile ?? true} size={19} />
          </span>
          <span className="flex min-w-0 flex-col gap-0.5 leading-tight">
            <span className="truncate text-[17px] font-bold tracking-[-0.02em] text-[#111A35]" translate="no">
              {s.room}
            </span>
            <span className="flex min-w-0 items-center gap-1.5 text-[12.5px] text-[#56627E]">
              <StatusDot status={s.status} />
              {/* narrow phones keep the live state, which matters more than the label */}
              <span className="shrink-0 max-[400px]:hidden">P2P session</span>
              <span aria-hidden className="text-[#B3BDD3] max-[400px]:hidden">
                ·
              </span>
              <span className={cn('truncate font-medium', TONE[STATUS[s.status].badge].text)}>{statusLine(s.status, remote)}</span>
            </span>
          </span>
        </button>
        <button onClick={ui.openPair} aria-label="Connect another device: show QR code" className={circleBtn}>
          <QrCode size={20} aria-hidden />
        </button>
        {/* this device only; End & Wipe for everyone lives in the session menu */}
        <button onClick={() => onConfirm('leave')} aria-label="Log out of this device" className={cn(circleBtn, 'text-[#E84C5B] active:bg-[#FFEEF0]')}>
          <LogOut size={19} strokeWidth={2.2} aria-hidden className="translate-x-px" />
        </button>
      </div>
    </div>
  )
}

function DesktopBar({ onConfirm }: { onConfirm: (c: Confirm) => void }) {
  const s = useSession()
  const ui = useSessionUi()
  const remote = s.devices.filter((d) => !d.self)
  const st = STATUS[s.status]

  return (
    <div className="mx-auto flex h-[72px] max-w-[1240px] items-center gap-4 px-6 lg:px-8">
      <div className="flex shrink-0 items-center gap-2.5">
        <Logo className="size-9 rounded-[11px]" />
        <span className="text-[21px] font-bold tracking-[-0.035em] text-[#111A35]" translate="no">
          Connect
        </span>
      </div>
      <span className="h-7 w-px shrink-0 bg-[#DFE6F7]" aria-hidden />
      <Hint label="Connect another device">
        <button
          onClick={ui.openPair}
          className="min-w-0 truncate rounded-[10px] px-2 py-1 text-[18px] font-semibold tracking-[-0.015em] text-[#111A35] transition-[background-color] hover:bg-[#EEF3FF]"
          translate="no"
          aria-label={`Session ${s.room}. Connect another device`}
        >
          {s.room}
        </button>
      </Hint>

      <Popover>
        <PopoverTrigger asChild>
          <button
            className={cn(
              'inline-flex h-9 shrink-0 items-center gap-2 rounded-full pr-2.5 pl-3.5 text-[13.5px] font-semibold ring-1 transition-[box-shadow,filter] hover:brightness-[0.98]',
              TONE[st.badge].pill,
            )}
            aria-label={`${statusLine(s.status, remote)}. Show connected devices`}
          >
            <StatusDot status={s.status} />
            {st.label}
            {remote.length > 0 && <span className="tabular rounded-full bg-white/75 px-1.5 text-[12px]">{remote.length + 1} devices</span>}
            <ChevronDown size={15} className="opacity-70" aria-hidden />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[340px]">
          <DevicesPanel devices={s.devices} />
        </PopoverContent>
      </Popover>

      <div className="ml-auto flex shrink-0 items-center gap-2.5">
        <Hint label="Show QR code and link">
          <Button variant="outline" onClick={ui.openPair} className={cn('h-10 rounded-full px-4 text-[14px] font-semibold', softBtn)}>
            <QrCode aria-hidden className="text-[#2878F0]" /> Connect device
          </Button>
        </Hint>
        <span className="mx-1 h-6 w-px bg-[#DFE6F7]" aria-hidden />
        <Button
          variant="destructive-soft"
          onClick={() => onConfirm('end')}
          className="h-10 rounded-full bg-[#FFEEF0] px-4 text-[14px] font-semibold text-[#D23A4B] ring-1 ring-[#E84C5B]/20 hover:bg-[#FFE2E6]"
        >
          <Power aria-hidden /> End & Wipe
        </Button>
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="icon" aria-label="More session options" className="rounded-full text-[#56627E] hover:bg-white hover:text-[#111A35]">
              <MoreHorizontal aria-hidden />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-80">
            <PreloadToggle />
            <Separator className="my-1" />
            <MenuRow icon={LogOut} onClick={() => onConfirm('leave')}>
              Log out of this device
            </MenuRow>
            <Separator className="my-1" />
            <PersistenceNote />
          </PopoverContent>
        </Popover>
      </div>
    </div>
  )
}

function Logo({ className }: { className?: string }) {
  return <img src="/assets/connect-logo.png" alt="" width={36} height={36} decoding="async" className={cn('shrink-0 drop-shadow-[0_4px_10px_rgb(40_120_240/0.28)]', className)} />
}

/* ------------------------------------------------------------------ mobile menu drawer */

function SessionMenuSheet({ open, onOpenChange, onConfirm }: { open: boolean; onOpenChange: (o: boolean) => void; onConfirm: (c: Confirm) => void }) {
  const s = useSession()
  const ui = useSessionUi()
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Session" description={statusLine(s.status, s.devices.filter((d) => !d.self))}>
      <div className="flex flex-col gap-4 pb-2">
        <section aria-label="Connected devices" className="-mx-2">
          <DevicesPanel devices={s.devices} />
        </section>
        <div className="-mx-2 flex flex-col">
          <MenuRow
            icon={QrCode}
            onClick={() => {
              onOpenChange(false)
              ui.openPair()
            }}
            large
          >
            Connect another device
          </MenuRow>
          <PreloadToggle large />
          <MenuRow icon={LogOut} onClick={() => onConfirm('leave')} large>
            Log out of this device
          </MenuRow>
        </div>
        <Button variant="destructive-soft" size="lg" className="w-full" onClick={() => onConfirm('end')}>
          <Power aria-hidden /> End & Wipe for everyone
        </Button>
        <PersistenceNote />
      </div>
    </Sheet>
  )
}

function MenuRow({ icon: Icon, children, onClick, large }: { icon: LucideIcon; children: ReactNode; onClick: () => void; large?: boolean }) {
  return (
    <button
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-3 rounded-[12px] px-3 text-left text-ink transition-[background-color] hover:bg-mist active:bg-mist-strong',
        large ? 'min-h-14 text-[15px] font-medium' : 'h-10 text-[14px]',
      )}
    >
      {large ? (
        <span className="grid size-9 place-items-center rounded-full bg-mist text-ink-2">
          <Icon size={17} aria-hidden />
        </span>
      ) : (
        <Icon size={16} className="text-ink-2" aria-hidden />
      )}
      {children}
    </button>
  )
}

/** Auto-preload small files (<16 MB). Off = strict manual pull: nothing moves until Fetch or Save. */
function PreloadToggle({ large }: { large?: boolean }) {
  const c = useController()
  const s = useSession()
  const on = s.autoPreload
  return (
    <button
      role="switch"
      aria-checked={on}
      onClick={() => c.setAutoPreload(!on)}
      className={cn(
        'flex w-full items-center gap-3 rounded-[12px] px-3 text-left text-ink transition-[background-color] hover:bg-mist active:bg-mist-strong',
        large ? 'min-h-16 py-2 text-[15px] font-medium' : 'min-h-12 py-1.5 text-[14px]',
      )}
    >
      {large ? (
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-mist text-ink-2">
          <CloudDownload size={17} aria-hidden />
        </span>
      ) : (
        <CloudDownload size={16} className="shrink-0 text-ink-2" aria-hidden />
      )}
      <span className="flex min-w-0 flex-1 flex-col leading-tight">
        <span>Auto-preload small files (&lt;16 MB)</span>
        <span className="mt-0.5 text-[12px] font-normal text-ink-2">{on ? 'Fetched into this browser on arrival' : 'Manual: nothing moves until you tap Fetch or Save'}</span>
      </span>
      <span aria-hidden className={cn('relative h-6 w-10 shrink-0 rounded-full transition-colors duration-300', on ? 'bg-[#2878F0]' : 'bg-[#CBD5E8]')}>
        <span className={cn('absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow-[0_1px_3px_rgb(17_26_53/0.25)] transition-transform duration-300 ease-spring', on && 'translate-x-4')} />
      </span>
    </button>
  )
}

function PersistenceNote() {
  const s = useSession()
  const where = s.persistence === 'opfs' ? 'encrypted, in this browser’s private storage' : s.persistence === 'idb' ? 'encrypted, in IndexedDB' : 'in memory only'
  return <p className="px-3 py-1.5 text-[12.5px] leading-relaxed text-ink-2">Local copy: {where}. It’s erased when the session ends.</p>
}

/* ------------------------------------------------------------------ devices */

export function DevicesPanel({ devices }: { devices: DeviceView[] }) {
  const ui = useSessionUi()
  return (
    <div className="flex flex-col gap-1">
      <ul className="flex flex-col gap-0.5">
        {devices.map((d) => (
          <DeviceRow key={d.userId} d={d} />
        ))}
      </ul>
      {devices.length < 2 && (
        <div className="mx-1 mt-1 flex items-center gap-3 rounded-[14px] bg-mist px-3 py-3 text-[13.5px] text-ink-2">
          <span className="flex-1">No other device yet. Scan the QR code with your phone to connect it.</span>
          <Button variant="outline" size="sm" onClick={ui.openPair}>
            <QrCode aria-hidden /> Show QR
          </Button>
        </div>
      )}
      <p className="flex items-center gap-1.5 px-3 pt-1.5 pb-0.5 text-[12.5px] text-ink-2">
        <Radio size={13} aria-hidden /> Content never touches a server unless it shows as relayed.
      </p>
      <SafetyCode compact className="mx-1 mt-2" />
    </div>
  )
}

function DeviceRow({ d }: { d: DeviceView }) {
  const c = useController()
  const [editing, setEditing] = useState(false)
  const [nick, setNick] = useState(d.label)
  const best = d.peers[0]
  const path = best ? pathLabel(best) : null
  const save = () => {
    c.setNickname(nick)
    setEditing(false)
  }
  return (
    <li className="flex items-center gap-3 rounded-[14px] px-3 py-2.5">
      <span className={cn('grid size-10 shrink-0 place-items-center rounded-full', d.self ? 'bg-mist text-ink-2' : 'bg-live-tint text-live-ink')}>
        <DeviceIcon device={d.device} mobile={d.mobile} size={18} />
      </span>
      <div className="min-w-0 flex-1">
        {editing ? (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              save()
            }}
            className="flex items-center gap-1"
          >
            <label className="sr-only" htmlFor={`nick-${d.userId}`}>
              Device name
            </label>
            <input
              id={`nick-${d.userId}`}
              name="device-name"
              autoComplete="off"
              autoFocus
              value={nick}
              maxLength={32}
              onChange={(e) => setNick(e.target.value)}
              onBlur={save}
              className="h-9 w-full rounded-[10px] border border-brand bg-surface px-2.5 text-[14px] outline-none ring-4 ring-brand/15"
            />
            <Button variant="ghost" size="icon-sm" type="submit" aria-label="Save name">
              <Check aria-hidden />
            </Button>
          </form>
        ) : (
          <div className="flex items-center gap-1.5 text-[14.5px] font-medium text-ink">
            <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ backgroundColor: d.color }} />
            {d.self ? (
              <button
                onClick={() => {
                  setNick(d.label)
                  setEditing(true)
                }}
                title="Rename this device"
                className="-mx-1 min-w-0 truncate rounded-[8px] px-1 text-left outline-none hover:bg-mist focus-visible:ring-2 focus-visible:ring-brand"
              >
                {d.label}
              </button>
            ) : (
              <span className="truncate">{d.label}</span>
            )}
            {d.self && (
              <button
                onClick={() => {
                  setNick(d.label)
                  setEditing(true)
                }}
                className="grid size-7 place-items-center rounded-full text-ink-3 hover:bg-mist hover:text-ink pointer-coarse:size-9"
                aria-label="Rename this device"
              >
                <Pencil size={13} aria-hidden />
              </button>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-x-2 text-[12.5px] text-ink-2">
          <span>{d.self ? (d.peers.length > 0 ? `This device, ${d.peers.length + 1} tabs` : 'This device') : d.browser || 'Browser'}</span>
          {!d.self && path && <span className={path.tone}>{path.text}</span>}
          {!d.self && best?.latency != null && <span className="tabular">{best.latency}&nbsp;ms</span>}
        </div>
      </div>
    </li>
  )
}

/* ------------------------------------------------------------------ end / leave confirmation */

function ConfirmEnd({ kind, onClose, hasPeers }: { kind: Confirm; onClose: () => void; hasPeers: boolean }) {
  const c = useController()
  const [busy, setBusy] = useState(false)
  const [shown, setShown] = useState<Exclude<Confirm, null>>('end') // keeps copy stable during the close animation
  if (kind && kind !== shown) setShown(kind)
  const end = shown === 'end'

  const run = async () => {
    setBusy(true)
    if (end) await c.endForEveryone()
    else await c.leaveAndWipe()
    setBusy(false)
    onClose()
  }

  return (
    <Sheet
      open={kind !== null}
      onOpenChange={(o) => !o && !busy && onClose()}
      title={end ? 'End the session and wipe every device?' : 'Log out of this device?'}
      description={
        end
          ? hasPeers
            ? 'Every connected device immediately does all of this:'
            : 'This device immediately does all of this. Devices that are offline wipe when they next open this session.'
          : 'This device disconnects and erases its copy of the session. Your other devices stay connected and keep their items; rejoin any time with the same codes.'
      }
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy} data-autofocus>
            <X aria-hidden /> Cancel
          </Button>
          <Button variant="destructive" onClick={() => void run()} disabled={busy}>
            {end ? <Power aria-hidden /> : <LogOut aria-hidden />}
            {busy ? (end ? 'Wiping…' : 'Logging out…') : end ? 'End & Wipe for everyone' : 'Log out'}
          </Button>
        </>
      }
    >
      {end && (
        <div className="flex flex-col gap-4">
          <ConsequenceList items={['Closes its peer connections', 'Releases every text, photo and file from memory', 'Deletes its encrypted local copy']} />
          <p className="text-[13.5px] text-ink-2">Rejoining with these codes later starts an empty session. This can’t be undone.</p>
        </div>
      )}
    </Sheet>
  )
}
