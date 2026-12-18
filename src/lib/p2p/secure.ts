import { createUserIdentity, type UserIdentity } from 'trystero'
import { APP_ID, PBKDF2_ITERATIONS } from '../config'
import { SYMBOLS } from './fingerprint'

/**
 * Connect's own end-to-end layer, on top of whatever carries the bytes (a direct WebRTC
 * data channel, already DTLS-encrypted, or the edge relay's WebSocket).
 *
 * Handshake (both sides send `kx1` at once, so there is no initiator and no glare):
 *   kx1 = { uid, pub, pid, eph, n, mac, sig }
 *     eph  fresh ECDH P-256 public key (private half non-extractable, RAM only)
 *     n    16 random bytes
 *     mac  HMAC-SHA-256 under a key derived from the passcode (PBKDF2, 600k): proves the
 *          sender knows the passcode, so a relay (or anyone without it) cannot answer with
 *          its own key: no active man-in-the-middle
 *     sig  ECDSA P-256 signature by the device's Trystero identity key (`pub`; userId =
 *          hash of `pub`, exactly as Trystero derives it): binds the key to that device, so
 *          host-only messages stay host-only over the relay too
 *   Both derive with HKDF-SHA-256 (salt = SHA-256 of both nonces) one AES-256-GCM key per
 *   direction and a confirmation key, then send kx2 = HMAC(confirm, transcript). A link
 *   is secure only after the other side's kx2 checks out.
 *
 * Sealed frame: u8 channel | u64 sequence | 12-byte random IV | ciphertext+tag. The first
 * 9 bytes are the GCM associated data and the sequence must be exactly the next expected
 * one, so a frame cannot be replayed, dropped, reordered or moved to another channel
 * without failing. Any failure closes the link (fail closed, never plaintext).
 */

type Bytes = Uint8Array<ArrayBuffer>
const te = new TextEncoder()

export const CH_HS = 0
export const CH_CTL = 1
export const CH_BULK = 2
export const SEAL_HEAD = 9
export const SEAL_OVERHEAD = SEAL_HEAD + 12 + 16

export interface DeviceIdentity {
  userId: string
  /** compact public key `x.y` (base64url), as Trystero names it */
  pub: string
  sign(data: Bytes): Promise<Uint8Array> | Uint8Array
}

/* ------------------------------------------------------------ encoding */

const b64u = (b: Uint8Array): string => {
  let s = ''
  for (const x of b) s += String.fromCharCode(x)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const unb64u = (s: string): Bytes | null => {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s) || s.length > 4096) return null
  try {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4))
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  } catch {
    return null
  }
}
export const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
const cat = (...parts: Uint8Array[]): Bytes => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}
const sha256 = async (data: Bytes | string): Promise<Bytes> =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? te.encode(data) : data))

/* ------------------------------------------------------------ identity */

const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const base62 = (bytes: Uint8Array, len: number): string => {
  let v = 0n
  for (const b of bytes) v = (v << 8n) | BigInt(b)
  v %= 62n ** BigInt(len)
  let out = ''
  for (let i = 0; i < len; i++) {
    out = B62[Number(v % 62n)] + out
    v /= 62n
  }
  return out
}

/** Trystero's userId for a compact public key (same derivation as @trystero-p2p/core). */
export async function userIdOf(pub: string): Promise<string> {
  return base62(await sha256(`trystero:uid:v1:${pub}`), 22)
}

function pubBytes(pub: string): Bytes | null {
  if (typeof pub !== 'string' || pub.length !== 87 || pub[43] !== '.') return null
  const x = unb64u(pub.slice(0, 43))
  const y = unb64u(pub.slice(44))
  if (!x || !y || x.length !== 32 || y.length !== 32) return null
  return cat(new Uint8Array([4]), x, y)
}

export function fromTrystero(id: UserIdentity): DeviceIdentity {
  return { userId: id.userId, pub: `${id.signPubJwk.x}.${id.signPubJwk.y}`, sign: (d) => id.sign(d) }
}

