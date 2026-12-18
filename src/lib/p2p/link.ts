import { BULK_CHANNEL_ID, BULK_LABEL, type LaneChannel } from './bulk'
import { EDGE_MAX_PAYLOAD, type EdgeClient } from './edge'
import { CH_BULK, CH_CTL, CH_HS, SEAL_OVERHEAD, SecureError, type Handshake, type HandshakeFailure, type SecureSession } from './secure'

/**
 * One secured connection to one device over one path.
 *
 * A Wire moves opaque frames (a direct data-channel pair, or the edge relay socket). A
 * SecureLink runs the handshake from secure.ts over it, then seals every frame: control
 * messages (JSON head + optional binary body, fragmented to the wire's frame limit) on
 * channel 1, file bytes on channel 2. Anything that fails to verify closes the link.
 */

type Bytes = Uint8Array<ArrayBuffer>
const te = new TextEncoder()
const td = new TextDecoder()

/** Control channel of a direct link (the bulk lane keeps BulkHub's id 777). */
export const SEC_CHANNEL_ID = 778
const SEC_LABEL = 'connect-sec'
/** A reassembled control message may not exceed this (chunks are 256 KiB). */
const MAX_MESSAGE = 8 * 1024 * 1024
/** Sealed frames that may arrive before the handshake finishes (other channel raced it). */
const MAX_EARLY = 512

export interface Wire {
  readonly kind: 'direct' | 'edge'
  readonly maxFrame: number
  readonly isOpen: boolean
  onFrame: ((b: Bytes) => void) | null
  onOpen: (() => void) | null
  onClose: (() => void) | null
  send(frame: Bytes, bulk: boolean): boolean
  buffered(bulk: boolean): number
  whenBelow(bulk: boolean, bytes: number, fn: () => void): void
  close(): void
}

/* ------------------------------------------------------------ direct wire */

export class DirectWire implements Wire {
  readonly kind = 'direct' as const
  readonly maxFrame: number
  onFrame: ((b: Bytes) => void) | null = null
  onOpen: (() => void) | null = null
  onClose: (() => void) | null = null
  private ctl: RTCDataChannel
  private bulk: RTCDataChannel
  private queue: [Bytes, boolean][] = []
  private done = false

  /** Throws if the channels can't be created (connection closing, ids still held). */
  constructor(readonly pc: RTCPeerConnection) {
    this.maxFrame = Math.min(pc.sctp?.maxMessageSize || 65_536, 262_144)
    this.ctl = pc.createDataChannel(SEC_LABEL, { negotiated: true, id: SEC_CHANNEL_ID, ordered: true })
    try {
      this.bulk = pc.createDataChannel(BULK_LABEL, { negotiated: true, id: BULK_CHANNEL_ID, ordered: true })
    } catch (e) {
      this.ctl.close()
      throw e
    }
    for (const dc of [this.ctl, this.bulk]) {
      dc.binaryType = 'arraybuffer'
      dc.onmessage = (e: MessageEvent) => {
        if (e.data instanceof ArrayBuffer) this.onFrame?.(new Uint8Array(e.data))
      }
      dc.onopen = () => {
        this.flush()
        if (dc === this.ctl) this.onOpen?.()
      }
      dc.onclose = () => this.close()
    }
  }

  get isOpen(): boolean {
    return this.ctl.readyState === 'open'
  }

  private flush(): void {
    const rest: [Bytes, boolean][] = []
    for (const [f, bulk] of this.queue) {
      const dc = bulk ? this.bulk : this.ctl
      if (dc.readyState === 'open') dc.send(f)
      else rest.push([f, bulk])
    }
    this.queue = rest
  }

  send(frame: Bytes, bulk: boolean): boolean {
    if (this.done) return false
    const dc = bulk ? this.bulk : this.ctl
    if (dc.readyState === 'open' && !this.queue.length) {
      try {
        dc.send(frame)
      } catch {
        this.close()
        return false
      }
    } else this.queue.push([frame, bulk])
    return true
  }

