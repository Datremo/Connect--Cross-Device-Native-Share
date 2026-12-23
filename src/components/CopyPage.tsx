import { useEffect, useState } from 'react'
import { Check, Copy, Timer } from 'lucide-react'

/** the text is wiped from the page this long after it opens */
const LIFETIME_S = 60

/** Opened by scanning a card's QR on any phone: shows the text and copies it with one tap. */
export function CopyPage({ text: initial }: { text: string }) {
  const [done, setDone] = useState(false)
  const [text, setText] = useState<string | null>(initial)
  const [left, setLeft] = useState(LIFETIME_S)
  // self-destruct: the link was already stripped from the address bar; after a minute the
  // text leaves the page too (back / refresh shows nothing)
  useEffect(() => {
    const t = setInterval(() => {
      setLeft((s) => {
        if (s <= 1) {
          clearInterval(t)
          setText(null)
          return 0
        }
        return s - 1
      })
    }, 1000)
    return () => clearInterval(t)
  }, [])
  const copy = async () => {
    try {
      if (text === null) return
      await navigator.clipboard.writeText(text)
      setDone(true)
      navigator.vibrate?.(10)
    } catch {
      // older browsers: select the text so the user can copy it by hand
      const el = document.getElementById('copy-text')
      if (el) window.getSelection()?.selectAllChildren(el)
    }
  }
  return (
    <main className="grid min-h-dvh place-items-center bg-[#F4F7FB] p-4">
      <div className="flex w-full max-w-md flex-col gap-4 rounded-[28px] bg-white p-6 shadow-[0_24px_60px_-30px_rgb(40_70_160/0.45)] ring-1 ring-[#DFE6F7]">
        <div className="flex items-center gap-2.5">
          <img src="/assets/connect-logo.webp" alt="" width={32} height={32} className="size-8 shrink-0 rounded-[10px]" />
          <span className="text-[15px] font-semibold text-[#111A35]">Text from Connect</span>
        </div>
        {text === null ? (
          <p className="rounded-[16px] bg-[#F5F7FC] p-6 text-center text-[15px] text-[#56627E]">This text has been erased. Ask for a new code if you still need it.</p>
        ) : (
          <>
        <p id="copy-text" className="max-h-[50dvh] overflow-auto rounded-[16px] bg-[#F5F7FC] p-4 text-[16px] leading-relaxed break-words whitespace-pre-wrap text-[#111A35] select-text">
          {text}
        </p>
        <button
          onClick={() => void copy()}
          className="inline-flex h-14 items-center justify-center gap-2 rounded-full bg-[linear-gradient(90deg,#2878F0,#7A6BFF)] text-[17px] font-semibold text-white shadow-[0_10px_24px_-10px_rgb(40_120_240/0.7)] outline-none focus-visible:ring-4 focus-visible:ring-[#2878F0]/30"
        >
          {done ? <Check size={20} aria-hidden /> : <Copy size={20} aria-hidden />} {done ? 'Copied' : 'Copy text'}
        </button>
        <p className="tabular flex items-center justify-center gap-1.5 text-[13px] font-medium text-[#9A5B00]" aria-live="polite">
          <Timer size={14} aria-hidden /> Erased from this page in {left} s
        </p>
          </>
        )}
        <p className="text-center text-[12.5px] text-[#56627E]">The text came inside the QR code. Nothing was sent to a server.</p>
      </div>
    </main>
  )
}
