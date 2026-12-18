/**
 * Client for the Connect edge relay (`relay-worker/`): one WebSocket per open session,
 * to `wss://<relay>/room/<sha256 of the room code>?peerId=<random per tab>`.
 *
 * The relay only routes: every frame is `u8 version/type | 16-byte target | 16-byte
 * sender | payload`, and the payload is always a sealed frame from `secure.ts` (or a
 * handshake that reveals nothing but public keys and MACs). It sends JSON presence notes
 * (welcome / join / leave) and answers "ping" with "pong" without waking up.
 */

type Bytes = Uint8Array<ArrayBuffer>

export const EDGE_HEADER = 33
const FRAME_TYPE = 0x11 // version 1, link frame
/** The relay refuses frames above 1 MiB (+ header). */
export const EDGE_MAX_PAYLOAD = 1024 * 1024
const PING_EVERY_MS = 20_000
const PONG_WITHIN_MS = 8_000
const BACKOFF_MS = [500, 1_000, 2_000, 4_000, 8_000, 15_000]

export type EdgeStatus = 'off' | 'connecting' | 'open' | 'down'

/** The relay URL from the build (`VITE_EDGE_RELAY_URL`), or null when none is set. */
export function edgeUrl(): string | null {
  const raw = (import.meta.env.VITE_EDGE_RELAY_URL as string | undefined)?.trim()
  if (!raw) return null
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:' && u.protocol !== 'http:' && u.protocol !== 'wss:' && u.protocol !== 'ws:') return null
    return u.origin.replace(/^http/, 'ws')
  } catch {
    return null
  }
}

const httpOrigin = (ws: string): string => ws.replace(/^ws/, 'http')

/** Round trip to the relay's `/health` (ms), or null if it doesn't answer in time. */
export async function edgeHealth(timeoutMs = 3_000): Promise<number | null> {
  const url = edgeUrl()
  if (!url) return null
  const ac = new AbortController()
  const t = setTimeout(() => ac.abort(), timeoutMs)
  const started = performance.now()
  try {
    const r = await fetch(`${httpOrigin(url)}/health`, { cache: 'no-store', signal: ac.signal, credentials: 'omit', referrerPolicy: 'no-referrer' })
    if (!r.ok) return null
    const body = (await r.json()) as { ok?: unknown }
    return body.ok === true ? Math.round(performance.now() - started) : null
  } catch {
    return null
  } finally {
    clearTimeout(t)
  }
}

const toHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
const fromHex = (s: string): Bytes => {
  const out = new Uint8Array(16)
  for (let i = 0; i < 16; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16)
  return out
}

export interface EdgeEvents {
  /** The socket (re)opened: `peers` are the relay ids already in the room. */
  welcome(peers: string[]): void
  join(peer: string): void
  leave(peer: string): void
  frame(from: string, payload: Bytes): void
  status(s: EdgeStatus): void
}

export class EdgeClient {
  /** this tab's relay id: random, only for routing, kept across reconnects of this session */
  readonly self = toHex(crypto.getRandomValues(new Uint8Array(16)))
  private selfBytes = fromHex(this.self)
  private ws: WebSocket | null = null
  private closed = false
  private attempt = 0
  private retry: ReturnType<typeof setTimeout> | null = null
  private pinger: ReturnType<typeof setInterval> | null = null
  private pingSentAt = 0
  private lowPoll: ReturnType<typeof setInterval> | null = null
  private lowWaiters = new Set<() => void>()
  status: EdgeStatus = 'connecting'
  rttMs: number | null = null
  openedMs: number | null = null
  private startedAt = performance.now()
  peers = new Set<string>()

  constructor(
    private readonly base: string,
    private readonly roomHash: string,
    private readonly ev: EdgeEvents,
  ) {
    this.open()
  }

  private setStatus(s: EdgeStatus): void {
    if (this.status === s) return
    this.status = s
    this.ev.status(s)
  }

  private open(): void {
    if (this.closed) return
    this.setStatus('connecting')
    let ws: WebSocket
    try {
      ws = new WebSocket(`${this.base}/room/${this.roomHash}?peerId=${this.self}`)
    } catch {
      this.scheduleRetry()
      return
    }
    ws.binaryType = 'arraybuffer'
    this.ws = ws
    ws.onmessage = (e) => {
      if (this.ws !== ws) return
      if (typeof e.data === 'string') return this.onText(e.data)
      const buf = e.data as ArrayBuffer
      if (buf.byteLength <= EDGE_HEADER) return
      const head = new Uint8Array(buf, 0, EDGE_HEADER)
      if (head[0] !== FRAME_TYPE) return
      this.ev.frame(toHex(head.subarray(17, 33)), new Uint8Array(buf, EDGE_HEADER) as Bytes)
    }
    ws.onclose = ws.onerror = () => {
      if (this.ws !== ws) return
      this.ws = null
      this.stopPing()
      for (const p of this.peers) this.ev.leave(p)
      this.peers.clear()
      this.scheduleRetry()
    }
  }