/** A throwaway identity that is never stored (end listeners): Trystero uses the same one. */
export async function ephemeralIdentity(): Promise<{ trystero: UserIdentity; device: DeviceIdentity }> {
  const trystero = await createUserIdentity()
  return { trystero, device: fromTrystero(trystero) }
}

/**
 * This browser profile's persistent Trystero identity (identity: 'local'), read from
 * Trystero's own IndexedDB record. The private key is a non-extractable CryptoKey: it can
 * sign, never be read out. Returns null until Trystero has created it.
 */
export async function localIdentity(expectUserId: string): Promise<DeviceIdentity | null> {
  type Rec = { userId: string; signPubJwk: JsonWebKey; privateKey: CryptoKey }
  const rec = await new Promise<Rec | undefined>((resolve) => {
    const req = indexedDB.open('trystero_identity_v1', 1)
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains('identities')) req.result.createObjectStore('identities')
    }
    req.onerror = () => resolve(undefined)
    req.onsuccess = () => {
      const db = req.result
      try {
        const get = db.transaction('identities', 'readonly').objectStore('identities').get(APP_ID)
        get.onsuccess = () => {
          resolve(get.result as Rec | undefined)
          db.close()
        }
        get.onerror = () => {
          resolve(undefined)
          db.close()
        }
      } catch {
        resolve(undefined)
        db.close()
      }
    }
  })
  if (!rec || rec.userId !== expectUserId || !rec.signPubJwk?.x || !rec.signPubJwk?.y || !rec.privateKey) return null
  const pub = `${rec.signPubJwk.x}.${rec.signPubJwk.y}`
  if ((await userIdOf(pub)) !== rec.userId) return null
  return {
    userId: rec.userId,
    pub,
    sign: async (d) => new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, rec.privateKey, d)),
  }
}

/* ------------------------------------------------------------ room keys (memory only) */

const authKeys = new Map<string, Promise<CryptoKey>>()

/** HMAC key that proves knowledge of the passcode (PBKDF2-SHA-256, 600k, room-bound salt). */
export function passcodeAuthKey(room: string, passcode: string): Promise<CryptoKey> {
  const id = `${room}\n${passcode}`
  let k = authKeys.get(id)
  if (!k) {
    k = (async () => {
      const base = await crypto.subtle.importKey('raw', te.encode(passcode), 'PBKDF2', false, ['deriveKey'])
      return crypto.subtle.deriveKey(
        { name: 'PBKDF2', hash: 'SHA-256', salt: te.encode(`${APP_ID}|connect-sec|v1|${room}`), iterations: PBKDF2_ITERATIONS },
        base,
        { name: 'HMAC', hash: 'SHA-256', length: 256 },
        false,
        ['sign', 'verify'],
      )
    })()
    authKeys.set(id, k)
    k.catch(() => authKeys.delete(id))
  }
  return k
}

/** Drops cached passcode keys (all, or one room's): End & wipe, Leave, Erase all. */
export function forgetRoomKeys(room?: string): void {
  if (!room) return authKeys.clear()
  for (const id of [...authKeys.keys()]) if (id.startsWith(`${room}\n`)) authKeys.delete(id)
}

/** The relay's room name: a hash of the room code, so the server never learns the code. */
export async function edgeRoomHash(room: string): Promise<string> {
  return hex(await sha256(`${APP_ID}|connect-edge|v1|${room}`))
}

/* ------------------------------------------------------------ handshake */

export interface Kx1 {
  k: 'kx1'
  v: 1
  uid: string
  pub: string
  pid: string
  eph: string
  n: string
  mac: string
  sig: string
}
export interface Kx2 {
  k: 'kx2'
  v: 1
  fin: string
}

export type HandshakeFailure = 'format' | 'passcode' | 'identity' | 'mismatch' | 'confirm'

export interface PairCode {
  symbols: string[]
  names: string[]
  code: string
}

const transcript1 = (scope: string, m: Omit<Kx1, 'k' | 'v' | 'mac' | 'sig'>): Bytes =>
  te.encode(`connect-kx1|v1|${scope}|${m.uid}|${m.pub}|${m.pid}|${m.eph}|${m.n}`)

