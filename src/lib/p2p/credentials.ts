import { randomInt } from '../util/ids'

/* Human-friendly room codes: adjective-noun-NNN (64·64·1000 ≈ 4.1M combos).
   The room code is NOT secret (it only picks the rendezvous topic, and relays
   see only its hash). Confidentiality comes from the passcode. */
const ADJ = [
  'amber', 'arctic', 'azure', 'bold', 'brave', 'brisk', 'calm', 'clear',
  'cobalt', 'cosmic', 'crisp', 'dawn', 'deep', 'dusky', 'early', 'ember',
  'fast', 'fern', 'fleet', 'frost', 'gentle', 'gilded', 'glass', 'golden',
  'grand', 'green', 'hazel', 'hidden', 'honest', 'humble', 'iron', 'ivory',
  'jade', 'keen', 'kind', 'lucid', 'lunar', 'mellow', 'mint', 'misty',
  'neon', 'noble', 'north', 'ocean', 'olive', 'onyx', 'pale', 'polar',
  'quick', 'quiet', 'rapid', 'royal', 'rustic', 'silent', 'silver', 'solar',
  'steady', 'swift', 'teal', 'tidal', 'urban', 'velvet', 'vivid', 'wild',
] as const
const NOUN = [
  'anchor', 'arrow', 'aspen', 'badger', 'beacon', 'birch', 'bison', 'canyon',
  'cedar', 'comet', 'condor', 'coral', 'crane', 'delta', 'dune', 'eagle',
  'falcon', 'ferry', 'fjord', 'forge', 'fox', 'galaxy', 'glacier', 'harbor',
  'hawk', 'heron', 'island', 'jaguar', 'kestrel', 'lagoon', 'lantern', 'lynx',
  'maple', 'meadow', 'mesa', 'meteor', 'orbit', 'osprey', 'otter', 'panda',
  'pebble', 'pine', 'pixel', 'planet', 'prism', 'quartz', 'raven', 'reef',
  'ridge', 'river', 'rocket', 'sparrow', 'summit', 'tiger', 'timber', 'tundra',
  'valley', 'vector', 'violet', 'walrus', 'willow', 'wolf', 'yak', 'zephyr',
] as const

// Crockford base32 (no I, L, O, U): unambiguous when read aloud or typed on a phone.
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

export interface Credentials {
  room: string
  key: string
  /**
   * Opened from a link, not typed or scanned inside Connect. Anyone can send a link, so
   * Auto-send and auto-copy stay off in this session until the user turns them on in it.
   */
  viaLink?: boolean
}

export function generateRoomCode(): string {
  const a = ADJ[randomInt(ADJ.length)]!
  const n = NOUN[randomInt(NOUN.length)]!
  const d = String(randomInt(1000)).padStart(3, '0')
  return `${a}-${n}-${d}`
}

