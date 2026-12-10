import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowUp, Camera, ClipboardPaste, FilePlus2, FolderPlus, Images, Loader2, Sparkles, Zap, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { useSession } from '../lib/session/store'
import { canReadClipboard, clipFingerprint, isAppClipboard, lastSeenClipboard, readClipboard, setLastSeenClipboard } from '../lib/transfers/clipboard'
import { fromDirectoryInput, supportsDirectoryPicker } from '../lib/transfers/ingest'
import { useDispatchIngest } from './dispatch'
import { Button } from './ui/button'
import { Hint, Kbd, Sheet, cn, haptic, useIsMobile } from './kit'
import { LIQUID_CLOSE, LIQUID_OPEN } from './motion'
import { gradientBtn, panel, softBtn } from './look'

const AUTO_KEY = 'cb.autoread'
const isMac = typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.userAgent)
const MOD = isMac ? '⌘' : 'Ctrl'

export function Composer() {
  const s = useSession()
  const mobile = useIsMobile()
  const dispatch = useDispatchIngest()
  const [text, setText] = useState('')
  const [reading, setReading] = useState(false)
  const [attachOpen, setAttachOpen] = useState(false)
  const [focused, setFocused] = useState(false)
  const [received, setReceived] = useState(false)
  const [launches, setLaunches] = useState(0)
  const [auto, setAuto] = useState(() => {
    try {
      return localStorage.getItem(AUTO_KEY) === '1'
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
      if (!r.files.length && !r.text?.trim()) {
        toast('Your clipboard is empty')
        return
      }
      setLastSeenClipboard(await clipFingerprint(r).catch(() => null))
      dispatch({ text: r.text, files: r.files, folders: [] })
      haptic()
    } catch (e) {
      const denied = e instanceof DOMException && e.name === 'NotAllowedError'
      toast.error(
        denied
          ? `Clipboard access was denied. Allow it in this site’s settings, or press ${MOD}+V.`
          : `This browser can’t read the clipboard here. Press ${MOD}+V or paste into the box.`,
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
        dispatch({ text: r.text, files: r.files, folders: [] }, { quiet: true })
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
        // desktop: Enter sends, Shift+Enter is a newline. Touch keyboards keep Enter as newline.
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia('(pointer:fine)').matches) {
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
              aria-label="Add photos, files or a folder"
              className={cn('h-10 shrink-0 rounded-full px-3 text-[14px] font-semibold', softBtn)}
            >
              <FilePlus2 aria-hidden className="text-[#2878F0]" /> Files
            </Button>
            {dirSupported && (
              <Button
                variant="secondary"
                onClick={() => folderRef.current?.click()}
                disabled={disabled}
                className={cn('h-10 shrink-0 rounded-full px-3 text-[14px] font-semibold', softBtn)}
              >
                <FolderPlus aria-hidden className="text-[#2878F0]" /> Folder
              </Button>
            )}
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
          {clipSupported && (
            <div className="mt-2 flex items-center gap-3 border-t border-[#E6ECF8] pt-1">
              <button
                type="button"
                role="switch"
                aria-checked={auto}
                onClick={() => void toggleAuto()}
                disabled={disabled}
                className="inline-flex h-10 items-center gap-2.5 rounded-full pr-1.5 pl-2 text-[14px] font-semibold text-[#111A35] outline-none transition-[background-color] active:bg-[#F2F5FD] focus-visible:ring-2 focus-visible:ring-[#2878F0] disabled:opacity-50"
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
              <span className="ml-auto hidden items-center gap-1 border-l border-[#E6ECF8] pl-3 text-[13px] text-[#56627E] pointer-fine:flex" aria-hidden>
                <Kbd>{MOD}</Kbd>
                <Kbd>V</Kbd>
                <span className="ml-1">anywhere</span>
              </span>
            </div>
          )}
        </div>

        <Sheet open={attachOpen} onOpenChange={setAttachOpen} title="Send to your devices" description="Everything goes straight to your other devices.">
          <div className="grid grid-cols-2 gap-2.5 pb-2">
            <AttachTile icon={Images} label="Photos & videos" tone="bg-brand-tint text-brand-ink" onClick={() => pick(photosRef)} />
            <AttachTile icon={Camera} label="Take a photo" tone="bg-[#f3e8ff] text-[#7e22ce]" onClick={() => pick(cameraRef)} />
            <AttachTile icon={FilePlus2} label="Files" tone="bg-[#e0e7ff] text-[#4338ca]" onClick={() => pick(filesRef)} />
            {dirSupported && <AttachTile icon={FolderPlus} label="Folder" tone="bg-[#fef3c7] text-[#a16207]" onClick={() => pick(folderRef)} />}
          </div>
        </Sheet>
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
          <Hint label="Or drop files anywhere on the page">
            <Button variant="secondary" onClick={() => filesRef.current?.click()} disabled={disabled} className={cn('h-11 rounded-full px-4.5 text-[14.5px] font-semibold', softBtn)}>
              <FilePlus2 aria-hidden className="text-[#2878F0]" /> Files
            </Button>
          </Hint>
          {dirSupported && (
            <Hint label="Or drop a folder anywhere on the page">
              <Button variant="secondary" onClick={() => folderRef.current?.click()} disabled={disabled} className={cn('h-11 rounded-full px-4.5 text-[14.5px] font-semibold', softBtn)}>
                <FolderPlus aria-hidden className="text-[#2878F0]" /> Folder
              </Button>
            </Hint>
          )}
          <div className="ml-auto flex items-center gap-4">
            <span className="hidden items-center gap-1 text-[13px] text-[#56627E] xl:flex" aria-hidden>
              <Kbd>{MOD}</Kbd>
              <Kbd>V</Kbd>
              <span className="ml-1">anywhere</span>
              <span className="mx-2 h-4 w-px bg-[#DFE6F7]" />
              <Kbd>/</Kbd>
              <span className="ml-1">to type</span>
            </span>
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
