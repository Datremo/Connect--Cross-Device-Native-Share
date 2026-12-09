import { APP_ID, PBKDF2_ITERATIONS } from '../config'
import { bytesToHex } from '../util/ids'

const enc = new TextEncoder()
const dec = new TextDecoder()
const IV_BYTES = 12

/** Stable, non-reversible tag for a session's local cache: SHA-256(APP_ID | room). */
export async function sessionTag(room: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(`${APP_ID}|cache|${room}`))
  return bytesToHex(digest).slice(0, 32)
}

export const randomSalt = (): Uint8Array<ArrayBuffer> => crypto.getRandomValues(new Uint8Array(16))

/** PBKDF2-SHA256 (600k) → non-extractable AES-GCM-256 key bound to this cache's salt. */
export async function deriveCacheKey(passcode: string, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', enc.encode(passcode), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITERATIONS },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

/** Output layout: 12-byte random IV ‖ ciphertext+tag. */
export async function encryptBytes(key: CryptoKey, data: BufferSource): Promise<Uint8Array<ArrayBuffer>> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data)
  const out = new Uint8Array(IV_BYTES + ct.byteLength)
  out.set(iv, 0)
  out.set(new Uint8Array(ct), IV_BYTES)
  return out
}

export async function decryptBytes(key: CryptoKey, data: ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> {
  const u = data instanceof Uint8Array ? data : new Uint8Array(data)
  if (u.byteLength < IV_BYTES + 16) throw new Error('ciphertext too short')
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.subarray(0, IV_BYTES) }, key, u.subarray(IV_BYTES))
}

export async function encryptJson(key: CryptoKey, value: unknown): Promise<Uint8Array<ArrayBuffer>> {
  return encryptBytes(key, enc.encode(JSON.stringify(value)))
}

export async function decryptJson<T>(key: CryptoKey, data: ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<T> {
  return JSON.parse(dec.decode(await decryptBytes(key, data))) as T
}

const VERIFIER = 'connect-bridge-cache-v1'

export const makeVerifier = (key: CryptoKey): Promise<Uint8Array<ArrayBuffer>> => encryptJson(key, VERIFIER)

export async function checkVerifier(key: CryptoKey, verifier: Uint8Array<ArrayBuffer>): Promise<boolean> {
  try {
    return (await decryptJson<string>(key, verifier)) === VERIFIER
  } catch {
    return false
  }
}
