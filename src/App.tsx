import { Component, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { Lobby, type JoinIntent } from './components/Lobby'
import { BrandMark } from './components/BrandMark'
import {
  MAX_SESSIONS,
  consumeHashCredentials,
  loadTabSession,
  loadTabSessions,
  normalizeRoom,
  parseJoinInput,
  setActiveTabSession,
  seedTabSessions,
  setTabSessionLabel,
  type Credentials,
} from './lib/p2p/credentials'
import { SessionsContext, type OpenResult, type Sessions } from './components/sessions'
import { hasRemembered, recallDevice } from './lib/p2p/resume'
import { setUpdateGuard, updating } from './lib/util/appUpdate'
import { consumeShareLaunch, takeSharedPayload, type SharedPayload } from './lib/transfers/shareTarget'
import type { SessionController } from './lib/session/controller'
import { SessionCache, CacheMismatchError } from './lib/storage/sessionCache'

// The P2P runtime (Trystero, controller, session UI) is split out so the lobby
// paints fast; it is prefetched while the user reads the lobby.
const loadRuntime = () => import('./lib/session/controller')
const loadView = () => import('./components/SessionView')
const SessionView = lazy(() => loadView().then((m) => ({ default: m.SessionView })))
const AddSessionSheet = lazy(() => import('./components/AddSessionSheet'))

// Read once at module load: the #fragment is scrubbed from the URL immediately.
const bootHash = typeof window !== 'undefined' ? consumeHashCredentials() : null
// Launched from another app's share sheet (?share=1, stripped at once).
const bootShare = typeof window !== 'undefined' ? consumeShareLaunch() : false

export type StartError = { kind: 'mismatch'; intent: JoinIntent } | { kind: 'other'; message: string }

/** Library errors in plain words, without the codes in them. */
function openErrorText(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e)
  if (/already joined room/i.test(m)) return 'This session is already open here. Reload the page and try again.'
  return m
}

/** One card that can't be drawn must not blank the whole app; the session itself keeps running. */
class CrashGuard extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  override render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="grid min-h-dvh place-items-center bg-canvas px-6" role="alert">
        <div className="flex max-w-sm flex-col items-center gap-4 text-center">
          <BrandMark className="size-14" />
          <p className="text-[16px] font-semibold text-ink">Something on this screen broke</p>
          <p className="text-[14px] text-ink-2">Your session and its items are safe. Reload to continue.</p>
          <button className="h-11 rounded-full bg-[#2878F0] px-6 text-[15px] font-semibold text-white" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      </div>
    )
  }
}

function secureContextProblem(): string | null {
  if (!window.isSecureContext || !crypto?.subtle) {
    return 'This page must be opened over HTTPS (or localhost). Encryption and peer-to-peer features are disabled on insecure origins.'
  }
  if (typeof RTCPeerConnection === 'undefined') return 'This browser does not support WebRTC.'
  return null
}

