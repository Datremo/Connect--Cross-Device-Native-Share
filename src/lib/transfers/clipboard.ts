import { objectUrlFor, revokeObjectUrl } from '../util/objectUrls'
import { pickClipboard } from './ingest'

export interface ClipboardRead {
  text?: string
  files: File[]
  /** photos of copied web content, still to be fetched (see resolvePhotos) */
  photos?: string[]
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
      const files: File[] = []
      let plain = ''
      let html = ''
      // one format that can't be read (common right after copying) must not lose the others
      const get = (item: ClipboardItem, type: string) => (item.types.includes(type) ? item.getType(type).catch(() => null) : Promise.resolve(null))
      for (const item of await clip.read()) {
        const img = item.types.find((t) => t.startsWith('image/'))
        const [blob, p, h] = await Promise.all([img ? get(item, img) : null, get(item, 'text/plain'), get(item, 'text/html')])
        if (blob?.size) files.push(new File([blob], 'image.png', { type: img! }))
        if (p && !plain) plain = await p.text()
        if (h && !html) html = await h.text()
      }
      const r = pickClipboard(files, plain, html)
      if (r.files.length || r.text || r.photos?.length) return { files: r.files, text: r.text, photos: r.photos }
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
  if (r.photos?.length) return textFingerprint(r.photos.join('\n'))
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
/** The user pasted this by hand: Auto-send must not post it again on the next focus. */
export function noteClipboard(r: ClipboardRead): void {
  void clipFingerprint(r).then((fp) => fp && setLastSeenClipboard(fp), () => undefined)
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
  if (/svg/i.test(blob.type)) return svgToPng(blob)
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

/** createImageBitmap can't decode SVG: draw it through an <img> (scripts never run there). */
async function svgToPng(blob: Blob): Promise<Blob> {
  const url = objectUrlFor('clipboard:svg', blob)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const canvas = document.createElement('canvas')
    const k = Math.max(1, 1024 / Math.max(img.naturalWidth || 1024, img.naturalHeight || 1024))
    canvas.width = Math.round((img.naturalWidth || 1024) * k)
    canvas.height = Math.round((img.naturalHeight || 1024) * k)
    canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('encode failed'))), 'image/png'))
  } finally {
    revokeObjectUrl('clipboard:svg')
  }
}

/**
 * Puts an image on the OS clipboard. Takes a promise so the browser's write starts inside
 * the click: loading a photo from the encrypted copy (or another device) first could
 * outlast the few seconds a click counts for, and the copy would be refused.
 */
export async function writeImage(source: Blob | Promise<Blob>): Promise<void> {
  const src = Promise.resolve(source)
  const fp = src.then(imageFingerprint)
  fp.catch(() => undefined)
  const png = src.then(toPng)
  png.catch(() => undefined)
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
  } catch (e) {
    // older engines only accept a finished Blob
    if (!(e instanceof TypeError)) throw e
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': await png })])
  }
  markAppClipboard(await fp)
}

/** What to tell the user when an image could not go onto the clipboard. */
export function imageCopyError(e: unknown): string {
  return (e as Error)?.name === 'NotAllowedError'
    ? 'Clipboard access was blocked here. Allow it for this site, or use Save.'
    : 'This browser can’t copy images. Use Save instead.'
}
