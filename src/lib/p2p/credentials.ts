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

export type CredentialError = 'room-short' | 'room-long' | 'key-short' | 'key-long'

export function validateCredentials(c: Credentials): CredentialError | null {
  const room = normalizeRoom(c.room)
  const key = normalizePasscode(c.key)
  if (room.length < 3) return 'room-short'
  if (room.length > 48) return 'room-long'
  if (key.length < 6) return 'key-short'
  if (key.length > 64) return 'key-long'
  return null
}

export const credentialErrorText: Record<CredentialError, string> = {
  'room-short': 'Session ID needs at least 3 letters or digits.',
  'room-long': 'Session ID can be at most 48 characters.',
  'key-short': 'Passcode needs at least 6 characters.',
  'key-long': 'Passcode can be at most 64 characters.',
}

/** Fragment-only link: the part after # never reaches servers, proxies or logs. */
export function buildJoinLink(c: Credentials, origin = window.location.origin): string {
  const p = new URLSearchParams({ room: normalizeRoom(c.room), key: normalizePasscode(c.key) })
  return `${origin}/#${p.toString()}`
}

/** Parse a `#room=…&key=…` fragment, a full join URL, or a raw "room key" pair. */
export function parseJoinInput(input: string): Credentials | null {
  const raw = input.trim()
  if (!raw) return null
  const hashIdx = raw.indexOf('#')
  const frag = hashIdx >= 0 ? raw.slice(hashIdx + 1) : raw.includes('room=') ? raw : ''
  if (frag) {
    const p = new URLSearchParams(frag)
    const room = p.get('room')
    const key = p.get('key')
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
  if (!window.location.hash) return null
  const c = parseJoinInput(window.location.hash)
  if (window.location.hash.includes('key=')) {
    history.replaceState(null, '', window.location.pathname)
  }
  return c
}

/* Tab-scoped persistence so an accidental refresh rejoins automatically.
   sessionStorage dies with the tab and is wiped on End. */
const SS_KEY = 'cb.session'

export type StoredSession = Credentials

export function saveTabSession(s: StoredSession): void {
  try {
    sessionStorage.setItem(SS_KEY, JSON.stringify(s))
  } catch {
    /* storage disabled: refresh just shows the lobby */
  }
}

export function loadTabSession(): StoredSession | null {
  try {
    const raw = sessionStorage.getItem(SS_KEY)
    if (!raw) return null
    const v = JSON.parse(raw) as Partial<StoredSession>
    if (typeof v.room === 'string' && typeof v.key === 'string') {
      return { room: v.room, key: v.key }
    }
  } catch {
    /* corrupt → ignore */
  }
  return null
}

export function clearTabSession(): void {
  try {
    sessionStorage.removeItem(SS_KEY)
    sessionStorage.clear()
  } catch {
    /* ignore */
  }
}
