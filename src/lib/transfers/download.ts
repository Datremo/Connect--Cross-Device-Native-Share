import { withTempUrl } from '../util/objectUrls'

/** Strips path separators and control chars so a peer-supplied name can't escape the download dir. */
export function safeFileName(name: string, fallback = 'download'): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '').trim()
  return cleaned.slice(0, 200) || fallback
}

export function saveBlob(blob: Blob, name: string): void {
  withTempUrl(blob, (url) => {
    const a = document.createElement('a')
    a.href = url
    a.download = safeFileName(name)
    a.rel = 'noopener'
    a.style.display = 'none'
    document.body.appendChild(a)
    a.click()
    a.remove()
  })
}

/**
 * Accumulates many small binary pieces into one Blob without ever holding a
 * giant contiguous ArrayBuffer: pieces fold into an intermediate Blob every
 * `batchBytes`, which browsers can page to disk.
 */
export class BlobBuilder {
  private parts: Blob[] = []
  private pending: BlobPart[] = []
  private pendingBytes = 0

  constructor(private readonly batchBytes: number) {}

  push(part: ArrayBuffer | Uint8Array<ArrayBuffer> | Blob): void {
    this.pending.push(part)
    this.pendingBytes += part instanceof Blob ? part.size : part.byteLength
    if (this.pendingBytes >= this.batchBytes) this.flush()
  }

  private flush(): void {
    if (!this.pending.length) return
    this.parts.push(new Blob(this.pending))
    this.pending = []
    this.pendingBytes = 0
  }

  build(type = ''): Blob {
    this.flush()
    const out = new Blob(this.parts, { type })
    this.parts = []
    return out
  }
}
