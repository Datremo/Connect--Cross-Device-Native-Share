import { chunkDigest } from '../transfers/integrity'
import { codecSupported, deflate, inflate } from './codec'

/**
 * Bulk fast lane: a dedicated binary RTCDataChannel for file bytes.
 *
 * Trystero stays in charge of discovery, authentication, the feed and every small
 * control message. File bytes use their own channel on the same, already
 * authenticated RTCPeerConnection (DTLS-encrypted by the browser, peer verified
 * against its identity by Trystero), so they no longer pay Trystero's per-payload
 * offer/accept round trip, its 16 KiB/64 KiB frame cap or its 64 KiB drain
 * threshold, and never queue behind (or in front of) control traffic.
 *
 * The channel is `negotiated: true` with a fixed id, so it opens on the existing
 * SCTP association without renegotiation and never reaches Trystero's
 * `ondatachannel`. Both sides create it and confirm with a `hi` handshake; a peer
 * that never answers (an older build, or a relay-routed peer with no direct
 * connection) simply keeps using the request/response path.
 *
 * Transfers are receiver-driven but sender-pushed: the receiver opens a transfer
 * (`open`, with a byte window); the sender streams chunks back to back, paced by the
 * channel's bufferedAmount watermarks and the receiver's credits, prefetching a few
 * chunks from disk so the pipe never waits on I/O. The receiver copies frames into
 * the current chunk and hands whole chunks to an ordered async consumer (disk
 * write + hash); it only grants more credit as the consumer keeps up, so memory
 * stays bounded at about one window even when the disk is slower than the network.
 *
 * Wire format (little overhead, no JSON or Base64 per chunk):
 *   data frame: u8 kind=1 | u8 flags (bit0: last frame of chunk, bit1: chunk is deflated) | u16 frame# | u32 tid | u32 chunk | payload
 *   ctl frame : u8 kind=2 | 3 bytes 0 | UTF-8 JSON (hi / open / credit / end / err / cancel)
 */

export const BULK_CHANNEL_ID = 777
export const BULK_LABEL = 'connect-bulk'
const PROTOCOL = 1
const HEADER = 12
const KIND_DATA = 1
const KIND_CTL = 2
const FLAG_LAST = 1
const FLAG_DEFLATED = 2
/** After this many chunks in a row that don't shrink, only every PROBE-th one is tried. */
const INCOMPRESSIBLE_AFTER = 4
const PROBE = 32

/**
 * Sender pauses at this many queued bytes… (Chrome refuses sends past 16 MiB queued.) A
 * deep queue keeps SCTP fed through main-thread hiccups (a phone rendering progress,
 * GC): the refill wakes on `bufferedamountlow` while 3 MiB is still queued, so the wire
 * never waits for JavaScript. It also covers high bandwidth × RTT internet paths.
 */
export const HIGH_WATER_MARK = 8 * 1024 * 1024
/** …and resumes when the browser has drained down to this. */
export const LOW_WATER_MARK = 3 * 1024 * 1024
/**
 * Disk reads are issued in blocks of about this size: each Blob read costs a fixed
 * round trip to the browser's blob store (measured ~10 ms), so 256 KiB reads cap a
 * sender near 20 MB/s while 4 MiB reads run at disk speed.
 */
const READ_BLOCK = 4 * 1024 * 1024
/** Blocks read ahead while earlier ones are on the wire. */
const PREFETCH_BLOCKS = 2
/** Bytes a sender may run ahead of the receiver's disk writer. */
export const RECEIVE_WINDOW = 16 * 1024 * 1024
/** The receiver re-grants credit after this many consumed bytes (not per chunk). */
const CREDIT_STEP = 4 * 1024 * 1024
/** A transfer with no frame and no consumer progress for this long is abandoned (and resumed elsewhere). */
const STALL_MS = 30_000
/** A sender with no credit for this long gives up (the receiver vanished). */
const CREDIT_WAIT_MS = 90_000
const HELLO_EVERY_MS = 800
const HELLO_TRIES = 25

/**
 * What a fast lane runs on: a real RTCDataChannel's shape. Connect hands BulkHub a sealed
 * lane (every frame AES-256-GCM encrypted end to end) over either a direct data channel or
 * the edge relay socket; BulkHub itself never knows which.
 */