/** 12 Crockford chars = 60 bits, shown as XXXX-XXXX-XXXX. PBKDF2(600k) stretches it further. */
export function generatePasscode(): string {
  let s = ''
  for (let i = 0; i < 12; i++) s += CROCKFORD[randomInt(32)]
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`
}

export function normalizeRoom(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
}

/** Case/spacing-insensitive, with Crockford look-alike folding (O→0, I/L→1). */
export function normalizePasscode(input: string): string {
  return input
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1')
}

export function displayPasscode(key: string): string {
  const k = normalizePasscode(key)
  return k.length === 12 && /^[0-9A-Z]+$/.test(k) ? `${k.slice(0, 4)}-${k.slice(4, 8)}-${k.slice(8)}` : k
}

export type CredentialError = 'room-short' | 'room-long' | 'key-short' | 'key-long' | 'key-weak'

/** Shortest passcode a new session accepts (joining accepts what the session already has). */
const NEW_KEY_MIN = 8

/**
 * The passcode is the only secret: anyone on a public relay can record an encrypted
 * handshake and guess offline, so easy passcodes are refused when a session is created.
 */
function isWeakPasscode(key: string): boolean {
  if (key.length < NEW_KEY_MIN || new Set(key).size < 5) return true
  // 12345678, ABCDEFGH, 87654321…: every step the same
  const steps = new Set(Array.from({ length: key.length - 1 }, (_, i) => key.charCodeAt(i + 1) - key.charCodeAt(i)))
  if (steps.size <= 2) return true
  // digits only (dates, phone numbers) needs more length
  if (/^\d+$/.test(key) && key.length < 12) return true
  return /PASSW0RD|QWERTY|1ETME1N|WE1C0ME|C0NNECT/.test(key) && key.length < 14
}

/** `creating`: codes for a new session, which must also be hard to guess. */
export function validateCredentials(c: Credentials, creating = false): CredentialError | null {
  const room = normalizeRoom(c.room)
  const key = normalizePasscode(c.key)
  if (room.length < 3) return 'room-short'
  if (room.length > 48) return 'room-long'
  if (key.length < 6) return 'key-short'
  if (key.length > 64) return 'key-long'
  if (creating && isWeakPasscode(key)) return 'key-weak'
  return null
}

export const credentialErrorText: Record<CredentialError, string> = {
  'room-short': 'Session ID needs at least 3 letters or digits.',
  'room-long': 'Session ID can be at most 48 characters.',
  'key-short': 'Passcode needs at least 6 characters.',
  'key-long': 'Passcode can be at most 64 characters.',
  'key-weak': 'That passcode is easy to guess. Use at least 8 mixed letters and digits, or 12 digits.',
}

/** Fragment-only link: the part after # never reaches servers, proxies or logs. */
export function buildJoinLink(c: Credentials, origin = window.location.origin): string {
  return `${origin}/#j=${scramble(`${normalizeRoom(c.room)}\n${normalizePasscode(c.key)}`)}`
}

/**
 * The link shows one meaningless code instead of a readable Session ID and passcode, so they
 * can't be read off a screen, a chat preview or a history list. This hides, it does not
 * encrypt: whoever has the whole link can still join, which is what a link is for.
 */
function mask(bytes: Uint8Array, seed: number): void {
  let x = seed || 1
  for (let i = 0; i < bytes.length; i++) {
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    bytes[i]! ^= x & 0xff
  }
}

