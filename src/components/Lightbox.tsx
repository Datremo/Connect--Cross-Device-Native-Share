import { useCallback, useEffect, useState } from 'react'
import { useBackClose } from './backStack'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { Check, ChevronLeft, ChevronRight, Copy, Download, Loader2, Share2, X } from 'lucide-react'
import { toast } from 'sonner'
import { useController, useSession } from '../lib/session/store'
import { canWriteImage, writeImage, imageCopyError } from '../lib/transfers/clipboard'
import { formatBytes } from '../lib/util/format'
import { fileKey } from '../lib/util/ids'
import { objectUrlFor, revokeObjectUrl } from '../lib/util/objectUrls'
import { useSaveFile } from './fileActions'
import type { PreviewTarget } from './sessionUi'
import { Button } from './ui/button'
import { Hint, cn, haptic } from './kit'
import { useBlobUrl, useCopied } from './useBlob'
import type { ItemView } from '../lib/session/controller'
import { ZoomImage } from './ZoomImage'

type Content =
  | { kind: 'image' | 'video' | 'audio' | 'pdf'; url: string }
  | { kind: 'text'; text: string }
  | { kind: 'none' }

/** Web Share with files (Android / iOS share sheet): how a phone hands several photos on at once. */
const canShareFiles = (files: File[]) => {
  try {
    return typeof navigator.share === 'function' && !!navigator.canShare?.({ files })
  } catch {
    return false
  }
}

