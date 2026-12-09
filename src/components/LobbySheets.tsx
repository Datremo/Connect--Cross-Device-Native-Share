import { lazy, Suspense } from 'react'
import { KeyRound, Loader2, Trash2 } from 'lucide-react'
import type { StartError } from '../App'
import type { JoinIntent } from './Lobby'
import { Button } from './ui/button'
import { Sheet } from './kit'

const QrScanner = lazy(() => import('./QrScanner'))

interface Props {
  scanning: boolean
  onScanningChange: (v: boolean) => void
  onScanned: (text: string) => void
  error: StartError | null
  onDismissError: () => void
  onDiscardAndStart: (intent: JoinIntent) => void
  confirmWipe: boolean
  onConfirmWipeChange: (v: boolean) => void
  onWipe: () => void
}

export default function LobbySheets(p: Props) {
  const mismatch = p.error?.kind === 'mismatch' ? p.error : null
  return (
    <>
      <Sheet
        open={p.scanning}
        onOpenChange={p.onScanningChange}
        title="Scan the pairing QR"
        description="Point the camera at the QR code shown on your other device."
        size="md"
      >
        <Suspense
          fallback={
            <div className="grid aspect-square place-items-center rounded-[20px] bg-mist text-ink-2">
              <Loader2 className="animate-spin" aria-label="Starting camera…" />
            </div>
          }
        >
          {p.scanning && <QrScanner onResult={p.onScanned} />}
        </Suspense>
      </Sheet>

      <Sheet
        open={!!mismatch}
        onOpenChange={(o) => !o && p.onDismissError()}
        title="This passcode doesn’t unlock this device’s copy"
        description="This browser still holds encrypted data from a session with this ID. Either the passcode has a typo, or it’s a new session that reuses the ID."
        size="md"
        footer={
          <>
            <Button variant="destructive-soft" onClick={() => mismatch && p.onDiscardAndStart(mismatch.intent)}>
              <Trash2 aria-hidden /> Discard old data and join
            </Button>
            <Button onClick={p.onDismissError} data-autofocus>
              <KeyRound aria-hidden /> Re-enter passcode
            </Button>
          </>
        }
      />

      <Sheet
        open={p.error?.kind === 'other'}
        onOpenChange={(o) => !o && p.onDismissError()}
        title="Couldn’t open the session"
        description={p.error?.kind === 'other' ? p.error.message : undefined}
        size="sm"
        footer={
          <Button onClick={p.onDismissError} data-autofocus>
            Back to codes
          </Button>
        }
      />

      <Sheet
        open={p.confirmWipe}
        onOpenChange={p.onConfirmWipeChange}
        title="Erase all Connect data on this device?"
        description="Removes every cached session, file and device key this browser stored. Sessions running on your other devices aren’t affected."
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => p.onConfirmWipeChange(false)} data-autofocus>
              Cancel
            </Button>
            <Button variant="destructive" onClick={p.onWipe}>
              <Trash2 aria-hidden /> Erase data
            </Button>
          </>
        }
      />
    </>
  )
}
