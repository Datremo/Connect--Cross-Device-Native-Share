const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

/** Random URL-safe id (default 16 bytes ≈ 128 bits). */
export function randomId(bytes = 16): string {
  const buf = crypto.getRandomValues(new Uint8Array(bytes))
  let out = ''
  for (const b of buf) out += B64URL[b & 63]
  return out
}

/** Uniform random integer in [0, max) without modulo bias. */
export function randomInt(max: number): number {
  const limit = Math.floor(0x1_0000_0000 / max) * max
  const buf = new Uint32Array(1)
  for (;;) {
    crypto.getRandomValues(buf)
    const v = buf[0]!
    if (v < limit) return v % max
  }
}

export const fileKey = (itemId: string, fileIdx: number): string => `${itemId}:${fileIdx}`

export function parseFileKey(key: string): { itemId: string; fileIdx: number } | null {
  const i = key.lastIndexOf(':')
  if (i <= 0) return null
  const fileIdx = Number(key.slice(i + 1))
  if (!Number.isSafeInteger(fileIdx) || fileIdx < 0) return null
  return { itemId: key.slice(0, i), fileIdx }
}

export function bytesToHex(buf: ArrayBuffer | Uint8Array): string {
  const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  let s = ''
  for (const b of u) s += b.toString(16).padStart(2, '0')
  return s
}
