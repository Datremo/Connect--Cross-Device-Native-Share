import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Activity, Check, ChevronDown, ClipboardCheck, CloudDownload, Crown, LogOut, MoreHorizontal, MoreVertical, Pencil, Plus, Power, QrCode, Radio, RotateCw, Trash2, Users, UserX, X, type LucideIcon } from 'lucide-react'
import { buildJoinLink } from '../lib/p2p/credentials'
import { useController, useSession } from '../lib/session/store'
import type { ConnDiag, ConnStatus, DeviceView, PathTest, PeerView } from '../lib/session/controller'
import { Button } from './ui/button'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'
import { Separator } from './ui/separator'
import { ConsequenceList, DeviceIcon, Hint, Sheet, cn, useIsMobile } from './kit'
import { softBtn } from './look'
import { useSessionUi } from './sessionUi'
import { SafetyCode } from './SafetyCode'
import { NetworkSettingsButton } from './NetworkSettings'
import { useSessions, type SessionTab } from './sessions'
import { toast } from 'sonner'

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
    case 'edge':
      return { text: 'Encrypted Edge · Port 443', tone: 'text-brand' }
    default:
      return { text: 'Connecting…', tone: 'text-ink-2' }
  }
}

/* ------------------------------------------------------------------ bar */

/** `endme`: End for me (wipe this device only); `end`: End & wipe all. Leave needs no confirmation. */
type Confirm = 'end' | 'endme' | null

/** Host actions on another device, confirmed in a sheet owned by the bar (so a closing popover can't take it along). */
type HostAsk = { kind: 'remove' | 'host'; d: DeviceView }

interface BarActions {
  /** Leave (rejoin any time); the host first picks who takes over */
  leave: () => void
  ask: (a: HostAsk) => void
}

const BarActionsContext = createContext<BarActions | null>(null)

/** Leave (rejoin any time): signs this device out and keeps its encrypted copy. */
function useLeave(): () => void {
  return useContext(BarActionsContext)!.leave
}

/** Only the host may end for everyone; a session from an older build has no host, so anyone may. */
function canEndAll(s: { host: string | null; isHost: boolean }): boolean {
  return !s.host || s.isHost
}

export function TopBar() {
  const s = useSession()
  const c = useController()
  const mobile = useIsMobile()
  const [confirm, setConfirmState] = useState<Confirm>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [handover, setHandover] = useState<'leave' | 'endme' | null>(null)
  const [ask, setAsk] = useState<HostAsk | null>(null)
  // the host leaving while others are connected hands the role on first
  const others = s.devices.filter((d) => !d.self && d.peers.length > 0)
  const needHandover = s.isHost && others.length > 0
  const setConfirm = (k: Confirm) => {
    if (k === 'endme' && needHandover) setHandover('endme')
    else setConfirmState(k)
  }
  const actions: BarActions = {
    leave: () => {
      setMenuOpen(false)
      if (needHandover) setHandover('leave')
      else void c.leave()
    },
    ask: (a) => {
      setMenuOpen(false)
      setAsk(a)
    },
  }

  return (
    <BarActionsContext.Provider value={actions}>
    <header
      className={cn(
        'z-30 pt-[env(safe-area-inset-top)]',
        // phone: brand row + session card scroll with the page, as in the reference; desktop: sticky glass bar
        mobile ? 'relative' : 'sticky top-0 border-b border-[#DFE6F7]/70 bg-white/70 backdrop-blur-xl backdrop-saturate-150',
      )}
    >
      {mobile ? (
        <MobileBar onMenu={() => setMenuOpen(true)} />
      ) : (
        <DesktopBar onConfirm={setConfirm} />
      )}
      <SessionStrip />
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
      <ConfirmEnd kind={confirm} onClose={() => setConfirmState(null)} hasPeers={s.devices.some((d) => !d.self)} />
      <HandoverSheet mode={handover} devices={others} onClose={() => setHandover(null)} />
      <HostAskSheet ask={ask} onClose={() => setAsk(null)} />
    </header>
    </BarActionsContext.Provider>
  )
}

const circleBtn =
  'grid size-10 shrink-0 place-items-center rounded-full bg-white/90 text-[#111A35] shadow-[0_6px_16px_-10px_rgb(40_70_160/0.45),0_1px_2px_rgb(17_26_53/0.05)] ring-1 ring-[#DFE6F7] outline-none transition-[background-color,scale] duration-200 ease-spring active:scale-95 active:bg-[#EEF3FF] focus-visible:ring-2 focus-visible:ring-[#2878F0]'