export class Handshake {
  private constructor(
    private readonly scope: string,
    private readonly auth: CryptoKey,
    private readonly eph: CryptoKeyPair,
    readonly hello: Kx1,
  ) {}

  /** `scope` binds the handshake to one room (the edge room hash). */
  static async create(identity: DeviceIdentity, auth: CryptoKey, scope: string, pid: string): Promise<Handshake> {
    const eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
    const ephRaw = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey))
    const body = { uid: identity.userId, pub: identity.pub, pid, eph: b64u(ephRaw), n: b64u(crypto.getRandomValues(new Uint8Array(16))) }
    const t = transcript1(scope, body)
    const [mac, sig] = await Promise.all([crypto.subtle.sign('HMAC', auth, t), identity.sign(t)])
    return new Handshake(scope, auth, eph, { k: 'kx1', v: 1, ...body, mac: b64u(new Uint8Array(mac)), sig: b64u(sig) })
  }

  /**
   * Checks the other side's kx1 and derives the session. `expect` pins the identity the
   * transport already authenticated (a direct link: Trystero's verified userId / peerId).
   */
  async accept(raw: unknown, expect?: { uid?: string; pid?: string }): Promise<{ session: SecureSession; reply: Kx2 } | HandshakeFailure> {
    const m = raw as Partial<Kx1> | null
    if (
      !m || m.k !== 'kx1' || m.v !== 1 ||
      typeof m.uid !== 'string' || typeof m.pub !== 'string' || typeof m.pid !== 'string' || m.pid.length > 64 ||
      typeof m.eph !== 'string' || typeof m.n !== 'string' || typeof m.mac !== 'string' || typeof m.sig !== 'string'
    ) return 'format'
    const ephRaw = unb64u(m.eph)
    const nonce = unb64u(m.n)
    const mac = unb64u(m.mac)
    const sig = unb64u(m.sig)
    const pk = pubBytes(m.pub)
    if (!ephRaw || ephRaw.length !== 65 || !nonce || nonce.length !== 16 || !mac || !sig || sig.length !== 64 || !pk) return 'format'
    if (m.eph === this.hello.eph) return 'format' // our own hello reflected back
    const t = transcript1(this.scope, m as Kx1)
    if (!(await crypto.subtle.verify('HMAC', this.auth, mac, t))) return 'passcode'
    if ((await userIdOf(m.pub)) !== m.uid) return 'identity'
    try {
      const vk = await crypto.subtle.importKey('raw', pk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
      if (!(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, vk, sig, t))) return 'identity'
    } catch {
      return 'identity'
    }
    if ((expect?.uid && expect.uid !== m.uid) || (expect?.pid && expect.pid !== m.pid)) return 'mismatch'

    let shared: ArrayBuffer
    try {
      const peerEph = await crypto.subtle.importKey('raw', ephRaw, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
      shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: peerEph }, this.eph.privateKey, 256)
    } catch {
      return 'format'
    }
    const mine = this.hello.eph
    const lo = mine < m.eph ? mine : m.eph
    const hi = mine < m.eph ? m.eph : mine
    const myNonce = unb64u(this.hello.n)!
    const salt = await sha256(mine < m.eph ? cat(myNonce, nonce) : cat(nonce, myNonce))
    const ikm = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey', 'deriveBits'])
    const info = (label: string) => te.encode(`connect-sec|v1|${this.scope}|${lo}|${hi}|${label}`)
    const aes = (label: string) =>
      crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: info(label) }, ikm, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
    const [loHi, hiLo, confirm, sasBits] = await Promise.all([
      aes('lo>hi'),
      aes('hi>lo'),
      crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: info('confirm') }, ikm, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign', 'verify']),
      sha256(`connect-sas|v1|${this.scope}|${lo}|${hi}`),
    ])
    const iAmLo = mine === lo
    const picks = [0, 1, 2, 3].map((i) => SYMBOLS[sasBits[i]! & 63]!)
    const sas: PairCode = {
      symbols: picks.map((p) => p[0]),
      names: picks.map((p) => p[1]),
      code: hex(sasBits.subarray(4, 6)).toUpperCase(),
    }
    const fin = await crypto.subtle.sign('HMAC', confirm, te.encode(`fin|${mine}|${m.eph}`))
    const session = new SecureSession(iAmLo ? loHi : hiLo, iAmLo ? hiLo : loHi, confirm, mine, m.eph, m.uid, m.pid, sas)
    return { session, reply: { k: 'kx2', v: 1, fin: b64u(new Uint8Array(fin)) } }
  }
}

