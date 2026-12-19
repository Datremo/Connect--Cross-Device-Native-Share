import { joinRoom, type JsonValue, type Room, type RoomError } from 'trystero'
import { APP_ID, RELAY_REDUNDANCY, iceConfig } from '../config'
import { DIRECT_LANE, EDGE_LANE, type BulkHub, type LaneSpec } from './bulk'
import { EdgeClient, EDGE_MAX_PAYLOAD, edgeUrl, type EdgeStatus } from './edge'
import { DirectWire, EdgeWire, SecureLink, type LinkEvents } from './link'
import {
  Handshake,
  SEAL_OVERHEAD,
  edgeRoomHash,
  ephemeralIdentity,
  localIdentity,
  passcodeAuthKey,
  type DeviceIdentity,
  type PairCode,
} from './secure'

/**
 * Hybrid transport: one logical connection per device, carried by whichever secured
 * path is up.
 *
 *  1. Direct WebRTC (Trystero over Nostr signaling, public STUN): always attempted, and
 *     preferred for everything. Zero bytes through any server.
 *  2. Encrypted edge tunnel (relay-worker over WSS/443), only when `VITE_EDGE_RELAY_URL`
 *     is set and the user keeps Smart mode: devices meet there within one round trip,
 *     so they see each other (and small messages flow) before ICE finishes. File bytes
 *     wait up to 3.5 s for a direct path, then use the tunnel.
 *  3. Make-before-break: while a device is only reachable through the tunnel, this side
 *     (the one with the smaller userId, so only one redials) retries the direct path
 *     after 10 s, after 30 s, and when the page comes back to the front or the network
 *     changes (at most 6 times in 10 min). The moment a direct link verifies, messages
 *     and file lanes move to it; a transfer in flight resumes on it from the next chunk.
 *     If the direct link later drops (Wi-Fi ↔ mobile data), the tunnel carries on and
 *     the upgrade loop starts again.
 *
 * Both paths carry the same sealed frames (secure.ts): the relay sees only ciphertext,
 * and a direct link is encrypted twice (DTLS + Connect's own AES-GCM).
 *
 * The API mirrors the slice of Trystero's Room the session controller uses (ctl,
 * chunk / digest requests, profile, ping, peer events), so the controller is unchanged
 * in what it sends and receives.
 */

/** hidden longer than this → treat the relay socket as dead on return */
const LONG_SLEEP_MS = 15_000

export type LinkPath = 'direct' | 'edge'
export type TransportMode = 'smart' | 'direct'

const PAYLOAD_GRACE_MS = 3_500
const UPGRADE_AFTER_MS = [10_000, 30_000]
const UPGRADE_BUDGET = 6
const UPGRADE_WINDOW_MS = 10 * 60_000
const UPGRADE_MIN_GAP_MS = 8_000

const MODE_KEY = 'cb.transport'

/** The user's privacy choice (Settings), local to this browser. */
export function transportMode(): TransportMode {
  try {
    return localStorage.getItem(MODE_KEY) === 'direct' ? 'direct' : 'smart'
  } catch {
    return 'smart'
  }
}
export function setTransportMode(m: TransportMode): void {
  try {
    localStorage.setItem(MODE_KEY, m)
  } catch {
    /* private mode */
  }
}
/** Whether sessions opened now use the edge tunnel. */
export const edgeEnabled = (): boolean => !!edgeUrl() && transportMode() === 'smart'

export interface MsgCtx {
  peerId: string
  userId: string
}
export interface ProfileCtx {
  userId: string
  self: boolean
  removed: boolean
}
export type HybridError = RoomError | { code: 'auth-failed'; message: string }

interface Peer {
  id: string
  userId: string
  direct: SecureLink | null
  edge: SecureLink | null
  joinedAt: number
  edgeOnlySince: number | null
  timers: ReturnType<typeof setTimeout>[]
  laneLink: SecureLink | null
  profile: JsonValue | undefined
}

interface Pending {
  resolve: (b: ArrayBuffer) => void
  reject: (e: unknown) => void
}

type Handler<A extends unknown[]> = (...a: A) => unknown
const listeners = <A extends unknown[]>() => {
  const set = new Set<Handler<A>>()
  return {
    add(h: Handler<A>) {
      set.add(h)
      return () => void set.delete(h)
    },
    emit(...a: A) {
      for (const h of [...set]) {
        try {
          void h(...a)
        } catch {
          /* a listener's own problem */
        }
      }
    },
  }
}

