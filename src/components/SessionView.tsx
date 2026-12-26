import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { AlertTriangle, FolderInput, HardDriveDownload, RotateCw, ShieldCheck, Upload } from 'lucide-react'
import { toast } from 'sonner'
import type { SessionController } from '../lib/session/controller'
import { SessionContext, useController, useSession } from '../lib/session/store'
import { noteClipboard } from '../lib/transfers/clipboard'
import { fromClipboardEvent, isEmptyIngest, snapshotDrop } from '../lib/transfers/ingest'
import { sharedCount, type SharedPayload } from '../lib/transfers/shareTarget'
import { TopBar } from './TopBar'
import { Composer } from './Composer'
import { Feed } from './Feed'
import { Button } from './ui/button'
import { ConsequenceList } from './kit'
import { useDispatchIngest } from './dispatch'
import { FolderPrompt } from './FolderPrompt'
import { JoinGate } from './JoinGate'
import { SessionUiContext, type PreviewTarget, type SessionUi } from './sessionUi'
import { useSessions } from './sessions'
import { useBackGuard } from './backStack'

const Lightbox = lazy(() => import('./Lightbox'))
const PairSheet = lazy(() => import('./PairSheet'))
const FolderSheet = lazy(() => import('./FolderSheet'))
const TextViewerModal = lazy(() => import('./TextViewerModal'))

export type { PreviewTarget }

interface ViewProps {
  controller: SessionController
  onExit: () => void
  /** items shared to the app from another app's share sheet, sent once this device can send */
  shared?: SharedPayload | null
  onSharedSent?: () => void
}

export function SessionView({ controller, onExit, shared = null, onSharedSent }: ViewProps) {
  return (
    <SessionContext.Provider value={controller}>
      <SessionShell onExit={onExit} shared={shared} onSharedSent={onSharedSent} />
    </SessionContext.Provider>
  )
}

