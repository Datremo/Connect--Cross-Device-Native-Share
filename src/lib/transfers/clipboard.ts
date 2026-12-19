import { nameClipboardFile } from './ingest'

export interface ClipboardRead {
  text?: string
  files: File[]
}

export const canReadClipboard = (): boolean =>
  typeof navigator !== 'undefined' && !!navigator.clipboard && ('read' in navigator.clipboard || 'readText' in navigator.clipboard)

/**
 * Reads the OS clipboard (needs focus + a user gesture or granted permission).
 * Prefers rich read() for screenshots; falls back to readText().
 */
export async function readClipboard(): Promise<ClipboardRead> {
  const clip = navigator.clipboard
  if (!clip) throw new ClipboardUnavailableError()
  if (typeof clip.read === 'function') {
    try {
      const items = await clip.read()
      const files: File[] = []
      let text: string | undefined
      for (const item of items) {
        const img = item.types.find((t) => t.startsWith('image/'))
        if (img) {
          const blob = await item.getType(img)
          files.push(nameClipboardFile(new File([blob], 'image.png', { type: img })))
          continue
        }
        if (item.types.includes('text/plain') && text === undefined) {
          text = await (await item.getType('text/plain')).text()
        }
      }
      if (files.length || text) return { files, text }
    } catch (e) {
      if (e instanceof DOMException && e.name === 'NotAllowedError' && typeof clip.readText !== 'function') throw e
      // Firefox / older engines: read() unsupported for some types → try text
    }
  }
  if (typeof clip.readText === 'function') {
    const text = await clip.readText()
    return { text, files: [] }
  }
  throw new ClipboardUnavailableError()
}

export class ClipboardUnavailableError extends Error {
  constructor() {
    super('Clipboard access is not available in this browser.')
  }
}

/* ------------------------------------------------------------------ echo guard */

/**
 * Fingerprints of what Connect itself put on the OS clipboard (Copy on a card, the
 * lightbox, …) during this page's life, plus the last clipboard content the
 * auto-send watcher has seen. The watcher skips both, so copying an item never
 * re-posts it as a new card. In memory only; cleared when the session ends.
 */
const lastAppClipboardHashes = new Set<string>()
let lastSeenClipboardHash: string | null = null

/** Same text however the OS hands it back: line endings, Unicode form and outer whitespace normalised. */
export const normalizeClipText = (t: string): string => t.replace(/\r\n?/g, '\n').normalize('NFC').trim()

const hex = (buf: ArrayBuffer): string => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('')

export async function textFingerprint(text: string): Promise<string> {
  return `t:${hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalizeClipText(text))))}`
}

/**
 * Pixel fingerprint: copying converts images to PNG and the OS may re-encode them,
 * so the bytes differ but the pixels do not. Hashes a 32×32 RGBA thumbnail.
 */
export async function imageFingerprint(blob: Blob): Promise<string> {
  try {
    const bmp = await createImageBitmap(blob)
    try {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 32
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) throw new Error('no 2d context')
      ctx.drawImage(bmp, 0, 0, 32, 32)
      const px = ctx.getImageData(0, 0, 32, 32).data
      return `i:${bmp.width}x${bmp.height}:${hex(await crypto.subtle.digest('SHA-256', px))}`
    } finally {
      bmp.close()
    }
  } catch {
    return `b:${blob.type}:${blob.size}`
  }
}

/** One fingerprint for a whole clipboard read, or null when it is empty. */
export async function clipFingerprint(r: ClipboardRead): Promise<string | null> {
  if (r.files.length) {
    const parts = await Promise.all(r.files.map((f) => (f.type.startsWith('image/') ? imageFingerprint(f) : Promise.resolve(`f:${f.type}:${f.size}`))))
    return parts.join('|')
  }
  return r.text?.trim() ? textFingerprint(r.text) : null
}

export function markAppClipboard(fp: string): void {
  lastAppClipboardHashes.add(fp)
  lastSeenClipboardHash = fp
  if (lastAppClipboardHashes.size > 256) lastAppClipboardHashes.delete(lastAppClipboardHashes.values().next().value!)
}

export const isAppClipboard = (fp: string): boolean => lastAppClipboardHashes.has(fp)
export const lastSeenClipboard = (): string | null => lastSeenClipboardHash
export const setLastSeenClipboard = (fp: string | null): void => {
  lastSeenClipboardHash = fp
}
/** Text the user copied natively (Ctrl+C) from inside Connect: guarded like our own writes. */
export function markCopiedText(text: string): void {
  if (text.trim()) void textFingerprint(text).then(markAppClipboard, () => undefined)
}

export function forgetAppClipboard(): void {
  lastAppClipboardHashes.clear()
  lastSeenClipboardHash = null
}

export async function writeText(text: string): Promise<void> {
  // fingerprinted alongside the write (awaiting first could cost Safari its user activation)
  const fp = textFingerprint(text)
  fp.catch(() => undefined)
  await writeTextRaw(text)
  markAppClipboard(await fp)
}

async function writeTextRaw(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    // Fallback for non-secure contexts / older WebViews
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    ta.remove()
    if (!ok) throw new Error('copy failed')
  }
}

export function canWriteImage(): boolean {
  if (typeof ClipboardItem === 'undefined' || typeof navigator.clipboard?.write !== 'function') return false
  const supports = (ClipboardItem as unknown as { supports?: (t: string) => boolean }).supports
  return typeof supports === 'function' ? supports('image/png') : true
}

/** Browsers reliably accept only image/png on the clipboard; convert anything else. */
async function toPng(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png') return blob
  const bmp = await createImageBitmap(blob)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = bmp.width
    canvas.height = bmp.height
    canvas.getContext('2d')?.drawImage(bmp, 0, 0)
    return await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('encode failed'))), 'image/png'))
  } finally {
    bmp.close()
  }
}

export async function writeImage(blob: Blob): Promise<void> {
  const fp = imageFingerprint(blob)
  fp.catch(() => undefined)
  // Passing a Promise keeps Safari's user-activation window open during conversion.
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': toPng(blob) })])
  markAppClipboard(await fp)
}

/** What to tell the user when an image could not go onto the clipboard. */
export function imageCopyError(e: unknown): string {
  return (e as Error)?.name === 'NotAllowedError'
    ? 'Clipboard access was blocked here. Allow it for this site, or use Save.'
    : 'This browser can’t copy images. Use Save instead.'
}