function MobileBar({ onMenu }: { onMenu: () => void }) {
  const s = useSession()
  const ui = useSessionUi()
  const leave = useLeave()
  const sessions = useSessions()
  const single = !!sessions && sessions.list.length === 1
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
        <div className="ml-auto flex items-center gap-2">
          {single && (
            <button onClick={sessions.openAdd} aria-label="Add another session" title="Add another session" className={circleBtn}>
              <Plus size={20} aria-hidden />
            </button>
          )}
          <button onClick={onMenu} aria-label="Session menu" className={circleBtn}>
            <MoreVertical size={20} aria-hidden />
          </button>
        </div>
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
        {/* Leave keeps this device's copy; End for me / End & wipe all live in the session menu */}
        <button onClick={leave} aria-label="Leave session (rejoin any time)" title="Leave (rejoin any time)" className={circleBtn}>
          <LogOut size={19} strokeWidth={2.2} aria-hidden className="translate-x-px" />
        </button>
      </div>
    </div>
  )
}

function DesktopBar({ onConfirm }: { onConfirm: (c: Confirm) => void }) {
  const s = useSession()
  const ui = useSessionUi()
  const leave = useLeave()
  const [endOpen, setEndOpen] = useState(false)
  const sessions = useSessions()
  const single = !!sessions && sessions.list.length === 1
  const remote = s.devices.filter((d) => !d.self)
  const st = STATUS[s.status]

  return (
    <div className="flex h-[72px] w-full items-center gap-4 px-6 lg:px-10 2xl:px-14">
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
        {single && (
          <Hint label="Open another session next to this one">
            <Button variant="ghost" onClick={sessions.openAdd} className="h-10 rounded-full px-3 text-[14px] font-semibold text-[#56627E] hover:bg-white hover:text-[#111A35]">
              <Plus aria-hidden /> Session
            </Button>
          </Hint>
        )}
        <Hint label="Show QR code and link">
          <Button variant="outline" onClick={ui.openPair} className={cn('h-10 rounded-full px-4 text-[14px] font-semibold', softBtn)}>
            <QrCode aria-hidden className="text-[#2878F0]" /> Connect device
          </Button>
        </Hint>
        <span className="mx-1 h-6 w-px bg-[#DFE6F7]" aria-hidden />
        <Hint label="Sign this device out. Your items stay here; rejoin with the codes any time">
          <Button variant="outline" onClick={leave} className={cn('h-10 rounded-full px-4 text-[14px] font-semibold', softBtn)}>
            <LogOut aria-hidden className="text-[#56627E]" /> Leave
          </Button>
        </Hint>
        <Popover open={endOpen} onOpenChange={setEndOpen}>
          <PopoverTrigger asChild>
            <Button
              variant="destructive-soft"
              className="h-10 rounded-full bg-[#FFEEF0] pr-3 pl-4 text-[14px] font-semibold text-[#D23A4B] ring-1 ring-[#E84C5B]/20 hover:bg-[#FFE2E6]"
              aria-label="End session options"
            >
              <Power aria-hidden /> End
              <ChevronDown size={15} className="opacity-70" aria-hidden />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-[300px] p-1.5">
            <EndChoices
              onPick={(c) => {
                setEndOpen(false)
                onConfirm(c)
              }}
            />
          </PopoverContent>
        </Popover>
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="icon" aria-label="More session options" className="rounded-full text-[#56627E] hover:bg-white hover:text-[#111A35]">
              <MoreHorizontal aria-hidden />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-80">
            <PreloadToggle />
            <AutoCopyToggle />
            <NetworkSettingsButton />
            <Separator className="my-1" />
            <PersistenceNote />
          </PopoverContent>
        </Popover>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ session switcher */

const STRIP_DOT: Record<ConnStatus, string> = {
  starting: 'bg-ink-3',
  waiting: 'bg-[#F0A928]',
  live: 'bg-[#16B879]',
  reconnecting: 'bg-caution-dot animate-pulse',
  offline: 'bg-ink-3',
  ended: 'bg-ink-3',
}

/** Shown only with two or more open sessions: one pill each, plus "+". */
function SessionStrip() {
  const sessions = useSessions()
  if (!sessions || sessions.list.length < 2) return null
  return (
    <nav aria-label="Open sessions" className="w-full px-3 pb-2 sm:px-4 md:px-6 lg:px-10 2xl:px-14">
      <ul className="-mx-1 flex snap-x items-center gap-2 overflow-x-auto px-1 py-1 [scrollbar-width:none]">
        {sessions.list.map((t) => (
          <li key={t.room} className="shrink-0 snap-start">
            <SessionPill tab={t} active={t.room === sessions.active} onSwitch={() => sessions.switchTo(t.room)} onRename={(l) => sessions.rename(t.room, l)} />
          </li>
        ))}
        {sessions.list.length < sessions.max && (
          <li className="shrink-0">
            <button
              onClick={sessions.openAdd}
              aria-label="Add another session"
              className="inline-flex h-9 items-center gap-1 rounded-full px-3 text-[13px] font-semibold text-[#56627E] ring-1 ring-[#DFE6F7] ring-dashed transition-[background-color] hover:bg-white active:bg-[#EEF3FF]"
            >
              <Plus size={15} aria-hidden /> Session
            </button>
          </li>
        )}
      </ul>
    </nav>
  )
}

function SessionPill({ tab, active, onSwitch, onRename }: { tab: SessionTab; active: boolean; onSwitch: () => void; onRename: (label: string) => void }) {
  const c = tab.controller
  const snap = useSyncExternalStore(c.subscribe, c.getSnapshot)
  const peers = snap.devices.filter((d) => !d.self).length
  const [editing, setEditing] = useState<string | null>(null)
  const name = tab.label ?? tab.room
  const commit = () => {
    if (editing !== null) onRename(editing)
    setEditing(null)
  }

  if (editing !== null) {
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault()
          commit()
        }}
        className="flex h-9 items-center gap-1 rounded-full bg-white pr-1 pl-3 ring-2 ring-[#2878F0]"
      >
        <input
          autoFocus
          value={editing}
          maxLength={32}
          onChange={(e) => setEditing(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Escape' && setEditing(null)}
          placeholder={tab.room}
          aria-label="Name this session (only on this device)"
          className="w-36 bg-transparent text-[13.5px] font-semibold text-[#111A35] outline-none"
        />
        <button type="submit" aria-label="Save name" className="grid size-7 place-items-center rounded-full text-[#2878F0] hover:bg-[#EEF3FF]">
          <Check size={15} aria-hidden />
        </button>
      </form>
    )
  }

  return (
    <div
      className={cn(
        'flex h-9 items-center rounded-full ring-1 transition-[background-color,box-shadow]',
        active ? 'bg-white shadow-[0_4px_14px_-8px_rgb(40_70_160/0.5)] ring-[#2878F0]/45' : 'bg-white/60 ring-[#DFE6F7] hover:bg-white',
      )}
    >
      <button
        onClick={onSwitch}
        aria-current={active ? 'page' : undefined}
        aria-label={`${name}: ${STATUS[snap.status].label}, ${peers === 1 ? '1 other device' : `${peers} other devices`}${tab.unread ? `, ${tab.unread} new` : ''}`}
        className={cn('flex h-full items-center gap-2 rounded-full pl-3 text-[13.5px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-[#2878F0]', active ? 'pr-1 text-[#111A35]' : 'pr-3 text-[#3A4660]')}
      >
        <span aria-hidden className={cn('size-2 shrink-0 rounded-full', STRIP_DOT[snap.status])} />
        <span className="max-w-[11rem] truncate" translate={tab.label ? undefined : 'no'}>
          {name}
        </span>
        <span aria-hidden className="tabular inline-flex items-center gap-0.5 text-[12px] font-medium text-[#56627E]">
          <Users size={12} strokeWidth={2.2} />
          {peers}
        </span>
        {tab.unread > 0 && !active && (
          <span aria-hidden className="tabular grid h-5 min-w-5 place-items-center rounded-full bg-[#2878F0] px-1 text-[11px] font-bold text-white">
            {tab.unread > 9 ? '9+' : tab.unread}
          </span>
        )}
      </button>
      {active && (
        <button
          onClick={() => setEditing(tab.label ?? '')}
          aria-label={`Rename ${name} (only on this device)`}
          title="Rename (only on this device)"
          className="mr-1 grid size-7 place-items-center rounded-full text-[#56627E] outline-none hover:bg-[#EEF3FF] hover:text-[#111A35] focus-visible:ring-2 focus-visible:ring-[#2878F0]"
        >
          <Pencil size={13} aria-hidden />
        </button>
      )}
    </div>
  )
}

function Logo({ className }: { className?: string }) {
  return <img src="/assets/connect-logo.webp" alt="" width={36} height={36} decoding="async" className={cn('shrink-0 drop-shadow-[0_4px_10px_rgb(40_120_240/0.28)]', className)} />
}

/* ------------------------------------------------------------------ mobile menu drawer */

function SessionMenuSheet({ open, onOpenChange, onConfirm }: { open: boolean; onOpenChange: (o: boolean) => void; onConfirm: (c: Confirm) => void }) {
  const s = useSession()
  const ui = useSessionUi()
  const leave = useLeave()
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
          <AutoCopyToggle large />
          <NetworkSettingsButton large />
          <MenuRow
            icon={LogOut}
            onClick={() => {
              onOpenChange(false)
              leave()
            }}
            large
          >
            Leave <span className="text-ink-2">· rejoin any time</span>
          </MenuRow>
          <MenuRow icon={Trash2} onClick={() => onConfirm('endme')} large>
            End for me <span className="text-ink-2">· wipe this device</span>
          </MenuRow>
        </div>
        {canEndAll(s) ? (
          <Button variant="destructive-soft" size="lg" className="w-full" onClick={() => onConfirm('end')}>
            <Power aria-hidden /> End & wipe all devices
          </Button>
        ) : (
          <HostOnlyNote />
        )}
        <PersistenceNote />
      </div>
    </Sheet>
  )
}

