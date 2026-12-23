import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ChevronDown, Hourglass, Monitor, Users, ArrowUp, Camera, ClipboardPaste, FilePlus2, FolderPlus, Images, Loader2, Sparkles, Zap, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { useController, useSession } from '../lib/session/store'
import { canReadClipboard, clipFingerprint, isAppClipboard, lastSeenClipboard, noteClipboard, readClipboard, setLastSeenClipboard } from '../lib/transfers/clipboard'
import { fromDirectoryInput, supportsDirectoryPicker } from '../lib/transfers/ingest'
import { useDispatchIngest } from './dispatch'
import { canScreenshot, captureScreenshot } from '../lib/transfers/screenshot'
import { Button } from './ui/button'
import { Hint, Kbd, Sheet, cn, haptic, useIsMobile } from './kit'
import { LIQUID_CLOSE, LIQUID_OPEN } from './motion'
import { gradientBtn, panel, softBtn } from './look'

const AUTO_KEY = 'cb.autoread'
const isMac = typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.userAgent)
const MOD = isMac ? '⌘' : 'Ctrl'

export function Composer() {
  const c = useController()
  const s = useSession()
  const mobile = useIsMobile()
  const dispatch = useDispatchIngest()
  const shotSupported = canScreenshot()
  const screenshot = async () => {
    if (disabled) return
    try {
      const file = await captureScreenshot()
      dispatch({ text: undefined, files: [file], folders: [] })
    } catch (e) {
      // closing the browser's picker is a choice, not an error
      if (!(e instanceof DOMException && e.name === 'NotAllowedError')) toast.error('Couldn’t take the screenshot. Try again.')
    }
  }
  // Alt+Shift+S while Connect is in front: pick a screen or window, one frame goes to your devices
  useEffect(() => {
    if (!shotSupported) return
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyS') {
        e.preventDefault()
        void screenshot()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  const [text, setText] = useState('')
  const [reading, setReading] = useState(false)
  const [attachOpen, setAttachOpen] = useState(false)
  const [focused, setFocused] = useState(false)
  const [received, setReceived] = useState(false)
  const [launches, setLaunches] = useState(0)
  const [auto, setAuto] = useState(() => {
    try {
      // a session opened from a link never gets this clipboard until it is turned on in it
      return c.allowsAuto && localStorage.getItem(AUTO_KEY) === '1'
    } catch {
      return false
    }
  })
  const filesRef = useRef<HTMLInputElement>(null)
  const photosRef = useRef<HTMLInputElement>(null)
  const folderRef = useRef<HTMLInputElement>(null)
  const cameraRef = useRef<HTMLInputElement>(null)
  const ta = useRef<HTMLTextAreaElement>(null)
  const [dirSupported] = useState(supportsDirectoryPicker)
  const [clipSupported] = useState(canReadClipboard)
  const disabled = !s.canSend
  const hasText = text.trim().length > 0

  // auto-grow
  useEffect(() => {
    const el = ta.current
    if (!el) return
    const max = mobile ? 132 : 180
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, max)}px`
    el.style.overflowY = el.scrollHeight > max ? 'auto' : 'hidden' // no stray scrollbar until it's needed
  }, [text, mobile])

  const sendText = () => {
    if (!hasText || disabled) return
    dispatch({ text, files: [], folders: [] })
    setText('')
    setLaunches((n) => n + 1)
    haptic()
  }

  // the aura also flares briefly when something is pasted or dropped anywhere
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined
    const flare = () => {
      setReceived(true)
      clearTimeout(t)
      t = setTimeout(() => setReceived(false), 1400)
    }
    window.addEventListener('paste', flare)
    window.addEventListener('drop', flare)
    return () => {
      clearTimeout(t)
      window.removeEventListener('paste', flare)
      window.removeEventListener('drop', flare)
    }
  }, [])
  const auraProps = {
    'data-aura': focused || received ? 'on' : 'off',
    onFocus: () => setFocused(true),
    onBlur: () => setFocused(false),
  } as const

  const pasteAndSend = async () => {
    if (disabled) return
    setReading(true)
    try {
      const r = await readClipboard()
      if (!r.files.length && !r.text?.trim() && !r.photos?.length) {
        toast('Your clipboard is empty')
        return
      }
      noteClipboard(r)
      dispatch({ text: r.text, files: r.files, photos: r.photos, folders: [] })
      haptic()
    } catch (e) {
      const denied = e instanceof DOMException && e.name === 'NotAllowedError'
      toast.error(
        denied
          ? `Clipboard access was denied. Allow it in this site’s settings, or press ${MOD}+V.`
          : `This browser can’t read the clipboard here. Press ${MOD}+V or paste into the box.`,
        // the button press is a fresh user gesture, which is often all the browser wanted
        { id: 'paste-failed', duration: 8000, action: { label: 'Try again', onClick: () => void pasteAndSend() } },
      )
    } finally {
      setReading(false)
    }
  }

  // optional: when the tab regains focus, send whatever is new on the clipboard (desktop).
  // Silently skipped: what it already saw, anything Connect itself copied (Copy on a
  // card), and text that is already in the feed. Otherwise copying an item from the
  // feed would post it again as a new card on the next focus.
  useEffect(() => {
    if (!auto || disabled) return
    let alive = true
    let busy = false // focus can fire twice in a row: one read at a time
    const onFocus = async () => {
      if (busy) return
      busy = true
      try {
        const r = await readClipboard()
        const fp = await clipFingerprint(r)
        if (!alive || !fp || fp === lastSeenClipboard() || isAppClipboard(fp)) return
        setLastSeenClipboard(fp)
        dispatch({ text: r.text, files: r.files, photos: r.photos, folders: [] }, { quiet: true })
      } catch {
        /* no permission or empty: nothing to send */
      } finally {
        busy = false
      }
    }
    const listener = () => void onFocus()
    window.addEventListener('focus', listener)
    return () => {
      alive = false
      window.removeEventListener('focus', listener)
    }
  }, [auto, disabled, dispatch])

  const toggleAuto = async () => {
    const next = !auto
    if (next) {
      try {
        setLastSeenClipboard(await clipFingerprint(await readClipboard())) // baseline: don't resend what's already there
      } catch {
        toast.error('Auto-send needs clipboard permission. Allow it in this site’s settings.')
        return
      }
    }
    setAuto(next)
    if (next) c.allowAuto()
    try {
      localStorage.setItem(AUTO_KEY, next ? '1' : '0')
    } catch {
      /* ignore */
    }
    toast(next ? 'Auto-send is on: new clipboard content is sent when you come back to this tab' : 'Auto-send is off')
  }

  const pick = (ref: React.RefObject<HTMLInputElement | null>) => {
    setAttachOpen(false)
    ref.current?.click()
  }
  const onFiles = (e: ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files
    if (list?.length) dispatch({ files: Array.from(list), folders: [] })
    e.target.value = ''
  }
  const onFolder = (e: ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files
    if (list?.length) dispatch(fromDirectoryInput(list))
    e.target.value = ''
  }

  const textarea = (
    <textarea
      id="composer"
      ref={ta}
      rows={1}
      value={text}
      disabled={disabled}
      name="message"
      autoComplete="off"
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        // Enter sends everywhere; Shift+Enter is a newline.
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
          e.preventDefault()
          sendText()
        }
      }}
      placeholder={disabled ? (s.status === 'ended' ? 'This session has ended' : 'Starting…') : 'Type or paste text, a link or code…'}
      aria-label="Text to send"
      className={cn(
        'min-w-0 flex-1 resize-none bg-transparent leading-[1.45] text-[#111A35] outline-none placeholder:text-[#7C87A1] disabled:cursor-not-allowed',
        mobile ? 'max-h-33 min-h-11 px-0.5 py-2.5 text-[16px]' : 'max-h-45 min-h-[52px] px-1 py-3 text-[17.5px]',
      )}
    />
  )

  const inputs = (
    <>
      <input ref={filesRef} type="file" multiple hidden onChange={onFiles} />
      <input ref={photosRef} type="file" accept="image/*,video/*" multiple hidden onChange={onFiles} />
      <input ref={folderRef} type="file" hidden onChange={onFolder} {...({ webkitdirectory: '', directory: '' } as Record<string, string>)} />
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden onChange={onFiles} />
    </>
  )

  // one chooser for everything that isn't text (phone: drawer, desktop: dialog)
  const attachSheet = (
    <Sheet open={attachOpen} onOpenChange={setAttachOpen} title="Share media" description="Everything goes straight to your other devices.">
      <div className="grid grid-cols-2 gap-2.5 pb-2">
        <AttachTile icon={Images} label="Photos & videos" tone="bg-brand-tint text-brand-ink" onClick={() => pick(photosRef)} />
        {mobile && <AttachTile icon={Camera} label="Take a photo" tone="bg-[#f3e8ff] text-[#7e22ce]" onClick={() => pick(cameraRef)} />}
        <AttachTile icon={FilePlus2} label="Files" tone="bg-[#e0e7ff] text-[#4338ca]" onClick={() => pick(filesRef)} />
        {dirSupported && <AttachTile icon={FolderPlus} label="Folder" tone="bg-[#fef3c7] text-[#a16207]" onClick={() => pick(folderRef)} />}
        {shotSupported && (
          <AttachTile
            icon={Monitor}
            label="Screenshot (Alt+Shift+S)"
            tone="bg-[#dcfce7] text-[#15803d]"
            onClick={() => {
              setAttachOpen(false)
              void screenshot()
            }}
          />
        )}
      </div>
    </Sheet>
  )

  /* ------------------------------------------------------------ phone: inline card */
  if (mobile) {
    return (
      <section aria-label="Send to your devices" className="mb-4">
        <div {...auraProps} className={cn('aura rounded-[24px] p-2.5 backdrop-blur-xl', panel)}>
          <div className="flex rounded-[18px] bg-[#F7F9FF] px-3 ring-1 ring-[#E6ECF8] transition-[box-shadow,background-color] duration-200 focus-within:bg-white focus-within:ring-2 focus-within:ring-[#2878F0]/40">
            {textarea}
          </div>
          <div className="mt-2.5 flex items-center gap-1.5">
            <Button
              onClick={() => void pasteAndSend()}
              disabled={disabled || reading || !clipSupported}
              aria-label="Paste clipboard and send"
              className={cn('h-10 shrink-0 rounded-full px-3.5 text-[14px] font-semibold', gradientBtn)}
            >
              {reading ? <Loader2 className="animate-spin" aria-hidden /> : <ClipboardPaste aria-hidden />}
              Paste
            </Button>
            <Button
              variant="secondary"
              onClick={() => setAttachOpen(true)}
              disabled={disabled}
              aria-label="Share media: photos, videos, files or a folder"
              className={cn('h-10 shrink-0 rounded-full px-3 text-[14px] font-semibold', softBtn)}
            >
              <FilePlus2 aria-hidden className="text-[#2878F0]" /> Share media
            </Button>
            <motion.span className="ml-auto inline-flex" animate={{ scale: hasText ? 1 : 0.9 }} transition={{ type: 'spring', stiffness: 420, damping: 30 }}>
              <Button
                size="icon"
                onClick={sendText}
                disabled={!hasText || disabled}
                aria-label="Send text"
                className={cn('size-11 overflow-hidden rounded-full [&_svg]:size-[21px]!', gradientBtn, 'disabled:opacity-45 disabled:shadow-none')}
              >
                <SendGlyph launches={launches} />
              </Button>
            </motion.span>
          </div>
          {!clipSupported && (
            <div className="mt-2 flex items-center justify-end border-t border-[#E6ECF8] pt-1">
              <SendOptions compact />
            </div>
          )}
          {clipSupported && (
            <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-[#E6ECF8] pt-1">
              <button
                type="button"
                role="switch"
                aria-checked={auto}
                onClick={() => void toggleAuto()}
                disabled={disabled}
                className="inline-flex h-10 shrink-0 items-center gap-2 rounded-full pr-1 pl-1.5 text-[14px] whitespace-nowrap font-semibold text-[#111A35] outline-none transition-[background-color] active:bg-[#F2F5FD] focus-visible:ring-2 focus-visible:ring-[#2878F0] disabled:opacity-50"
              >
                <Sparkles size={17} aria-hidden className={auto ? 'text-[#7A6BFF]' : 'text-[#56627E]'} />
                Auto-send
                <span
                  aria-hidden
                  className={cn(
                    'relative h-[26px] w-[46px] rounded-full transition-[background-color,box-shadow] duration-300',
                    auto ? 'bg-[linear-gradient(90deg,#2878F0,#7A6BFF)] shadow-[0_4px_12px_-4px_rgb(40_120_240/0.6)]' : 'bg-[#DDE3F0]',
                  )}
                >
                  <span
                    className={cn(
                      'absolute top-[3px] left-[3px] size-5 rounded-full bg-white shadow-[0_1px_3px_rgb(17_26_53/0.25)] transition-transform duration-300 ease-spring',
                      auto && 'translate-x-5',
                    )}
                  />
                </span>
              </button>
              <div className="ml-auto">
                <SendOptions compact />
              </div>
              <span className="ml-auto hidden items-center gap-1 border-l border-[#E6ECF8] pl-3 text-[13px] text-[#56627E] pointer-fine:flex" aria-hidden>
                <Kbd>{MOD}</Kbd>
                <Kbd>V</Kbd>
                <span className="ml-1">anywhere</span>
              </span>
            </div>
          )}
        </div>

        {attachSheet}
        {inputs}
      </section>
    )
  }

  /* ------------------------------------------------------------ desktop: floating card */
  return (
    <section aria-label="Send to your devices" className="mb-8">
      <div {...auraProps} className={cn('aura rounded-[28px] p-4 backdrop-blur-xl lg:p-5', panel)}>
        <div className="flex items-start gap-4">
          <span
            aria-hidden
            className="mt-0.5 grid size-[52px] shrink-0 place-items-center rounded-[16px] bg-[linear-gradient(180deg,#F3F6FF,#E3EBFF)] text-[#2878F0] shadow-[inset_0_1px_0_white] ring-1 ring-[#DCE5FA]"
          >
            <Zap size={22} className="fill-[#2878F0]" />
          </span>
          <div className="flex min-w-0 flex-1 border-b border-[#DFE6F7] transition-[border-color] focus-within:border-[#2878F0]/50">{textarea}</div>
          <Hint label={<>Send <Kbd className="h-[18px] border-white/20 bg-white/10 text-white shadow-none">Enter</Kbd></>}>
            <motion.span className="inline-flex" animate={{ scale: hasText ? 1 : 0.92 }} transition={{ type: 'spring', stiffness: 420, damping: 30 }}>
              <Button
                size="icon"
                onClick={sendText}
                disabled={!hasText || disabled}
                aria-label="Send text"
                className={cn('size-[52px] overflow-hidden rounded-full [&_svg]:size-[22px]!', gradientBtn, 'disabled:opacity-45 disabled:shadow-none')}
              >
                <SendGlyph launches={launches} />
              </Button>
            </motion.span>
          </Hint>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2.5 md:pl-[68px]">
          <Hint label={<>Or press <Kbd className="h-[18px] border-white/20 bg-white/10 text-white shadow-none">{MOD}</Kbd> <Kbd className="h-[18px] border-white/20 bg-white/10 text-white shadow-none">V</Kbd> anywhere</>}>
            <Button onClick={() => void pasteAndSend()} disabled={disabled || reading || !clipSupported} className={cn('h-11 rounded-full px-5 text-[14.5px] font-semibold', gradientBtn)}>
              {reading ? <Loader2 className="animate-spin" aria-hidden /> : <ClipboardPaste aria-hidden />}
              {reading ? 'Reading…' : 'Paste clipboard'}
            </Button>
          </Hint>
          <Hint label="Photos, videos, files or a folder. Or drop them anywhere on the page">
            <Button
              variant="secondary"
              onClick={() => setAttachOpen(true)}
              disabled={disabled}
              aria-label="Share media: photos, videos, files or a folder"
              className={cn('h-11 rounded-full px-4.5 text-[14.5px] font-semibold', softBtn)}
            >
              <FilePlus2 aria-hidden className="text-[#2878F0]" /> Share media
            </Button>
          </Hint>
          <div className="ml-auto flex items-center gap-4">
            <span className="hidden items-center gap-1 text-[13px] text-[#56627E] xl:flex" aria-hidden>
              <Kbd>{MOD}</Kbd>
              <Kbd>V</Kbd>
              <span className="ml-1">anywhere</span>
              <span className="mx-2 h-4 w-px bg-[#DFE6F7]" />
              <Kbd>/</Kbd>
              <span className="ml-1">to type</span>
            </span>
            <SendOptions />
            {clipSupported && (
              <Hint label="When you come back to this tab, send whatever is new on your clipboard">
                <button
                  type="button"
                  role="switch"
                  aria-checked={auto}
                  onClick={() => void toggleAuto()}
                  disabled={disabled}
                  className="group/auto inline-flex h-11 items-center gap-2.5 rounded-full pr-1.5 pl-3 text-[14.5px] font-semibold text-[#111A35] outline-none transition-[background-color] hover:bg-[#F2F5FD] focus-visible:ring-2 focus-visible:ring-[#2878F0] disabled:opacity-50"
                >
                  <Sparkles size={17} aria-hidden className={auto ? 'text-[#7A6BFF]' : 'text-[#56627E]'} />
                  Auto-send
                  <span
                    aria-hidden
                    className={cn(
                      'relative h-[26px] w-[46px] rounded-full transition-[background-color,box-shadow] duration-200',
                      auto ? 'bg-[linear-gradient(90deg,#2878F0,#7A6BFF)] shadow-[0_4px_12px_-4px_rgb(40_120_240/0.6)]' : 'bg-[#DDE3F0]',
                    )}
                  >
                    <span
                      className={cn(
                        'absolute top-[3px] left-[3px] size-5 rounded-full bg-white shadow-[0_1px_3px_rgb(17_26_53/0.25)] transition-transform duration-200 ease-out',
                        auto && 'translate-x-5',
                      )}
                    />
                  </span>
                </button>
              </Hint>
            )}
          </div>
        </div>
      </div>
      {attachSheet}
      {inputs}
    </section>
  )
}

function AttachTile({ icon: Icon, label, tone, onClick }: { icon: LucideIcon; label: string; tone: string; onClick: () => void }) {
  return (
    <motion.button
      whileTap={{ scale: 0.97 }}
      onClick={onClick}
      className="flex min-h-26 flex-col items-start justify-between gap-3 rounded-[20px] bg-mist p-4 text-left text-[15px] font-medium text-ink transition-[background-color] active:bg-mist-strong"
    >
      <span className={cn('grid size-11 place-items-center rounded-full', tone)}>
        <Icon size={21} aria-hidden />
      </span>
      {label}
    </motion.button>
  )
}

/** The arrow launches up and out on send, and a fresh one springs back in from below. */
function SendGlyph({ launches }: { launches: number }) {
  return (
    <AnimatePresence mode="popLayout" initial={false}>
      <motion.span
        key={launches}
        className="inline-flex"
        initial={{ y: 18, opacity: 0 }}
        animate={{ y: 0, opacity: 1, transition: { ...LIQUID_OPEN, delay: 0.08 } }}
        exit={{ y: -22, opacity: 0, transition: LIQUID_CLOSE }}
      >
        <ArrowUp aria-hidden />
      </motion.span>
    </AnimatePresence>
  )
}

const TTLS: { label: string; ms: number | null }[] = [
  { label: 'Keep', ms: null },
  { label: '1 min', ms: 60_000 },
  { label: '10 min', ms: 600_000 },
  { label: '1 hour', ms: 3_600_000 },
  { label: '1 day', ms: 86_400_000 },
]

/** Who gets the next items, and whether they delete themselves. Applies until changed. */
function SendOptions({ compact = false }: { compact?: boolean }) {
  const c = useController()
  const s = useSession()
  const others = s.devices.filter((d) => !d.self)
  const to = c.sendOptions.to?.[0] ?? ''
  const ttl = c.sendOptions.ttlMs
  if (compact) {
    const toLabel = others.find((d) => d.userId === to)?.label
    const ttlLabel = TTLS.find((x) => x.ms === ttl && x.ms)?.label
    // phone row: the pills carry an icon and the shortest value, so Auto-send + both fit 360 px
    const pill = 'relative inline-flex h-9 items-center gap-1 rounded-full pr-2 pl-2.5 text-[13px] font-semibold ring-1'
    return (
      <div className="flex items-center gap-1.5">
        <label className={cn(pill, toLabel ? 'bg-[#EAF1FF] text-[#1F63D6] ring-[#C9DAFB]' : 'bg-[#F5F7FC] text-[#34405E] ring-[#E3E9F6]')}>
          <Users size={14} aria-hidden />
          <span className="max-w-[6rem] truncate">{toLabel ?? 'All'}</span>
          <ChevronDown size={14} aria-hidden className="opacity-60" />
          <select
            aria-label="Send to"
            value={toLabel ? to : ''}
            onChange={(e) => c.setSendOptions({ to: e.target.value ? [e.target.value] : null })}
            className="absolute inset-0 cursor-pointer opacity-0"
          >
            <option value="">To everyone</option>
            {others.map((d) => (
              <option key={d.userId} value={d.userId}>
                Only to {d.label}
              </option>
            ))}
          </select>
        </label>
        <label className={cn(pill, ttlLabel ? 'bg-[#FFF5E3] text-[#9A5B00] ring-[#F5DDB0]' : 'bg-[#F5F7FC] text-[#34405E] ring-[#E3E9F6]')}>
          <Hourglass size={13} aria-hidden />
          <span className={ttlLabel ? undefined : 'sr-only'}>{ttlLabel ?? 'Keep'}</span>
          <ChevronDown size={14} aria-hidden className="opacity-60" />
          <select
            aria-label="Delete after"
            value={String(ttl ?? '')}
            onChange={(e) => c.setSendOptions({ ttlMs: e.target.value ? Number(e.target.value) : null })}
            className="absolute inset-0 cursor-pointer opacity-0"
          >
            {TTLS.map((x) => (
              <option key={x.label} value={String(x.ms ?? '')}>
                {x.ms ? `Delete after ${x.label}` : 'Keep until deleted'}
              </option>
            ))}
          </select>
        </label>
      </div>
    )
  }
  const sel =
    'h-9 appearance-none rounded-full bg-[#F2F5FD] pr-7 pl-3 text-[13.5px] font-semibold text-[#111A35] outline-none ring-1 ring-transparent transition-[background-color] hover:bg-[#E9EEFB] focus-visible:ring-2 focus-visible:ring-[#2878F0] pointer-coarse:h-10'
  return (
    <div className="flex items-center gap-2">
      <label className="relative inline-flex items-center">
        <span className="sr-only">Send to</span>
        <select
          value={others.some((d) => d.userId === to) ? to : ''}
          onChange={(e) => c.setSendOptions({ to: e.target.value ? [e.target.value] : null })}
          className={cn(sel, to && 'bg-[#EAF1FF] text-[#1F63D6]')}
        >
          <option value="">To everyone</option>
          {others.map((d) => (
            <option key={d.userId} value={d.userId}>
              Only to {d.label}
            </option>
          ))}
        </select>
        <ChevronDown size={14} aria-hidden className="pointer-events-none absolute right-2.5 text-[#56627E]" />
      </label>
      <label className="relative inline-flex items-center">
        <span className="sr-only">Delete after</span>
        <select
          value={String(ttl ?? '')}
          onChange={(e) => c.setSendOptions({ ttlMs: e.target.value ? Number(e.target.value) : null })}
          className={cn(sel, ttl && 'bg-[#FFF5E3] text-[#9A5B00]')}
        >
          {TTLS.map((t) => (
            <option key={t.label} value={String(t.ms ?? '')}>
              {t.ms ? `Delete after ${t.label}` : 'Keep until deleted'}
            </option>
          ))}
        </select>
        <ChevronDown size={14} aria-hidden className="pointer-events-none absolute right-2.5 text-[#56627E]" />
      </label>
    </div>
  )
}
