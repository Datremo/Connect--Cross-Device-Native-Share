import { getRelaySockets, setRelayConnectivity } from 'trystero'
import { iceConfig } from '../config'

/*
 * Connection watchers that Trystero 0.27 does not provide itself:
 *  - relay liveness: Trystero never pings its relay WebSockets, so a socket that an office
 *    proxy or a carrier NAT dropped silently stays "open" while every message on it is lost
 *    (the PC then never hears a phone that just scanned the QR code, until TCP gives up
 *    minutes later). probeRelays() asks each relay a no-op question; refreshRelays() swaps
 *    the sockets for fresh ones, which resubscribes and replays each room's announcement.
 *  - ICE watch: every RTCPeerConnection Trystero creates for a session (via `rtcPolyfill`),
 *    so the session can tell a handshake in flight (don't rejoin over it), a stuck one
 *    (close and redial), and report timings and candidate types.
 * Relay sockets are shared by every session of the tab, so the relay helpers are module-level.
 */

export interface RelayHealth {
  /** relay sockets this tab holds */
  total: number
  /** sockets in the OPEN state */
  open: number
  /** open sockets that answered the last probe (null: not probed yet) */
  alive: number | null
  /** open sockets that missed two probes in a row: silently dead */
  silent: number
  /** fastest probe answer, ms */
  rttMs: number | null
  checkedAt: number
}

const ZERO_ID = '0'.repeat(64)
const PROBE_TIMEOUT_MS = 6_000
const PROBE_CACHE_MS = 5_000
const REFRESH_MIN_GAP_MS = 20_000

let lastHealth: RelayHealth | null = null
let probing: Promise<RelayHealth> | null = null
let lastRefresh = 0
/** consecutive unanswered probes per socket (one slow answer on a busy device is not a dead socket) */
const misses = new WeakMap<WebSocket, number>()
/** grows while refreshing does not help (a relay that is simply blocked on this network) */
let refreshGap = REFRESH_MIN_GAP_MS

function sockets(): WebSocket[] {
  try {
    return Object.values(getRelaySockets())
  } catch {
    return []
  }
}

/** Sockets and how many are open right now (no network traffic). */
export function relaySnapshot(): { total: number; open: number } {
  const list = sockets()
  return { total: list.length, open: list.filter((ws) => ws.readyState === WebSocket.OPEN).length }
}

/** The last probe result, if any. */
export const lastRelayHealth = (): RelayHealth | null => lastHealth

/**
 * Asks every open relay a question with an empty answer (REQ for an event id that cannot
 * exist; the relay replies EOSE at once). Any frame back within 6 s proves the socket is
 * alive; two misses in a row mark it silently dead. Nothing is published, so this never counts against a relay's posting limits.
 * Shared and cached for 5 s across the tab's sessions.
 */
export function probeRelays(): Promise<RelayHealth> {
  if (probing) return probing
  if (lastHealth && Date.now() - lastHealth.checkedAt < PROBE_CACHE_MS) return Promise.resolve(lastHealth)
  probing = (async () => {
    const list = sockets()
    const open = list.filter((ws) => ws.readyState === WebSocket.OPEN)
    const answers = await Promise.all(open.map(probeOne))
    const rtts = answers.filter((v): v is number => v !== null)
    let silent = 0
    open.forEach((ws, i) => {
      const n = answers[i] === null ? (misses.get(ws) ?? 0) + 1 : 0
      misses.set(ws, n)
      if (n >= 2) silent++
    })
    lastHealth = {
      total: list.length,
      open: open.length,
      alive: rtts.length,
      silent,
      rttMs: rtts.length ? Math.round(Math.min(...rtts)) : null,
      checkedAt: Date.now(),
    }
    return lastHealth
  })().finally(() => {
    probing = null
  })
  return probing
}

function probeOne(ws: WebSocket): Promise<number | null> {
  return new Promise((resolve) => {
    const sub = `probe-${Math.random().toString(36).slice(2, 10)}`
    const t0 = performance.now()
    const done = (ms: number | null) => {
      clearTimeout(timer)
      ws.removeEventListener('message', onMessage)
      try {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(['CLOSE', sub]))
      } catch {
        /* closing */
      }
      resolve(ms)
    }
    // any frame proves the socket still carries traffic
    const onMessage = () => done(performance.now() - t0)
    const timer = setTimeout(() => done(null), PROBE_TIMEOUT_MS)
    ws.addEventListener('message', onMessage)
    try {
      ws.send(JSON.stringify(['REQ', sub, { ids: [ZERO_ID], limit: 1 }]))
    } catch {
      done(null)
    }
  })
}

/**
 * Relays look unusable: an open socket is silently dead, or none is open. A socket that is
 * merely reconnecting is left to Trystero's own retry.
 */