export interface LaneChannel {
  readonly readyState: RTCDataChannelState
  readonly bufferedAmount: number
  bufferedAmountLowThreshold: number
  onopen: (() => void) | null
  onmessage: ((e: { data: unknown }) => void) | null
  onbufferedamountlow: (() => void) | null
  onclose: (() => void) | null
  onerror: (() => void) | null
  send(data: Uint8Array<ArrayBuffer>): void
  close(): void
}

/** Flow control for one kind of path. */
export interface LaneSpec {
  kind: 'direct' | 'edge'
  /** largest message the lane accepts (after its own framing) */
  maxMessage: number
  highWater: number
  lowWater: number
  /** bytes the sender may run ahead of the receiver's disk writer */
  window: number
  /** the receiver re-grants credit after this many consumed bytes */
  creditStep: number
}

export const DIRECT_LANE: Omit<LaneSpec, 'maxMessage'> = {
  kind: 'direct',
  highWater: HIGH_WATER_MARK,
  lowWater: LOW_WATER_MARK,
  window: RECEIVE_WINDOW,
  creditStep: CREDIT_STEP,
}

/**
 * Over the edge relay: 4 MiB in flight (16 frames of 256 KiB) and a credit every 1 MiB
 * (4 frames), so the relay's memory stays small while a 4G/5G link stays full; the send
 * queue pauses at 2 MiB so control messages never wait behind more than ~2 MiB of file.
 */
export const EDGE_LANE: Omit<LaneSpec, 'maxMessage'> = {
  kind: 'edge',
  highWater: 2 * 1024 * 1024,
  lowWater: 512 * 1024,
  window: 4 * 1024 * 1024,
  creditStep: 1024 * 1024,
}

type Ctl =
  /** `z`: can inflate, so chunks to this side may be deflated */
  | { op: 'hi'; v: number; z?: boolean }
  | { op: 'open'; tid: number; key: string; start: number; window: number }
  | { op: 'credit'; tid: number; limit: number }
  | { op: 'end'; tid: number; root: string }
  | { op: 'err'; tid: number; msg: string }
  | { op: 'cancel'; tid: number }

/** What a holder streams: the controller adapts a local file to this. */
export interface BulkSource {
  chunks: number
  chunkBytes(i: number): number
  /** chunks `first … first+count-1`, ideally from one read */
  read(first: number, count: number): Promise<Uint8Array<ArrayBuffer>[]>
  /** SHA-256 root over every chunk digest; `fresh` holds the digests computed during this push (index ≥ start). */
  root(fresh: (Uint8Array | undefined)[]): Promise<Uint8Array>
  onSent?(bytes: number): void
}

export interface PullOptions {
  key: string
  /** first chunk wanted (resume point) */
  start: number
  chunks: number
  chunkBytes(i: number): number
  /** called strictly in order, one chunk at a time; network intake continues meanwhile */
  consume(i: number, buf: Uint8Array<ArrayBuffer>): Promise<void>
  signal: AbortSignal
}

export class BulkError extends Error {}

interface Outgoing {
  limit: number
  sent: number
  cancelled: boolean
}

interface Incoming {
  o: PullOptions
  next: number
  buf: Uint8Array<ArrayBuffer> | null
  off: number
  frame: number
  consumedChunks: number
  consumedBytes: number
  creditedAt: number
  chain: Promise<void>
  root: Uint8Array | null
  last: number
  settled: boolean
  resolve: (root: Uint8Array) => void
  reject: (e: unknown) => void
}

class Link {
  ready = false
  /** the other side can inflate */
  inflates = false
  hello: ReturnType<typeof setInterval> | null = null
  readonly out = new Map<number, Outgoing>()
  readonly inc = new Map<number, Incoming>()
  readonly waiters = new Set<() => void>()
  readonly frame: number

  constructor(
    readonly peerId: string,
    readonly dc: LaneChannel,
    readonly spec: LaneSpec,
  ) {
    // largest power-of-two frame that fits the lane's message limit (256 KiB on the relay,
    // 128 KiB on a direct channel whose SCTP limit is 256 KiB)
    this.frame = [262_144, 131_072, 65_536, 32_768, 16_384].find((c) => c + HEADER <= spec.maxMessage) ?? 16_384
  }