export interface HybridOptions {
  room: string
  passcode: string
  /** tracked RTCPeerConnection class (IceWatch), so the session sees every handshake */
  rtc?: typeof RTCPeerConnection
  /** 'local': this profile's persistent identity; 'none': a throwaway one (never stored) */
  identity: 'local' | 'none'
  bulk?: BulkHub | null
  /** use the edge tunnel (Smart mode with a relay configured) */
  edge: boolean
}

export class HybridRoom {
  private trystero: Room
  private edgeClient: EdgeClient | null = null
  private peers = new Map<string, Peer>()
  private directLinks = new Map<string, SecureLink>()
  private edgeLinks = new Map<string, SecureLink>()
  private readonly selfInfo: Promise<{ peerId: string; userId: string }>
  private readonly identity: Promise<DeviceIdentity>
  private readonly auth: Promise<CryptoKey>
  private readonly scope: Promise<string>
  private throwaway: ReturnType<typeof ephemeralIdentity> | null = null
  private left = false
  private selfUserId: string | null = null
  private selfProfile: JsonValue | undefined
  private nextId = 1
  private pending = new Map<number, Pending>()
  private pings = new Map<number, (ms: number) => void>()
  private upgrades: number[] = []
  private lastUpgrade = 0
  private trysteroUnsubs: (() => void)[] = []

  private joinL = listeners<[{ peerId: string; userId: string }]>()
  private leaveL = listeners<[{ peerId: string; userId: string }]>()
  private errorL = listeners<[HybridError]>()
  private ctlL = listeners<[unknown, MsgCtx]>()
  private profileL = listeners<[JsonValue | undefined, ProfileCtx]>()
  private reqH = new Map<string, (data: JsonValue, ctx: MsgCtx) => Promise<ArrayBuffer | Uint8Array | null | undefined>>()

  constructor(private readonly opts: HybridOptions) {
    if (opts.identity === 'none') this.throwaway = ephemeralIdentity()
    this.trystero = this.openTrystero()
    this.selfInfo = this.trystero.getSelf().then((s) => {
      this.selfUserId = s.userId
      return { peerId: s.peerId, userId: s.userId }
    })
    this.identity = this.throwaway
      ? this.throwaway.then((t) => t.device)
      : this.selfInfo.then(async ({ userId }) => {
          // Trystero writes its record before it resolves getSelf; retry briefly anyway
          for (let i = 0; i < 20; i++) {
            const id = await localIdentity(userId)
            if (id) return id
            await new Promise((r) => setTimeout(r, 150))
          }
          throw new Error('device identity unavailable')
        })
    this.auth = passcodeAuthKey(opts.room, opts.passcode)
    this.scope = edgeRoomHash(opts.room)
    const base = opts.edge ? edgeUrl() : null
    if (base) {
      void this.scope.then((hash) => {
        if (this.left) return
        this.edgeClient = new EdgeClient(base, hash, {
          welcome: (ids) => {
            for (const id of ids) this.openEdgeLink(id)
          },
          join: (id) => this.openEdgeLink(id),
          leave: (id) => this.edgeLinks.get(id)?.close(),
          frame: (from, payload) => {
            let link = this.edgeLinks.get(from)
            if (!link || link.state === 'closed') {
              // only a handshake starts a link; stray sealed frames of a closed one are dropped
              if (payload[0] !== 0) return
              link = this.openEdgeLink(from)
            }
            ;(link.wire as EdgeWire).deliver(payload)
          },
          status: (s) => {
            if (s === 'open') this.statusChanged()
          },
        })
      })
    }
    addEventListener('online', this.onNetwork)
    document.addEventListener('visibilitychange', this.onVisible)
    document.addEventListener('resume', this.onResume)
  }

  /* ------------------------------------------------------------ trystero (direct path) */

  private openTrystero(): Room {
    const throwaway = this.throwaway
    const r = joinRoom(
      {
        appId: APP_ID,
        password: this.opts.passcode,
        ...iceConfig(),
        trickleIce: true,
        rtcPolyfill: this.opts.rtc,
        relayConfig: { redundancy: RELAY_REDUNDANCY },
        identity: throwaway ? async () => (await throwaway).trystero : 'local',
      },
      this.opts.room,
    )
    this.trysteroUnsubs = [
      r.onPeerJoin(({ peerId, userId }) => this.onDirect(r, peerId, userId)),
      r.onPeerLeave(({ peerId }) => {
        if (this.trystero === r) this.directLinks.get(peerId)?.close()
      }),
      r.onError((e) => {
        if (this.trystero === r) this.errorL.emit(e)
      }),
    ]
    return r
  }