/** The two permanent exits, each with what it does in one line. */
function EndChoices({ onPick }: { onPick: (c: Exclude<Confirm, null>) => void }) {
  const s = useSession()
  const row = 'flex w-full items-start gap-3 rounded-[12px] px-3 py-2.5 text-left transition-[background-color] outline-none focus-visible:ring-2 focus-visible:ring-[#2878F0]'
  return (
    <div className="flex flex-col">
      <button onClick={() => onPick('endme')} className={cn(row, 'hover:bg-mist active:bg-mist-strong')}>
        <Trash2 size={17} className="mt-0.5 shrink-0 text-ink-2" aria-hidden />
        <span className="flex flex-col gap-0.5">
          <span className="text-[14px] font-semibold text-ink">End for me</span>
          <span className="text-[12.5px] text-ink-2">Wipe this device only. The others keep going.</span>
        </span>
      </button>
      {canEndAll(s) ? (
        <button onClick={() => onPick('end')} className={cn(row, 'hover:bg-[#FFEEF0] active:bg-[#FFE2E6]')}>
          <Power size={17} className="mt-0.5 shrink-0 text-[#D23A4B]" aria-hidden />
          <span className="flex flex-col gap-0.5">
            <span className="text-[14px] font-semibold text-[#D23A4B]">End & wipe all</span>
            <span className="text-[12.5px] text-ink-2">Ends the session and wipes every connected device.</span>
          </span>
        </button>
      ) : (
        <HostOnlyNote />
      )}
    </div>
  )
}

