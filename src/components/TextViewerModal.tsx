import { useEffect, useRef, useState } from 'react'
import { Check, Copy, TextCursorInput, Type } from 'lucide-react'
import { toast } from 'sonner'
import { useController, useSession } from '../lib/session/store'
import { markCopiedText, writeText } from '../lib/transfers/clipboard'
import { pluralize } from '../lib/util/format'
import { Button } from './ui/button'
import { Sheet, cn, haptic } from './kit'

/**
 * Full text of one card, selectable word by word (mouse, Shift+arrows, Android touch
 * handles). "Copy selected" copies just the highlighted part, "Copy all" the whole text.
 * Every copy, including Ctrl+C, is fingerprinted for the clipboard echo guard (so
 * Auto-send never posts it back) and leaves a "copied" receipt for the other devices.
 */
export default function TextViewerModal({ itemId, onClose }: { itemId: string; onClose: () => void }) {
  const c = useController()
  const s = useSession()
  const item = s.items.find((i) => i.meta.id === itemId)
  const text = item?.meta.text ?? ''
  const [open, setOpen] = useState(true)
  const [mono, setMono] = useState(item?.meta.textFormat === 'code')
  const [selected, setSelected] = useState('')
  const [copied, setCopied] = useState<'all' | 'part' | null>(null)
  const body = useRef<HTMLDivElement>(null)
  // captured on pointer down: on touch screens tapping a button can collapse the selection first
  const pending = useRef('')

  // the item was deleted (or the session wiped) while open
  useEffect(() => {
    if (!item) onClose()
  }, [item, onClose])

  /** Selected text inside the viewer only (a selection elsewhere on the page doesn't count). */
  const current = (): string => {
    const sel = document.getSelection()
    const el = body.current
    if (!sel || sel.isCollapsed || !el || sel.rangeCount === 0) return ''
    const r = sel.getRangeAt(0)
    return el.contains(r.commonAncestorContainer) ? sel.toString() : ''
  }

  useEffect(() => {
    const onSel = () => setSelected(current())
    document.addEventListener('selectionchange', onSel)
    return () => document.removeEventListener('selectionchange', onSel)
  }, [])

  const done = (what: 'all' | 'part') => {
    setCopied(what)
    haptic()
    c.markReceipt(itemId, 'copied')
    setTimeout(() => setCopied((v) => (v === what ? null : v)), 1400)
  }

  const copyAll = async () => {
    try {
      await writeText(text)
      done('all')
      toast.success('Copied', { id: 'copied', duration: 1400 })
    } catch {
      toast.error('Couldn’t copy. Select the text and press Ctrl+C.')
    }
  }

  const copySelected = async () => {
    const part = pending.current || current() || selected
    pending.current = ''
    if (!part) {
      toast('Select some words first', { id: 'select-first', description: 'Drag across the text, or press and hold on a phone.' })
      return
    }
    try {
      await writeText(part)
      done('part')
      toast.success(`Copied ${pluralize(part.length, 'character')}`, { id: 'copied', duration: 1400 })
    } catch {
      toast.error('Couldn’t copy. Press Ctrl+C instead.')
    }
  }

  // native Ctrl+C / long-press Copy inside the viewer: let the browser copy, then guard and record it
  const onCopy = () => {
    const part = current()
    if (!part) return
    markCopiedText(part)
    done('part')
  }

  const close = (o: boolean) => {
    setOpen(o)
    if (!o) setTimeout(onClose, 250) // after the close animation
  }

  const lines = text.split('\n').length
  const hasSel = selected.length > 0

  return (
    <Sheet
      open={open}
      onOpenChange={close}
      size="xl"
      title={item ? `Text from ${item.fromLabel}` : 'Text'}
      description={`${pluralize(text.length, 'character')} · ${pluralize(lines, 'line')} · select any part to copy just that`}
      footer={
        <div className="flex w-full flex-wrap items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setMono((v) => !v)}
            aria-pressed={mono}
            className="mr-auto h-9 rounded-full px-3 text-[13px] text-ink-2"
          >
            {mono ? <Type aria-hidden /> : <TextCursorInput aria-hidden />}
            {mono ? 'Regular font' : 'Monospace'}
          </Button>
          <Button
            variant="outline"
            onMouseDown={(e) => e.preventDefault()} // keep the highlight when clicking on desktop
            onPointerDown={() => {
              pending.current = current()
            }}
            onClick={() => void copySelected()}
            aria-disabled={!hasSel}
            className={cn('h-10 rounded-full px-4 text-[14px] font-semibold', !hasSel && 'text-ink-3')}
          >
            {copied === 'part' ? <Check aria-hidden /> : <Copy aria-hidden />}
            {copied === 'part' ? 'Copied' : hasSel ? `Copy selected (${selected.length.toLocaleString()} chars)` : 'Copy selected'}
          </Button>
          <Button onClick={() => void copyAll()} className="h-10 rounded-full px-4 text-[14px] font-semibold">
            {copied === 'all' ? <Check aria-hidden /> : <Copy aria-hidden />}
            {copied === 'all' ? 'Copied' : 'Copy all'}
          </Button>
        </div>
      }
    >
      <div
        ref={body}
        data-vaul-no-drag // long-press selection must not drag the drawer
        onCopy={onCopy}
        tabIndex={0}
        aria-label="Full text"
        translate={mono ? 'no' : undefined}
        className={cn(
          'max-h-[min(62vh,640px)] cursor-text overflow-auto rounded-[16px] bg-[#F7F9FE] px-4 py-3.5 break-words whitespace-pre-wrap text-[#111A35] select-text [overflow-wrap:anywhere] ring-1 ring-[#E6ECF8] outline-none focus-visible:ring-2 focus-visible:ring-[#2878F0] selection:bg-[#CFE0FF]',
          mono ? 'font-mono text-[13.5px] leading-[1.7]' : 'text-[15.5px] leading-[1.75]',
        )}
      >
        {text}
      </div>
    </Sheet>
  )
}