  private onDirect(r: Room, peerId: string, userId: string): void {
    if (this.left || this.trystero !== r) return
    const pc = r.getPeers()[peerId]?.connection
    if (!pc) return
    this.directLinks.get(peerId)?.close()
    let wire: DirectWire
    try {
      wire = new DirectWire(pc)
    } catch {
      return
    }
    const link = new SecureLink(wire, () => this.handshake(), { uid: userId, pid: peerId }, this.linkEvents)
    this.directLinks.set(peerId, link)
  }

  /**
   * Leaves and rejoins the Trystero room only (the tunnel stays up), so every device
   * re-offers a fresh ICE attempt. Used by the upgrade loop when nothing is direct.
   */
  redialDirect(): void {
    if (this.left) return
    for (const l of [...this.directLinks.values()]) l.close()
    for (const u of this.trysteroUnsubs) u()
    const old = this.trystero
    void old.leave().catch(() => undefined)
    this.trystero = this.openTrystero()
  }

  /* ------------------------------------------------------------ edge (tunnel path) */

  private openEdgeLink(relayId: string): SecureLink {
    this.edgeLinks.get(relayId)?.close()
    const link = new SecureLink(new EdgeWire(this.edgeClient!, relayId), () => this.handshake(), undefined, this.linkEvents)
    this.edgeLinks.set(relayId, link)
    return link
  }

  private async handshake(): Promise<Handshake> {
    const [identity, auth, scope, self] = await Promise.all([this.identity, this.auth, this.scope, this.selfInfo])
    return Handshake.create(identity, auth, scope, self.peerId)
  }

  /* ------------------------------------------------------------ links → peers */

  private linkEvents: LinkEvents = {
    secure: (link) => this.onSecure(link),
    closed: (link) => this.onClosed(link),
    failed: (link, why) => {
      // a wrong passcode on the relay: the same signal Trystero gives on Nostr
      if (why === 'passcode') this.errorL.emit({ code: 'auth-failed', message: 'passcode mismatch' })
      void link
    },
    ctl: (link, head, body) => this.onCtl(link, head, body),
  }

  private peerOf(link: SecureLink): Peer | null {
    const pid = link.session?.peerPid
    const p = pid ? this.peers.get(pid) : undefined
    return p && (p.direct === link || p.edge === link) ? p : null
  }

  private onSecure(link: SecureLink): void {
    const s = link.session!
    if (this.left) return link.close()
    let p = this.peers.get(s.peerPid)
    if (p && p.userId !== s.peerUserId) return link.close() // another device claiming that tab
    const fresh = !p
    if (!p) {
      p = { id: s.peerPid, userId: s.peerUserId, direct: null, edge: null, joinedAt: Date.now(), edgeOnlySince: null, timers: [], laneLink: null, profile: undefined }
      this.peers.set(p.id, p)
    }
    const kind = link.wire.kind
    const prev = p[kind]
    p[kind] = link
    if (prev && prev !== link) prev.close()
    if (this.selfProfile !== undefined) void link.sendCtl({ k: 'pf', d: this.selfProfile }).catch(() => undefined)
    if (fresh) this.joinL.emit({ peerId: p.id, userId: p.userId })
    this.refresh(p)
  }

  private onClosed(link: SecureLink): void {
    for (const [k, l] of this.directLinks) if (l === link) this.directLinks.delete(k)
    for (const [k, l] of this.edgeLinks) if (l === link) this.edgeLinks.delete(k)
    const p = this.peerOf(link)
    if (!p) return
    if (p.direct === link) p.direct = null
    if (p.edge === link) p.edge = null
    if (!p.direct && !p.edge) {
      for (const t of p.timers) clearTimeout(t)
      this.peers.delete(p.id)
      this.opts.bulk?.attach(p.id, null)
      this.leaveL.emit({ peerId: p.id, userId: p.userId })
      if (![...this.peers.values()].some((q) => q.userId === p.userId)) this.profileL.emit(undefined, { userId: p.userId, self: false, removed: true })
      return
    }
    this.refresh(p)
  }