  get open(): boolean {
    return this.dc.readyState === 'open'
  }

  wake(): void {
    for (const w of [...this.waiters]) w()
  }
}

const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
const unhex = (s: string): Uint8Array | null => {
  if (!/^[0-9a-f]{64}$/.test(s)) return null
  const out = new Uint8Array(32)
  for (let i = 0; i < 32; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16)
  return out
}

const isCtl = (v: unknown): v is Ctl => {
  if (!v || typeof v !== 'object') return false
  const m = v as Record<string, unknown>
  const tid = typeof m.tid === 'number' && Number.isInteger(m.tid) && m.tid >= 0 && m.tid <= 0xffffffff
  switch (m.op) {
    case 'hi':
      return typeof m.v === 'number'
    case 'open':
      return tid && typeof m.key === 'string' && m.key.length <= 128 && Number.isInteger(m.start) && (m.start as number) >= 0 && typeof m.window === 'number' && m.window > 0
    case 'credit':
      return tid && typeof m.limit === 'number'
    case 'end':
      return tid && typeof m.root === 'string'
    case 'err':
      return tid && typeof m.msg === 'string'
    case 'cancel':
      return tid
    default:
      return false
  }
}

export class BulkHub {
  private links = new Map<string, Link>()
  private readyWaiters = new Map<string, Set<() => void>>()
  private closed = false

  constructor(private readonly serve: (peerId: string, key: string) => BulkSource | null) {}

  /**
   * Runs this peer's fast lane on `dc` (idempotent; replaces the previous lane, whose
   * transfers fail with BulkError so the caller resumes them on the new one). `null` only
   * drops the current lane.
   */
  attach(peerId: string, dc: LaneChannel | null, spec?: LaneSpec): void {
    if (this.closed) return
    const cur = this.links.get(peerId)
    if (cur && cur.dc === dc && (dc.readyState === 'open' || dc.readyState === 'connecting')) return
    if (cur) this.drop(peerId)
    if (!dc || !spec || dc.readyState === 'closed' || dc.readyState === 'closing') return
    dc.bufferedAmountLowThreshold = spec.lowWater
    const link = new Link(peerId, dc, spec)
    this.links.set(peerId, link)
    dc.onopen = () => this.startHello(link)
    dc.onmessage = (e) => this.onFrame(link, e.data)
    dc.onbufferedamountlow = () => link.wake()
    dc.onclose = dc.onerror = () => {
      if (this.links.get(peerId) === link) this.drop(peerId)
    }
    if (dc.readyState === 'open') this.startHello(link)
  }

  /** Which path the confirmed lane to this peer runs on. */
  laneKind(peerId: string): LaneSpec['kind'] | null {
    const l = this.links.get(peerId)
    return l && l.ready && l.open ? l.spec.kind : null
  }

  /** The fast lane to this peer is confirmed on both ends. */
  ready(peerId: string): boolean {
    const l = this.links.get(peerId)
    return !!l && l.ready && l.open
  }

  /** Resolves true once the lane to `peerId` is confirmed, false after `ms`. */
  whenReady(peerId: string, ms: number): Promise<boolean> {
    if (this.ready(peerId)) return Promise.resolve(true)
    if (!this.links.has(peerId)) return Promise.resolve(false)
    return new Promise((resolve) => {
      const set = this.readyWaiters.get(peerId) ?? new Set()
      this.readyWaiters.set(peerId, set)
      const done = () => {
        clearTimeout(t)
        set.delete(done)
        resolve(this.ready(peerId))
      }
      const t = setTimeout(done, ms)
      set.add(done)
    })
  }

  drop(peerId: string): void {
    const link = this.links.get(peerId)
    if (!link) return
    this.links.delete(peerId)
    if (link.hello) clearInterval(link.hello)
    for (const st of link.inc.values()) this.fail(link, st, new BulkError('Connection to the sending device was lost'), false)
    for (const o of link.out.values()) o.cancelled = true
    link.wake()
    link.dc.onopen = link.dc.onmessage = link.dc.onbufferedamountlow = link.dc.onclose = link.dc.onerror = null
    try {
      link.dc.close()
    } catch {
      /* already closed */
    }
    for (const w of [...(this.readyWaiters.get(peerId) ?? [])]) w()
  }