/* ------------------------------------------------------------ session */

export class SecureError extends Error {}

export class SecureSession {
  private sendSeq = [0, 0, 0]
  private recvSeq = [0, 0, 0]
  confirmed = false

  constructor(
    private sendKey: CryptoKey | null,
    private recvKey: CryptoKey | null,
    private confirmKey: CryptoKey | null,
    private readonly myEph: string,
    private readonly peerEph: string,
    readonly peerUserId: string,
    readonly peerPid: string,
    readonly sas: PairCode,
  ) {}

  /** Checks the other side's kx2 (it derived the same keys from our hello). */
  async confirm(raw: unknown): Promise<boolean> {
    const m = raw as Partial<Kx2> | null
    if (!this.confirmKey || !m || m.k !== 'kx2' || m.v !== 1 || typeof m.fin !== 'string') return false
    const fin = unb64u(m.fin)
    if (!fin) return false
    const ok = await crypto.subtle.verify('HMAC', this.confirmKey, fin, te.encode(`fin|${this.peerEph}|${this.myEph}`))
    if (ok) {
      this.confirmed = true
      this.confirmKey = null
    }
    return ok
  }

  /** Next outgoing sequence number on `ch` (taken synchronously, so frames keep send order). */
  nextSeq(ch: number): number {
    return this.sendSeq[ch]!++
  }

  async seal(ch: number, seq: number, plain: Uint8Array): Promise<Bytes> {
    if (!this.sendKey) throw new SecureError('link closed')
    const out = new Uint8Array(SEAL_HEAD + 12 + plain.length + 16)
    out[0] = ch
    const dv = new DataView(out.buffer)
    dv.setUint32(1, Math.floor(seq / 2 ** 32))
    dv.setUint32(5, seq >>> 0)
    const iv = crypto.getRandomValues(out.subarray(SEAL_HEAD, SEAL_HEAD + 12))
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: out.subarray(0, SEAL_HEAD) }, this.sendKey, plain as Bytes)
    out.set(new Uint8Array(ct), SEAL_HEAD + 12)
    return out
  }

  /** Claims the next expected sequence for a received frame; throws on anything else. */
  claim(frame: Uint8Array): { ch: number; seq: number } {
    if (frame.length < SEAL_OVERHEAD) throw new SecureError('short frame')
    const ch = frame[0]!
    if (ch !== CH_CTL && ch !== CH_BULK) throw new SecureError('bad channel')
    const dv = new DataView(frame.buffer, frame.byteOffset, SEAL_HEAD)
    const seq = dv.getUint32(1) * 2 ** 32 + dv.getUint32(5)
    if (seq !== this.recvSeq[ch]) throw new SecureError('out-of-order or replayed frame')
    this.recvSeq[ch]!++
    return { ch, seq }
  }

  async open(frame: Uint8Array): Promise<Bytes> {
    if (!this.recvKey) throw new SecureError('link closed')
    try {
      return new Uint8Array(
        await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: frame.slice(SEAL_HEAD, SEAL_HEAD + 12), additionalData: frame.slice(0, SEAL_HEAD) },
          this.recvKey,
          frame.subarray(SEAL_HEAD + 12) as Bytes,
        ),
      )
    } catch {
      throw new SecureError('decryption failed')
    }
  }

  /** Drops the keys: nothing can be sealed or opened after this. */
  destroy(): void {
    this.sendKey = this.recvKey = this.confirmKey = null
  }
}