/** Shown instead of End & wipe all on a device that isn't the host. */
function HostOnlyNote() {
  const s = useSession()
  const host = s.devices.find((d) => d.host)
  return (
    <p className="flex items-start gap-2 rounded-[12px] bg-mist px-3 py-2.5 text-[12.5px] leading-relaxed text-ink-2">
      <Crown size={15} className="mt-0.5 shrink-0 text-[#B7791F]" aria-hidden />
      <span>Only the host{host ? `, ${host.label},` : ''} can end the session for everyone or remove a device.</span>
    </p>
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
  return (
    <SwitchRow
      large={large}
      on={s.autoPreload}
      onToggle={() => c.setAutoPreload(!s.autoPreload)}
      icon={CloudDownload}
      label="Auto-preload small files (<16 MB)"
      hint={s.autoPreload ? 'Fetched into this browser on arrival' : 'Manual: nothing moves until you tap Fetch or Save'}
    />
  )
}

/** Received text lands on this device's clipboard by itself (this device only). */
function AutoCopyToggle({ large }: { large?: boolean }) {
  const c = useController()
  const s = useSession()
  return (
    <SwitchRow
      large={large}
      on={s.autoCopy}
      onToggle={() => c.setAutoCopy(!s.autoCopy)}
      icon={ClipboardCheck}
      label="Copy received text automatically"
      hint={s.autoCopy ? 'New text is on this device’s clipboard: just paste' : 'Off: tap Copy on a card'}
    />
  )
}

function SwitchRow({ large, on, onToggle, icon: Icon, label, hint }: { large?: boolean; on: boolean; onToggle: () => void; icon: LucideIcon; label: string; hint: string }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      onClick={onToggle}
      className={cn(
        'flex w-full items-center gap-3 rounded-[12px] px-3 text-left text-ink transition-[background-color] hover:bg-mist active:bg-mist-strong',
        large ? 'min-h-16 py-2 text-[15px] font-medium' : 'min-h-12 py-1.5 text-[14px]',
      )}
    >
      {large ? (
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-mist text-ink-2">
          <Icon size={17} aria-hidden />
        </span>
      ) : (
        <Icon size={16} className="shrink-0 text-ink-2" aria-hidden />
      )}
      <span className="flex min-w-0 flex-1 flex-col leading-tight">
        <span>{label}</span>
        <span className="mt-0.5 text-[12px] font-normal text-ink-2">{hint}</span>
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
      <PathNote devices={devices} />
      <ConnectionDiagnostics />
      <SafetyCode compact className="mx-1 mt-2" />
    </div>
  )
}

