import { AnimatePresence, motion } from 'motion/react'
import { Check, Copy, Link2, Lock, Share2 } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { toast } from 'sonner'
import { buildJoinLink, displayPasscode } from '../lib/p2p/credentials'
import { useSession } from '../lib/session/store'
import { writeText } from '../lib/transfers/clipboard'
import { Button } from './ui/button'
import { cn, haptic } from './kit'
import { useCopied } from './useBlob'
import { SafetyCode } from './SafetyCode'

/*
 * "Connect another device": one panel shared by the pairing sheet (drawer on
 * phones, dialog on desktop) and the empty-feed card, so both read as one thing.
 * Everything here is lazy-loaded with the QR encoder.
 */

const swap = { initial: { opacity: 0, scale: 0.6 }, animate: { opacity: 1, scale: 1 }, exit: { opacity: 0, scale: 0.6 }, transition: { duration: 0.14 } }

async function copy(value: string, onDone: () => void, what: string): Promise<void> {
  try {
    await writeText(value)
    onDone()
    haptic()
    toast.success(`${what} copied`, { id: 'pair-copy', duration: 1600 })
  } catch {
    toast.error('Couldn’t copy. Select it and copy it yourself.')
  }
}

export default function PairPanel({ layout = 'sheet' }: { layout?: 'sheet' | 'inline' }) {
  const s = useSession()
  const link = buildJoinLink({ room: s.room, key: s.passcode })

  if (layout === 'inline') {
    return (
      <section aria-labelledby="pair-inline-title" className="rounded-[24px] bg-surface shadow-whisper ring-1 ring-hairline">
        <div className="flex flex-col items-center gap-6 p-5 sm:flex-row sm:items-start sm:gap-8 sm:p-7">
          <QrTile link={link} size={168} />
          <div className="flex w-full min-w-0 flex-1 flex-col gap-4">
            <div className="text-center sm:text-left">
              <h2 id="pair-inline-title" className="text-[20px] font-semibold tracking-[-0.015em] text-balance">
                Connect another device
              </h2>
              <p className="mt-1.5 text-[14.5px] leading-relaxed text-pretty text-ink-2">
                Scan with your phone or open the link on your computer. Anything you add now arrives as soon as it connects.
              </p>
            </div>
            <LinkActions link={link} />
            <Credentials room={s.room} passcode={s.passcode} />
          </div>
        </div>
        <footer className="flex flex-col gap-2 border-t border-hairline px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-7">
          <PairStatus />
          <PrivacyNote />
        </footer>
      </section>
    )
  }

  return (
    <div className="flex flex-col gap-5 pb-1">
      <QrTile link={link} size={196} />
      <LinkActions link={link} />
      <Credentials room={s.room} passcode={s.passcode} />
      <SafetyCode />
      <div className="flex flex-col gap-2.5 border-t border-hairline pt-4">
        <PairStatus />
        <PrivacyNote />
      </div>
    </div>
  )
}

/** Hero QR: ink on pure white with a generous quiet zone, so any camera locks on. */
function QrTile({ link, size }: { link: string; size: number }) {
  return (
    <div className="mx-auto shrink-0 rounded-[20px] bg-white p-5 shadow-lift ring-1 ring-hairline">
      <QRCodeSVG
        value={link}
        size={size}
        level="M"
        bgColor="#ffffff"
        fgColor="#0f172a"
        marginSize={0}
        style={{ width: size, height: size }}
        title="QR code with the private join link"
      />
    </div>
  )
}

function LinkActions({ link }: { link: string }) {
  const [copied, markCopied] = useCopied()
  const canShare = typeof navigator.share === 'function'
  return (
    <div className="flex w-full gap-2">
      <Button
        size="lg"
        className={cn('min-w-0 flex-1 px-5', copied && 'bg-live-ink text-white shadow-none hover:bg-live-ink active:bg-live-ink')}
        onClick={() => void copy(link, markCopied, 'Link')}
        data-autofocus
      >
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span key={copied ? 'done' : 'idle'} {...swap} className="inline-flex">
            {copied ? <Check strokeWidth={2.6} aria-hidden /> : <Link2 aria-hidden />}
          </motion.span>
        </AnimatePresence>
        <span aria-live="polite">{copied ? 'Link copied' : 'Copy private link'}</span>
      </Button>
      {canShare && (
        <Button
          variant="tonal"
          size="lg"
          className="px-5"
          onClick={() => void navigator.share({ title: 'Join my Connect session', url: link }).catch(() => undefined)}
        >
          <Share2 aria-hidden /> Share
        </Button>
      )}
    </div>
  )
}