  /** The link messages go over right now. */
  private active(p: Peer): SecureLink | null {
    if (p.direct?.secure) return p.direct
    if (p.edge?.secure) return p.edge
    return null
  }

  /** The link file bytes may use now: direct, or the tunnel once the grace for a direct path is over. */
  private payloadLink(p: Peer): SecureLink | null {
    if (p.direct?.secure) return p.direct
    if (p.edge?.secure && Date.now() - p.joinedAt >= PAYLOAD_GRACE_MS) return p.edge
    return null
  }

  private laneSpec(link: SecureLink): LaneSpec {
    const max = link.wire.maxFrame - SEAL_OVERHEAD
    return link.wire.kind === 'direct' ? { ...DIRECT_LANE, maxMessage: max } : { ...EDGE_LANE, maxMessage: Math.min(max, EDGE_MAX_PAYLOAD - SEAL_OVERHEAD) }
  }

  /** Re-picks the file lane and (re)arms the direct-upgrade loop for this peer. */
  private refresh(p: Peer): void {
    if (!this.peers.has(p.id)) return
    const want = this.payloadLink(p)
    if (!want && p.edge?.secure && !p.direct) {
      const t = setTimeout(() => this.refresh(p), p.joinedAt + PAYLOAD_GRACE_MS - Date.now() + 20)
      p.timers.push(t)
    }
    if (want !== p.laneLink) {
      p.laneLink = want
      this.opts.bulk?.attach(p.id, want ? want.newLane() : null, want ? this.laneSpec(want) : undefined)
    }
    const edgeOnly = !p.direct?.secure && !!p.edge?.secure
    if (edgeOnly && p.edgeOnlySince === null) {
      p.edgeOnlySince = Date.now()
      for (const ms of UPGRADE_AFTER_MS) p.timers.push(setTimeout(() => this.tryUpgrade(), ms))
    } else if (!edgeOnly) p.edgeOnlySince = null
    this.statusChanged()
  }

  private onNetwork = () => {
    this.edgeClient?.probe()
    this.tryUpgrade()
  }

  private hiddenAt = 0

  private onVisible = () => {
    if (document.visibilityState !== 'visible') {
      this.hiddenAt = Date.now()
      return
    }
    this.wake(this.hiddenAt > 0 && Date.now() - this.hiddenAt > LONG_SLEEP_MS)
  }

  /** The OS froze this page (Android, laptop sleep) and let it run again. */
  private onResume = () => this.wake(true)

  /**
   * Back in front: after a long sleep the relay socket is almost surely dead even if it
   * still says OPEN, so open a fresh one at once (messages flow in well under a second)
   * instead of waiting for a ping to time out; the direct link is redialled alongside.
   */
  private wake(longSleep: boolean): void {
    this.hiddenAt = 0
    if (longSleep) this.edgeClient?.reconnectNow()
    else this.edgeClient?.probe()
    this.tryUpgrade()
  }

  /**
   * Make-before-break: retries the direct path while some device is tunnel-only. Only
   * when no device is direct (a redial would otherwise interrupt working direct links),
   * only from the side with the smaller userId, and within a small budget.
   */
  private tryUpgrade(): void {
    if (this.left || !this.selfUserId) return
    const now = Date.now()
    const edgeOnly = [...this.peers.values()].filter((p) => p.edgeOnlySince !== null && p.edge?.secure && !p.direct?.secure)
    if (!edgeOnly.length || [...this.peers.values()].some((p) => p.direct?.secure)) return
    if (!edgeOnly.some((p) => this.selfUserId! < p.userId)) return
    this.upgrades = this.upgrades.filter((t) => now - t < UPGRADE_WINDOW_MS)
    if (this.upgrades.length >= UPGRADE_BUDGET || now - this.lastUpgrade < UPGRADE_MIN_GAP_MS) return
    this.upgrades.push(now)
    this.lastUpgrade = now
    this.redialDirect()
  }

  private statusL = listeners<[]>()
  private statusChanged(): void {
    this.statusL.emit()
  }
  /** Path or relay changes (for diagnostics / badges). */
  onStatus(h: () => void): () => void {
    return this.statusL.add(h)
  }

  /* ------------------------------------------------------------ messages */

