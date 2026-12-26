import type { TurnServerConfig } from 'trystero'

/** Globally unique Trystero namespace for this app. Changing it splits the network. */
export const APP_ID = 'connect-bridge.app/v1'

/** Bytes per pulled chunk (request/response over the `chunk` action). */
export const CHUNK_SIZE = 256 * 1024
/** Concurrent chunk requests per file transfer (sliding window = backpressure). */
export const PULL_WINDOW = 6
/** Items at or below this total size are fetched automatically on arrival. */
export const AUTO_FETCH_MAX = 16 * 1024 * 1024
/**
 * Files at or above this size stream live from the sender: the sender serves them
 * straight from its native File (never copied into OPFS), and a receiver saves them
 * by piping chunks to disk (save picker or service-worker download), never into RAM.
 */
export const STREAM_MIN = 64 * 1024 * 1024
export const isLiveSize = (bytes: number): boolean => bytes >= STREAM_MIN
/** A folder at or above STREAM_MIN, or with more files than this, is sent as one ZIP made on the fly. */
export const PACK_FILES = 2_000
/** Originals this device sent are copied into its encrypted cache (for a refresh) up to this much per session. */
export const KEEP_SENT_MAX = 512 * 1024 * 1024
/** …and only while the browser would still have this much storage left. */
export const KEEP_FREE = 256 * 1024 * 1024
/** Text up to this many bytes travels inline in the item; larger text becomes a .txt file. */
export const INLINE_TEXT_MAX = 256 * 1024
/** Received chunks are folded into a composite Blob every this many bytes. */
export const BLOB_BATCH = 8 * 1024 * 1024

export const REQUEST_TIMEOUT_MS = 45_000
export const PING_INTERVAL_MS = 15_000
/**
 * A session a device joined stays on it (signed in, with its encrypted copy) until this long
 * after it was last open there. Leave, End for me and End & wipe remove it at once.
 */
export const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000
/** Longer than any copy can live. How long an ended epoch id is remembered to wipe stale devices that reappear. */
export const ENDED_TTL_MS = 45 * 24 * 60 * 60 * 1000
export const PBKDF2_ITERATIONS = 600_000

const list = (v: string | undefined): string[] =>
  (v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

/**
 * Free public STUN (no account, no credentials): one Google and one Cloudflare endpoint,
 * both anycast, dual-stack and globally replicated. Two independent operators is enough
 * for a server-reflexive candidate; every extra server is another binding request per
 * network interface (IPv4 + IPv6 on mobile data) and only duplicates candidates.
 */
const PUBLIC_STUN = ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478']

/**
 * ICE configuration. Public STUN by default (`VITE_STUN_URL` overrides it), with a small
 * candidate pool so gathering starts when the connection object is created rather than
 * when the offer is made. A TURN relay is optional (`VITE_TURN_*`); nothing needs it set.
 */
export function iceConfig(): { rtcConfig: RTCConfiguration; turnConfig?: TurnServerConfig[] } {
  const env = import.meta.env
  const stun = list(env.VITE_STUN_URL as string | undefined)
  const turn = list(env.VITE_TURN_URL as string | undefined)
  const out: { rtcConfig: RTCConfiguration; turnConfig?: TurnServerConfig[] } = {
    rtcConfig: { iceServers: (stun.length ? stun : PUBLIC_STUN).map((urls) => ({ urls })), iceCandidatePoolSize: 4 },
  }
  const custom = customTurn()
  if (custom) {
    out.turnConfig = [{ urls: custom.urls, username: custom.username || undefined, credential: custom.credential || undefined }]
  } else if (turn.length) {
    out.turnConfig = [
      {
        urls: turn,
        username: (env.VITE_TURN_USERNAME as string | undefined) || undefined,
        credential: (env.VITE_TURN_CREDENTIAL as string | undefined) || undefined,
      },
    ]
  }
  return out
}

/**
 * Nostr relays used for signaling (WSS on port 443, which office networks allow like any
 * HTTPS site). Trystero picks this many from its public list, the same ones on every
 * device for this app id; one more than its default of 5 leaves headroom when a relay is down.
 */
export const RELAY_REDUNDANCY = 6

export const hasTurn = (): boolean => !!customTurn() || list(import.meta.env.VITE_TURN_URL as string | undefined).length > 0

/**
 * Optional TURN server the user typed in Advanced network settings (their own account
 * with a TURN provider). Kept in this browser's localStorage only, never in a link, and
 * used for sessions opened afterwards.
 */
export interface CustomTurn {
  urls: string[]
  username?: string
  credential?: string
}

const TURN_KEY = 'cb.turn'

export function customTurn(): CustomTurn | null {
  try {
    const raw = localStorage.getItem(TURN_KEY)
    if (!raw) return null
    const v = JSON.parse(raw) as Partial<CustomTurn>
    const urls = Array.isArray(v.urls) ? v.urls.filter((u): u is string => typeof u === 'string' && /^turns?:/i.test(u)) : []
    if (!urls.length) return null
    return { urls, username: typeof v.username === 'string' ? v.username : undefined, credential: typeof v.credential === 'string' ? v.credential : undefined }
  } catch {
    return null
  }
}

export function setCustomTurn(t: CustomTurn | null): void {
  try {
    if (!t || !t.urls.length) localStorage.removeItem(TURN_KEY)
    else localStorage.setItem(TURN_KEY, JSON.stringify(t))
  } catch {
    /* private mode */
  }
}