/** One honest sentence about where this session's bytes go right now. */
function PathNote({ devices }: { devices: DeviceView[] }) {
  const peers = devices.filter((d) => !d.self).flatMap((d) => d.peers)
  const edge = peers.filter((p) => p.path === 'edge').length
  const relayed = peers.some((p) => p.path === 'relayed')
  const text =
    edge > 0
      ? edge === peers.length
        ? 'Encrypted Edge Tunnel (Port 443) · Zero-log E2EE ciphertext only. Checking for a direct P2P upgrade; the server stores 0 bytes and cannot read content.'
        : 'Some devices use the Encrypted Edge Tunnel (Port 443): ciphertext only, nothing stored. The others are direct peer-to-peer.'
      : relayed
        ? 'Relayed through your TURN server · Double-encrypted E2EE; the server sees ciphertext only.'
        : peers.length
          ? 'Direct peer-to-peer · Double-encrypted E2EE · Zero server transit.'
          : 'Content goes device to device, end-to-end encrypted. Nothing is stored on a server.'
  return (
    <p className="flex items-start gap-1.5 px-3 pt-1.5 pb-0.5 text-[12.5px] leading-snug text-ink-2">
      <Radio size={13} className="mt-0.5 shrink-0" aria-hidden /> {text}
    </p>
  )
}

/* ------------------------------------------------------------------ live connection readout */