  buffered(bulk: boolean): number {
    return (bulk ? this.bulk : this.ctl).bufferedAmount
  }

  whenBelow(bulk: boolean, bytes: number, fn: () => void): void {
    const dc = bulk ? this.bulk : this.ctl
    if (dc.bufferedAmount < bytes || dc.readyState !== 'open') return fn()
    dc.bufferedAmountLowThreshold = bytes
    dc.addEventListener('bufferedamountlow', () => fn(), { once: true })
  }

  close(): void {
    if (this.done) return
    this.done = true
    this.queue = []
    for (const dc of [this.ctl, this.bulk]) {
      dc.onmessage = dc.onopen = dc.onclose = null
      try {
        dc.close()
      } catch {
        /* already closed */
      }
    }
    this.onClose?.()
  }
}

/* ------------------------------------------------------------ edge wire */

export class EdgeWire implements Wire {
  readonly kind = 'edge' as const
  readonly maxFrame = EDGE_MAX_PAYLOAD
  onFrame: ((b: Bytes) => void) | null = null
  onOpen: (() => void) | null = null
  onClose: (() => void) | null = null
  private done = false

  constructor(
    private readonly edge: EdgeClient,
    readonly relayId: string,
  ) {}

  get isOpen(): boolean {
    return !this.done && this.edge.open_
  }

  deliver(b: Bytes): void {
    if (!this.done) this.onFrame?.(b)
  }

  send(frame: Bytes): boolean {
    return !this.done && this.edge.send(this.relayId, frame)
  }

  buffered(): number {
    return this.edge.bufferedAmount
  }

  whenBelow(_bulk: boolean, bytes: number, fn: () => void): void {
    this.edge.whenBelow(bytes, fn)
  }

  close(): void {
    if (this.done) return
    this.done = true
    this.onClose?.()
  }
}

/* ------------------------------------------------------------ secure link */

export interface LinkEvents {
  secure(link: SecureLink): void
  closed(link: SecureLink): void
  failed(link: SecureLink, why: HandshakeFailure | 'decrypt'): void
  ctl(link: SecureLink, head: Record<string, unknown>, body: Bytes | null): void
}

export class SecureLink {
  state: 'wait' | 'hs' | 'secure' | 'closed' = 'wait'
  session: SecureSession | null = null
  readonly createdAt = Date.now()
  pendingBulk = 0
  lane: SecureLane | null = null
  private hs: Handshake | null = null
  private accepting = false
  private peerHello: unknown = null
  private peerFin: unknown = null
  private early: Bytes[] = []
  private sendChain: Promise<unknown> = Promise.resolve()
  private recvChain: Promise<unknown> = Promise.resolve()
  private frags: Uint8Array[] = []
  private fragLen = 0

  constructor(
    readonly wire: Wire,
    private readonly prep: () => Promise<Handshake>,
    private readonly expect: { uid?: string; pid?: string } | undefined,
    private readonly ev: LinkEvents,
  ) {
    wire.onFrame = (b) => this.onFrame(b)
    wire.onClose = () => this.close()
    if (wire.isOpen) this.begin()
    else wire.onOpen = () => this.begin()
  }

  get secure(): boolean {
    return this.state === 'secure'
  }

  private begin(): void {
    if (this.state !== 'wait') return
    this.state = 'hs'
    this.prep().then(
      (hs) => {
        if (this.state === 'closed') return
        this.hs = hs
        this.sendHs(hs.hello)
        if (this.peerHello) void this.onHello(this.peerHello)
      },
      () => this.fail('format'),
    )
  }

  private sendHs(obj: unknown): void {
    const j = te.encode(JSON.stringify(obj))
    const f = new Uint8Array(1 + j.length)
    f[0] = CH_HS
    f.set(j, 1)
    this.wire.send(f, false)
  }

