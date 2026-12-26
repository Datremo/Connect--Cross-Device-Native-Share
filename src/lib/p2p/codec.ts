/**
 * Compression in transit for the fast lane. Source code, text, logs and most documents
 * shrink 3–5×, which is that much more speed on a link that is the bottleneck. A chunk is
 * compressed on its own and sent plain when that doesn't pay (photos, video, archives).
 * It happens before encryption and is undone before the integrity check, so the SHA-256 of
 * a file always covers its real bytes.
 */
type Bytes = Uint8Array<ArrayBuffer>

/** Worth sending compressed only when it saves at least this share. */
const KEEP = 0.9

let worker: Worker | null = null
let broken = false
let nextId = 1
const jobs = new Map<number, { resolve: (b: ArrayBuffer | null) => void; reject: (e: Error) => void }>()

export const codecSupported = (): boolean => !broken && typeof Worker === 'function' && typeof CompressionStream === 'function' && typeof DecompressionStream === 'function'

function start(): Worker {
  if (worker) return worker
  const w = new Worker(new URL('./codec.worker.ts', import.meta.url), { type: 'module', name: 'codec' })
  w.onmessage = (e: MessageEvent<{ id: number; ok: boolean; buf: ArrayBuffer | null }>) => {
    const j = jobs.get(e.data.id)
    if (!j) return
    jobs.delete(e.data.id)
    if (e.data.ok) j.resolve(e.data.buf)
    else j.reject(new Error('codec failed'))
  }
  w.onerror = () => {
    broken = true
    worker = null
    for (const j of jobs.values()) j.reject(new Error('codec unavailable'))
    jobs.clear()
  }
  return (worker = w)
}

function run(op: 'deflate' | 'inflate', bytes: Bytes, max: number): Promise<ArrayBuffer | null> {
  return new Promise((resolve, reject) => {
    const id = nextId++
    jobs.set(id, { resolve, reject })
    const buf = bytes.slice().buffer
    start().postMessage({ id, op, buf, max }, [buf])
  })
}

/** Compressed bytes, or null when the chunk should go out as it is. */
export async function deflate(bytes: Bytes): Promise<Bytes | null> {
  if (bytes.byteLength < 1024 || !codecSupported()) return null
  const buf = await run('deflate', bytes, Math.floor(bytes.byteLength * KEEP)).catch(() => null)
  return buf && new Uint8Array(buf)
}

/** Exactly `size` bytes, or an error. */
export async function inflate(bytes: Bytes, size: number): Promise<Bytes> {
  return new Uint8Array((await run('inflate', bytes, size))!)
}
