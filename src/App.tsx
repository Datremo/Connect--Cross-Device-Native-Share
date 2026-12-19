import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Lobby, type JoinIntent } from './components/Lobby'
import { BrandMark } from './components/BrandMark'
import {
  MAX_SESSIONS,
  consumeHashCredentials,
  loadTabSession,
  loadTabSessions,
  normalizeRoom,
  setActiveTabSession,
  setTabSessionLabel,
  type Credentials,
} from './lib/p2p/credentials'
import { SessionsContext, type OpenResult, type Sessions } from './components/sessions'
import { isInstalledApp, recallDevice } from './lib/p2p/resume'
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
  const booted = useRef(false)
  // read synchronously by open() / events; React state follows for rendering
  const list = useRef<SessionController[]>([])
  const activeRef = useRef<string | null>(null)
  const pending = useRef(new Set<string>())
  const fatal = secureContextProblem()
  // A refresh (this tab's saved sessions) or the installed app relaunched by Android:
  // hold a restore screen instead of flashing the landing page while the session reopens.
  const [resuming, setResuming] = useState(() => !fatal && (!!loadTabSession() || (!bootHash && isInstalledApp())))
  const [resumeRoom] = useState(() => loadTabSession()?.room ?? null)
  const [shared, setShared] = useState<SharedPayload | null>(null)

  const switchTo = useCallback((room: string) => {
    const c = list.current.find((x) => x.room === room)
    if (!c) return
    activeRef.current = room
    setActive(room)
    setActiveTabSession(room)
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
      }
    }
  }, [switchTo])

  /**
   * Opens a session next to the ones already open (each with its own room, keys, cache,
   * peers and wipe). Joining a room that is already open just switches to it.
   */
  const open = useCallback(
    async (creds: Credentials, discardMismatch = false, focus = true): Promise<OpenResult> => {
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
        await c.start({ discardMismatch })
        list.current = [...list.current, c]
        setSessions(list.current)
        if (focus || !activeRef.current) switchTo(c.room)
        return { ok: true }
      } catch (e) {
        await c?.dispose().catch(() => undefined)
        if (e instanceof CacheMismatchError) return { ok: false, error: { kind: 'mismatch', intent: { creds } } }
        return { ok: false, error: { kind: 'other', message: e instanceof Error ? e.message : String(e) } }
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
      const r = await open(intent.creds, discardMismatch)
      if (!r.ok) setError(r.error)
      setBusy(null)
      setResuming(false) // on failure the lobby shows the error
    },
    [open],
  )

  const rename = useCallback((room: string, label: string) => {
    setTabSessionLabel(room, label)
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
    void SessionCache.purgeExpired()
    if (bootShare) void takeSharedPayload().then((p) => p && setShared(p))
    // "Open with Connect" from the OS file manager (manifest file_handlers, installed app only)
    const lq = (window as unknown as { launchQueue?: { setConsumer: (fn: (p: { files?: FileSystemFileHandle[] }) => void) => void } }).launchQueue
    lq?.setConsumer((params) => {
      if (!params.files?.length) return
      void Promise.all(params.files.map((h) => h.getFile())).then((files) => setShared({ files, text: '' }))
    })
    const restore = async (saved: Credentials[]) => {
      const [first, ...rest] = saved
      // all at once: each unlocks its own cache and joins its own room in parallel
      const shown = first ? start({ creds: first }) : null
      for (const c of rest) void open(c, false, false)
      await shown
    }
    const t = loadTabSessions()
    if (t.list.length) {
      const first = t.list.find((c) => c.room === t.active) ?? t.list[0]!
      const ordered = [first, ...t.list.filter((c) => c !== first)]
      // with a #join link the saved sessions reopen in the background and the link comes on screen
      queueMicrotask(() => void (bootHash ? Promise.all(ordered.map((c) => open(c, false, false))).then(() => start({ creds: bootHash! })) : restore(ordered)))
    } else if (bootHash) {
      queueMicrotask(() => void start({ creds: bootHash }))
    } else if (isInstalledApp()) {
      void recallDevice()
        .then((saved) => (saved.length ? restore(saved) : setResuming(false)))
        .catch(() => setResuming(false))
    }
  }, [start, open, fatal])

  const shareDone = useCallback(() => setShared(null), [])

  const current = sessions.find((c) => c.room === active) ?? null
  const tabs = useMemo(
    () => sessions.map((c) => ({ room: c.room, controller: c, label: labels[c.room] ?? null, unread: unread[c.room] ?? 0 })),
    [sessions, labels, unread],
  )
  const openAdd = useCallback(() => setAdding(true), [])
  const openFocused = useCallback((creds: Credentials, discard?: boolean) => open(creds, discard, true), [open])
  const switcher = useMemo<Sessions>(
    () => ({ list: tabs, active: active ?? '', max: MAX_SESSIONS, switchTo, rename, openAdd, open: openFocused }),
    [tabs, active, switchTo, rename, openAdd, openFocused],
  )

  if (current) {
    return (
      <SessionsContext.Provider value={switcher}>
        <Suspense fallback={<Restoring room={current.room} />}>
          <SessionView key={current.uid} controller={current} onExit={() => remove(current.room)} shared={shared} onSharedSent={shareDone} />
        </Suspense>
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
      prefill={bootHash}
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
