import { Zip, ZipDeflate, ZipPassThrough } from 'fflate'

export interface ZipRequest {
  files: { path: string; blob: Blob }[]
}

export type ZipEvent =
  | { type: 'chunk'; data: Uint8Array<ArrayBuffer> }
  | { type: 'progress'; done: number; total: number }
  | { type: 'done' }
  | { type: 'error'; message: string }

// Typed view of the worker global without pulling the WebWorker lib (it clashes with DOM).
const ctx = self as unknown as {
  postMessage(message: ZipEvent, transfer: Transferable[]): void
  onmessage: ((ev: MessageEvent<ZipRequest>) => void) | null
}

// Already-compressed formats gain nothing from deflate: store them.
const STORE_RE = /\.(zip|gz|tgz|bz2|xz|7z|rar|jpe?g|png|gif|webp|avif|heic|mp4|mov|mkv|webm|mp3|aac|ogg|opus|flac|m4a|pdf|docx|xlsx|pptx|apk|aab|jar|woff2?)$/i

const post = (e: ZipEvent, transfer?: Transferable[]) => ctx.postMessage(e, transfer ?? [])

ctx.onmessage = async (ev: MessageEvent<ZipRequest>) => {
  const { files } = ev.data
  const total = files.reduce((s, f) => s + f.blob.size, 0)
  let done = 0
  let lastReport = 0
  try {
    const zip = new Zip((err, data, final) => {
      if (err) {
        post({ type: 'error', message: err.message })
        return
      }
      const copy = new Uint8Array(data.byteLength)
      copy.set(data)
      post({ type: 'chunk', data: copy }, [copy.buffer])
      if (final) post({ type: 'done' })
    })
    for (const f of files) {
      const entry =
        STORE_RE.test(f.path) || f.blob.size > 64 * 1024 * 1024
          ? new ZipPassThrough(f.path)
          : new ZipDeflate(f.path, { level: 5 })
      zip.add(entry)
      const reader = f.blob.stream().getReader()
      for (;;) {
        const { value, done: eof } = await reader.read()
        if (eof) break
        entry.push(value, false)
        done += value.byteLength
        if (done - lastReport > 2 * 1024 * 1024) {
          lastReport = done
          post({ type: 'progress', done, total })
        }
      }
      entry.push(new Uint8Array(0), true)
    }
    zip.end()
    post({ type: 'progress', done: total, total })
  } catch (e) {
    post({ type: 'error', message: e instanceof Error ? e.message : String(e) })
  }
}