export function relaysUnhealthy(h: RelayHealth): boolean {
  return h.total > 0 && (h.open === 0 || h.silent > 0)
}

/**
 * Replaces every relay socket with a fresh one right away (Trystero's own offline/online
 * switch: no wait for a dead TCP connection to time out, retry back-off reset). Each
 * reconnected relay resubscribes and replays every room's latest announcement, so a device
 * that is waiting is announced again too. At most once per 20 s per tab.
 */
export function refreshRelays(): boolean {
  const now = Date.now()
  if (!navigator.onLine || now - lastRefresh < refreshGap || anyHandshake()) return false
  // refreshing again soon after the last one means it didn't help: back off (max 5 min)
  refreshGap = now - lastRefresh < refreshGap * 3 ? Math.min(refreshGap * 2, 300_000) : REFRESH_MIN_GAP_MS
  lastRefresh = now
  lastHealth = null
  setRelayConnectivity('offline')
  setRelayConnectivity('auto')
  return true
}

/** Resolves with ms until at least one relay socket is open (null after `maxMs`). */
export function firstRelayOpen(maxMs = 20_000): Promise<number | null> {
  const t0 = performance.now()
  return new Promise((resolve) => {
    const check = () => {
      const ms = performance.now() - t0
      if (relaySnapshot().open > 0) resolve(ms)
      else if (ms > maxMs) resolve(null)
      else setTimeout(check, 100)
    }
    check()
  })
}

/* ------------------------------------------------------------------ ICE */

export interface IceTrack {
  pc: RTCPeerConnection
  createdAt: number
  /** the remote offer/answer arrived: a handshake with a found device is under way */
  remoteAt: number | null
  connectedAt: number | null
  endedAt: number | null
  /** first STUN check or answer received from the other side: a live device, not a replayed ghost */
  heardAt: number | null
  /** candidate types this side gathered (host / srflx / relay) */
  local: Set<string>
}

/**
 * Nostr relays replay the last 60 s of events to every fresh subscription, so after a
 * device leaves, each rejoin can hand us its old offer again. Answering one starts an ICE
 * attempt towards an address nobody listens on. Such a "ghost" never sends a STUN check;
 * after this long without one it stops counting as a handshake in flight.
 */
const SILENT_GRACE_MS = 9_000

const HANDSHAKE_STATES = new Set<RTCPeerConnectionState>(['new', 'connecting'])
/** watches of the tab's open sessions: a relay refresh must not cut any session's handshake */
const watches = new Set<IceWatch>()

/** Some session of this tab is mid-handshake with a found device. */
export function anyHandshake(): boolean {
  for (const w of watches) if (w.handshaking()) return true
  return false
}

/** Watches the RTCPeerConnections Trystero creates for one session. */
export class IceWatch {
  readonly tracks = new Set<IceTrack>()
  /** pass as Trystero's `rtcPolyfill`: a plain RTCPeerConnection that registers itself */
  readonly Rtc: typeof RTCPeerConnection

  constructor() {
    const add = (pc: RTCPeerConnection) => this.add(pc)
    this.Rtc = class TrackedPeerConnection extends RTCPeerConnection {
      constructor(config?: RTCConfiguration) {
        super(config)
        add(this)
      }
    }
  }

  /** counts this session in anyHandshake() (idempotent) */
  register(): void {
    watches.add(this)
  }

  release(): void {
    watches.delete(this)
  }

  private add(pc: RTCPeerConnection): void {
    const t: IceTrack = { pc, createdAt: Date.now(), remoteAt: null, connectedAt: null, endedAt: null, heardAt: null, local: new Set() }
    this.tracks.add(t)
    pc.addEventListener('icecandidate', (e) => {
      const type = e.candidate?.type
      if (type) t.local.add(type)
    })
    pc.addEventListener('signalingstatechange', () => {
      if (!t.remoteAt && pc.remoteDescription) t.remoteAt = Date.now()
      if (pc.signalingState === 'closed') t.endedAt ??= Date.now()
    })
    pc.addEventListener('connectionstatechange', () => {
      const s = pc.connectionState
      if (s === 'connected') t.connectedAt ??= Date.now()
      if (s === 'failed' || s === 'closed') t.endedAt ??= Date.now()
    })
    this.prune()
  }

  private prune(): void {
    const now = Date.now()
    for (const t of this.tracks) {
      const gone = t.endedAt ?? (t.pc.connectionState === 'closed' ? now : null)
      if (gone !== null && now - gone > 120_000) this.tracks.delete(t)
    }
  }

  /** The other side's description arrived and the connection is still being set up. */
  private inHandshake(t: IceTrack): boolean {
    return t.remoteAt !== null && t.endedAt === null && HANDSHAKE_STATES.has(t.pc.connectionState)
  }