export default function App() {
  const [sessions, setSessions] = useState<SessionController[]>([])
  const [active, setActive] = useState<string | null>(null)
  const [labels, setLabels] = useState<Record<string, string>>(() =>
    Object.fromEntries(loadTabSessions().list.flatMap((c) => (c.label ? [[c.room, c.label]] : []))),
  )
  const [unread, setUnread] = useState<Record<string, number>>({})
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<StartError | null>(null)
  const [retry, setRetry] = useState<Credentials | null>(null)
  const [sessionsEnded, setSessionsEnded] = useState(false)
  const booted = useRef(false)
  /** the session to show is still opening: one that happens to be ready first must not flash */
  const restoring = useRef(false)
  // read synchronously by open() / events; React state follows for rendering
  const list = useRef<SessionController[]>([])
  const activeRef = useRef<string | null>(null)
  const pending = useRef(new Set<string>())
  const fatal = secureContextProblem()
  // A refresh (this tab's saved sessions) or a new visit to sessions this device is signed in to:
  // hold a restore screen instead of flashing the landing page while the session reopens.
  const [resuming, setResuming] = useState(() => !fatal && (!!loadTabSession() || (!bootHash && hasRemembered())))
  const [resumeRoom] = useState(() => loadTabSession()?.room ?? null)
  const [shared, setShared] = useState<SharedPayload | null>(null)

  const switchTo = useCallback((room: string) => {
    const c = list.current.find((x) => x.room === room)
    if (!c) return
    activeRef.current = room
    setActive(room)
    setActiveTabSession(room)
    c.rememberCodes() // the one used last opens first next time
    setUnread((u) => (u[room] ? { ...u, [room]: 0 } : u))
    // dev-only handle for end-to-end tests in the console; stripped from production builds
    if (import.meta.env.DEV) (window as unknown as { __connect?: SessionController }).__connect = c
  }, [])

  /** Takes a session off the switcher (left or ended); the next one comes on screen. */
  const remove = useCallback((room: string) => {
    list.current = list.current.filter((x) => x.room !== room)
    setSessions(list.current)
    setUnread(({ [room]: _gone, ...rest }) => rest)
    if (activeRef.current === room) {
      const next = list.current[0]?.room ?? null
      if (next) switchTo(next)
      else {
        activeRef.current = null
        setActive(null)
        setSessionsEnded(true) // the link's codes are done with: don't offer them again
      }
    }
  }, [switchTo])

  /**
   * Opens a session next to the ones already open (each with its own room, keys, cache,
   * peers and wipe). Joining a room that is already open just switches to it.
   */
  const open = useCallback(
    async (creds: Credentials, discardMismatch = false, focus = true, join = false): Promise<OpenResult> => {
      const room = normalizeRoom(creds.room)
      if (list.current.some((x) => x.room === room)) {
        if (focus) switchTo(room)
        return { ok: true, existed: true }
      }
      if (pending.current.has(room)) return { ok: true, existed: true }
      if (list.current.length + pending.current.size >= MAX_SESSIONS) {
        return { ok: false, error: { kind: 'other', message: `You can have up to ${MAX_SESSIONS} sessions open at once. Leave one first.` } }
      }
      pending.current.add(room)
      let c: SessionController | null = null
      try {
        const { SessionController } = await loadRuntime()
        c = new SessionController(creds)
        await c.start({ discardMismatch, join })
        list.current = [...list.current, c]
        setSessions(list.current)
        if (focus || (!activeRef.current && !restoring.current)) switchTo(c.room)
        return { ok: true }
      } catch (e) {
        await c?.dispose().catch(() => undefined)
        if (e instanceof CacheMismatchError) return { ok: false, error: { kind: 'mismatch', intent: { creds } } }
        return { ok: false, error: { kind: 'other', message: openErrorText(e) } }
      } finally {
        pending.current.delete(room)
      }
    },
    [switchTo],
  )

  /** Lobby path: errors show on the lobby. */
  const start = useCallback(
    async (intent: JoinIntent, discardMismatch = false) => {
      setBusy('Opening session…')
      setError(null)
      const r = await open(intent.creds, discardMismatch, true, intent.join)
      if (!r.ok) {
        // the lobby's error sheets aren't on screen while another session is
        if (list.current.length) toast.error(r.error.kind === 'other' ? r.error.message : 'That passcode doesn’t match the copy of this session kept on this device.')
        else setError(r.error)
      }
      setBusy(null)
      setResuming(false) // on failure the lobby shows the error
    },
    [open],
  )

  const rename = useCallback((room: string, label: string) => {
    setTabSessionLabel(room, label)
    list.current.find((c) => c.room === room)?.rememberCodes()
    const l = label.trim().slice(0, 32)
    setLabels(({ [room]: _old, ...rest }) => (l ? { ...rest, [room]: l } : rest))
  }, [])

  // Background sessions: count what arrives while another one is on screen, and drop a
  // session that another device ended while it was in the background.
  useEffect(() => {
    const offs = sessions.map((c) =>
      c.onEvent((e) => {
        if (e.type === 'rekeyed') {
          // the host removed a device: this session now lives under new codes (same feed)
          const move = <T,>(m: Record<string, T>): Record<string, T> => {
            if (!(e.from in m)) return m
            const { [e.from]: v, ...rest } = m
            return { ...rest, [e.to]: v as T }
          }
          if (activeRef.current === e.from) {
            activeRef.current = e.to
            setActive(e.to)
          }
          setLabels(move)
          setUnread(move)
          list.current = [...list.current]
          setSessions(list.current)
          if (c.room !== activeRef.current) toast(`Session ${labels[e.from] ?? e.from} moved to new codes`, { description: e.removed ? `${e.removed} was removed.` : undefined })
          return
        }
        if (c.room === activeRef.current) return
        if (e.type === 'item-received') setUnread((u) => ({ ...u, [c.room]: (u[c.room] ?? 0) + 1 }))
        else if (e.type === 'ended') {
          toast(`Session ${labels[c.room] ?? c.room} was ended`, { description: e.by === 'you' ? undefined : `${e.by} ended and wiped it on every device.` })
          remove(c.room)
        }
      }),
    )
    return () => offs.forEach((off) => off())
  }, [sessions, labels, remove])

  // Warm the runtime chunks in idle time.
  useEffect(() => {
    const warm = () => void Promise.all([loadRuntime(), loadView()]).catch(() => undefined)
    if ('requestIdleCallback' in window) {
      const id = requestIdleCallback(warm, { timeout: 2500 })
      return () => cancelIdleCallback(id)
    }
    const t = setTimeout(warm, 800)
    return () => clearTimeout(t)
  }, [])

  // Boot: purge stale caches, then reopen this tab's sessions (the one on screen first,
  // the others in the background) and/or consume a #join link.
  useEffect(() => {
    if (booted.current || fatal) return
    booted.current = true
    // later: opening a session renews its copy, and the start stays quick
    setTimeout(() => void SessionCache.purgeExpired(), 10_000)
    if (bootShare) void takeSharedPayload().then((p) => p && setShared(p))
    // "Open with Connect" from the OS file manager (manifest file_handlers, installed app only)
    const lq = (window as unknown as { launchQueue?: { setConsumer: (fn: (p: { files?: FileSystemFileHandle[]; targetURL?: string }) => void) => void } }).launchQueue
    lq?.setConsumer((params) => {
      // launch_handler "focus-existing": a join link opened while the app runs arrives here, not as a navigation
      const link = params.targetURL ? parseJoinInput(params.targetURL) : null
      if (link) return void start({ creds: { ...link, viaLink: true }, join: true })
      if (!params.files?.length) return
      void Promise.all(params.files.map((h) => h.getFile())).then((files) => setShared({ files, text: '' }))
    })
    /** Everything this device is signed in to; a join link comes first and on screen. */
    const restore = async (saved: Credentials[], active: string | null) => {
      if (bootHash) await start({ creds: bootHash, join: true })
      const first = bootHash ? null : (saved.find((c) => c.room === active) ?? saved[0])
      if (first) {
        restoring.current = true
        // all at once: each unlocks its own cache and joins its own room in parallel
        for (const c of saved) if (c !== first) void open(c, false, false)
        let r = await open(first)
        if (!r.ok && r.error.kind === 'other') {
          // storage or network not ready yet (phone just woke up): never a reason to ask for the codes
          await new Promise((res) => setTimeout(res, 1_500))
          r = await open(first)
        }
        restoring.current = false
        if (!r.ok) {
          // it can't open: show another one that did, else the lobby with the reason
          const other = list.current[0]?.room
          if (other) switchTo(other)
          else setError(r.error)
        }
      } else for (const c of saved.filter((x) => x.room !== bootHash?.room).slice(-(MAX_SESSIONS - 1))) void open(c, false, false)
      setResuming(false)
    }
    const t = loadTabSessions()
    if (t.list.length) queueMicrotask(() => void restore(t.list, t.active))
    else
      void recallDevice().then((saved) => {
        const last = saved[saved.length - 1]?.room ?? null
        if (last) {
          // leave a place for a join link: a tab holds MAX_SESSIONS
          seedTabSessions(bootHash ? saved.filter((c) => c.room !== bootHash.room).slice(-(MAX_SESSIONS - 1)) : saved, last)
          setLabels(Object.fromEntries(saved.flatMap((c) => (c.label ? [[c.room, c.label]] : []))))
        }
        return restore(saved, last)
      })
  }, [start, open, switchTo, fatal])

  useEffect(() => {
    // closing or refreshing now would cut off a transfer or lose a large original: the browser asks first
    const onLeave = (e: BeforeUnloadEvent) => {
      if (!updating.now && list.current.some((c) => c.holdsUnsaved)) e.preventDefault()
    }
    window.addEventListener('beforeunload', onLeave)
    setUpdateGuard(() => ({
      hasSession: list.current.length > 0,
      busy: pending.current.size > 0 || list.current.some((c) => c.holdsUnsaved) || !!(document.getElementById('composer') as HTMLTextAreaElement | null)?.value.trim(),
    }))
    return () => {
      window.removeEventListener('beforeunload', onLeave)
    }
  }, [])

  // A join link opened in a tab where Connect already runs only changes the #fragment: read
  // it, and take the codes out of the address bar, right away.
  useEffect(() => {
    if (fatal) return
    const onHash = () => {
      const creds = consumeHashCredentials()
      if (creds) void start({ creds, join: true })
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [start, fatal])

  const shareDone = useCallback(() => setShared(null), [])

  const current = sessions.find((c) => c.room === active) ?? null
  const tabs = useMemo(
    () => sessions.map((c) => ({ room: c.room, controller: c, label: labels[c.room] ?? null, unread: unread[c.room] ?? 0 })),
    [sessions, labels, unread],
  )
  const openAdd = useCallback(() => setAdding(true), [])
  const openFocused = useCallback((creds: Credentials, opts?: { discardMismatch?: boolean; join?: boolean }) => open(creds, opts?.discardMismatch, true, opts?.join), [open])
  const switcher = useMemo<Sessions>(
    () => ({ list: tabs, active: active ?? '', max: MAX_SESSIONS, switchTo, rename, openAdd, open: openFocused }),
    [tabs, active, switchTo, rename, openAdd, openFocused],
  )

  if (current) {
    return (
      <SessionsContext.Provider value={switcher}>
        <CrashGuard key={current.uid}>
          <Suspense fallback={<Restoring room={current.room} />}>
            <SessionView
              controller={current}
              onExit={() => {
                // Join found nobody: back to the lobby with the codes filled in, to fix a typo
                setRetry(current.getSnapshot().endedBy === 'gave-up' ? { room: current.room, key: current.passcode } : null)
                remove(current.room)
              }}
              shared={shared}
              onSharedSent={shareDone}
            />
          </Suspense>
        </CrashGuard>
        <Suspense fallback={null}>{adding && <AddSessionSheet onClose={() => setAdding(false)} />}</Suspense>
      </SessionsContext.Provider>
    )
  }
  if (resuming) return <Restoring room={resumeRoom} />
  return (
    <Lobby
      busy={busy}
      shared={shared}
      error={error}
      fatal={fatal}
      prefill={retry ?? (sessionsEnded ? null : bootHash)}
      onStart={(intent) => void start(intent)}
      onDiscardAndStart={(intent) => void start(intent, true)}
      onDismissError={() => setError(null)}
    />
  )
}

/** Shown while a refreshed tab or relaunched app reopens its session (never the landing page). */
function Restoring({ room }: { room: string | null }) {
  return (
    <div className="grid min-h-dvh place-items-center bg-canvas px-6" role="status" aria-live="polite" aria-busy="true">
      <div className="flex flex-col items-center gap-4 text-center">
        <BrandMark className="size-14 motion-safe:animate-pulse" />
        <div className="flex flex-col gap-1">
          <p className="text-[16px] font-semibold tracking-[-0.01em] text-ink">Restoring your session</p>
          {room && (
            <p className="font-mono text-[13.5px] text-ink-2" translate="no">
              {room}
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