  private onCtl(link: SecureLink, head: Record<string, unknown>, body: Uint8Array | null): void {
    const p = this.peerOf(link)
    if (!p) return
    const ctx: MsgCtx = { peerId: p.id, userId: p.userId }
    const id = typeof head.id === 'number' ? head.id : 0
    switch (head.k) {
      case 'm':
        this.ctlL.emit(head.d, ctx)
        return
      case 'rq': {
        const h = typeof head.a === 'string' ? this.reqH.get(head.a) : undefined
        void (async () => {
          let reply: Record<string, unknown>
          let out: Uint8Array | null = null
          try {
            if (!h) throw new Error('unsupported request')
            const r = await h(head.d as JsonValue, ctx)
            out = r instanceof ArrayBuffer ? new Uint8Array(r) : (r ?? null)
            reply = { k: 'rs', id, ok: true }
          } catch (e) {
            reply = { k: 'rs', id, ok: false, e: e instanceof Error ? e.message.slice(0, 200) : 'request failed' }
          }
          const via = this.payloadLink(p) ?? (link.secure ? link : this.active(p))
          await via?.sendCtl(reply, out).catch(() => undefined)
        })()
        return
      }
      case 'rs': {
        const w = this.pending.get(id)
        if (!w) return
        this.pending.delete(id)
        if (head.ok === true) w.resolve(body ? (body.slice().buffer as ArrayBuffer) : new ArrayBuffer(0))
        else w.reject(new Error(typeof head.e === 'string' ? head.e : 'request failed'))
        return
      }
      case 'pi':
        void link.sendCtl({ k: 'po', id }).catch(() => undefined)
        return
      case 'po':
        this.pings.get(id)?.(0)
        return
      case 'pf':
        p.profile = head.d as JsonValue
        this.profileL.emit(p.profile, { userId: p.userId, self: false, removed: false })
        return
    }
  }

  private async request(kind: string, data: unknown, o: { target: string; timeoutMs?: number; signal?: AbortSignal }): Promise<ArrayBuffer> {
    const p = this.peers.get(o.target)
    if (!p) throw new Error('device not connected')
    const deadline = Date.now() + (o.timeoutMs ?? 45_000)
    let link = this.payloadLink(p)
    // a tunnel-only device: give the direct path its grace before file bytes use the relay
    while (!link && this.peers.has(p.id) && Date.now() < deadline && !o.signal?.aborted) {
      await new Promise((r) => setTimeout(r, 200))
      link = this.payloadLink(p)
    }
    if (!link) throw new Error('device not connected')
    const id = this.nextId++
    return new Promise<ArrayBuffer>((resolve, reject) => {
      const done = () => {
        clearTimeout(t)
        o.signal?.removeEventListener('abort', onAbort)
        this.pending.delete(id)
      }
      const onAbort = () => {
        done()
        reject(new DOMException('Aborted', 'AbortError'))
      }
      const t = setTimeout(() => {
        done()
        reject(new Error('request timed out'))
      }, Math.max(1_000, deadline - Date.now()))
      o.signal?.addEventListener('abort', onAbort, { once: true })
      this.pending.set(id, {
        resolve: (b) => {
          done()
          resolve(b)
        },
        reject: (e) => {
          done()
          reject(e)
        },
      })
      link.sendCtl({ k: 'rq', id, a: kind, d: data }).catch((e: unknown) => this.pending.get(id)?.reject(e))
    })
  }

  private requestApi(kind: string) {
    return {
      request: (data: JsonValue, o: { target: string; timeoutMs?: number; signal?: AbortSignal }) => this.request(kind, data, o),
      onRequest: (h: (data: JsonValue, ctx: MsgCtx) => Promise<ArrayBuffer | Uint8Array | null | undefined>) => {
        this.reqH.set(kind, h)
        return () => void this.reqH.delete(kind)
      },
    }
  }

  readonly ctl = {
    send: async (data: JsonValue, o?: { target?: string }): Promise<void> => {
      const targets = o?.target ? [this.peers.get(o.target)].filter((p): p is Peer => !!p) : [...this.peers.values()]
      await Promise.all(targets.map((p) => this.active(p)?.sendCtl({ k: 'm', d: data }).catch(() => undefined)))
    },
    onMessage: (h: (data: unknown, ctx: MsgCtx) => unknown) => this.ctlL.add(h),
  }

  readonly chunk = this.requestApi('chunk')
  readonly digest = this.requestApi('digest')