  private onFrame(b: Bytes): void {
    if (this.state === 'closed' || !b.length) return
    if (b[0] === CH_HS) {
      if (b.length > 8192) return this.fail('format')
      let m: Record<string, unknown>
      try {
        m = JSON.parse(td.decode(b.subarray(1))) as Record<string, unknown>
      } catch {
        return this.fail('format')
      }
      if (m?.k === 'kx1') {
        if (this.hs) void this.onHello(m)
        else this.peerHello = m
      } else if (m?.k === 'kx2') void this.onFin(m)
      return
    }
    if (this.state !== 'secure') {
      if (this.early.length >= MAX_EARLY) return this.fail('decrypt')
      this.early.push(b.slice())
      return
    }
    this.openFrame(b)
  }

  private async onHello(m: unknown): Promise<void> {
    if (!this.hs || this.session || this.accepting) return
    this.accepting = true
    const r = await this.hs.accept(m, this.expect)
    if (this.state === 'closed') return
    if (typeof r === 'string') return this.fail(r)
    this.session = r.session
    this.sendHs(r.reply)
    if (this.peerFin) void this.onFin(this.peerFin)
  }

  private async onFin(m: unknown): Promise<void> {
    if (!this.session) {
      this.peerFin = m
      return
    }
    if (this.session.confirmed || this.state !== 'hs') return
    if (!(await this.session.confirm(m))) return this.fail('confirm')
    if (this.state !== 'hs') return
    this.state = 'secure'
    this.ev.secure(this)
    const early = this.early
    this.early = []
    for (const f of early) this.openFrame(f)
  }

  private openFrame(b: Bytes): void {
    const s = this.session!
    let ch: number
    try {
      ch = s.claim(b).ch
    } catch {
      return this.fail('decrypt')
    }
    const plain = s.open(b)
    this.recvChain = this.recvChain
      .then(() => plain)
      .then(
        (p) => {
          if (this.state === 'secure') this.deliver(ch, p)
        },
        () => this.fail('decrypt'),
      )
  }

  private deliver(ch: number, p: Bytes): void {
    if (ch === CH_BULK) {
      this.lane?.deliver(p.buffer)
      return
    }
    if (!p.length) return this.fail('decrypt')
    const part = p.subarray(1)
    this.frags.push(part)
    this.fragLen += part.length
    if (this.fragLen > MAX_MESSAGE) return this.fail('decrypt')
    if (p[0] === 1) return // more fragments follow
    const msg = this.frags.length === 1 ? this.frags[0]! : concat(this.frags, this.fragLen)
    this.frags = []
    this.fragLen = 0
    if (msg.length < 4) return
    const n = new DataView(msg.buffer, msg.byteOffset, 4).getUint32(0)
    if (4 + n > msg.length) return
    let head: Record<string, unknown>
    try {
      head = JSON.parse(td.decode(msg.subarray(4, 4 + n))) as Record<string, unknown>
    } catch {
      return
    }
    if (!head || typeof head !== 'object') return
    const body = msg.length > 4 + n ? (msg.slice(4 + n) as Bytes) : null
    this.ev.ctl(this, head, body)
  }

  /** Sends a control message (sealed, fragmented to fit the wire). Resolves once it is on the wire. */
  sendCtl(head: unknown, body?: Uint8Array | null): Promise<void> {
    if (this.state !== 'secure' || !this.session) return Promise.reject(new SecureError('link not secure'))
    const hj = te.encode(JSON.stringify(head))
    const msg = new Uint8Array(4 + hj.length + (body?.length ?? 0))
    new DataView(msg.buffer).setUint32(0, hj.length)
    msg.set(hj, 4)
    if (body) msg.set(body, 4 + hj.length)
    const room = this.wire.maxFrame - SEAL_OVERHEAD - 1
    let last: Promise<void> = Promise.resolve()
    for (let off = 0; off < msg.length || off === 0; off += room) {
      const end = Math.min(msg.length, off + room)
      const plain = new Uint8Array(1 + end - off)
      plain[0] = end < msg.length ? 1 : 0
      plain.set(msg.subarray(off, end), 1)
      last = this.enqueue(this.session.seal(CH_CTL, this.session.nextSeq(CH_CTL), plain), false, 0)
      if (end >= msg.length) break
    }
    return last
  }