function scramble(text: string): string {
  const data = new TextEncoder().encode(text)
  const out = new Uint8Array(4 + data.length)
  const seed = crypto.getRandomValues(new Uint32Array(1))[0]!
  new DataView(out.buffer).setUint32(0, seed)
  mask(data, seed)
  out.set(data, 4)
  return btoa(String.fromCharCode(...out)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function unscramble(code: string): string | null {
  try {
    const raw = Uint8Array.from(atob(code.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0))
    if (raw.length < 5) return null
    const data = raw.slice(4)
    mask(data, new DataView(raw.buffer).getUint32(0))
    return new TextDecoder('utf-8', { fatal: true }).decode(data)
  } catch {
    return null
  }
}

/** Parse a join link (or its `#j=…` part). Links from older versions (`#room=…&key=…`) still work. */
export function parseJoinInput(input: string): Credentials | null {
  const raw = input.trim()
  if (!raw) return null
  const hashIdx = raw.indexOf('#')
  const frag = hashIdx >= 0 ? raw.slice(hashIdx + 1) : /^(room|j)=/.test(raw) ? raw : ''
  if (frag) {
    const p = new URLSearchParams(frag)
    const [room, key] = p.has('j') ? (unscramble(p.get('j')!)?.split('\n') ?? []) : [p.get('room'), p.get('key')]
    if (room && key) {
      const c = { room: normalizeRoom(room), key: normalizePasscode(key) }
      return validateCredentials(c) ? null : c
    }
    return null
  }
  return null
}

/** Reads credentials from location.hash and immediately scrubs them from the URL bar & history. */
export function consumeHashCredentials(): Credentials | null {
  const hash = window.location.hash
  // scrubbed whenever it mentions codes, also when the link is cut off or malformed
  if (!/[#&](room|key|j)=/i.test(hash)) return null
  history.replaceState(null, '', window.location.pathname)
  const c = parseJoinInput(hash)
  return c && { ...c, viaLink: true }
}

/* Tab-scoped persistence so an accidental refresh rejoins automatically.
   sessionStorage dies with the tab. One tab can have up to MAX_SESSIONS sessions open at
   once: all of them (with their local labels) and the one on screen are kept here; each is
   removed when it is left or ended. */
const SS_KEY = 'cb.sessions'
const LEGACY_KEY = 'cb.session'

/** Most sessions one tab keeps open at the same time. */
export const MAX_SESSIONS = 4

export interface StoredSession extends Credentials {
  /** local name for this session ("Family"); never sent to anyone */
  label?: string
}

export interface TabSessions {
  list: StoredSession[]
  active: string | null
}

const isCreds = (v: unknown): v is StoredSession =>
  !!v && typeof v === 'object' && typeof (v as StoredSession).room === 'string' && typeof (v as StoredSession).key === 'string'

export function loadTabSessions(): TabSessions {
  try {
    const raw = sessionStorage.getItem(SS_KEY)
    if (raw) {
      const v = JSON.parse(raw) as Partial<TabSessions>
      const list = (Array.isArray(v.list) ? v.list : [])
        .filter(isCreds)
        .slice(0, MAX_SESSIONS)
        .map((c) => ({ room: c.room, key: c.key, ...(c.viaLink === true ? { viaLink: true } : {}), ...(typeof c.label === 'string' && c.label ? { label: c.label.slice(0, 32) } : {}) }))
      const active = typeof v.active === 'string' && list.some((c) => c.room === v.active) ? v.active : (list[0]?.room ?? null)
      return { list, active }
    }
    // a tab saved by the single-session build
    const old = sessionStorage.getItem(LEGACY_KEY)
    const v = old ? (JSON.parse(old) as unknown) : null
    if (isCreds(v)) return { list: [{ room: v.room, key: v.key }], active: v.room }
  } catch {
    /* corrupt → ignore */
  }
  return { list: [], active: null }
}

function storeTabSessions(t: TabSessions): void {
  try {
    if (t.list.length) sessionStorage.setItem(SS_KEY, JSON.stringify(t))
    else sessionStorage.removeItem(SS_KEY)
    sessionStorage.removeItem(LEGACY_KEY)
  } catch {
    /* storage disabled: refresh just shows the lobby */
  }
}

/** A new tab starts from the sessions this device remembers, like a refreshed one. */
export function seedTabSessions(list: StoredSession[], active: string): void {
  storeTabSessions({ list: list.slice(-MAX_SESSIONS), active })
}

/** Adds (or updates) an open session; keeps its local label. */
export function saveTabSession(s: Credentials): void {
  const t = loadTabSessions()
  const i = t.list.findIndex((c) => c.room === s.room)
  if (i >= 0) t.list[i] = { ...t.list[i], room: s.room, key: s.key, viaLink: s.viaLink }
  else t.list.push({ room: s.room, key: s.key, viaLink: s.viaLink })
  t.active ??= s.room
  storeTabSessions(t)
}

/** The session moved to new codes: same place in the list, same local label, still on screen if it was. */
export function renameTabSession(from: string, to: Credentials): void {
  const t = loadTabSessions()
  const i = t.list.findIndex((c) => c.room === from)
  if (i < 0) return saveTabSession(to)
  t.list[i] = { ...t.list[i], room: to.room, key: to.key }
  storeTabSessions({ list: t.list.filter((c, j) => j === i || c.room !== to.room), active: t.active === from ? to.room : t.active })
}

/** The session on screen (restored first after a refresh). */
export function setActiveTabSession(room: string): void {
  const t = loadTabSessions()
  if (t.list.some((c) => c.room === room)) storeTabSessions({ ...t, active: room })
}

export function setTabSessionLabel(room: string, label: string): void {
  const t = loadTabSessions()
  const c = t.list.find((x) => x.room === room)
  if (!c) return
  const l = label.trim().slice(0, 32)
  if (l) c.label = l
  else delete c.label
  storeTabSessions(t)
}

/** Forgets one session (left or ended); the others stay. */
export function removeTabSession(room: string): void {
  const t = loadTabSessions()
  const list = t.list.filter((c) => c.room !== room)
  storeTabSessions({ list, active: t.active === room ? (list[0]?.room ?? null) : t.active })
}

/** The session to restore first, if any. */
export function loadTabSession(): StoredSession | null {
  const t = loadTabSessions()
  return t.list.find((c) => c.room === t.active) ?? t.list[0] ?? null
}

/** Forgets every open session of this tab. */
export function clearTabSession(): void {
  try {
    sessionStorage.removeItem(SS_KEY)
    sessionStorage.removeItem(LEGACY_KEY)
  } catch {
    /* ignore */
  }
}
