import { lazy, Suspense, useId, useState, type FormEvent } from 'react'
import { Loader2, PencilLine, Plus, RotateCw, ScanLine } from 'lucide-react'
import { toast } from 'sonner'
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
import type { StartError } from '../App'
import { Button } from './ui/button'
import { Sheet, cn } from './kit'
import { inputCls } from './Lobby'
import { useSessions } from './sessions'

const QrScanner = lazy(() => import('./QrScanner'))

/** Scan is offered wherever a camera can be asked for (phones, and laptops with a webcam), as in the lobby. */
const canScan = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia

/**
 * "+ Session": start or join another session without leaving the current one. The same
 * codes, checks, link parsing and QR scanner as the lobby; the new session opens next to
 * the others, fully separate (own room, keys, local copy and exits).
 */
export default function AddSessionSheet({ onClose }: { onClose: () => void }) {
  const sessions = useSessions()
  const [open, setOpen] = useState(true)
  const [tab, setTab] = useState<'new' | 'join'>('new')
  const [newRoom, setNewRoom] = useState(generateRoomCode)
  const [newKey, setNewKey] = useState(generatePasscode)
  const [custom, setCustom] = useState(false)
  const [joinRoom, setJoinRoom] = useState('')
  const [joinKey, setJoinKey] = useState('')
  const [scanning, setScanning] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [mismatch, setMismatch] = useState<Credentials | null>(null)
  const ids = { room: useId(), key: useId(), nroom: useId(), nkey: useId(), err: useId() }

  const close = () => {
    setOpen(false)
    setTimeout(onClose, 250)
  }

  const go = async (creds: Credentials, discard = false, join = tab === 'join') => {
    if (!sessions) return
    const bad = validateCredentials(creds, !join)
    if (bad) return setErr(credentialErrorText[bad])
    setBusy(true)
    setErr(null)
    const r = await sessions.open(creds, { discardMismatch: discard, join })
    setBusy(false)
    if (r.ok) {
      if (r.existed) toast('Already open', { description: `Switched to ${creds.room}.`, id: 'session-exists' })
      close()
    } else if (r.error.kind === 'mismatch') {
      setMismatch(creds)
    } else setErr((r.error as Extract<StartError, { kind: 'other' }>).message)
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (tab === 'new') return void go({ room: normalizeRoom(newRoom), key: normalizePasscode(newKey) })
    const linked = parseJoinInput(joinRoom)
    void go(linked ?? { room: normalizeRoom(joinRoom), key: normalizePasscode(joinKey) })
  }

  const onRoomChange = (v: string) => {
    const linked = parseJoinInput(v)
    if (linked) {
      setJoinRoom(linked.room)
      setJoinKey(displayPasscode(linked.key))
    } else setJoinRoom(v)
  }

  const onScanned = (text: string) => {
    const c = parseJoinInput(text)
    if (!c) return void toast.error('That QR code isn’t a Connect session.')
    setScanning(false)
    setJoinRoom(c.room)
    setJoinKey(displayPasscode(c.key))
    void go(c, false, true)
  }

  const reroll = () => {
    setNewRoom(generateRoomCode())
    setNewKey(generatePasscode())
    setErr(null)
  }

  const full = !!sessions && sessions.list.length >= sessions.max
  const tabBtn = (t: 'new' | 'join', label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === t}
      onClick={() => {
        setTab(t)
        setErr(null)
        setMismatch(null)
      }}
      className={cn(
        'h-9 flex-1 rounded-full text-[14px] font-semibold transition-[background-color,color,box-shadow]',
        tab === t ? 'bg-white text-ink shadow-[0_2px_8px_-4px_rgb(40_70_160/0.4)] ring-1 ring-[#DFE6F7]' : 'text-ink-2 hover:text-ink',
      )}
    >
      {label}
    </button>
  )

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => !o && !busy && close()}
      title="Add a session"
      description="Runs next to your current session, fully separate: its own codes, devices, items and exits."
      size="md"
    >
      {full ? (
        <p className="rounded-[14px] bg-caution-tint px-4 py-3 text-[14px] text-ink ring-1 ring-caution/15">
          You already have {sessions?.max} sessions open. Leave or end one to add another.
        </p>
      ) : mismatch ? (
        <div className="flex flex-col gap-4">
          <p className="text-[14.5px] text-ink">
            This browser has an older local copy of <b translate="no">{mismatch.room}</b> under a different passcode. Start fresh to replace it (the old copy
            is deleted), or check the passcode.
          </p>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => setMismatch(null)} disabled={busy}>
              Back
            </Button>
            <Button variant="destructive" className="ml-auto" onClick={() => void go(mismatch, true)} disabled={busy}>
              {busy ? <Loader2 className="animate-spin" aria-hidden /> : null} Start fresh
            </Button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <div role="tablist" aria-label="New or join" className="flex gap-1 rounded-full bg-mist p-1">
            {tabBtn('new', 'New session')}
            {tabBtn('join', 'Join session')}
          </div>

          {tab === 'new' ? (
            <div className="flex flex-col gap-3">
              {custom ? (
                <>
                  <label htmlFor={ids.nroom} className="flex flex-col gap-1">
                    <span className="text-[12.5px] font-medium text-ink-2">Session ID</span>
                    <input
                      id={ids.nroom}
                      value={newRoom}
                      onChange={(e) => setNewRoom(e.target.value)}
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      translate="no"
                      aria-describedby={err ? ids.err : undefined}
                      className={cn(inputCls, 'font-mono')}
                    />
                  </label>
                  <label htmlFor={ids.nkey} className="flex flex-col gap-1">
                    <span className="text-[12.5px] font-medium text-ink-2">Passcode</span>
                    <input
                      id={ids.nkey}
                      value={newKey}
                      onChange={(e) => setNewKey(e.target.value)}
                      autoComplete="off"
                      autoCapitalize="characters"
                      spellCheck={false}
                      translate="no"
                      className={cn(inputCls, 'font-mono')}
                    />
                    <span className="text-[12.5px] text-ink-2">At least 8 mixed letters and digits.</span>
                  </label>
                </>
              ) : (
                <>
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="text-[12.5px] font-medium text-ink-2">Session ID</span>
                    <span className="truncate rounded-[14px] bg-mist px-4 py-2.5 font-mono text-[16px] font-medium" translate="no">
                      {newRoom}
                    </span>
                  </div>
                  <div className="flex flex-col gap-1">
                    <span className="text-[12.5px] font-medium text-ink-2">Passcode</span>
                    <span className="rounded-[14px] bg-mist px-4 py-2.5 font-mono text-[16px] font-medium tracking-[0.06em]" translate="no">
                      {displayPasscode(newKey)}
                    </span>
                  </div>
                </>
              )}
              <div className="grid grid-cols-2 gap-2">
                <Button type="button" variant="ghost" onClick={reroll} disabled={busy} className="h-10 rounded-full text-[14px]">
                  <RotateCw aria-hidden /> New codes
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  aria-pressed={custom}
                  disabled={busy}
                  className="h-10 rounded-full text-[14px]"
                  onClick={() => {
                    if (custom) reroll()
                    else {
                      setNewRoom('')
                      setNewKey('')
                    }
                    setCustom(!custom)
                    setErr(null)
                  }}
                >
                  <PencilLine aria-hidden /> {custom ? 'Generated codes' : 'Choose my own'}
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {canScan && !scanning && (
                <Button type="button" variant="outline" onClick={() => setScanning(true)} className="h-11 rounded-full">
                  <ScanLine aria-hidden /> Scan QR code
                </Button>
              )}
              {scanning && (
                <Suspense
                  fallback={
                    <div className="grid aspect-square place-items-center rounded-[20px] bg-mist text-ink-2">
                      <Loader2 className="animate-spin" aria-label="Starting camera…" />
                    </div>
                  }
                >
                  <QrScanner onResult={onScanned} />
                  <Button type="button" variant="ghost" onClick={() => setScanning(false)}>
                    Type the codes instead
                  </Button>
                </Suspense>
              )}
              <label htmlFor={ids.room} className="flex flex-col gap-1">
                <span className="text-[12.5px] font-medium text-ink-2">Session ID or join link</span>
                <input
                  id={ids.room}
                  value={joinRoom}
                  onChange={(e) => onRoomChange(e.target.value)}
                  placeholder="amber-falcon-042…"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-describedby={err ? ids.err : undefined}
                  className={inputCls}
                />
              </label>
              <label htmlFor={ids.key} className="flex flex-col gap-1">
                <span className="text-[12.5px] font-medium text-ink-2">Passcode</span>
                <input
                  id={ids.key}
                  value={joinKey}
                  onChange={(e) => setJoinKey(e.target.value)}
                  placeholder="XXXX-XXXX-XXXX"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  className={cn(inputCls, 'font-mono')}
                />
              </label>
            </div>
          )}

          {err && (
            <p id={ids.err} role="alert" className="text-[13.5px] text-danger">
              {err}
            </p>
          )}

          <Button type="submit" disabled={busy} className="h-11 rounded-full text-[15px] font-semibold">
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Plus aria-hidden />}
            {busy ? 'Opening session…' : tab === 'new' ? 'Start session' : 'Join session'}
          </Button>
        </form>
      )}
    </Sheet>
  )
}