function Credentials({ room, passcode }: { room: string; passcode: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-[18px] bg-mist p-1.5" role="group" aria-label="Session ID and passcode">
      <CopyRow label="Session ID" value={room} />
      <CopyRow label="Passcode" value={displayPasscode(passcode)} spaced />
    </div>
  )
}

/** One tap-to-copy surface per credential: the whole row is the target. */
function CopyRow({ label, value, spaced }: { label: string; value: string; spaced?: boolean }) {
  const [copied, markCopied] = useCopied()
  return (
    <button
      type="button"
      onClick={() => void copy(value, markCopied, label)}
      className={cn(
        'group flex min-h-[44px] w-full items-center gap-3 rounded-[13px] px-3.5 py-2 text-left transition-[background-color,box-shadow] duration-150',
        'hover:bg-surface hover:shadow-whisper active:bg-surface',
        copied && 'bg-surface shadow-whisper',
      )}
      aria-label={`${label} ${value}. Copy`}
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-[12.5px] leading-tight text-ink-2">{label}</span>
        <span
          translate="no"
          className={cn('truncate font-mono text-[16px] leading-snug font-medium whitespace-nowrap text-ink', spaced && 'tracking-[0.06em]')}
        >
          {value}
        </span>
      </span>
      <span
        aria-hidden
        className={cn(
          'grid size-8 shrink-0 place-items-center rounded-full transition-[background-color,color] duration-150',
          copied ? 'bg-brand text-white' : 'text-ink-2 group-hover:bg-mist group-hover:text-ink',
        )}
      >
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span key={copied ? 'done' : 'idle'} {...swap} className="inline-flex">
            {copied ? <Check size={15} strokeWidth={2.6} /> : <Copy size={15} />}
          </motion.span>
        </AnimatePresence>
      </span>
    </button>
  )
}

const list = new Intl.ListFormat(undefined, { style: 'long', type: 'conjunction' })

function PairStatus() {
  const s = useSession()
  const remote = s.devices.filter((d) => !d.self)
  const live = remote.length > 0
  const reconnecting = !live && s.status === 'reconnecting'
  return (
    <div role="status" aria-live="polite" className="flex min-w-0 items-center gap-2.5 text-[13.5px]">
      {live ? (
        <span className="size-2.5 shrink-0 animate-live-ring rounded-full bg-live" aria-hidden />
      ) : (
        <span className="relative flex size-2.5 shrink-0" aria-hidden>
          <span className={cn('absolute inset-0 animate-ping rounded-full opacity-60', reconnecting ? 'bg-caution-dot' : 'bg-brand')} />
          <span className={cn('relative size-2.5 rounded-full', reconnecting ? 'bg-caution-dot' : 'bg-brand')} />
        </span>
      )}
      {live ? (
        <span className="min-w-0 truncate text-ink-2">
          <span className="tabular font-medium text-live-ink">{remote.length + 1} devices connected</span>
          <span translate="no">: {list.format([...remote.map((d) => d.label), 'this device'])}</span>
        </span>
      ) : (
        <span className="text-ink-2">{reconnecting ? 'Reconnecting…' : 'Waiting for another device to join…'}</span>
      )}
    </div>
  )
}

function PrivacyNote() {
  return (
    <p className="flex items-start gap-2 text-[12.5px] leading-relaxed text-ink-2">
      <Lock size={13} className="mt-[3px] shrink-0" aria-hidden />
      <span>
        Credentials stay in the <code className="rounded bg-mist px-1 font-mono text-[12px] text-ink">#</code> link fragment and never touch a
        server.
      </span>
    </p>
  )
}