  close(): void {
    this.closed = true
    for (const id of [...this.links.keys()]) this.drop(id)
  }

  /* ------------------------------------------------------------ receiving */

  /**
   * Pulls chunks `start…chunks-1` of `key` from `peerId`, handing each to `consume` in
   * order. Resolves with the sender's SHA-256 root once every chunk is consumed.
   * Rejects (BulkError) on loss / stall / remote error, after which the caller can
   * resume from the chunks it has consumed so far.
   */
  pull(peerId: string, o: PullOptions): Promise<Uint8Array> {
    const link = this.links.get(peerId)
    if (!link || !this.ready(peerId)) return Promise.reject(new BulkError('fast lane unavailable'))
    if (o.signal.aborted) return Promise.reject(new BulkError('cancelled'))
    let tid = 0
    do tid = crypto.getRandomValues(new Uint32Array(1))[0]!
    while (link.inc.has(tid))
    return new Promise<Uint8Array>((resolve, reject) => {
      const st: Incoming = {
        o,
        next: o.start,
        buf: null,
        off: 0,
        frame: 0,
        consumedChunks: 0,
        consumedBytes: 0,
        creditedAt: 0,
        chain: Promise.resolve(),
        root: null,
        last: Date.now(),
        settled: false,
        resolve,
        reject,
      }
      link.inc.set(tid, st)
      const onAbort = () => this.fail(link, st, new BulkError('cancelled'), true, tid)
      o.signal.addEventListener('abort', onAbort, { once: true })
      const watchdog = setInterval(() => {
        if (Date.now() - st.last > STALL_MS) this.fail(link, st, new BulkError('The transfer stalled'), true, tid)
      }, 5_000)
      const cleanup = () => {
        clearInterval(watchdog)
        o.signal.removeEventListener('abort', onAbort)
        link.inc.delete(tid)
      }
      st.resolve = (root) => {
        cleanup()
        resolve(root)
      }
      st.reject = (e) => {
        cleanup()
        reject(e)
      }
      if (o.start >= o.chunks) {
        // nothing left to move: still ask for the root
        st.next = o.chunks
      }
      this.sendCtl(link, { op: 'open', tid, key: o.key, start: o.start, window: link.spec.window })
    })
  }

  private onData(link: Link, data: ArrayBuffer): void {
    const v = new DataView(data)
    const flags = v.getUint8(1)
    const frameNo = v.getUint16(2)
    const tid = v.getUint32(4)
    const chunk = v.getUint32(8)
    const st = link.inc.get(tid)
    if (!st || st.settled) return
    st.last = Date.now()
    const { o } = st
    if (chunk !== st.next || chunk >= o.chunks || frameNo !== st.frame) {
      this.fail(link, st, new BulkError('A piece arrived out of order'), true, tid)
      return
    }
    const payload = new Uint8Array(data, HEADER)
    if (!st.buf) {
      st.buf = new Uint8Array(o.chunkBytes(chunk))
      st.off = 0
    }
    if (st.off + payload.byteLength > st.buf.byteLength) {
      this.fail(link, st, new BulkError('A piece arrived with the wrong size'), true, tid)
      return
    }
    st.buf.set(payload, st.off)
    st.off += payload.byteLength
    st.frame++
    if (!(flags & FLAG_LAST)) return
    const size = st.buf.byteLength
    const deflated = (flags & FLAG_DEFLATED) !== 0
    if (!deflated && st.off !== size) {
      this.fail(link, st, new BulkError('A piece arrived with the wrong size'), true, tid)
      return
    }
    // inflating starts at once (in a worker); the consumer still gets chunks strictly in order
    const ready: Uint8Array<ArrayBuffer> | Promise<Uint8Array<ArrayBuffer>> = deflated ? inflate(st.buf.subarray(0, st.off), size) : st.buf
    if (ready instanceof Promise) ready.catch(() => undefined)
    const i = st.next++
    st.buf = null
    st.frame = 0
    // network intake never waits for the disk: whole chunks queue behind the consumer
    st.chain = st.chain.then(async () => {
      if (st.settled) return
      const buf = await ready
      if (st.settled) return
      await o.consume(i, buf)
      st.consumedChunks++
      st.consumedBytes += size
      st.last = Date.now()
      if (st.consumedBytes - st.creditedAt >= link.spec.creditStep) {
        st.creditedAt = st.consumedBytes
        this.sendCtl(link, { op: 'credit', tid, limit: st.consumedBytes + link.spec.window })
      }
      this.maybeFinish(st)
    })
    st.chain.catch((e: unknown) => this.fail(link, st, e, true, tid))
  }

