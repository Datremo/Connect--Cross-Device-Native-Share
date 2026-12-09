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

export async function writeText(text: string): Promise<void> {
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
  // Passing a Promise keeps Safari's user-activation window open during conversion.
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': toPng(blob) })])
}
