import { useEffect, useState } from 'react'
import { CircleSlash, KeyRound, Loader2, PencilLine, SearchX, type LucideIcon } from 'lucide-react'
import { useController, useSession } from '../lib/session/store'
import type { JoiningView } from '../lib/session/controller'
import { Button } from './ui/button'
import { cn } from './kit'
import { gradientBtn, panel, softBtn } from './look'

/** No device answered for this long: say so instead of looking connected. */
const NOT_FOUND_MS = 15_000

/**
 * Shown after Join until a device that has the session answers. There is no server to ask
 * whether a session exists, so an unknown ID or a wrong passcode used to open an empty
 * session that looked real. Nothing can be sent from here.
 */
export function JoinGate({ joining }: { joining: JoiningView }) {
  const c = useController()
  const s = useSession()
  const [late, setLate] = useState(() => Date.now() - joining.since >= NOT_FOUND_MS)
  useEffect(() => {
    if (late) return
    const t = setTimeout(() => setLate(true), Math.max(0, joining.since + NOT_FOUND_MS - Date.now()))
    return () => clearTimeout(t)
  }, [late, joining.since])

  const offline = s.status === 'offline'
  const state: { icon: LucideIcon | null; title: string; text: string } = joining.ended
    ? { icon: CircleSlash, title: 'This session has ended', text: 'It was ended and wiped on every device. Ask for new codes, or start a new session.' }
    : joining.wrongPasscode
      ? { icon: KeyRound, title: 'That passcode doesn’t match', text: 'A device is in this session, but with a different passcode. Check it on the other device and try again.' }
      : offline
        ? { icon: SearchX, title: 'You’re offline', text: 'Connect to the internet to join. This continues by itself.' }
        : late
          ? {
              icon: SearchX,
              title: 'No device found in this session',
              text: 'The Session ID or passcode may have a typo, the session may be over, or Connect isn’t open on the other device. Still looking: it opens by itself when a device answers.',
            }
          : { icon: null, title: 'Looking for the session…', text: 'Waiting for a device that has it open to answer.' }
  const Icon = state.icon
  const settled = !!Icon

  return (
    <section className="grid min-h-[56dvh] place-items-center">
      <div className={cn('flex w-full max-w-[460px] flex-col items-center gap-4 rounded-[28px] p-7 text-center sm:p-9', panel)}>
        <span className="grid size-14 place-items-center rounded-[18px] bg-[#EAF1FF] text-[#2878F0]">
          {Icon ? <Icon size={26} aria-hidden /> : <Loader2 size={26} className="animate-spin" aria-hidden />}
        </span>
        <div role="status" aria-live="polite" className="flex flex-col gap-2">
          <h1 className="text-[21px] leading-tight font-bold tracking-[-0.02em] text-balance text-[#111A35]">{state.title}</h1>
          <p className="font-mono text-[14px] break-all text-[#34405E]" translate="no">
            {s.room}
          </p>
          <p className="text-[14.5px] leading-relaxed text-pretty text-[#56627E]">{state.text}</p>
        </div>
        <div className="mt-1 flex w-full flex-col gap-2 sm:flex-row sm:justify-center">
          <Button className={cn('h-11 rounded-full px-5 text-[14.5px] font-semibold', settled ? gradientBtn : softBtn)} variant={settled ? 'default' : 'secondary'} onClick={() => void c.giveUpJoin()}>
            <PencilLine aria-hidden /> {settled ? 'Check the codes' : 'Cancel'}
          </Button>
          {settled && !joining.wrongPasscode && !offline && (
            <Button variant="secondary" className={cn('h-11 rounded-full px-5 text-[14.5px] font-semibold', softBtn)} onClick={() => c.openAnyway()}>
              Start a session with these codes
            </Button>
          )}
        </div>
      </div>
    </section>
  )
}