  /** One bulk frame (from BulkHub), sealed and sent in order. */
  sendBulk(data: Uint8Array): void {
    if (this.state !== 'secure' || !this.session) return
    this.pendingBulk += data.length
    void this.enqueue(this.session.seal(CH_BULK, this.session.nextSeq(CH_BULK), data), true, data.length)
  }

  /**
   * Seals run concurrently (bounded by the sender's flow control: at most a window of
   * frames is ever outstanding); frames leave strictly in sequence order.
   */
  private enqueue(sealed: Promise<Bytes>, bulk: boolean, n: number): Promise<void> {
    const done = this.sendChain
      .then(() => sealed)
      .then((f) => {
        if (this.state === 'closed') throw new SecureError('link closed')
        if (!this.wire.send(f, bulk)) throw new SecureError('wire closed')
      })
      .finally(() => {
        if (bulk) {
          this.pendingBulk -= n
          this.lane?.check()
        }
      })
    this.sendChain = done.catch(() => undefined)
    return done
  }

  /** A fresh lane for BulkHub over this link (the previous one, if any, goes dead). */
  newLane(): SecureLane {
    this.lane?.detach()
    this.lane = new SecureLane(this)
    return this.lane
  }

  private fail(why: HandshakeFailure | 'decrypt'): void {
    if (this.state === 'closed') return
    this.ev.failed(this, why)
    this.close()
  }

  close(): void {
    if (this.state === 'closed') return
    this.state = 'closed'
    this.session?.destroy()
    this.early = []
    this.frags = []
    this.lane?.detach()
    this.wire.close()
    this.ev.closed(this)
  }
}

const concat = (parts: Uint8Array[], n: number): Bytes => {
  const out = new Uint8Array(n)
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

/* ------------------------------------------------------------ lane for BulkHub */

export class SecureLane implements LaneChannel {
  bufferedAmountLowThreshold = 0
  onopen: (() => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onbufferedamountlow: (() => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  private dead = false
  private waiting = false
  private wireWait = false

  constructor(private readonly link: SecureLink) {}

  get readyState(): RTCDataChannelState {
    return !this.dead && this.link.secure ? 'open' : 'closed'
  }

  get bufferedAmount(): number {
    return this.link.pendingBulk + this.link.wire.buffered(true)
  }

  send(data: Uint8Array<ArrayBuffer>): void {
    if (this.dead) throw new SecureError('lane closed')
    this.link.sendBulk(data)
    if (this.bufferedAmount > this.bufferedAmountLowThreshold) this.waiting = true
  }

  deliver(buf: ArrayBuffer): void {
    if (!this.dead) this.onmessage?.({ data: buf })
  }

  /** Fires bufferedamountlow once sealing and the wire have both drained below the threshold. */
  check(): void {
    if (this.dead || !this.waiting) return
    if (this.bufferedAmount <= this.bufferedAmountLowThreshold) {
      this.waiting = false
      this.onbufferedamountlow?.()
      return
    }
    if (this.link.pendingBulk > 0 || this.wireWait) return // the next sealed frame calls check() again
    this.wireWait = true
    this.link.wire.whenBelow(true, Math.max(1, this.bufferedAmountLowThreshold), () => {
      this.wireWait = false
      this.check()
    })
  }

  /** BulkHub is done with this lane: the link stays up. */
  close(): void {
    this.detach()
  }

  detach(): void {
    if (this.dead) return
    this.dead = true
    const onclose = this.onclose
    this.onopen = this.onmessage = this.onbufferedamountlow = this.onclose = this.onerror = null
    onclose?.()
  }
}
