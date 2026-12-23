import { lazy, Suspense, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import {
  ArrowRight,
  Check,
  CloudOff,
  Copy,
  Loader2,
  Lock,
  PencilLine,
  Plus,
  RotateCw,
  ScanLine,
  ShieldAlert,
  Share2,
  ShieldCheck,
  Trash2,
  Users,
  Zap,
  type LucideIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import { APP_ID } from '../lib/config'
import {
  credentialErrorText,
  displayPasscode,
  generatePasscode,
  generateRoomCode,
  normalizePasscode,
  normalizeRoom,
  parseJoinInput,
  validateCredentials,
  type Credentials,
} from '../lib/p2p/credentials'
import { wipeAllLocalData } from '../lib/storage/sessionCache'
import { writeText } from '../lib/transfers/clipboard'
import { sharedCount, type SharedPayload } from '../lib/transfers/shareTarget'
import type { StartError } from '../App'
import { Button } from './ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs'
import { cn, haptic } from './kit'
import { HeroArt, LobbyBackdrop } from './LobbyBackdrop'
import { useCopied } from './useBlob'
import { LIQUID_CLOSE } from './motion'

// Sheets (scanner, mismatch, erase) are rare: keep them, Radix Dialog and vaul out of the entry chunk.
const LobbySheets = lazy(() => import('./LobbySheets'))

/** Starting and joining are the same act: every device with the codes is an equal peer. */
export interface JoinIntent {
  creds: Credentials
  /** joining someone's session: it opens once a device in it answers */
  join?: boolean
}

interface Props {
  busy: string | null
  error: StartError | null
  fatal: string | null
  prefill: Credentials | null
  /** items shared from another app, waiting for a session */
  shared: SharedPayload | null
  onStart: (intent: JoinIntent) => void
  onDiscardAndStart: (intent: JoinIntent) => void
  onDismissError: () => void
}

const coarse = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches

export function Lobby({ busy, error, fatal, prefill, shared, onStart, onDiscardAndStart, onDismissError }: Props) {
  const [tab, setTab] = useState<'start' | 'join'>(prefill ? 'join' : 'start')
  const [newRoom, setNewRoom] = useState(generateRoomCode)
  const [newKey, setNewKey] = useState(generatePasscode)
  const [customize, setCustomize] = useState(false)
  const [joinRoom, setJoinRoom] = useState(prefill?.room ?? '')
  const [joinKey, setJoinKey] = useState(prefill?.key ? displayPasscode(prefill.key) : '')
  const [joinErr, setJoinErr] = useState<{ field: 'room' | 'key'; text: string } | null>(null)
  const [newErr, setNewErr] = useState<string | null>(null)
  const [scanning, setScanning] = useState(false)
  const [confirmWipe, setConfirmWipe] = useState(false)
  const ids = { room: useId(), key: useId(), nroom: useId(), nkey: useId(), jerr: useId(), nerr: useId() }
  const roomInput = useRef<HTMLInputElement>(null)
  const keyInput = useRef<HTMLInputElement>(null)
  const newRoomInput = useRef<HTMLInputElement>(null)
  const sheetsNeeded = scanning || confirmWipe || error !== null
  const [sheetsMounted, setSheetsMounted] = useState(false)
  if (sheetsNeeded && !sheetsMounted) setSheetsMounted(true) // latch so close animations can run

  const reroll = () => {
    setNewRoom(generateRoomCode())
    setNewKey(generatePasscode())
    setNewErr(null)
  }

  const submitNew = (e: FormEvent) => {
    e.preventDefault()
    const creds = { room: normalizeRoom(newRoom), key: normalizePasscode(newKey) }
    const err = validateCredentials(creds, true)
    if (err) {
      setNewErr(credentialErrorText[err])
      if (!customize) setCustomize(true)
      requestAnimationFrame(() => newRoomInput.current?.focus())
      return
    }
    setNewErr(null)
    onStart({ creds })
  }

  const submitJoin = (e: FormEvent) => {
    e.preventDefault()
    const linked = parseJoinInput(joinRoom)
    const creds = linked ?? { room: normalizeRoom(joinRoom), key: normalizePasscode(joinKey) }
    const err = validateCredentials(creds)
    if (err) {
      const field = err.startsWith('room') ? 'room' : 'key'
      setJoinErr({ field, text: credentialErrorText[err] })
      ;(field === 'room' ? roomInput : keyInput).current?.focus()
      return
    }
    setJoinErr(null)
    onStart({ creds, join: true })
  }

  // Pasting a full join link into the Session ID field fills both fields.
  const onRoomChange = (v: string) => {
    const linked = parseJoinInput(v)
    if (linked) {
      setJoinRoom(linked.room)
      setJoinKey(displayPasscode(linked.key))
    } else setJoinRoom(v)
  }

  const onScanned = (text: string) => {
    const c = parseJoinInput(text)
    if (!c) {
      toast.error('That QR code isn’t a Connect session. Scan the code shown on your other device.')
      return
    }
    setScanning(false)
    setJoinRoom(c.room)
    setJoinKey(displayPasscode(c.key))
    onStart({ creds: c, join: true })
  }

  const wipeDevice = async () => {
    setConfirmWipe(false)
    await wipeAllLocalData()
    await import('trystero').then((t) => t.clearUserIdentity(APP_ID)).catch(() => undefined)
    try {
      sessionStorage.clear()
    } catch {
      /* ignore */
    }
    toast.success('Erased all Connect data on this device')
  }

  // starting and joining are the same act; the spinner just follows the tab that asked
  const startBusy = !!busy && tab === 'start'
  const joinBusy = !!busy && tab === 'join'
  const passGroups = displayPasscode(newKey).split('-')
  const reduced = useReducedMotion()


  return (
    <div className="relative flex min-h-dvh flex-col overflow-x-hidden text-[#111A35] lg:h-dvh lg:min-h-0 lg:overflow-y-auto lg:overscroll-none">
      <LobbyBackdrop />

      {/* ------------------------------ header: brand + trust, nothing else ------------------------------ */}
      {/* phone: header, headline, art and session card always fill exactly the first screen; benefits follow below */}
      <div className="flex min-h-dvh shrink-0 flex-col lg:contents">
      <header className="relative z-10 pt-[env(safe-area-inset-top)] lg:rounded-b-[24px] lg:border-b lg:border-[#DFE6F7]/80 lg:bg-white/75 lg:shadow-[0_10px_30px_-22px_rgb(40_80_160/0.35)] lg:backdrop-blur-xl">
        <div className="mx-auto flex h-[52px] w-full max-w-[1296px] items-center justify-between gap-4 px-5 pt-1 sm:h-16 sm:px-8 sm:pt-2 lg:h-[74px] lg:pt-0">
          <div className="flex items-center gap-3">
            <img
              src="/assets/connect-logo.webp"
              alt=""
              width={42}
              height={42}
              decoding="async"
              className="size-9 rounded-[11px] drop-shadow-[0_6px_12px_rgb(40_120_240/0.3)] sm:size-10 sm:rounded-[12px] lg:size-[42px]"
            />
            <span className="text-[22px] font-bold tracking-[-0.035em] sm:text-[26px] lg:text-[28px]" translate="no">
              Connect
            </span>
          </div>
          <TrustPills className="hidden md:flex" />
        </div>
        <TrustPills compact className="flex flex-nowrap justify-between px-5 pt-0.5 sm:justify-start sm:px-4 md:hidden" />
      </header>

      {/* ------------------------------ hero ------------------------------ */}
      <main className="relative z-[1] mx-auto flex w-full max-w-[1296px] flex-1 flex-col px-5 pt-3 pb-3 sm:px-8 sm:pb-5 lg:pb-0 max-lg:[@media(max-height:660px)]:pb-1.5 sm:pt-6 lg:grid lg:grid-cols-[minmax(0,1fr)_420px] lg:grid-rows-[auto_minmax(0,1fr)] lg:gap-x-12 lg:pt-9 lg:[@media(max-height:760px)]:pt-4 xl:grid-cols-[minmax(0,1fr)_484px] xl:gap-x-16">
        <motion.div {...rise(reduced, 0)} className="text-left lg:col-start-1 lg:row-start-1">
          <p className="inline-flex h-7 items-center gap-1.5 rounded-full max-lg:[@media(max-height:700px)]:hidden bg-[#EEF3FF]/90 px-3 text-[12px] font-medium ring-1 ring-[#DCE5FA] sm:h-[34px] sm:gap-2 sm:px-3.5 sm:text-[14.5px]">
            <Zap aria-hidden className="size-3.5 fill-[#2878F0] text-[#2878F0] sm:size-4" />
            Instant <Dot /> Private <Dot /> Peer-to-Peer
          </p>
          <h1 className="mt-2.5 text-[32px] leading-[1.04] font-bold tracking-[-0.045em] text-balance sm:text-[54px] lg:mt-6 lg:text-[48px] xl:text-[66px] xl:leading-[0.98]">
            Move{' '}
            <span className="bg-[linear-gradient(90deg,#1E88F5_0%,#2878F0_38%,#7896FF_72%,#875BFF_100%)] box-decoration-clone bg-clip-text pb-[0.08em] text-transparent">
              anything
            </span>
            <br /> between your devices
          </h1>
          <p className="mt-1.5 max-w-[560px] text-[13.5px] leading-[1.42] max-lg:[@media(max-height:650px)]:hidden text-pretty text-[#56627E] sm:mt-3.5 sm:text-[18px] lg:mt-5 xl:text-[19.5px]">
            Transfer files, photos, folders and clipboard in real time — instantly, privately and without the cloud.
          </p>
        </motion.div>

        <motion.div {...rise(reduced, 0.08)} className="mx-auto mt-2 w-full max-w-[484px] shrink-0 max-lg:order-3 sm:mt-5 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:mt-[42px] lg:[@media(max-height:760px)]:mt-3 lg:max-w-none lg:self-start">
          {fatal && (
            <div role="alert" className="mb-4 flex items-start gap-3 rounded-[18px] bg-caution-tint p-4 text-[14px] ring-1 ring-caution/20">
              <ShieldAlert size={18} className="mt-0.5 shrink-0 text-caution" aria-hidden />
              {fatal}
            </div>
          )}

          {sharedCount(shared) > 0 && (
            <p role="status" className="mb-2 flex items-center gap-2.5 rounded-[16px] bg-[#EEF3FF]/95 px-3.5 py-2 text-[13.5px] font-medium text-[#1F63D6] ring-1 ring-[#DCE5FA]">
              <Share2 aria-hidden className="size-4 shrink-0" />
              {sharedCount(shared) === 1 ? '1 shared item' : `${sharedCount(shared)} shared items`} will be sent as soon as you start or join a session.
            </p>
          )}
          <section
            className="rounded-[24px] bg-white/85 p-3 shadow-[0_34px_80px_-36px_rgb(40_70_160/0.4),0_2px_6px_rgb(17_26_53/0.04),inset_0_1px_0_white] ring-1 ring-[#DFE6F7] backdrop-blur-xl sm:rounded-[28px] sm:p-6 xl:p-[30px]"
            aria-label="Create or join a session"
          >
            <Tabs value={tab} onValueChange={(v) => setTab(v as 'start' | 'join')} className="gap-0">
              <TabsList aria-label="Choose how to begin" className="h-10 rounded-[14px] bg-[#F1F4FC] p-1 ring-1 ring-[#E6ECF8] sm:h-[52px] sm:rounded-[17px]">
                {(['start', 'join'] as const).map((v) => {
                  const Icon = v === 'start' ? Plus : Users
                  return (
                    <TabsTrigger
                      key={v}
                      value={v}
                      className="rounded-[12px] text-[14px] font-semibold text-[#111A35]! sm:rounded-[13px] data-active:bg-transparent! data-active:text-[#2878F0]! data-active:shadow-none! sm:text-[16px]"
                    >
                      {tab === v && (
                        <motion.span
                          layoutId="lobby-tab"
                          className="absolute inset-0 rounded-[12px] bg-[linear-gradient(180deg,#F5F8FF,#E3ECFF)] sm:rounded-[13px] shadow-[0_6px_14px_-6px_rgb(40_120_240/0.4),inset_0_1px_0_white] ring-1 ring-[#B9CEFF]"
                          transition={CALM}
                          aria-hidden
                        />
                      )}
                      <Icon aria-hidden className="relative size-4 sm:size-[18px]" strokeWidth={2.2} />
                      <span className="relative">{v === 'start' ? 'New session' : 'Join session'}</span>
                    </TabsTrigger>
                  )
                })}
              </TabsList>

              <MorphHeight>
                <AnimatePresence mode="popLayout" initial={false}>
                  {/* ------------------------------ start ------------------------------ */}
                  {tab === 'start' && (
                    <TabsContent key="start" value="start" forceMount asChild>
                      <Panel dir={-1}>
                        <form onSubmit={submitNew} className="flex flex-col gap-3 sm:gap-5" noValidate>
                          {customize ? (
                            <div className="grid gap-4">
                              <Field id={ids.nroom} label="Session ID">
                                <input
                                  ref={newRoomInput}
                                  id={ids.nroom}
                                  name="session-id"
                                  value={newRoom}
                                  onChange={(e) => setNewRoom(e.target.value)}
                                  autoComplete="off"
                                  autoCapitalize="none"
                                  spellCheck={false}
                                  translate="no"
                                  aria-invalid={!!newErr}
                                  aria-describedby={newErr ? ids.nerr : undefined}
                                  className={cn(fieldCls, 'font-mono')}
                                />
                              </Field>
                              <Field id={ids.nkey} label="Passcode">
                                <input
                                  id={ids.nkey}
                                  name="passcode"
                                  value={newKey}
                                  onChange={(e) => setNewKey(e.target.value)}
                                  autoComplete="off"
                                  autoCapitalize="characters"
                                  spellCheck={false}
                                  translate="no"
                                  className={cn(fieldCls, 'font-mono tracking-[0.08em]')}
                                />
                              </Field>
                            </div>
                          ) : (
                            <div className="grid gap-3 sm:gap-4" aria-live="polite">
                              <div>
                                <div className={labelCls}>Session ID</div>
                                <SessionIdField value={newRoom} />
                              </div>
                              <div>
                                <div className={labelCls}>Passcode</div>
                                <div className="flex gap-2 sm:gap-3" translate="no" aria-label={`Passcode ${displayPasscode(newKey)}`}>
                                  {passGroups.map((g, i) => (
                                    <span
                                      key={i}
                                      aria-hidden
                                      className="grid h-11 flex-1 place-items-center rounded-[13px] bg-white font-mono text-[20px] font-bold tracking-[0.06em] shadow-[0_1px_2px_rgb(17_26_53/0.04)] ring-1 ring-[#DFE6F7] sm:h-[58px] sm:rounded-[14px] sm:text-[26px]"
                                    >
                                      {g}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            </div>
                          )}

                          <div className="-mt-1 grid grid-cols-[1fr_auto_1fr] items-center">
                            <Button variant="ghost" size="sm" onClick={reroll} disabled={!!busy} className={codeActionCls}>
                              <RotateCw aria-hidden className="text-[#2878F0]" /> New codes
                            </Button>
                            <span className="h-5 w-px bg-[#DFE6F7]" aria-hidden />
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setCustomize((v) => !v)}
                              disabled={!!busy}
                              aria-pressed={customize}
                              className={codeActionCls}
                            >
                              <PencilLine aria-hidden className="text-[#2878F0]" /> {customize ? 'Use generated codes' : 'Choose my own'}
                            </Button>
                          </div>

                          {newErr && (
                            <p id={ids.nerr} role="alert" className="-mt-2 text-[13.5px] text-danger-ink">
                              {newErr}
                            </p>
                          )}

                          <Button type="submit" size="lg" disabled={!!busy || !!fatal} className={primaryCls}>
                            {startBusy && <Loader2 className="animate-spin" aria-hidden />}
                            {startBusy ? busy : 'Start session'}
                            {!startBusy && <ArrowRight aria-hidden className="size-5! transition-transform duration-200 group-hover/button:translate-x-0.5" />}
                          </Button>
                        </form>
                      </Panel>
                    </TabsContent>
                  )}

                  {/* ------------------------------ join ------------------------------ */}
                  {tab === 'join' && (
                    <TabsContent key="join" value="join" forceMount asChild>
                      <Panel dir={1}>
                        <form onSubmit={submitJoin} className="flex flex-col gap-3 sm:gap-4" noValidate>
                          <Button
                            variant={coarse ? 'default' : 'tonal'}
                            size="lg"
                            onClick={() => setScanning(true)}
                            disabled={!!busy || !!fatal}
                            className={coarse ? primaryCls : secondaryCls}
                          >
                            <ScanLine aria-hidden /> Scan QR code
                          </Button>

                          <div className="flex items-center gap-3 text-[13px] text-[#56627E] max-lg:[@media(max-height:770px)]:hidden" aria-hidden>
                            <span className="h-px flex-1 bg-[#DFE6F7]" /> or type the codes <span className="h-px flex-1 bg-[#DFE6F7]" />
                          </div>

                          <Field id={ids.room} label="Session ID">
                            <input
                              ref={roomInput}
                              id={ids.room}
                              name="session-id"
                              value={joinRoom}
                              onChange={(e) => onRoomChange(e.target.value)}
                              placeholder="amber-falcon-042…"
                              autoComplete="off"
                              autoCapitalize="none"
                              spellCheck={false}
                              translate="no"
                              aria-invalid={joinErr?.field === 'room'}
                              aria-describedby={joinErr?.field === 'room' ? ids.jerr : undefined}
                              className={cn(fieldCls, 'font-mono')}
                            />
                          </Field>
                          <Field id={ids.key} label="Passcode">
                            <input
                              ref={keyInput}
                              id={ids.key}
                              name="passcode"
                              value={joinKey}
                              onChange={(e) => setJoinKey(e.target.value)}
                              placeholder="XXXX-XXXX-XXXX"
                              autoComplete="off"
                              autoCapitalize="characters"
                              spellCheck={false}
                              translate="no"
                              aria-invalid={joinErr?.field === 'key'}
                              aria-describedby={joinErr?.field === 'key' ? ids.jerr : undefined}
                              className={cn(fieldCls, 'font-mono tracking-[0.08em]')}
                            />
                          </Field>
                          {joinErr && (
                            <p id={ids.jerr} role="alert" className="-mt-1 text-[13.5px] text-danger-ink">
                              {joinErr.text}
                            </p>
                          )}
                          <Button
                            type="submit"
                            variant={coarse ? 'tonal' : 'default'}
                            size="lg"
                            disabled={!!busy || !!fatal}
                            className={cn('sm:mt-1', coarse ? secondaryCls : primaryCls)}
                          >
                            {joinBusy && <Loader2 className="animate-spin" aria-hidden />}
                            {joinBusy ? busy : 'Join session'}
                            {!joinBusy && !coarse && <ArrowRight aria-hidden className="size-5! transition-transform duration-200 group-hover/button:translate-x-0.5" />}
                          </Button>
                        </form>
                      </Panel>
                    </TabsContent>
                  )}
                </AnimatePresence>
              </MorphHeight>
            </Tabs>
          </section>
        </motion.div>

        <motion.div {...rise(reduced, 0.14)} className="mx-auto mt-1 flex min-h-[124px] w-full max-lg:[@media(max-height:760px)]:min-h-[112px] max-w-[640px] flex-1 basis-0 items-center justify-center px-1 pt-1 pb-2.5 [container-type:size] max-lg:order-2 sm:mt-4 sm:pb-4 lg:col-start-1 lg:row-start-2 lg:mx-0 lg:-mt-6 lg:-ml-3 lg:h-full lg:min-h-0 lg:w-[106%] lg:max-w-none lg:px-0 lg:pb-3">
          <HeroArt className="-mt-[calc(min(100cqw,232cqh)*0.07)] w-[min(100cqw,232cqh)] shrink-0 lg:mt-0 lg:w-[min(100cqw,200cqh)]" />
        </motion.div>
      </main>
      </div>

      {/* ------------------------------ benefits (informational, not buttons) ------------------------------ */}
      <section aria-label="Why Connect" className="relative z-[1] mx-auto mt-4 w-full shrink-0 sm:mt-4 lg:[@media(max-height:730px)]:hidden max-w-[1296px] px-5 sm:px-8 lg:mt-4">
        <ul className="grid grid-cols-3">
          {BENEFITS.map(({ icon: Icon, title, text }, i) => (
            <li
              key={title}
              className={cn(
                'flex flex-col items-center gap-1 px-1 text-center sm:gap-2 sm:px-1.5 md:flex-row md:justify-center md:gap-4 md:px-5 md:text-left',
                i > 0 && 'border-l border-[#DFE6F7]',
              )}
            >
              <span className="grid size-9 shrink-0 place-items-center rounded-full bg-[linear-gradient(180deg,#F3F6FF,#E3EBFF)] text-[#2878F0] shadow-[inset_0_1px_0_white] ring-1 ring-[#DCE5FA] sm:size-12 md:rounded-[15px] lg:size-[54px]">
                <Icon aria-hidden className="size-[17px] sm:size-[22px] lg:size-6" strokeWidth={1.9} />
              </span>
              <div className="min-w-0">
                <h2 className="text-[12.5px] leading-tight font-semibold tracking-[-0.01em] whitespace-nowrap sm:text-[16px] sm:whitespace-normal lg:text-[18px]">{title}</h2>
                <p className="mt-0.5 text-[11px] leading-[1.3] text-[#56627E] sm:mt-1 sm:leading-snug sm:text-[14px] md:mt-0.5 lg:text-[14.5px]">{text}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <footer className="relative z-[1] mx-auto flex w-full max-w-[1296px] shrink-0 justify-center px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-8 sm:pt-2 sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <Button variant="ghost" size="sm" onClick={() => setConfirmWipe(true)} className="h-8 text-[12.5px] text-[#56627E] hover:bg-white/60 hover:text-danger-ink sm:text-[13px]">
          <Trash2 aria-hidden /> Erase all local data
        </Button>
      </footer>

      {sheetsMounted && (
        <Suspense fallback={null}>
          <LobbySheets
            scanning={scanning}
            onScanningChange={setScanning}
            onScanned={onScanned}
            error={error}
            onDismissError={onDismissError}
            onDiscardAndStart={onDiscardAndStart}
            confirmWipe={confirmWipe}
            onConfirmWipeChange={setConfirmWipe}
            onWipe={() => void wipeDevice()}
          />
        </Suspense>
      )}
    </div>
  )
}

/* ------------------------------ presentation helpers ------------------------------ */

const BENEFITS: { icon: LucideIcon; title: string; text: string }[] = [
  { icon: Zap, title: 'Real-time & Fast', text: 'Move files instantly across devices.' },
  { icon: ShieldCheck, title: 'Private by Design', text: 'Your data stays only on your devices.' },
  { icon: CloudOff, title: 'No Cloud Storage', text: 'Nothing is uploaded or stored online.' },
]

/** Calm spring: settles without a visible bounce. */
const CALM = { type: 'spring', stiffness: 420, damping: 38, mass: 0.9 } as const

function rise(reduced: boolean | null, delay: number) {
  return {
    initial: reduced ? false : { opacity: 0, y: 14 },
    animate: { opacity: 1, y: 0 },
    transition: { duration: 0.6, delay, ease: [0.22, 1, 0.36, 1] },
  } as const
}

function Dot() {
  return (
    <span aria-hidden className="text-[#7896FF]">
      ·
    </span>
  )
}

function TrustPills({ compact, className }: { compact?: boolean; className?: string }) {
  const pill = cn(
    'inline-flex items-center rounded-full bg-white/85 font-medium whitespace-nowrap shadow-[0_1px_2px_rgb(17_26_53/0.04)] ring-1 ring-[#DFE6F7]',
    compact ? 'h-7 gap-1 px-2 text-[11px] min-[400px]:gap-1.5 min-[400px]:px-2.5 min-[400px]:text-[11.5px] sm:h-8 sm:text-[12.5px]' : 'h-[34px] gap-2 px-3.5 text-[14px]',
  )
  const icon = compact ? 'size-3 sm:size-3.5' : 'size-4'
  return (
    <ul className={cn('flex-wrap items-center gap-1 sm:gap-1.5 lg:gap-2.5', className)} aria-label="Security">
      <li className={pill}>
        <span aria-hidden className={cn('rounded-full bg-[#16B879] shadow-[0_0_0_3px_rgb(22_184_121/0.18)]', compact ? 'size-1.5 sm:size-2' : 'size-2')} /> Direct P2P
      </li>
      <li className={pill}>
        <Lock aria-hidden className={icon} strokeWidth={2} /> End-to-end Encrypted
      </li>
      <li className={pill}>
        <CloudOff aria-hidden className={icon} strokeWidth={2} /> Zero Cloud
      </li>
    </ul>
  )
}

const labelCls = 'mb-1 text-[11px] leading-[14px] font-semibold tracking-[0.08em] text-[#56627E] uppercase sm:mb-2 sm:text-[12.5px]'

const codeActionCls = 'justify-self-center text-[13.5px] max-sm:h-7 font-medium text-[#111A35] hover:bg-[#EEF3FF] sm:text-[15px]'

const primaryCls = cn(
  'h-12 w-full rounded-[15px] text-[15.5px] font-semibold text-white sm:h-[54px] sm:rounded-[16px] sm:text-[16.5px]',
  'bg-[linear-gradient(90deg,#1E8BF7_0%,#2878F0_45%,#7A6BFF_80%,#875BFF_100%)] shadow-[0_14px_30px_-14px_rgb(40_120_240/0.75),inset_0_1px_0_rgb(255_255_255/0.25)]',
  'transition-[filter,box-shadow,transform] duration-200 hover:brightness-[1.06] hover:shadow-[0_18px_34px_-14px_rgb(40_120_240/0.85),inset_0_1px_0_rgb(255_255_255/0.25)] active:translate-y-px active:brightness-95',
)

const secondaryCls = 'h-12 w-full rounded-[15px] bg-[#EEF3FF] text-[15px] sm:h-[52px] sm:rounded-[16px] sm:text-[15.5px] font-semibold text-[#1F63D6] ring-1 ring-[#DCE5FA] hover:bg-[#E4ECFF]'

export const inputCls = cn(
  'h-12 w-full rounded-[14px] border border-transparent bg-mist px-4 text-[16px] text-ink placeholder:text-ink-3',
  'outline-none transition-[background-color,border-color,box-shadow] duration-150',
  'hover:bg-mist-strong/70 focus:border-brand focus:bg-surface focus:ring-4 focus:ring-brand/15',
  'aria-invalid:border-danger aria-invalid:bg-surface aria-invalid:ring-4 aria-invalid:ring-danger/10',
)

/** Landing variant of the field: white, hairline border, blue focus halo. */
const fieldCls = cn(inputCls, 'h-11 border-[#DFE6F7] sm:h-[50px] bg-white hover:border-[#C9D6F2] hover:bg-white focus:border-[#2878F0] focus:ring-[#2878F0]/15')

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col">
      <label htmlFor={id} className={labelCls}>
        {label}
      </label>
      {children}
    </div>
  )
}

/** The generated Session ID in a field-like box, with a one-tap copy inside it. */
function SessionIdField({ value }: { value: string }) {
  const [copied, markCopied] = useCopied()
  const copy = () =>
    void writeText(value)
      .then(() => {
        markCopied()
        haptic()
        toast.success('Session ID copied', { id: 'lobby-copy', duration: 1400 })
      })
      .catch(() => toast.error('Couldn’t copy. Select it and copy it yourself.'))
  return (
    <div className="flex h-11 items-center gap-2 rounded-[13px] bg-white pr-1.5 pl-3.5 sm:h-[52px] sm:rounded-[14px] sm:pr-2 sm:pl-4 shadow-[0_1px_2px_rgb(17_26_53/0.04)] ring-1 ring-[#DFE6F7]">
      <span className="min-w-0 flex-1 truncate font-mono text-[16px] font-medium tracking-[-0.01em] sm:text-[19px]" translate="no">
        {value}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={copy}
        aria-label={copied ? 'Session ID copied' : 'Copy Session ID'}
        className="rounded-[10px] bg-white text-[#2878F0] shadow-[0_2px_6px_-2px_rgb(40_80_160/0.25)] ring-1 ring-[#DFE6F7] hover:bg-[#EEF3FF] hover:text-[#1F63D6]"
      >
        {copied ? <Check aria-hidden className="text-live-ink" /> : <Copy aria-hidden />}
      </Button>
    </div>
  )
}

/** Tab panel: New slides in from the left and Join from the right; each leaves the way it came. */
function Panel({ dir, children, ...rest }: { dir: number; children: ReactNode }) {
  const reduced = useReducedMotion()
  const dx = reduced ? 0 : 20
  return (
    <motion.div
      {...rest}
      className="pt-3 sm:pt-5"
      initial={{ opacity: 0, x: dir * dx }}
      animate={{ opacity: 1, x: 0, transition: { ...CALM, opacity: { duration: 0.2 } } }}
      exit={{ opacity: 0, x: dir * dx, transition: LIQUID_CLOSE }}
    >
      {children}
    </motion.div>
  )
}

/** Springs the card's height to its content, so switching tabs never jumps. */
function MorphHeight({ children }: { children: ReactNode }) {
  const inner = useRef<HTMLDivElement>(null)
  const [h, setH] = useState<number | 'auto'>('auto')
  useEffect(() => {
    const el = inner.current
    if (!el) return
    const ro = new ResizeObserver(() => setH(el.offsetHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return (
    <motion.div animate={{ height: h }} transition={CALM} className="relative -mx-1 overflow-hidden">
      {/* the padding gives focus halos and shadows room inside the clip */}
      <div ref={inner} className="px-1 pb-1">
        {children}
      </div>
    </motion.div>
  )
}
