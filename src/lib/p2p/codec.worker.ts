/** Raw-deflates and inflates file chunks off the main thread (see codec.ts). */
interface Job {
  id: number
  op: 'deflate' | 'inflate'
  buf: ArrayBuffer
  /** deflate: give up (null) unless the result is at most this long. inflate: exact size expected */
  max: number
}

async function run({ op, buf, max }: Job): Promise<ArrayBuffer | null> {
  const src = new Blob([buf]).stream()
  const out = src.pipeThrough(op === 'deflate' ? new CompressionStream('deflate-raw') : new DecompressionStream('deflate-raw'))
  const parts: Uint8Array[] = []
  let n = 0
  const reader = out.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    n += value.byteLength
    // never expand past the promised size, whatever the other device sent
    if (n > max) {
      void reader.cancel().catch(() => undefined)
      if (op === 'deflate') return null
      throw new Error('too long')
    }
    parts.push(value)
  }
  if (op === 'inflate' && n !== max) throw new Error('wrong size')
  const all = new Uint8Array(n)
  let off = 0
  for (const p of parts) {
    all.set(p, off)
    off += p.byteLength
  }
  return all.buffer
}

self.onmessage = (e: MessageEvent<Job>) => {
  const { id } = e.data
  run(e.data).then(
    (buf) => self.postMessage({ id, ok: true, buf }, { transfer: buf ? [buf] : [] }),
    () => self.postMessage({ id, ok: false, buf: null }),
  )
}