const isEditable = (el: EventTarget | null): boolean =>
  el instanceof HTMLElement && (el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')

function SessionShell({ onExit, shared, onSharedSent }: Omit<ViewProps, 'controller'>) {
  const c = useController()
  const s = useSession()
  useBackGuard(true)
  const dispatch = useDispatchIngest()
  const [preview, setPreview] = useState<PreviewTarget | null>(null)
  const [reading, setReading] = useState<string | null>(null)
  const [pairOpen, setPairOpen] = useState(false)
  const [folder, setFolder] = useState<string | null>(null)
  // lazy sheets stay mounted after first use so their close animation can play
  const [mounted, setMounted] = useState({ pair: false, folder: false })
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const live = useRef<HTMLDivElement>(null)
  const canSend = s.canSend

  // Share → Connect: send what another app shared, the same way a drop or paste is sent
  useEffect(() => {
    if (!shared || !canSend) return
    const n = sharedCount(shared)
    dispatch({ files: shared.files, folders: [], text: shared.text })
    onSharedSent?.()
    toast.success(n === 1 ? 'Shared item sent to your devices' : `${n} shared items sent to your devices`)
  }, [shared, canSend, dispatch, onSharedSent])

  const ui = useMemo<SessionUi>(
    () => ({
      openPair: () => {
        setMounted((m) => ({ ...m, pair: true }))
        setPairOpen(true)
      },
      openPreview: setPreview,
      openFolder: (id) => {
        setMounted((m) => ({ ...m, folder: true }))
        setFolder(id)
      },
      openText: setReading,
    }),
    [],
  )

  // cross-device events → toasts + screen-reader announcements
  useEffect(
    () =>
      c.onEvent((e) => {
        const say = (msg: string) => {
          if (live.current) live.current.textContent = msg
        }
        switch (e.type) {
          case 'device-joined':
            toast.success(`${e.label} connected`)
            say(`${e.label} connected`)
            break
          case 'device-left': {
            const msg = e.left ? `${e.label} left the session` : `${e.label} disconnected`
            toast(msg)
            say(msg)
            break
          }
          case 'item-received':
            say(`Received ${e.title} from ${e.from}`)
            break
          case 'auto-copied':
            toast.success('Copied to clipboard', { id: 'copied', duration: 1600, description: e.title })
            break
          case 'error':
            toast.error(e.message)
            break
          case 'rekeyed': {
            const msg =
              e.by === 'you'
                ? `${e.removed ?? 'The device'} was removed`
                : `${e.by} removed a device`
            toast.success(msg, { description: `Everyone else moved to new codes: ${e.to}. The feed is kept.` })
            say(`${msg}. The session now uses new codes.`)
            break
          }
          case 'host-changed': {
            const msg = e.self ? 'You are now the host of this session' : `${e.label} is now the host`
            toast(msg)
            say(msg)
            break
          }
          case 'ended':
            break
        }
      }),
    [c],
  )

  const lockedToast = useCallback(
    () =>
      toast.error(
        s.status === 'ended'
          ? 'This session has ended.'
          : s.joining
            ? 'Not connected to this session yet. Nothing was sent.'
            : 'Still starting up. Try again in a moment.',
        { id: 'locked' },
      ),
    [s.status, s.joining],
  )

  // Ctrl/⌘+V anywhere (outside text fields) sends the clipboard.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const ing = fromClipboardEvent(e)
      // normal text paste into a field; photos only make sense in the composer
      if (isEditable(e.target) && ((!ing.files.length && !ing.photos?.length) || (e.target as HTMLElement).id !== 'composer')) return
      if (isEmptyIngest(ing)) return
      e.preventDefault()
      if (!canSend) return lockedToast()
      noteClipboard(ing)
      dispatch(ing)
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [dispatch, canSend, lockedToast])

  // Whole-window drag & drop.
  useEffect(() => {
    // Files, plus links / images / text dragged from another tab or window. Drags that start
    // on this page (a card's image, selected text) and drops into a text field are left alone.
    let internal = false
    const start = () => {
      internal = true
    }
    const end = () => {
      internal = false
    }
    const DROP_TYPES = ['Files', 'text/uri-list', 'text/plain', 'text/html']
    const hasFiles = (e: DragEvent) =>
      !internal && !!e.dataTransfer && Array.from(e.dataTransfer.types).some((t) => DROP_TYPES.includes(t)) && !(e.type === 'drop' && isEditable(e.target))
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      dragDepth.current++
      setDragging(true)
    }
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = canSend ? 'copy' : 'none'
    }
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return
      dragDepth.current = Math.max(0, dragDepth.current - 1)
      if (!dragDepth.current) setDragging(false)
    }
    const drop = (e: DragEvent) => {
      if (!e.dataTransfer || !hasFiles(e)) return
      e.preventDefault()
      dragDepth.current = 0
      setDragging(false)
      if (!canSend) return lockedToast()
      const read = snapshotDrop(e.dataTransfer) // must run synchronously in the event
      const slow = setTimeout(() => toast.loading('Reading the folder…', { id: 'reading' }), 500)
      void read()
        .then((ing) => !isEmptyIngest(ing) && dispatch(ing))
        .catch(() => toast.error('Couldn’t read the dropped items. Try the Files button.'))
        .finally(() => {
          clearTimeout(slow)
          toast.dismiss('reading')
        })
    }
    // the pointer never moves during a drag: if it does, any drag is over (dragend is lost when
    // the dragged card re-renders, and a drop outside the window leaves the overlay up)
    const idle = () => {
      if (!internal && !dragDepth.current) return
      internal = false
      dragDepth.current = 0
      setDragging(false)
    }
    window.addEventListener('pointermove', idle, { passive: true })
    window.addEventListener('dragstart', start)
    window.addEventListener('dragend', end)
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('pointermove', idle)
      window.removeEventListener('dragstart', start)
      window.removeEventListener('dragend', end)
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [dispatch, canSend, lockedToast])

  // "/" focuses the composer
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '/' && !isEditable(e.target) && !e.ctrlKey && !e.metaKey) {
        const el = document.getElementById('composer')
        if (el) {
          e.preventDefault()
          el.focus()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Leave (rejoin any time) goes straight back to the lobby; the wipes show what happened
  if (s.status === 'ended') return s.endedBy === 'gave-up' ? <ExitNow onExit={onExit} silent /> : s.endedBy === 'paused' ? <ExitNow onExit={onExit} /> : <EndedScreen by={s.endedBy} removed={s.removed} onExit={onExit} />

  return (
    <SessionUiContext.Provider value={ui}>
      <div className="relative min-h-dvh text-[#111A35]">
        {/* the landing page's pale blue / lavender backdrop, held still behind the workspace */}
        <div className="pointer-events-none fixed inset-0 overflow-hidden bg-[#F7F9FF]" aria-hidden>
          <img src="/assets/hero-background.webp" alt="" decoding="async" className="bg-drift size-full object-cover opacity-60" />
          <div className="absolute inset-0 bg-[radial-gradient(80%_60%_at_50%_10%,rgb(255_255_255/0.7),transparent_75%)]" />
        </div>
        <div ref={live} className="sr-only" aria-live="polite" />
        <TopBar />

        <main className="relative w-full px-3 pt-4 pb-[calc(env(safe-area-inset-bottom)+2rem)] sm:px-4 md:px-6 md:pt-8 md:pb-16 lg:px-10 2xl:px-14">
          <AnimatePresence initial={false}>
            {s.issue && !s.joining && (
              <motion.div
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                className="mb-3 flex items-start gap-3 rounded-[18px] bg-caution-tint px-4 py-3 text-[14px] text-ink ring-1 ring-caution/15 md:mb-5"
                role="status"
              >
                {s.issue.kind === 'storage' ? (
                  <HardDriveDownload size={18} className="mt-0.5 shrink-0 text-caution" aria-hidden />
                ) : (
                  <AlertTriangle size={18} className="mt-0.5 shrink-0 text-caution" aria-hidden />
                )}
                <span className="min-w-0 flex-1">{s.issue.message}</span>
                {(s.issue.kind === 'connect' || s.issue.kind === 'relay') && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="-my-1 h-8 shrink-0 rounded-full bg-white px-3 text-[13px] font-semibold"
                    disabled={s.status === 'reconnecting'}
                    onClick={() => void c.reconnect()}
                  >
                    <RotateCw aria-hidden /> Retry now
                  </Button>
                )}
              </motion.div>
            )}
          </AnimatePresence>

          {s.joining ? (
            <JoinGate joining={s.joining} />
          ) : (
            <>
              <Composer />
              <Feed />
            </>
          )}
        </main>

        <AnimatePresence>
          {dragging && (
            <motion.div
              className="pointer-events-none fixed inset-0 z-40 grid place-items-center bg-white/55 p-6 backdrop-blur-md"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.14 }}
              aria-hidden
            >
              <motion.div
                initial={{ scale: 0.96 }}
                animate={{ scale: 1 }}
                transition={{ type: 'spring', stiffness: 380, damping: 28 }}
                className="flex h-full max-h-[460px] w-full max-w-3xl flex-col items-center justify-center gap-4 rounded-[32px] border-2 border-dashed border-brand/60 bg-surface/70 shadow-float"
              >
                <span className="grid size-16 place-items-center rounded-full bg-brand-tint text-brand">
                  <Upload size={28} strokeWidth={1.8} />
                </span>
                <p className="text-[20px] font-semibold tracking-[-0.01em]">Drop to send to your devices</p>
                <p className="flex items-center gap-2 text-[14px] text-ink-2">
                  <FolderInput size={16} /> Files and whole folders, straight to the other device
                </p>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        <FolderPrompt />
        <Suspense fallback={null}>
          {preview && <Lightbox target={preview} onClose={() => setPreview(null)} />}
          {reading && <TextViewerModal key={reading} itemId={reading} onClose={() => setReading(null)} />}
          {mounted.pair && <PairSheet open={pairOpen} onOpenChange={setPairOpen} />}
          {mounted.folder && <FolderSheet itemId={folder} onClose={() => setFolder(null)} />}
        </Suspense>
      </div>
    </SessionUiContext.Provider>
  )
}

