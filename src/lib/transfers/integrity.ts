/**
 * Streaming integrity for large files without holding them in memory.
 *
 * Every 256 KiB chunk is hashed on arrival with native WebCrypto SHA-256 (order
 * does not matter), and the file's root is SHA-256 over the concatenated chunk
 * digests. A holder of the complete file (normally the sender, reading its own
 * File) computes the same root independently; the receiver only commits the saved
 * file when both roots match. 32 bytes per chunk: about 384 KB of digests for 3 GB.
 */

export async function chunkDigest(buf: ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', buf))
}

export async function rootDigest(chunks: readonly (Uint8Array | undefined)[]): Promise<Uint8Array<ArrayBuffer>> {
  const all = new Uint8Array(chunks.length * 32)
  chunks.forEach((d, i) => {
    if (!d || d.byteLength !== 32) throw new Error(`missing digest for chunk ${i}`)
    all.set(d, i * 32)
  })
  return new Uint8Array(await crypto.subtle.digest('SHA-256', all))
}

export function sameDigest(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false
  let diff = 0
  for (let i = 0; i < a.byteLength; i++) diff |= a[i]! ^ b[i]!
  return diff === 0
}