  private maybeFinish(st: Incoming): void {
    if (st.settled || !st.root) return
    if (st.next !== st.o.chunks || st.o.start + st.consumedChunks !== st.o.chunks) return
    st.settled = true
    st.resolve(st.root)
  }

  private fail(link: Link, st: Incoming, e: unknown, tellSender: boolean, tid?: number): void {
    if (st.settled) return
    st.settled = true
    if (tellSender && tid !== undefined && link.open) this.sendCtl(link, { op: 'cancel', tid })
    st.reject(e instanceof Error ? e : new BulkError(String(e)))
  }

  /* ------------------------------------------------------------ sending */

  private async push(link: Link, tid: number, key: string, start: number, window: number): Promise<void> {
    const src = this.serve(link.peerId, key)
    if (!src || start > src.chunks) {
      this.sendCtl(link, { op: 'err', tid, msg: 'not available' })
      return
    }
    const st: Outgoing = { limit: window, sent: 0, cancelled: false }
    link.out.set(tid, st)
    try {
      const n = src.chunks
      const fresh = new Array<Uint8Array | undefined>(n)
      const hashing: Promise<void>[] = []
      // read-ahead in large blocks: disk reads overlap with transmission
      const per = Math.max(1, Math.floor(READ_BLOCK / Math.max(1, src.chunkBytes(0))))
      const ahead: { first: number; p: Promise<Uint8Array<ArrayBuffer>[]>; packed: Promise<(Promise<Uint8Array<ArrayBuffer> | null> | null)[]> }[] = []
      // compression runs ahead with the reads, and backs off on data that doesn't shrink
      const squeeze = link.inflates && codecSupported()
      let misses = 0
      const pack = (i: number, b: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer> | null> | null => {
        if (!squeeze || (misses >= INCOMPRESSIBLE_AFTER && i % PROBE !== 0)) return null
        return deflate(b).then((z) => {
          misses = z ? 0 : misses + 1
          return z
        })
      }
      let nextRead = start
      const fill = () => {
        while (ahead.length < PREFETCH_BLOCKS && nextRead < n) {
          const count = Math.min(per, n - nextRead)
          const p = src.read(nextRead, count)
          const first = nextRead
          const packed = p.then((bufs) => bufs.map((b, k) => pack(first + k, b)))
          packed.catch(() => undefined)
          ahead.push({ first, p, packed })
          nextRead += count
        }
      }
      fill()
      while (ahead.length) {
        const block = ahead.shift()!
        const bufs = await block.p
        const packed = await block.packed
        fill()
        for (let k = 0; k < bufs.length; k++) {
          if (st.cancelled) return
          const i = block.first + k
          const bytes = bufs[k]!
          if (bytes.byteLength !== src.chunkBytes(i)) throw new Error('read size mismatch')
          hashing.push(chunkDigest(bytes).then((d) => void (fresh[i] = d)))
          const small = await packed[k]
          const wire = small ?? bytes
          let frameNo = 0
          for (let off = 0; off < wire.byteLength || (off === 0 && wire.byteLength === 0); off += link.frame) {
            await this.room(link, st)
            const end = Math.min(wire.byteLength, off + link.frame)
            const frame = new Uint8Array(HEADER + (end - off))
            const v = new DataView(frame.buffer)
            v.setUint8(0, KIND_DATA)
            v.setUint8(1, (end === wire.byteLength ? FLAG_LAST : 0) | (small ? FLAG_DEFLATED : 0))
            v.setUint16(2, frameNo++)
            v.setUint32(4, tid)
            v.setUint32(8, i)
            frame.set(wire.subarray(off, end), HEADER)
            link.dc.send(frame)
            if (wire.byteLength === 0) break
          }
          st.sent += bytes.byteLength // credits count real bytes: that is what the receiver holds
          src.onSent?.(bytes.byteLength)
        }
      }
      await Promise.all(hashing)
      if (st.cancelled) return
      const root = await src.root(fresh)
      if (st.cancelled) return
      this.sendCtl(link, { op: 'end', tid, root: hex(root) })
    } catch (e) {
      if (!st.cancelled && link.open) this.sendCtl(link, { op: 'err', tid, msg: e instanceof Error ? e.message : 'failed' })
    } finally {
      link.out.delete(tid)
    }
  }

  /** Waits until the channel has room (below the high-water mark) and the receiver has granted credit. */
  private async room(link: Link, st: Outgoing): Promise<void> {
    const since = Date.now()
    for (;;) {
      if (st.cancelled || !link.open) throw new BulkError('cancelled')
      const credit = st.sent < st.limit
      if (credit && link.dc.bufferedAmount < link.spec.highWater) return
      if (!credit && Date.now() - since > CREDIT_WAIT_MS) throw new BulkError('receiver stopped reading')
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(t)
          link.waiters.delete(done)
          resolve()
        }
        const t = setTimeout(done, credit ? 1_000 : 5_000)
        link.waiters.add(done)
      })
    }
  }

  /* ------------------------------------------------------------ framing */

  private startHello(link: Link): void {
    if (link.hello || link.ready) return
    let tries = 0
    const hi = () => {
      if (link.ready || !link.open || tries++ >= HELLO_TRIES) {
        if (link.hello) clearInterval(link.hello)
        link.hello = null
        return
      }
      this.sendCtl(link, { op: 'hi', v: PROTOCOL, z: codecSupported() })
    }
    hi()
    link.hello = setInterval(hi, HELLO_EVERY_MS)
  }

  private sendCtl(link: Link, msg: Ctl): void {
    if (!link.open) return
    const json = new TextEncoder().encode(JSON.stringify(msg))
    const frame = new Uint8Array(4 + json.byteLength)
    frame[0] = KIND_CTL
    frame.set(json, 4)
    try {
      link.dc.send(frame)
    } catch {
      /* closing: the close handler fails the transfers */
    }
  }

  private onFrame(link: Link, data: unknown): void {
    if (!(data instanceof ArrayBuffer) || data.byteLength < 4) return
    const kind = new Uint8Array(data, 0, 1)[0]
    if (kind === KIND_DATA) {
      if (data.byteLength >= HEADER) this.onData(link, data)
      return
    }
    if (kind !== KIND_CTL || data.byteLength > 16_384) return
    let msg: unknown
    try {
      msg = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4)))
    } catch {
      return
    }
    if (!isCtl(msg)) return
    switch (msg.op) {
      case 'hi': {
        if (msg.v !== PROTOCOL) return
        const first = !link.ready
        link.inflates = msg.z === true
        link.ready = true
        if (link.hello) clearInterval(link.hello)
        link.hello = null
        if (first) this.sendCtl(link, { op: 'hi', v: PROTOCOL, z: codecSupported() })
        for (const w of [...(this.readyWaiters.get(link.peerId) ?? [])]) w()
        return
      }
      case 'open':
        if (!link.out.has(msg.tid)) void this.push(link, msg.tid, msg.key, msg.start, Math.min(msg.window, 64 * 1024 * 1024))
        return
      case 'credit': {
        const o = link.out.get(msg.tid)
        if (o && msg.limit > o.limit) {
          o.limit = msg.limit
          link.wake()
        }
        return
      }
      case 'cancel': {
        const o = link.out.get(msg.tid)
        if (o) {
          o.cancelled = true
          link.wake()
        }
        return
      }
      case 'end': {
        const st = link.inc.get(msg.tid)
        if (!st || st.settled) return
        st.last = Date.now()
        const root = unhex(msg.root)
        if (!root || st.next !== st.o.chunks) {
          this.fail(link, st, new BulkError('The transfer ended early'), false)
          return
        }
        st.root = root
        void st.chain.then(() => this.maybeFinish(st))
        return
      }
      case 'err': {
        const st = link.inc.get(msg.tid)
        if (st) this.fail(link, st, new BulkError(msg.msg === 'not available' ? 'The sending device no longer has this file' : 'The sending device stopped the transfer'), false)
        return
      }
    }
  }
}