  readonly profile = {
    getAll: (): Readonly<Record<string, JsonValue>> => {
      const out: Record<string, JsonValue> = {}
      for (const p of this.peers.values()) if (p.profile !== undefined) out[p.userId] = p.profile
      if (this.selfUserId && this.selfProfile !== undefined) out[this.selfUserId] = this.selfProfile
      return out
    },
    set: async (v: JsonValue): Promise<void> => {
      this.selfProfile = v
      await this.selfInfo.catch(() => undefined)
      if (this.selfUserId) this.profileL.emit(v, { userId: this.selfUserId, self: true, removed: false })
      await Promise.all([...this.peers.values()].map((p) => this.active(p)?.sendCtl({ k: 'pf', d: v }).catch(() => undefined)))
    },
    onChange: (h: (value: JsonValue | undefined, ctx: ProfileCtx) => unknown) => this.profileL.add(h),
  }

  /* ------------------------------------------------------------ room-like API */

  getSelf(): Promise<{ peerId: string; userId: string }> {
    return this.selfInfo
  }

  onPeerJoin(h: (c: { peerId: string; userId: string }) => unknown): () => void {
    return this.joinL.add(h)
  }
  onPeerLeave(h: (c: { peerId: string; userId: string }) => unknown): () => void {
    return this.leaveL.add(h)
  }
  onError(h: (e: HybridError) => unknown): () => void {
    return this.errorL.add(h)
  }

  /** Direct connections only (path stats); a tunnel-only device has none. */
  getPeers(): Record<string, { connection: RTCPeerConnection | null }> {
    const out: Record<string, { connection: RTCPeerConnection | null }> = {}
    for (const p of this.peers.values()) {
      const w = p.direct?.secure ? (p.direct.wire as DirectWire) : null
      out[p.id] = { connection: w?.pc ?? null }
    }
    return out
  }

  /** Round trip over the path messages use now (ms). */
  ping(peerId: string): Promise<number> {
    const p = this.peers.get(peerId)
    const link = p ? this.active(p) : null
    if (!link) return Promise.reject(new Error('not connected'))
    const id = this.nextId++
    const started = performance.now()
    return new Promise<number>((resolve, reject) => {
      const t = setTimeout(() => {
        this.pings.delete(id)
        reject(new Error('ping timed out'))
      }, 10_000)
      this.pings.set(id, () => {
        clearTimeout(t)
        this.pings.delete(id)
        resolve(performance.now() - started)
      })
      link.sendCtl({ k: 'pi', id }).catch((e: unknown) => {
        clearTimeout(t)
        this.pings.delete(id)
        reject(e)
      })
    })
  }

  /** Which path a device's messages use now. */
  path(peerId: string): LinkPath | null {
    const p = this.peers.get(peerId)
    const l = p ? this.active(p) : null
    return l ? l.wire.kind : null
  }

  /** Per-device safety code: the same on both ends of an uncompromised link. */
  pairCode(peerId: string): PairCode | null {
    const p = this.peers.get(peerId)
    return (p && this.active(p)?.session?.sas) ?? null
  }

  /** Closes this device's connections (direct and tunnel) so it can come back fresh. */
  dropPeer(peerId: string): void {
    const p = this.peers.get(peerId)
    if (!p) return
    p.direct?.close()
    p.edge?.close()
  }

  edgeState(): { configured: boolean; on: boolean; status: EdgeStatus; rttMs: number | null; openedMs: number | null; devices: number } {
    const e = this.edgeClient
    return {
      configured: !!edgeUrl(),
      on: this.opts.edge && !!edgeUrl(),
      status: e?.status ?? 'off',
      rttMs: e?.rttMs ?? null,
      openedMs: e?.openedMs ?? null,
      devices: [...this.edgeLinks.values()].filter((l) => l.secure).length,
    }
  }

  /** Probes the relay socket now (back from background / network change). */
  probeEdge(): void {
    this.edgeClient?.probe()
  }

  async leave(): Promise<void> {
    if (this.left) return
    this.left = true
    removeEventListener('online', this.onNetwork)
    document.removeEventListener('visibilitychange', this.onVisible)
    document.removeEventListener('resume', this.onResume)
    for (const p of this.peers.values()) for (const t of p.timers) clearTimeout(t)
    for (const w of this.pending.values()) w.reject(new Error('left'))
    this.pending.clear()
    this.pings.clear()
    for (const l of [...this.directLinks.values(), ...this.edgeLinks.values()]) l.close()
    this.edgeClient?.close()
    for (const u of this.trysteroUnsubs) u()
    await this.trystero.leave()
  }
}
