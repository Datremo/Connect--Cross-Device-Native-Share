import { useEffect, useState } from 'react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { Check, Copy, Download, Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { useController, useSession } from '../lib/session/store'
import { canWriteImage, writeImage } from '../lib/transfers/clipboard'
import { formatBytes } from '../lib/util/format'
import { fileKey } from '../lib/util/ids'
import { objectUrlFor, revokeObjectUrl } from '../lib/util/objectUrls'
import { useSaveFile } from './fileActions'
import type { PreviewTarget } from './sessionUi'
import { Button } from './ui/button'
import { Hint, haptic } from './kit'
import { useCopied } from './useBlob'

type Content =
  | { kind: 'image' | 'video' | 'audio' | 'pdf'; url: string }
  | { kind: 'text'; text: string }
  | { kind: 'none' }

export default function Lightbox({ target, onClose }: { target: PreviewTarget; onClose: () => void }) {
  const c = useController()
  const s = useSession()
  const item = s.items.find((i) => i.meta.id === target.itemId)
  const file = item?.files[target.idx]
  const [content, setContent] = useState<Content | null>(null)
  const [open, setOpen] = useState(true)
  const [copied, markCopied] = useCopied()
  const [imgCopy] = useState(canWriteImage)
  const save = useSaveFile()

  useEffect(() => {
    if (!file) return
    let alive = true
    const type = file.entry.type
    void c
      .ensureBlob(target.itemId, target.idx)
      .then(async (blob) => {
        if (!alive) return
        const key = fileKey(target.itemId, target.idx)
        if (type.startsWith('image/')) setContent({ kind: 'image', url: objectUrlFor(key, blob) })
        // media gets its own URL, revoked when the preview closes (cards keep theirs)
        else if (type.startsWith('video/')) setContent({ kind: 'video', url: objectUrlFor(`${key}:media`, blob) })
        else if (type.startsWith('audio/')) setContent({ kind: 'audio', url: objectUrlFor(`${key}:media`, blob) })
        // re-typed so the browser can only ever treat it as a PDF
        else if (type === 'application/pdf') setContent({ kind: 'pdf', url: objectUrlFor(`${key}:pdf`, new Blob([blob], { type: 'application/pdf' })) })
        else {
          const text = await blob.slice(0, 2 * 1024 * 1024).text()
          if (alive) setContent({ kind: 'text', text })
        }
      })
      .catch(() => alive && setContent({ kind: 'none' }))
    return () => {
      alive = false
    }
  }, [c, file, target.itemId, target.idx])

  useEffect(() => () => revokeObjectUrl(`${fileKey(target.itemId, target.idx)}:media`), [target.itemId, target.idx])

  if (!item || !file) return null

  const copyImage = async () => {
    try {
      await writeImage(await c.ensureBlob(target.itemId, target.idx))
      markCopied()
      haptic()
      c.markReceipt(target.itemId, 'copied')
      toast.success('Image copied', { id: 'copied', duration: 1400 })
    } catch {
      toast.error('This browser can’t copy images. Use Save instead.')
    }
  }

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o)
        if (!o) setTimeout(onClose, 160) // let the exit animation play
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-[rgb(15_23_42/0.45)] backdrop-blur-[3px] data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="fixed inset-0 z-50 flex flex-col bg-canvas outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-[0.96] data-open:duration-[420ms] data-open:ease-spring data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-[0.97] data-closed:duration-150 md:inset-6 md:m-auto md:h-fit md:max-h-[calc(100dvh-3rem)] md:max-w-5xl md:rounded-[24px] md:bg-surface md:shadow-float md:ring-1 md:ring-hairline"
        >
          <div className="flex shrink-0 items-center gap-2 border-b border-hairline px-3 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 md:px-4 md:pt-2">
            <div className="min-w-0 flex-1 pl-1">
              <DialogPrimitive.Title className="truncate text-[15px] font-semibold" translate="no">
                {file.entry.path}
              </DialogPrimitive.Title>
              <div className="tabular truncate text-[12.5px] text-ink-2">
                {formatBytes(file.entry.size)}, from {item.fromSelf ? 'you' : item.meta.from.label}
              </div>
            </div>
            {content?.kind === 'image' && imgCopy && (
              <Button variant={copied ? 'default' : 'tonal'} size="sm" onClick={() => void copyImage()}>
                {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
                <span className="hidden sm:inline">{copied ? 'Copied' : 'Copy image'}</span>
              </Button>
            )}
            <Button
              size="sm"
              onClick={() => void save(target.itemId, target.idx, file.entry.name)}
            >
              <Download aria-hidden /> Save
            </Button>
            <Hint label="Close (Esc)">
              <DialogPrimitive.Close asChild>
                <Button variant="ghost" size="icon" aria-label="Close preview">
                  <X aria-hidden />
                </Button>
              </DialogPrimitive.Close>
            </Hint>
          </div>
          <div className="grid min-h-0 flex-1 place-items-center overflow-auto overscroll-contain p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:min-h-[320px] md:p-5">
            {!content && <Loader2 className="animate-spin text-ink-3" aria-label="Loading preview…" />}
            {content?.kind === 'image' && (
              <img src={content.url} alt={file.entry.name} className="max-h-[calc(100dvh-9rem)] max-w-full rounded-[14px] object-contain" />
            )}
            {content?.kind === 'video' && <video src={content.url} controls playsInline preload="metadata" className="max-h-[calc(100dvh-9rem)] max-w-full rounded-[14px]" />}
            {content?.kind === 'audio' && <audio src={content.url} controls preload="metadata" className="w-full max-w-lg" />}
            {content?.kind === 'pdf' && (
              <iframe src={content.url} title={file.entry.name} className="h-[calc(100dvh-9rem)] w-full rounded-[14px] bg-white ring-1 ring-hairline" />
            )}
            {content?.kind === 'text' && (
              <pre
                translate="no"
                className="h-full max-h-[calc(100dvh-9rem)] w-full overflow-auto rounded-[14px] bg-mist p-4 font-mono text-[13px] leading-relaxed whitespace-pre-wrap text-ink"
              >
                {content.text}
              </pre>
            )}
            {content?.kind === 'none' && <p className="text-[14px] text-ink-2">This file isn’t on this device yet. Fetch it from its card first.</p>}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
