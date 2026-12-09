import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { AlertTriangle, FolderInput, HardDriveDownload, ShieldCheck, Upload } from 'lucide-react'
import { toast } from 'sonner'
import type { SessionController } from '../lib/session/controller'
import { SessionContext, useController, useSession } from '../lib/session/store'
import { fromClipboardEvent, isEmptyIngest, snapshotDrop } from '../lib/transfers/ingest'
import { sharedCount, type SharedPayload } from '../lib/transfers/shareTarget'
import { TopBar } from './TopBar'
import { Composer } from './Composer'
import { Feed } from './Feed'
import { Button } from './ui/button'
import { ConsequenceList } from './kit'
import { useDispatchIngest } from './dispatch'
import { SessionUiContext, type PreviewTarget, type SessionUi } from './sessionUi'

const Lightbox = lazy(() => import('./Lightbox'))
const PairSheet = lazy(() => import('./PairSheet'))
const FolderSheet = lazy(() => import('./FolderSheet'))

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
  const dispatch = useDispatchIngest()
  const [preview, setPreview] = useState<PreviewTarget | null>(null)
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
          case 'device-left':
            toast(`${e.label} disconnected`)
            say(`${e.label} disconnected`)
            break
          case 'item-received':
            say(`Received ${e.title} from ${e.from}`)
            break
          case 'error':
            toast.error(e.message)
            break
          case 'ended':
            break
        }
      }),
    [c],
  )

  const lockedToast = useCallback(
    () => toast.error(s.status === 'ended' ? 'This session has ended.' : 'Still starting up. Try again in a moment.'),
    [s.status],
  )

  // Ctrl/⌘+V anywhere (outside text fields) sends the clipboard.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const ing = fromClipboardEvent(e)
      if (isEditable(e.target) && !ing.files.length) return // normal text paste into a field
      if (isEmptyIngest(ing)) return
      e.preventDefault()
      if (!canSend) return lockedToast()
      dispatch(ing)
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [dispatch, canSend, lockedToast])

  // Whole-window drag & drop.
  useEffect(() => {
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')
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
      void read()
        .then(dispatch)
        .catch(() => toast.error('Couldn’t read the dropped items. Try the Files button.'))
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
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

  if (s.status === 'ended') return <EndedScreen by={s.endedBy} onExit={onExit} />

  return (
    <SessionUiContext.Provider value={ui}>
      <div className="relative min-h-dvh text-[#111A35]">
        {/* the landing page's pale blue / lavender backdrop, held still behind the workspace */}
        <div className="pointer-events-none fixed inset-0 overflow-hidden bg-[#F7F9FF]" aria-hidden>
          <img src="/assets/hero-background.png" alt="" decoding="async" className="bg-drift size-full object-cover opacity-60" />
          <div className="absolute inset-0 bg-[radial-gradient(80%_60%_at_50%_10%,rgb(255_255_255/0.7),transparent_75%)]" />
        </div>
        <div ref={live} className="sr-only" aria-live="polite" />
        <TopBar />

        <main className="relative mx-auto w-full max-w-[1240px] px-3 pt-4 pb-[calc(env(safe-area-inset-bottom)+2rem)] sm:px-4 md:px-6 md:pt-8 md:pb-16 lg:px-8">
          <AnimatePresence initial={false}>
            {s.issue && (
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
                {s.issue.message}
              </motion.div>
            )}
          </AnimatePresence>

          <Composer />
          <Feed />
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

        <Suspense fallback={null}>
          {preview && <Lightbox target={preview} onClose={() => setPreview(null)} />}
          {mounted.pair && <PairSheet open={pairOpen} onOpenChange={setPairOpen} />}
          {mounted.folder && <FolderSheet itemId={folder} onClose={() => setFolder(null)} />}
        </Suspense>
      </div>
    </SessionUiContext.Provider>
  )
}

function EndedScreen({ by, onExit }: { by: string | null; onExit: () => void }) {
  const left = by === 'left'
  return (
    <div className="relative grid min-h-dvh place-items-center px-4 text-[#111A35]">
      <div className="pointer-events-none fixed inset-0 overflow-hidden bg-[#F7F9FF]" aria-hidden>
        <img src="/assets/hero-background.png" alt="" decoding="async" className="bg-drift size-full object-cover opacity-70" />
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
          {left ? 'You’re logged out of this device' : 'Session ended and wiped'}
        </h1>
        <p className="mt-2 text-[15px] text-ink-2">
          {left
            ? 'Its copy is erased. The session continues on your other devices.'
            : by === 'you'
              ? 'You ended it on every connected device.'
              : `${by ?? 'Another device'} ended it on every connected device.`}
        </p>
        <div className="mt-6">
          <ConsequenceList tone="live" items={['Peer connections closed', 'Memory and previews released', 'Encrypted local copy deleted', 'Codes cleared from this tab']} />
        </div>
        <Button size="lg" className="mt-7 h-[54px] w-full rounded-[16px] text-[16px] font-semibold" onClick={onExit}>
          <img src="/assets/connect-logo.png" alt="" width={22} height={22} className="size-[22px] rounded-[6px]" /> Start or join a session
        </Button>
      </motion.div>
    </div>
  )
}