function EndedScreen({ by, removed, onExit }: { by: string | null; removed: boolean; onExit: () => void }) {
  const left = by === 'left'
  // other sessions of this tab keep running: the button goes back to them
  const others = (useSessions()?.list.length ?? 1) > 1
  return (
    <div className="relative grid min-h-dvh place-items-center px-4 text-[#111A35]">
      <div className="pointer-events-none fixed inset-0 overflow-hidden bg-[#F7F9FF]" aria-hidden>
        <img src="/assets/hero-background.webp" alt="" decoding="async" className="bg-drift size-full object-cover opacity-70" />
        <div className="absolute inset-0 bg-[radial-gradient(70%_55%_at_50%_35%,rgb(255_255_255/0.8),transparent_75%)]" />
      </div>
      <motion.div
        initial={{ opacity: 0, y: 10, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: 'spring', stiffness: 320, damping: 30 }}
        className="relative w-full max-w-[440px] rounded-[28px] bg-white/90 p-7 shadow-[0_34px_80px_-36px_rgb(40_70_160/0.45),0_2px_6px_rgb(17_26_53/0.04),inset_0_1px_0_white] ring-1 ring-[#DFE6F7] backdrop-blur-xl sm:p-8"
      >
        <span className="mb-5 grid size-14 place-items-center rounded-[18px] bg-[linear-gradient(180deg,#EEFCF5,#D8F6E8)] text-live-ink shadow-[inset_0_1px_0_white] ring-1 ring-[#16B879]/20">
          <ShieldCheck size={26} aria-hidden />
        </span>
        <h1 className="text-[24px] leading-tight font-bold tracking-[-0.03em] text-balance">
          {removed ? 'You were removed from this session' : left ? 'Session ended on this device' : 'Session ended and wiped'}
        </h1>
        <p className="mt-2 text-[15px] text-ink-2">
          {removed
            ? `${by ?? 'The host'} removed this device. Its copy is wiped, and the session now uses codes this device doesn’t have.`
            : left
            ? 'Its copy is wiped. The session continues on your other devices.'
            : by === 'you'
              ? 'You ended it on every connected device.'
              : `${by ?? 'Another device'} ended it on every connected device.`}
        </p>
        <div className="mt-6">
          <ConsequenceList tone="live" items={['Peer connections closed', 'Memory and previews released', 'Encrypted local copy deleted', 'Codes forgotten on this device']} />
        </div>
        <Button size="lg" className="mt-7 h-[54px] w-full rounded-[16px] text-[16px] font-semibold" onClick={onExit}>
          <img src="/assets/connect-logo.webp" alt="" width={22} height={22} className="size-[22px] rounded-[6px]" /> {others ? 'Back to your other sessions' : 'Start or join a session'}
        </Button>
      </motion.div>
    </div>
  )
}

/** Leave: back to the lobby right away (nothing was wiped, so there is nothing to report). */
function ExitNow({ onExit, silent = false }: { onExit: () => void; silent?: boolean }) {
  useEffect(() => {
    onExit()
    if (silent) return
    toast('You left the session', { id: 'left-session', description: 'Join again with the same codes to pick up where you left off.' })
  }, [onExit, silent])
  return <div className="min-h-dvh bg-canvas" />
}