  private onText(text: string): void {
    if (text === 'pong') {
      if (this.pingSentAt) this.rttMs = Math.round(performance.now() - this.pingSentAt)
      this.pingSentAt = 0
      return
    }
    let m: { t?: unknown; peers?: unknown; peer?: unknown }
    try {
      m = JSON.parse(text) as typeof m
    } catch {
      return
    }
    const ok = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v) && v !== this.self
    if (m.t === 'welcome' && Array.isArray(m.peers)) {
      this.attempt = 0
      this.openedMs ??= Math.round(performance.now() - this.startedAt)
      const list = m.peers.filter(ok)
      this.peers = new Set(list)
      this.setStatus('open')
      this.startPing()
      this.ev.welcome(list)
    } else if (m.t === 'join' && ok(m.peer)) {
      this.peers.add(m.peer)
      this.ev.join(m.peer)
    } else if (m.t === 'leave' && ok(m.peer)) {
      if (this.peers.delete(m.peer)) this.ev.leave(m.peer)
    }
  }

  private startPing(): void {
    this.stopPing()
    const beat = () => {
      const ws = this.ws
      if (!ws || ws.readyState !== WebSocket.OPEN) return
      if (this.pingSentAt && performance.now() - this.pingSentAt > PONG_WITHIN_MS) {
        // silently dead socket (NAT rebinding, Wi-Fi ↔ mobile switch): replace it
        this.pingSentAt = 0
        this.reconnectNow()
        return
      }
      if (!this.pingSentAt) {
        this.pingSentAt = performance.now()
        ws.send('ping')
      }
    }
    beat()
    // a ping goes out every PING_EVERY_MS; the faster tick only checks an unanswered one's deadline
    let n = 0
    this.pinger = setInterval(() => {
      n++
      if (this.pingSentAt || n % 4 === 0) beat()
    }, PING_EVERY_MS / 4)
  }

  private stopPing(): void {
    if (this.pinger) clearInterval(this.pinger)
    this.pinger = null
    this.pingSentAt = 0
  }

  private scheduleRetry(): void {
    if (this.closed || this.retry) return
    this.setStatus('down')
    const wait = BACKOFF_MS[Math.min(this.attempt++, BACKOFF_MS.length - 1)]!
    this.retry = setTimeout(() => {
      this.retry = null
      this.open()
    }, wait)
  }

  /** Drops the socket and opens a fresh one at once (network change, dead socket). */
  reconnectNow(): void {
    if (this.closed) return
    const ws = this.ws
    this.ws = null
    this.stopPing()
    try {
      ws?.close()
    } catch {
      /* already closed */
    }
    for (const p of this.peers) this.ev.leave(p)
    this.peers.clear()
    if (this.retry) clearTimeout(this.retry)
    this.retry = null
    this.attempt = 0
    this.open()
  }

  /** Checks the socket now (back from background, network change): a dead one is replaced. */
  probe(): void {
    if (this.closed) return
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return this.reconnectNow()
    if (!this.pingSentAt) {
      this.pingSentAt = performance.now()
      this.ws.send('ping')
    }
  }

  get open_(): boolean {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN && this.status === 'open'
  }

  get bufferedAmount(): number {
    return this.ws?.bufferedAmount ?? 0
  }

  /** Sends `payload` to one relay peer; false if the socket is not open. */
  send(to: string, payload: Uint8Array): boolean {
    const ws = this.ws
    if (!ws || ws.readyState !== WebSocket.OPEN || payload.length > EDGE_MAX_PAYLOAD) return false
    const frame = new Uint8Array(EDGE_HEADER + payload.length)
    frame[0] = FRAME_TYPE
    frame.set(fromHex(to), 1)
    frame.set(this.selfBytes, 17)
    frame.set(payload, EDGE_HEADER)
    ws.send(frame)
    return true
  }

  /** Calls `fn` once the socket's send queue is below `bytes` (WebSockets have no low-water event). */
  whenBelow(bytes: number, fn: () => void): void {
    if (this.bufferedAmount < bytes) return fn()
    const check = () => {
      if (this.bufferedAmount < bytes || !this.ws) {
        this.lowWaiters.delete(check)
        fn()
      }
      if (!this.lowWaiters.size && this.lowPoll) {
        clearInterval(this.lowPoll)
        this.lowPoll = null
      }
    }
    this.lowWaiters.add(check)
    this.lowPoll ??= setInterval(() => {
      for (const w of [...this.lowWaiters]) w()
    }, 15)
  }

  close(): void {
    this.closed = true
    if (this.retry) clearTimeout(this.retry)
    if (this.lowPoll) clearInterval(this.lowPoll)
    this.lowWaiters.clear()
    this.stopPing()
    const ws = this.ws
    this.ws = null
    try {
      ws?.close(1000)
    } catch {
      /* already closed */
    }
    this.peers.clear()
    this.setStatus('off')
  }
}