const secs = (ms: number) => (ms < 1_000 ? `${Math.round(ms)} ms` : ms < 10_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 1000)}s`)
const PATH_TEXT = { lan: 'Direct LAN', p2p: 'Direct P2P (STUN)', relayed: 'Relayed (TURN)', edge: 'Encrypted Edge · Port 443', unknown: 'Connected' } as const

function diagLines(d: ConnDiag): { label: string; text: string; tone: string }[] {
  const ok = 'text-live-ink'
  const warn = 'text-caution'
  const plain = 'text-ink-2'
  const r = d.relays
  const signaling =
    r.open === 0
      ? { text: `Waiting on relays… (0/${r.total} connected)`, tone: warn }
      : r.silent > 0
        ? { text: `${r.open - r.silent}/${r.total} relays answering · ${r.silent} silent`, tone: warn }
        : { text: `Relays ready (${r.open}/${r.total} connected${r.readyMs !== null ? ` · ${secs(r.readyMs)}` : ''})`, tone: ok }
  const discovery =
    d.foundMs !== null
      ? { text: d.foundMs <= 120_000 ? `Peer found in ${secs(d.foundMs)}` : 'Peer found when it arrived', tone: ok }
      : d.peers > 0
        ? { text: 'Peer connected', tone: ok }
        : r.open === 0
          ? { text: 'Waiting on relay…', tone: warn }
          : { text: 'Listening for the other device…', tone: plain }
  const cands = d.ice.local.length ? ` · ${d.ice.local.join('/')}${d.ice.remote.length ? ` ↔ ${d.ice.remote.join('/')}` : ''}` : ''
  const ice =
    d.ice.state === 'connected'
      ? { text: `${PATH_TEXT[d.ice.path ?? 'unknown']}${cands}${d.ice.setupMs !== null ? ` · set up in ${secs(d.ice.setupMs)}` : ''}`, tone: d.ice.path === 'relayed' ? warn : ok }
      : d.ice.blocked
        ? { text: `ICE blocked by carrier NAT${cands} · no TURN set`, tone: warn }
        : d.ice.state === 'new' || d.ice.state === 'connecting'
          ? { text: `ICE checking…${cands}`, tone: plain }
          : { text: 'No connection yet', tone: plain }
  const e = d.edge
  const edge = !e.configured
    ? { text: 'Not set up (direct only)', tone: plain }
    : !e.on
      ? { text: 'Off · Strict direct P2P mode', tone: plain }
      : e.status === 'open'
        ? {
            text: `Ready${e.rttMs !== null ? ` · ${e.rttMs} ms` : ''}${d.paths.edge ? ` · carrying ${d.paths.edge} device${d.paths.edge === 1 ? '' : 's'}` : ' · standby, 0 bytes'}`,
            tone: ok,
          }
        : e.status === 'connecting'
          ? { text: 'Connecting…', tone: plain }
          : { text: 'Unreachable · direct only for now', tone: warn }
  return [
    { label: 'Signaling', ...signaling },
    { label: 'Discovery', ...discovery },
    { label: 'Path & ICE', ...ice },
    { label: 'Edge tunnel', ...edge },
  ]
}

/** Three live lines from the relay sockets and RTCPeerConnection.getStats(), refreshed every 1.5 s while shown. */
function ConnectionDiagnostics() {
  const c = useController()
  const [d, setD] = useState<ConnDiag | null>(null)
  useEffect(() => {
    let alive = true
    const run = () =>
      void c
        .diagnostics()
        .then((v) => alive && setD(v))
        .catch(() => undefined)
    run()
    const t = setInterval(run, 1_500)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [c])
  if (!d) return null
  return (
    <div className="mx-1 mt-2 rounded-[14px] bg-mist px-3 py-2.5">
      <dl aria-label="Connection details" className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12px] leading-[1.45]">
        {diagLines(d).map((l) => (
          <div key={l.label} className="contents">
            <dt className="text-ink-3">{l.label}</dt>
            <dd className={cn('tabular min-w-0 break-words', l.tone)}>{l.text}</dd>
          </div>
        ))}
      </dl>
      <PathTester />
    </div>
  )
}

/** "Test edge & direct path": relay round trip, STUN reachability, verified end-to-end links. */
function PathTester() {
  const c = useController()
  const [busy, setBusy] = useState(false)
  const [r, setR] = useState<PathTest | null>(null)
  const run = () => {
    setBusy(true)
    void c
      .testPaths()
      .then(setR)
      .catch(() => setR(null))
      .finally(() => setBusy(false))
  }
  const lines = r
    ? [
        {
          label: 'Edge relay',
          text: !r.edgeConfigured ? 'Not set up' : r.edgeMs !== null ? `Reachable · ${r.edgeMs} ms` : 'No answer',
          tone: !r.edgeConfigured ? 'text-ink-2' : r.edgeMs !== null ? 'text-live-ink' : 'text-caution',
        },
        {
          label: 'Direct (STUN)',
          text: r.stun === 'ok' ? `Public address found · ${r.stunMs} ms` : r.stun === 'none' ? 'No public address: direct P2P across networks may fail' : 'Could not test',
          tone: r.stun === 'ok' ? 'text-live-ink' : 'text-caution',
        },
        {
          label: 'End-to-end',
          text:
            r.secured.direct + r.secured.edge === 0
              ? 'No device connected yet'
              : `Verified · ${[r.secured.direct && `${r.secured.direct} direct`, r.secured.edge && `${r.secured.edge} via edge`].filter(Boolean).join(', ')} · AES-256-GCM`,
          tone: r.secured.direct + r.secured.edge ? 'text-live-ink' : 'text-ink-2',
        },
      ]
    : []
  return (
    <div className="mt-2 flex flex-col gap-1.5 border-t border-hairline pt-2">
      {r && (
        <dl aria-label="Path test results" aria-live="polite" className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12px] leading-[1.45]">
          {lines.map((l) => (
            <div key={l.label} className="contents">
              <dt className="text-ink-3">{l.label}</dt>
              <dd className={cn('tabular min-w-0 break-words', l.tone)}>{l.text}</dd>
            </div>
          ))}
        </dl>
      )}
      <Button variant="outline" size="sm" onClick={run} disabled={busy} className="self-start rounded-full">
        {busy ? <RotateCw className="animate-spin" aria-hidden /> : <Activity aria-hidden />} {busy ? 'Testing…' : 'Test edge & direct path'}
      </Button>
    </div>
  )
}

function DeviceRow({ d }: { d: DeviceView }) {
  const c = useController()
  const s = useSession()
  const bar = useContext(BarActionsContext)
  const hostView = s.isHost && !!bar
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
            {d.host && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#FFF5E3] px-1.5 py-px text-[11.5px] font-semibold text-[#9A5B00] ring-1 ring-[#F0A928]/35">
                <Crown size={11} aria-hidden /> Host
              </span>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-x-2 text-[12.5px] text-ink-2">
          <span>{d.self ? (d.peers.length > 0 ? `This device, ${d.peers.length + 1} tabs` : 'This device') : d.browser || 'Browser'}</span>
          {!d.self && d.away && (
            <>
              <span className="rounded-full bg-mist px-1.5 text-[11.5px] font-semibold text-ink-2">Background</span>
              <span className="text-ink-2">syncs when back</span>
            </>
          )}
          {!d.self && !d.away && path && <span className={path.tone}>{path.text}</span>}
          {/* a hidden tab's timers are throttled, so its round trip says nothing about the link */}
          {!d.self && !d.away && best?.latency != null && <span className="tabular">{best.latency}&nbsp;ms</span>}
        </div>
        {!d.self && best?.pair && (
          <p
            className="tabular mt-0.5 flex items-center gap-1.5 text-[12px] text-ink-3"
            title="Match these 4 symbols on both devices: if they match, nobody is intercepting this link"
          >
            <span aria-hidden className="tracking-[0.12em]">{best.pair.symbols.join('')}</span>
            <span className="sr-only">Link safety code: {best.pair.names.join(', ')}</span>
            <span>{best.pair.code}</span>
          </p>
        )}
      </div>
      {hostView && !d.self && (
        <div className="flex shrink-0 items-center gap-0.5">
          {d.peers.length > 0 && (
            <button
              onClick={() => bar?.ask({ kind: 'host', d })}
              className="grid size-8 place-items-center rounded-full text-ink-3 outline-none hover:bg-mist hover:text-ink focus-visible:ring-2 focus-visible:ring-brand pointer-coarse:size-10"
              aria-label={`Make ${d.label} the host`}
              title="Make host"
            >
              <Crown size={15} aria-hidden />
            </button>
          )}
          <button
            onClick={() => bar?.ask({ kind: 'remove', d })}
            className="grid size-8 place-items-center rounded-full text-ink-3 outline-none hover:bg-[#FFEEF0] hover:text-[#D23A4B] focus-visible:ring-2 focus-visible:ring-brand pointer-coarse:size-10"
            aria-label={`Remove ${d.label} from the session`}
            title="Remove from session"
          >
            <UserX size={16} aria-hidden />
          </button>
        </div>
      )}
    </li>
  )
}

/* ------------------------------------------------------------------ host: hand over, remove */

/** The host leaving (or wiping) while others stay: pick who takes over first. */
function HandoverSheet({ mode, devices, onClose }: { mode: 'leave' | 'endme' | null; devices: DeviceView[]; onClose: () => void }) {
  const c = useController()
  const [busy, setBusy] = useState(false)
  const [pick, setPick] = useState<string | null>(null)
  const [shown, setShown] = useState<'leave' | 'endme'>('leave') // stable copy during the close animation
  if (mode && mode !== shown) setShown(mode)
  const chosen = devices.find((d) => d.userId === pick)?.userId ?? devices[0]?.userId
  const wipe = shown === 'endme'

  const run = async () => {
    if (!chosen) return
    setBusy(true)
    if (wipe) await c.leaveAndWipe(chosen)
    else await c.leave(chosen)
    setBusy(false)
    onClose()
  }

  return (
    <Sheet
      open={mode !== null}
      onOpenChange={(o) => !o && !busy && onClose()}
      title="Hand over the host role first"
      description={
        wipe
          ? 'You’re the host. Pick who takes over, then this device is wiped. The others keep going.'
          : 'You’re the host. Pick who takes over, so someone can still end the session or remove a device.'
      }
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy} data-autofocus>
            <X aria-hidden /> Cancel
          </Button>
          <Button variant={wipe ? 'destructive' : 'default'} onClick={() => void run()} disabled={busy || !chosen}>
            <Crown aria-hidden />
            {busy ? 'Handing over…' : wipe ? 'Make host and wipe' : 'Make host and leave'}
          </Button>
        </>
      }
    >
      <div role="radiogroup" aria-label="New host" className="flex flex-col gap-1.5">
        {devices.map((d) => {
          const on = d.userId === chosen
          return (
            <button
              key={d.userId}
              role="radio"
              aria-checked={on}
              onClick={() => setPick(d.userId)}
              className={cn(
                'flex min-h-14 items-center gap-3 rounded-[14px] px-3 text-left ring-1 outline-none transition-[background-color,box-shadow] focus-visible:ring-2 focus-visible:ring-brand',
                on ? 'bg-brand-tint ring-brand/40' : 'ring-[#DFE6F7] hover:bg-mist',
              )}
            >
              <span className="grid size-9 shrink-0 place-items-center rounded-full bg-live-tint text-live-ink">
                <DeviceIcon device={d.device} mobile={d.mobile} size={17} />
              </span>
              <span className="flex min-w-0 flex-1 flex-col leading-tight">
                <span className="truncate text-[14.5px] font-medium text-ink">{d.label}</span>
                <span className="text-[12.5px] text-ink-2">{d.browser || 'Browser'}</span>
              </span>
              <span aria-hidden className={cn('grid size-5 place-items-center rounded-full ring-2', on ? 'bg-brand ring-brand' : 'ring-[#CBD5E8]')}>
                {on && <span className="size-2 rounded-full bg-white" />}
              </span>
            </button>
          )
        })}
      </div>
    </Sheet>
  )
}

/** Confirm "Make host" / "Remove from session" for another device. */
function HostAskSheet({ ask, onClose }: { ask: HostAsk | null; onClose: () => void }) {
  const c = useController()
  const [busy, setBusy] = useState(false)
  const [shown, setShown] = useState<HostAsk | null>(null)
  if (ask && ask !== shown) setShown(ask)
  const remove = shown?.kind === 'remove'
  const name = shown?.d.label ?? 'this device'

  const run = async () => {
    if (!shown) return
    setBusy(true)
    const ok = remove ? await c.removeDevice(shown.d.userId) : await c.handOver(shown.d.userId)
    setBusy(false)
    if (!ok) toast.error(remove ? 'Couldn’t remove that device. Try again.' : `${name} isn’t connected right now.`)
    onClose()
  }

  return (
    <Sheet
      open={ask !== null}
      onOpenChange={(o) => !o && !busy && onClose()}
      title={remove ? `Remove ${name} from the session?` : `Make ${name} the host?`}
      description={
        remove
          ? `${name} is wiped and disconnected. Every other device moves to new codes automatically, so it can’t rejoin with the old ones. The feed stays.`
          : `${name} will be able to end the session for everyone and remove devices. You won’t, unless they hand it back.`
      }
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy} data-autofocus>
            <X aria-hidden /> Cancel
          </Button>
          <Button variant={remove ? 'destructive' : 'default'} onClick={() => void run()} disabled={busy}>
            {remove ? <UserX aria-hidden /> : <Crown aria-hidden />}
            {busy ? (remove ? 'Removing…' : 'Handing over…') : remove ? 'Remove device' : 'Make host'}
          </Button>
        </>
      }
    >
      {remove && (
        <ConsequenceList
          items={[`${name} wipes its copy of this session`, 'You and the other devices switch to new codes', 'Share the new QR code to add a device later']}
        />
      )}
    </Sheet>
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
      title={end ? 'End session and permanently wipe all items on every connected device?' : 'End this session on your device only?'}
      description={
        end
          ? hasPeers
            ? 'Every connected device immediately does all of this:'
            : 'This device immediately does all of this. Devices that are offline wipe when they next open this session.'
          : 'All cached items, files and session data on this device will be permanently wiped, while other connected devices continue normally.'
      }
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy} data-autofocus>
            <X aria-hidden /> Cancel
          </Button>
          <Button variant="destructive" onClick={() => void run()} disabled={busy}>
            {end ? <Power aria-hidden /> : <Trash2 aria-hidden />}
            {busy ? 'Wiping…' : end ? 'End & wipe all' : 'End for me'}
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