export default function Lightbox({ target: start, onClose }: { target: PreviewTarget; onClose: () => void }) {
  const c = useController()
  const s = useSession()
  // in an album the preview pages through every photo; `target` is the one on screen
  const [target, setTarget] = useState<PreviewTarget>(start)
  const album = (start.album ?? []).map((id) => s.items.find((i) => i.meta.id === id)).filter((i): i is ItemView => !!i)
  const pos = album.findIndex((i) => i.meta.id === target.itemId)
  const inAlbum = album.length > 1 && pos >= 0
  const go = useCallback(
    (dir: -1 | 1) => {
      if (!inAlbum) return
      const next = album[(pos + dir + album.length) % album.length]!
      setTarget({ itemId: next.meta.id, idx: 0, album: start.album })
    },
    [album, inAlbum, pos, start.album],
  )
  const item = s.items.find((i) => i.meta.id === target.itemId)
  const file = item?.files[target.idx]
  const curKey = fileKey(target.itemId, target.idx)
  // tagged with the file it belongs to, so paging an album never shows the previous photo
  const [loaded, setLoaded] = useState<{ key: string; content: Content } | null>(null)
  const [open, setOpen] = useState(true)
  const [copied, markCopied] = useCopied()
  const [imgCopy] = useState(canWriteImage)
  const save = useSaveFile()

  useEffect(() => {
    if (!inAlbum) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') go(1)
      else if (e.key === 'ArrowLeft') go(-1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [go, inAlbum])

  useEffect(() => {
    if (!file) return
    let alive = true
    const type = file.entry.type
    void c
      .ensureBlob(target.itemId, target.idx)
      .then(async (blob) => {
        if (!alive) return
        const key = fileKey(target.itemId, target.idx)
        const show = (content: Content) => setLoaded({ key, content })
        if (type.startsWith('image/')) show({ kind: 'image', url: objectUrlFor(key, blob) })
        // media gets its own URL, revoked when the preview closes (cards keep theirs)
        else if (type.startsWith('video/')) show({ kind: 'video', url: objectUrlFor(`${key}:media`, blob) })
        else if (type.startsWith('audio/')) show({ kind: 'audio', url: objectUrlFor(`${key}:media`, blob) })
        // re-typed so the browser can only ever treat it as a PDF
        else if (type === 'application/pdf') show({ kind: 'pdf', url: objectUrlFor(`${key}:pdf`, new Blob([blob], { type: 'application/pdf' })) })
        else {
          const text = await blob.slice(0, 2 * 1024 * 1024).text()
          if (alive) show({ kind: 'text', text })
        }
      })
      .catch(() => alive && setLoaded({ key: fileKey(target.itemId, target.idx), content: { kind: 'none' } }))
    return () => {
      alive = false
    }
  }, [c, file, target.itemId, target.idx])

  useEffect(() => () => revokeObjectUrl(`${fileKey(target.itemId, target.idx)}:media`), [target.itemId, target.idx])

  useBackClose(open, () => {
    setOpen(false)
    setTimeout(onClose, 160)
  })

  if (!item || !file) return null
  const content = loaded?.key === curKey ? loaded.content : null

  const ready = album.filter((i) => i.files[0]?.complete)
  const albumFiles = async () =>
    Promise.all(ready.map(async (i) => new File([await c.ensureBlob(i.meta.id, 0)], i.files[0]!.entry.name, { type: i.files[0]!.entry.type })))
  const saveAll = async () => {
    for (const i of ready) await save(i.meta.id, 0, i.files[0]!.entry.name)
  }
  const shareAll = async () => {
    try {
      const files = await albumFiles()
      if (!canShareFiles(files)) return void (await saveAll())
      await navigator.share({ files })
      for (const i of ready) c.markReceipt(i.meta.id, 'saved')
    } catch (e) {
      if ((e as Error)?.name !== 'AbortError') toast.error('Couldn’t share these photos. Use Save all instead.')
    }
  }
  // phones (touch) can hand all photos to another app; elsewhere Save all writes them to disk
  const touch = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches && typeof navigator.share === 'function'

  const copyImage = async () => {
    try {
      await writeImage(await c.ensureBlob(target.itemId, target.idx))
      markCopied()
      haptic()
      c.markReceipt(target.itemId, 'copied')
      toast.success('Image copied', { id: 'copied', duration: 1400 })
    } catch (e) {
      toast.error(imageCopyError(e))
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
                {inAlbum && <span className="font-semibold text-ink">{pos + 1} of {album.length} · </span>}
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
              variant={inAlbum ? 'tonal' : 'default'}
              onClick={() => void save(target.itemId, target.idx, file.entry.name)}
              aria-label={inAlbum ? 'Save this photo' : 'Save'}
            >
              <Download aria-hidden /> <span className={inAlbum ? 'hidden sm:inline' : undefined}>Save</span>
            </Button>
            {inAlbum && ready.length > 1 && (
              <Button size="sm" onClick={() => void (touch ? shareAll() : saveAll())} aria-label={touch ? `Share all ${ready.length} photos` : `Save all ${ready.length} photos`}>
                {touch ? <Share2 aria-hidden /> : <Download aria-hidden />} {touch ? 'Share all' : 'Save all'}
              </Button>
            )}
            <Hint label="Close (Esc)">
              <DialogPrimitive.Close asChild>
                <Button variant="ghost" size="icon" aria-label="Close preview">
                  <X aria-hidden />
                </Button>
              </DialogPrimitive.Close>
            </Hint>
          </div>
          <div
            className={cn(
              'relative grid min-h-0 flex-1 place-items-center overflow-auto overscroll-contain p-3 md:min-h-[320px] md:p-5',
              !inAlbum && 'pb-[max(0.75rem,env(safe-area-inset-bottom))]',
            )}
          >
            {!content && <Loader2 className="animate-spin text-ink-3" aria-label="Loading preview…" />}
            {content?.kind === 'image' && (
              <ZoomImage
                key={content.url}
                src={content.url}
                alt={file.entry.name}
                onSwipe={inAlbum ? go : undefined}
                fitClass={inAlbum ? 'max-h-[calc(100dvh-15rem)] md:max-h-[calc(100dvh-17rem)]' : undefined}
              />
            )}
            {inAlbum && (
              <>
                <NavButton dir={-1} onClick={() => go(-1)} />
                <NavButton dir={1} onClick={() => go(1)} />
              </>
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
            {content?.kind === 'none' &&
              (inAlbum ? (
                <div className="flex flex-col items-center gap-3 text-center">
                  <p className="text-[14px] text-ink-2">This photo isn’t on this device yet.</p>
                  <Button size="sm" onClick={() => void c.fetchItem(target.itemId)} disabled={item.state === 'fetching'}>
                    {item.state === 'fetching' ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />} Fetch photo
                  </Button>
                </div>
              ) : (
                <p className="text-[14px] text-ink-2">This file isn’t on this device yet. Fetch it from its card first.</p>
              ))}
          </div>
          {inAlbum && (
            <div
              role="tablist"
              aria-label="Photos in this album"
              className="no-scrollbar flex shrink-0 gap-2 overflow-x-auto border-t border-hairline px-3 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] md:px-4"
            >
              {album.map((it, i) => (
                <StripThumb key={it.meta.id} item={it} active={i === pos} label={`Photo ${i + 1} of ${album.length}`} onClick={() => setTarget({ itemId: it.meta.id, idx: 0, album: start.album })} />
              ))}
            </div>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

function NavButton({ dir, onClick }: { dir: -1 | 1; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={dir < 0 ? 'Previous photo' : 'Next photo'}
      className={cn(
        'absolute top-1/2 z-10 grid size-11 -translate-y-1/2 place-items-center rounded-full bg-white/90 text-ink shadow-[0_8px_24px_-10px_rgb(17_26_53/0.45)] ring-1 ring-hairline outline-none transition-[background-color] hover:bg-white focus-visible:ring-2 focus-visible:ring-[#2878F0] md:size-12',
        dir < 0 ? 'left-2 md:left-4' : 'right-2 md:right-4',
      )}
    >
      {dir < 0 ? <ChevronLeft size={22} aria-hidden /> : <ChevronRight size={22} aria-hidden />}
    </button>
  )
}

function StripThumb({ item, active, label, onClick }: { item: ItemView; active: boolean; label: string; onClick: () => void }) {
  const f = item.files[0]!
  const url = useBlobUrl(item.meta.id, 0, f.complete)
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      aria-label={label}
      onClick={onClick}
      ref={(el) => {
        if (active) el?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' })
      }}
      className={cn(
        'relative size-14 shrink-0 overflow-hidden rounded-[12px] bg-mist outline-none transition-[box-shadow,opacity] focus-visible:ring-2 focus-visible:ring-[#2878F0] md:size-16',
        active ? 'ring-2 ring-[#2878F0] ring-offset-2 ring-offset-surface' : 'opacity-70 hover:opacity-100',
      )}
    >
      {url ? (
        <img src={url} alt="" className="size-full object-cover" draggable={false} decoding="async" />
      ) : (
        <span className="absolute inset-0 grid place-items-center text-ink-3">
          {item.state === 'fetching' ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <Download size={16} aria-hidden />}
        </span>
      )}
    </button>
  )
}
