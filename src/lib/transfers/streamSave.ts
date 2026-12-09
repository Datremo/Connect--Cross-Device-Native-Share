import { safeFileName } from './download'

/**
 * Where a large received file is written as its chunks arrive, so a multi-GB file
 * never exists as one Blob in memory.
 *
 * - `picker`: File System Access save picker (desktop Chrome / Edge). Writes go to
 *   the browser's swap file and only become the real file on `close()`; `abort()`
 *   discards them, so a file that fails verification never appears.
 * - `download`: the service worker answers a same-origin download URL with a
 *   ReadableStream fed from this page (Android Chrome, Firefox, anything with a
 *   controlling service worker). The browser's download manager writes to disk; an
 *   aborted stream ends as a failed download. Nothing is cached by the worker.
 */
export interface SaveSink {
  kind: 'picker' | 'download'
  /** Sequential: resolves when the sink can take more (backpressure). */
  write(data: Uint8Array<ArrayBuffer>): Promise<void>
  close(): Promise<void>
  abort(reason: string): Promise<void>
  /** The user cancelled on the sink side (e.g. in the download manager). */
  onCancel?: (fn: () => void) => void
}

export class SaveCancelled extends Error {
  constructor() {
    super('Save cancelled')
    this.name = 'SaveCancelled'
  }
}

type PickerWindow = Window & {
  showSaveFilePicker?: (opts?: { suggestedName?: string }) => Promise<FileSystemFileHandle>
}

export const canPickSaveFile = (): boolean => typeof window !== 'undefined' && typeof (window as PickerWindow).showSaveFilePicker === 'function'

export const canStreamDownload = (): boolean => typeof navigator !== 'undefined' && !!navigator.serviceWorker?.controller

/**
 * Opens a sink for `name`. Must be called synchronously inside the click handler:
 * the save picker needs the user gesture. Returns null when this browser has
 * neither a save picker nor a controlling service worker.
 */
export function openSaveSink(name: string, size: number): Promise<SaveSink> | null {
  const safe = safeFileName(name)
  if (canPickSaveFile()) return pickerSink(safe)
  if (canStreamDownload()) return downloadSink(safe, size)
  return null
}

async function pickerSink(name: string): Promise<SaveSink> {
  let handle: FileSystemFileHandle
  try {
    handle = await (window as PickerWindow).showSaveFilePicker!({ suggestedName: name })
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw new SaveCancelled()
    throw e
  }
  const w = await handle.createWritable()
  let closed = false
  return {
    kind: 'picker',
    write: (data) => w.write(data),
    close: async () => {
      closed = true
      await w.close()
    },
    abort: async (reason) => {
      if (closed) return
      closed = true
      await w.abort(reason).catch(() => undefined)
    },
  }
}

const DL_PREFIX = '/__connect-dl/'

async function downloadSink(name: string, size: number): Promise<SaveSink> {
  const sw = navigator.serviceWorker.controller
  if (!sw) throw new Error('No service worker')
  const id = crypto.randomUUID()
  const { port1, port2 } = new MessageChannel()
  let ack: (() => void) | null = null
  let fail: ((e: Error) => void) | null = null
  let cancelled = false
  const cancelFns: (() => void)[] = []

  const ready = new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('The download service isn’t responding. Reload the page and try again.')), 4_000)
    port1.onmessage = (e: MessageEvent<{ type: string }>) => {
      switch (e.data?.type) {
        case 'ready':
          clearTimeout(t)
          resolve()
          break
        case 'ack': {
          const a = ack
          ack = null
          fail = null
          a?.()
          break
        }
        case 'cancel': {
          cancelled = true
          const f = fail
          ack = null
          fail = null
          f?.(new SaveCancelled())
          for (const fn of cancelFns) fn()
          break
        }
      }
    }
  })
  sw.postMessage({ type: 'connect-stream', id, name, size }, [port2])
  await ready

  // a hidden same-origin iframe navigation is answered by the worker as an attachment
  const frame = document.createElement('iframe')
  frame.hidden = true
  frame.title = 'download'
  frame.src = `${DL_PREFIX}${id}/${encodeURIComponent(name)}`
  document.body.appendChild(frame)
  const cleanup = () => setTimeout(() => frame.remove(), 30_000)

  return {
    kind: 'download',
    write: (data) =>
      new Promise<void>((resolve, reject) => {
        if (cancelled) return reject(new SaveCancelled())
        ack = resolve
        fail = reject
        port1.postMessage({ type: 'chunk', buf: data.buffer }, [data.buffer])
      }),
    close: async () => {
      port1.postMessage({ type: 'end' })
      cleanup()
    },
    abort: async (reason) => {
      port1.postMessage({ type: 'abort', reason })
      cleanup()
    },
    onCancel: (fn) => cancelFns.push(fn),
  }
}