  /** In a handshake with a device that is really there (it answered, or it is still early). */
  private realHandshake(t: IceTrack, now = Date.now()): boolean {
    return this.inHandshake(t) && (t.heardAt !== null || now - t.remoteAt! < SILENT_GRACE_MS)
  }

  /** Notes which pending handshakes have heard from the other side (getStats; call every few seconds). */
  async refreshLife(): Promise<void> {
    const pending = [...this.tracks].filter((t) => t.heardAt === null && this.inHandshake(t))
    await Promise.all(
      pending.map(async (t) => {
        if (await heardFromRemote(t.pc)) t.heardAt ??= Date.now()
      }),
    )
  }

  handshaking(): boolean {
    const now = Date.now()
    for (const t of this.tracks) if (this.realHandshake(t, now)) return true
    return false
  }

  /**
   * Handshakes with a live device (it sent STUN traffic) that still have not connected
   * `ms` after its description arrived. Ghosts never qualify.
   */
  stuck(ms: number): IceTrack[] {
    const now = Date.now()
    return [...this.tracks].filter((t) => this.inHandshake(t) && t.heardAt !== null && now - t.remoteAt! > ms)
  }

  /** The connection to show in diagnostics: a connected one first, else the latest attempt. */
  focus(): IceTrack | null {
    let best: IceTrack | null = null
    const now = Date.now()
    for (const t of this.tracks) {
      if (t.remoteAt === null) continue
      // ended attempts and silent ghosts are not "the connection"
      if (t.pc.connectionState !== 'connected' && !this.realHandshake(t, now)) continue
      const live = t.pc.connectionState === 'connected'
      const bestLive = best?.pc.connectionState === 'connected'
      if (!best || (live && !bestLive) || (live === bestLive && t.remoteAt > best.remoteAt!)) best = t
    }
    return best
  }

  /** Earliest moment a live device was found at or after `since` (replayed ghosts don't count). */
  foundAfter(since: number): number | null {
    let at: number | null = null
    for (const t of this.tracks) {
      const live = t.heardAt !== null || t.connectedAt !== null
      if (live && t.remoteAt !== null && t.remoteAt >= since && (at === null || t.remoteAt < at)) at = t.remoteAt
    }
    return at
  }
}

/** The other side has sent a STUN connectivity check or answered one of ours. */
async function heardFromRemote(pc: RTCPeerConnection): Promise<boolean> {
  try {
    const stats = await pc.getStats()
    let heard = false
    stats.forEach((s: { type: string; requestsReceived?: number; responsesReceived?: number }) => {
      if (s.type === 'candidate-pair' && ((s.requestsReceived ?? 0) > 0 || (s.responsesReceived ?? 0) > 0)) heard = true
    })
    return heard
  } catch {
    return false
  }
}

/** Candidate types on both ends, from getStats (local + remote-candidate reports). */
export async function candidateTypes(pc: RTCPeerConnection): Promise<{ local: string[]; remote: string[] }> {
  const local = new Set<string>()
  const remote = new Set<string>()
  try {
    const stats = await pc.getStats()
    stats.forEach((s: { type: string; candidateType?: string }) => {
      if (s.type === 'local-candidate' && s.candidateType) local.add(s.candidateType)
      if (s.type === 'remote-candidate' && s.candidateType) remote.add(s.candidateType)
    })
  } catch {
    /* closed */
  }
  return { local: [...local], remote: [...remote] }
}

/**
 * Asks the public STUN servers for this network's public address (a throwaway
 * RTCPeerConnection, no peer, nothing sent beyond STUN binding requests). A server-
 * reflexive candidate means direct P2P across networks can work from here.
 */
export async function stunCheck(timeoutMs: number): Promise<{ result: 'ok' | 'none' | 'error'; ms: number | null }> {
  const started = performance.now()
  let pc: RTCPeerConnection
  try {
    pc = new RTCPeerConnection({ iceServers: iceConfig().rtcConfig.iceServers })
  } catch {
    return { result: 'error', ms: null }
  }
  try {
    return await new Promise((resolve) => {
      const t = setTimeout(() => resolve({ result: 'none', ms: null }), timeoutMs)
      pc.onicecandidate = (e) => {
        if (e.candidate?.type === 'srflx' || / typ srflx /.test(e.candidate?.candidate ?? '')) {
          clearTimeout(t)
          resolve({ result: 'ok', ms: Math.round(performance.now() - started) })
        } else if (!e.candidate) {
          clearTimeout(t)
          resolve({ result: 'none', ms: null })
        }
      }
      pc.createDataChannel('stun-check')
      pc.createOffer()
        .then((o) => pc.setLocalDescription(o))
        .catch(() => {
          clearTimeout(t)
          resolve({ result: 'error', ms: null })
        })
    })
  } finally {
    pc.close()
  }
}
