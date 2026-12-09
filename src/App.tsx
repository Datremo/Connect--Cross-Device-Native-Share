import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Lobby, type JoinIntent } from './components/Lobby'
import { consumeHashCredentials, loadTabSession } from './lib/p2p/credentials'
import type { SessionController } from './lib/session/controller'
import { SessionCache, CacheMismatchError } from './lib/storage/sessionCache'

// The P2P runtime (Trystero, controller, session UI) is split out so the lobby
// paints fast; it is prefetched while the user reads the lobby.
const loadRuntime = () => import('./lib/session/controller')
const loadView = () => import('./components/SessionView')
const SessionView = lazy(() => loadView().then((m) => ({ default: m.SessionView })))

// Read once at module load: the #fragment is scrubbed from the URL immediately.
const bootHash = typeof window !== 'undefined' ? consumeHashCredentials() : null

export type StartError = { kind: 'mismatch'; intent: JoinIntent } | { kind: 'other'; message: string }

function secureContextProblem(): string | null {
  if (!window.isSecureContext || !crypto?.subtle) {
    return 'This page must be opened over HTTPS (or localhost). Encryption and peer-to-peer features are disabled on insecure origins.'
  }
  if (typeof RTCPeerConnection === 'undefined') return 'This browser does not support WebRTC.'
  return null
}

export default function App() {
  const [controller, setController] = useState<SessionController | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<StartError | null>(null)
  const booted = useRef(false)
  const fatal = secureContextProblem()

  const start = useCallback(async (intent: JoinIntent, discardMismatch = false) => {
    setBusy('Opening session…')
    setError(null)
    let c: SessionController | null = null
    try {
      const { SessionController } = await loadRuntime()
      c = new SessionController(intent.creds)
      // dev-only handle for end-to-end tests in the console; stripped from production builds
      if (import.meta.env.DEV) (window as unknown as { __connect?: SessionController }).__connect = c
      await c.start({ discardMismatch })
      setController(c)
    } catch (e) {
      await c?.dispose().catch(() => undefined)
      if (e instanceof CacheMismatchError) setError({ kind: 'mismatch', intent })
      else setError({ kind: 'other', message: e instanceof Error ? e.message : String(e) })
    } finally {
      setBusy(null)
    }
  }, [])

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

  // Boot: purge stale caches, then resume this tab's session or consume a #join link.
  useEffect(() => {
    if (booted.current || fatal) return
    booted.current = true
    void SessionCache.purgeExpired()
    const tab = loadTabSession()
    let intent: JoinIntent | null = null
    if (bootHash) {
      intent = { creds: bootHash }
    } else if (tab) {
      intent = { creds: tab }
    }
    if (intent) {
      const i = intent
      queueMicrotask(() => void start(i))
    }
  }, [start, fatal])

  const exit = useCallback(() => setController(null), [])

  if (controller) {
    return (
      <Suspense fallback={<div className="min-h-dvh bg-canvas" />}>
        <SessionView controller={controller} onExit={exit} />
      </Suspense>
    )
  }
  return (
    <Lobby
      busy={busy}
      error={error}
      fatal={fatal}
      prefill={bootHash}
      onStart={(intent) => void start(intent)}
      onDiscardAndStart={(intent) => void start(intent, true)}
      onDismissError={() => setError(null)}
    />
  )
}
