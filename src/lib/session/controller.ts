import { clearUserIdentity, type JsonValue, type Unsubscribe } from 'trystero'
import {
  APP_ID,
  AUTO_FETCH_MAX,
  BLOB_BATCH,
  CHUNK_SIZE,
  INLINE_TEXT_MAX,
  PING_INTERVAL_MS,
  PULL_WINDOW,
  REQUEST_TIMEOUT_MS,
  hasTurn,
  isLiveSize,
} from '../config'
import { clearTabSession, normalizePasscode, normalizeRoom, saveTabSession, type Credentials } from '../p2p/credentials'
import { forgetDevice, rememberDevice } from '../p2p/resume'
import { detectDevice, loadNickname, saveNickname, type DeviceInfo } from '../p2p/device'
import { isChunkRequest, isDigestRequest, parseCtl, type CtlMessage, type DeviceProfile } from '../p2p/protocol'
import { safetyFingerprint, type Fingerprint } from '../p2p/fingerprint'
import { asChunkReq, asCtl, asDigestReq, asProfile, detectPath, openRoom, type PathKind, type RoomHandles } from '../p2p/room'
import { sessionTag } from '../storage/crypto'
import { SessionCache, type CachedState } from '../storage/sessionCache'
import { BlobBuilder } from '../transfers/download'
import type { IngestedFolder } from '../transfers/ingest'
import { chunkCount, classifyText, isImageType, itemTitle, safeBlobType, type FileEntry, type ItemKind, type ItemMeta } from '../transfers/items'
import { zipFiles } from '../transfers/zip'
import { chunkDigest, rootDigest, sameDigest } from '../transfers/integrity'
import { SaveCancelled, type SaveSink } from '../transfers/streamSave'
import { Emitter } from '../util/emitter'
import { fileKey, parseFileKey, randomId } from '../util/ids'
import { revokeAllObjectUrls, revokeObjectUrl } from '../util/objectUrls'
import { setWakeLock } from '../util/wakeLock'

/* ============================== public view types ============================== */

export type ConnStatus = 'starting' | 'waiting' | 'live' | 'reconnecting' | 'offline' | 'ended'

export interface PeerView {
  peerId: string
  latency: number | null
  path: PathKind
}

export interface DeviceView {
  userId: string
  label: string
  device: string
  browser: string
  mobile: boolean
  self: boolean
  peers: PeerView[]
}

/** A large file being streamed straight to disk (save picker or service-worker download). */
export interface StreamView {
  phase: 'opening' | 'saving' | 'verifying' | 'done' | 'error'
  written: number
  total: number
  bytesPerSec: number
  etaSec: number | null
  error: string | null
  sink: 'picker' | 'download' | null
}

export interface FileView {
  key: string
  entry: FileEntry
  received: number
  complete: boolean
  fetching: boolean
  stalled: boolean
  error: string | null
  /** At or above STREAM_MIN: served live from the sender's File, saved by streaming. */
  live: boolean
  stream: StreamView | null
}

export interface SendStatus {
  userId: string
  label: string
  progress: number
  delivered: boolean
}

export type ItemState = 'ready' | 'fetching' | 'saving' | 'stalled' | 'remote' | 'error'

export interface ItemView {
  meta: ItemMeta
  title: string
  files: FileView[]
  fromSelf: boolean
  progress: number
  state: ItemState
  sending: SendStatus[]
  zipping: number | null
  /** has a file that streams live from its sender */
  live: boolean
  /** this device sent a large file but no longer holds it (large originals aren't kept across a refresh) */
  orphan: boolean
}

export interface SessionIssue {
  kind: 'passcode' | 'connect' | 'relay' | 'storage'
  message: string
}

export interface SessionSnapshot {
  status: ConnStatus
  room: string
  passcode: string
  selfUserId: string | null
  canSend: boolean
  epoch: string | null
  devices: DeviceView[]
  items: ItemView[]
  activeTransfers: number
  persistence: 'opfs' | 'idb' | 'memory'
  issue: SessionIssue | null
  endedBy: string | null
  restoredCount: number
  /** off = strict manual pull: no file bytes move until the user taps Fetch or Save */
  autoPreload: boolean
  fingerprint: Fingerprint | null
}

export type SessionEvent =
  | { type: 'device-joined'; label: string }
  | { type: 'device-left'; label: string }
  | { type: 'item-received'; title: string; from: string }
  | { type: 'ended'; by: string }
  | { type: 'error'; message: string }

/* ============================== internal records ============================== */

interface FileRec {
  key: string
  itemId: string
  idx: number
  entry: FileEntry
  chunkSize: number
  /** Complete plaintext (original File for local items, or assembled). */
  blob: Blob | null
  /** In-flight plaintext parts by chunk index (until assembly). */
  parts: (Blob | undefined)[] | null
  /** Chunk indexes durably persisted (encrypted) in the ChunkStore. */
  stored: Set<number>
  /** Chunk indexes available locally (parts ∪ stored). */
  got: Set<number>
  complete: boolean
  fetching: Promise<void> | null
  stalled: boolean
  error: string | null
  /** active or last streamed save of this file */
  stream: StreamRec | null
  /** SHA-256 root over chunk digests (computed on demand by a holder) */
  root: Promise<Uint8Array<ArrayBuffer>> | null
}

interface StreamRec {
  phase: StreamView['phase']
  written: number
  startedAt: number
  samples: [number, number][]
  error: string | null
  sink: SaveSink['kind'] | null
  ac: AbortController
}

const STREAM_ACTIVE = new Set<StreamView['phase']>(['opening', 'saving', 'verifying'])
const AUTO_PRELOAD_KEY = 'cb.autopreload'

/** Writes chunks to a sink strictly in index order; each put resolves once its chunk is written. */
class InOrderWriter {
  private next = 0
  private waiting = new Map<number, { buf: Uint8Array<ArrayBuffer>; resolve: () => void; reject: (e: unknown) => void }>()
  private chain: Promise<void> = Promise.resolve()
  private failed: unknown = null

  constructor(
    private readonly write: (buf: Uint8Array<ArrayBuffer>) => Promise<void>,
    private readonly onWritten: (bytes: number) => void,
  ) {}

  put(i: number, buf: Uint8Array<ArrayBuffer>): Promise<void> {
    if (this.failed) return Promise.reject(this.failed)
    return new Promise((resolve, reject) => {
      this.waiting.set(i, { buf, resolve, reject })
      this.drain()
    })
  }

  private drain(): void {
    for (let w = this.waiting.get(this.next); w; w = this.waiting.get(this.next)) {
      this.waiting.delete(this.next++)
      const bytes = w.buf.byteLength
      this.chain = this.chain.then(
        () =>
          this.write(w.buf).then(
            () => {
              this.onWritten(bytes)
              w.resolve()
            },
            (e: unknown) => {
              this.failed = e
              w.reject(e)
              for (const o of this.waiting.values()) o.reject(e)
              this.waiting.clear()
              throw e
            },
          ),
        (e: unknown) => {
          w.reject(e)
          throw e
        },
      )
      this.chain.catch(() => undefined) // failures reach each put(); the chain itself is never awaited
    }
  }

  get position(): number {
    return this.next
  }
}

const toView = (raw: unknown): Uint8Array | null =>
  raw instanceof ArrayBuffer ? new Uint8Array(raw) : ArrayBuffer.isView(raw) ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) : null

const anySignal = (a: AbortSignal, b: AbortSignal): AbortSignal => (typeof AbortSignal.any === 'function' ? AbortSignal.any([a, b]) : b)

interface ItemRec {
  meta: ItemMeta
  files: FileRec[]
  /** user asked for it (or it qualifies for auto-fetch) → keep resuming */
  wanted: boolean
  /** bytes served per remote userId (for "sending → device" progress) */
  served: Map<string, number>
  zipping: number | null
  version: number
  view: ItemView | null
}

interface PeerRec {
  userId: string
  latency: number | null
  path: PathKind
}

export interface StartOptions {
  discardMismatch?: boolean
}

const expectedChunkBytes = (f: FileRec, i: number): number =>
  i < f.entry.chunks - 1 ? f.chunkSize : f.entry.size - f.chunkSize * (f.entry.chunks - 1)

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T | undefined> =>
  Promise.race([p, new Promise<undefined>((r) => setTimeout(() => r(undefined), ms))])

/* ============================== controller ============================== */

export class SessionController extends Emitter {
  readonly room: string
  readonly passcode: string
  readonly device: DeviceInfo
  private nickname = loadNickname()

  private handles: RoomHandles | null = null
  private unsubs: Unsubscribe[] = []
  private cache: SessionCache | null = null
  private tag = ''
  private endedEpochs = new Set<string>()

  private selfUserId: string | null = null
  /**
   * Session generation id. Every device mints one on start, so it can send at once;
   * peers that meet with different epochs converge on the older one (see onHello).
   */
  private epoch: string | null = null
  /** epochs this device converged away from: still accepted (and re-stamped) on receipt */
  private aliases = new Set<string>()
  private createdAt = Date.now()
  private endedWrites: Promise<unknown> = Promise.resolve()
  private deleted = new Set<string>()

  private items = new Map<string, ItemRec>()
  private peers = new Map<string, PeerRec>()
  private holders = new Map<string, Set<string>>() // fileKey → peerIds holding it complete
  private userHave = new Map<string, Set<string>>() // userId → fileKeys complete
  private inflight = new Map<string, number>() // peerId → in-flight chunk requests
  private holderWaiters = new Set<() => void>()
  private eventListeners = new Set<(e: SessionEvent) => void>()

  private status: ConnStatus = 'starting'
  private reconnecting = false
  private hadPeers = false
  private lastPeerSeen = 0
  private lastReconnect = 0
  private lastDecryptFail = 0
  private lastConnectFail = 0
  private lastRelayFail = 0
  private lastServeAt = 0
  private endedBy: string | null = null
  private restoredCount = 0
  private abort = new AbortController()
  private timers: ReturnType<typeof setInterval>[] = []
  private disposed = false
  private saveTimer: ReturnType<typeof setTimeout> | null = null

  private snap: SessionSnapshot | null = null
  private autoPreload = (() => {
    try {
      return localStorage.getItem(AUTO_PRELOAD_KEY) !== '0'
    } catch {
      return true
    }
  })()
  private fingerprint: Fingerprint | null = null

  constructor(creds: Credentials) {
    super()
    this.room = normalizeRoom(creds.room)
    this.passcode = normalizePasscode(creds.key)
    this.device = detectDevice()
  }

  /* ---------------------------- lifecycle ---------------------------- */

  async start(opts: StartOptions): Promise<void> {
    this.tag = await sessionTag(this.room)
    this.endedEpochs = await SessionCache.endedEpochs(this.tag).catch(() => new Set<string>())
    const { cache, restored } = await SessionCache.open(this.tag, this.passcode, opts.discardMismatch)
    this.cache = cache
    void safetyFingerprint(this.room, this.passcode)
      .then((fp) => {
        this.fingerprint = fp
        this.changed()
      })
      .catch(() => undefined)
    if (restored.state) {
      this.epoch = restored.state.epoch
      this.createdAt = restored.state.createdAt
      for (const id of restored.state.deleted) this.deleted.add(id)
      for (const a of restored.state.aliases ?? []) this.aliases.add(a)
    }
    if (!this.epoch) {
      // no saved state: mint a fresh epoch (or reuse the one restored items carry)
      this.epoch = restored.items[0]?.epoch ?? randomId(12)
      this.createdAt = Date.now()
    }
    for (const meta of restored.items) {
      if (this.deleted.has(meta.id) || meta.epoch !== this.epoch) continue
      const rec = this.makeRec(meta, null)
      for (const f of rec.files) {
        const stored = restored.chunks.get(f.key)
        if (stored) {
          for (const i of stored) if (i < f.entry.chunks) {
            f.stored.add(i)
            f.got.add(i)
          }
        }
        f.complete = f.got.size === f.entry.chunks
      }
      this.items.set(meta.id, rec)
      this.restoredCount++
    }

    this.connect()
    const self = await this.handles!.room.getSelf()
    this.selfUserId = self.userId

    this.scheduleSave()
    saveTabSession({ room: this.room, key: this.passcode })
    void rememberDevice({ room: this.room, key: this.passcode })

    window.addEventListener('online', this.onOnline)
    window.addEventListener('offline', this.onOffline)
    document.addEventListener('visibilitychange', this.onVisibility)
    this.timers.push(setInterval(this.pingAll, PING_INTERVAL_MS))
    this.timers.push(setInterval(this.watchdog, 5_000))
    this.status = navigator.onLine ? 'waiting' : 'offline'
    this.changed()
    // restored complete items make this device a holder at once; wanted fetches resume when peers appear
  }

  private connect(): void {
    const h = openRoom(this.room, this.passcode)
    this.handles = h
    const { room, ctl, chunk, profile } = h

    this.unsubs.push(
      room.onPeerJoin(({ peerId, userId }) => this.onPeerJoin(peerId, userId)),
      room.onPeerLeave(({ peerId }) => this.onPeerLeave(peerId)),
      room.onError((err) => {
        if (err.code === 'decrypt-failed') this.lastDecryptFail = Date.now()
        else if (err.code === 'peer-connect-failed') this.lastConnectFail = Date.now()
        else if (err.code === 'relay-failed') this.lastRelayFail = Date.now()
        this.changed()
      }),
      ctl.onMessage((data, ctx) => {
        const msg = parseCtl(data)
        if (msg) this.onCtl(msg, ctx.peerId, ctx.userId)
      }),
      chunk.onRequest(async (data, ctx) => this.serveChunk(data, ctx.userId)),
      h.digest.onRequest(async (data) => this.serveDigest(data)),
      profile.onChange((_value, ctx) => {
        if (!ctx.self && !ctx.removed) this.announceDevice(ctx.userId)
        this.changed()
      }),
    )
    void profile.set(asProfile(this.profileValue()))
  }

  private profileValue(): DeviceProfile {
    return {
      label: this.nickname || this.device.label,
      device: this.device.kind,
      browser: this.device.browser,
      mobile: this.device.mobile,
    }
  }

  private async disconnect(): Promise<void> {
    for (const u of this.unsubs.splice(0)) u()
    const h = this.handles
    this.handles = null
    this.peers.clear()
    this.holders.clear()
    this.inflight.clear()
    if (h) await withTimeout(h.room.leave(), 3_000).catch(() => undefined)
  }

  /** Leave + rejoin with the same identity. Used after Android backgrounding / network changes. */
  async reconnect(): Promise<void> {
    if (this.reconnecting || this.disposed || !this.handles) return
    this.reconnecting = true
    this.lastReconnect = Date.now()
    this.changed()
    try {
      await this.disconnect()
      if (this.disposed) return
      this.connect()
    } finally {
      this.reconnecting = false
      this.changed()
    }
  }

  private onOnline = () => {
    void this.reconnect()
  }
  private onOffline = () => this.changed()

  private onVisibility = () => {
    if (this.disposed) return
    // the installed app's 24 h "stay signed in" window counts from last use
    if (document.visibilityState === 'hidden') void rememberDevice({ room: this.room, key: this.passcode })
    if (document.visibilityState !== 'visible') return
    // Android drops data channels while backgrounded: check shortly after resuming
    setTimeout(() => {
      if (!this.disposed && this.hadPeers && this.peers.size === 0) void this.reconnect()
      else this.pingAll()
    }, 1_500)
  }

  private watchdog = () => {
    if (this.disposed || document.visibilityState !== 'visible' || !navigator.onLine) return
    const now = Date.now()
    if (this.hadPeers && this.peers.size === 0 && now - this.lastPeerSeen > 20_000 && now - this.lastReconnect > 30_000) {
      void this.reconnect()
    }
    this.updateWakeLock()
  }

  private pingAll = () => {
    const h = this.handles
    if (!h || document.visibilityState !== 'visible') return
    const conns = h.room.getPeers()
    for (const [peerId, p] of this.peers) {
      void withTimeout(h.room.ping(peerId), 5_000)
        .then((ms) => {
          p.latency = typeof ms === 'number' ? Math.round(ms) : null
        })
        .catch(() => {
          p.latency = null
        })
        .then(() => detectPath(conns[peerId]?.connection ?? null))
        .then((path) => {
          p.path = path
          this.changed()
        })
    }
  }

  /* ---------------------------- peers ---------------------------- */

  private onPeerJoin(peerId: string, userId: string): void {
    this.peers.set(peerId, { userId, latency: null, path: 'unknown' })
    this.hadPeers = true
    this.lastPeerSeen = Date.now()
    this.lastDecryptFail = 0
    this.lastConnectFail = 0
    this.sendTo(peerId, this.helloMessage())
    // announce once the device's signed profile arrives (or after a grace period)
    if (userId !== this.selfUserId) setTimeout(() => this.announceDevice(userId), 3_000)
    setTimeout(this.pingAll, 1_200)
    this.changed()
  }

  private onPeerLeave(peerId: string): void {
    const p = this.peers.get(peerId)
    this.peers.delete(peerId)
    this.inflight.delete(peerId)
    for (const set of this.holders.values()) set.delete(peerId)
    this.lastPeerSeen = Date.now()
    if (p && p.userId !== this.selfUserId && ![...this.peers.values()].some((q) => q.userId === p.userId)) {
      if (this.announced.delete(p.userId)) this.emitEvent({ type: 'device-left', label: this.labelFor(p.userId) })
    }
    this.changed()
  }

  private announced = new Set<string>()

  private announceDevice(userId: string): void {
    if (this.disposed || userId === this.selfUserId || this.announced.has(userId)) return
    if (![...this.peers.values()].some((p) => p.userId === userId)) return
    this.announced.add(userId)
    this.emitEvent({ type: 'device-joined', label: this.labelFor(userId) })
  }

  private labelFor(userId: string): string {
    const prof = this.handles?.profile.getAll()[userId]
    const label = prof && typeof prof === 'object' && !Array.isArray(prof) ? (prof as Record<string, unknown>).label : null
    return typeof label === 'string' && label ? label : 'A device'
  }

  /* ---------------------------- control messages ---------------------------- */

  private sendTo(target: string | null, msg: CtlMessage): void {
    void this.handles?.ctl.send(asCtl(msg), target ? { target } : undefined).catch(() => undefined)
  }

  private helloMessage(): CtlMessage {
    const items: ItemMeta[] = []
    const have: string[] = []
    for (const rec of this.items.values()) {
      items.push(rec.meta)
      for (const f of rec.files) if (f.complete) have.push(f.key)
    }
    return {
      t: 'hello',
      epoch: this.epoch,
      since: this.createdAt,
      items,
      deleted: [...this.deleted],
      have,
      ended: [...this.endedEpochs].slice(-32),
    }
  }

  /** Our epoch, or one we converged away from (same session). */
  private isOurEpoch(epoch: string): boolean {
    return epoch === this.epoch || this.aliases.has(epoch)
  }

  /** Items stamped with an alias epoch are re-stamped into the current one. */
  private restamp(meta: ItemMeta): ItemMeta {
    return meta.epoch === this.epoch ? meta : { ...meta, epoch: this.epoch! }
  }

  /** Deterministic on both sides: the older epoch wins, ties go to the smaller id. */
  private yieldsTo(epoch: string, since: number): boolean {
    if (!this.epoch) return true
    return since < this.createdAt || (since === this.createdAt && epoch < this.epoch)
  }

  /**
   * Converge on a peer's older epoch. Everything this device holds (including
   * items sent while it was alone) is re-stamped and re-announced, so no item is lost.
   */
  private switchEpoch(epoch: string, since: number): void {
    if (this.epoch) this.aliases.add(this.epoch)
    this.aliases.delete(epoch)
    this.epoch = epoch
    this.createdAt = since
    for (const rec of this.items.values()) {
      if (rec.meta.epoch === epoch) continue
      rec.meta = { ...rec.meta, epoch }
      this.touch(rec)
      void this.cache?.putItem(rec.meta)
    }
    this.scheduleSave()
    this.sendTo(null, this.helloMessage())
    this.changed()
  }

  /** Remember epochs other devices saw ended, so a stale device can't pull us into one. */
  private learnEnded(epochs: string[]): void {
    for (const e of epochs) {
      if (this.isOurEpoch(e) || this.endedEpochs.has(e)) continue
      this.endedEpochs.add(e)
      const tag = this.tag
      this.endedWrites = this.endedWrites.then(() => SessionCache.recordEnded(tag, e)).catch(() => undefined)
    }
  }

  private onCtl(msg: CtlMessage, peerId: string, userId: string): void {
    if (this.disposed) return
    switch (msg.t) {
      case 'hello': {
        this.learnEnded(msg.ended)
        if (msg.epoch && this.endedEpochs.has(msg.epoch)) {
          // a stale device from a session that was ended: tell it to wipe
          this.sendTo(peerId, { t: 'end', epoch: msg.epoch })
          return
        }
        this.markHave(peerId, userId, msg.have)
        if (!msg.epoch) return // still starting: it says hello again once it has an epoch
        if (!this.isOurEpoch(msg.epoch)) {
          // we hold the older epoch: our hello (already sent on join) makes the peer converge
          if (!this.yieldsTo(msg.epoch, msg.since)) return
          this.switchEpoch(msg.epoch, msg.since)
        }
        for (const id of msg.deleted) this.applyDelete(id)
        let added = 0
        for (const m of msg.items) {
          if (!this.isOurEpoch(m.epoch) || this.deleted.has(m.id) || this.items.has(m.id)) continue
          this.insertRemote(this.restamp(m))
          added++
        }
        if (added) this.scheduleSave()
        this.autoFetchSweep()
        break
      }
      case 'add': {
        // any peer may add, but only as itself (userId is Trystero-authenticated)
        if (msg.item.from.userId !== userId) return
        if (!this.isOurEpoch(msg.item.epoch) || this.deleted.has(msg.item.id) || this.items.has(msg.item.id)) return
        const rec = this.insertRemote(this.restamp(msg.item))
        // the origin holds every file of a fresh item
        this.markHave(peerId, userId, rec.files.map((f) => f.key))
        if (userId !== this.selfUserId) {
          this.emitEvent({ type: 'item-received', title: itemTitle(msg.item), from: msg.item.from.label })
        }
        this.autoFetchSweep()
        break
      }
      case 'del':
        this.applyDelete(msg.id)
        this.scheduleSave()
        break
      case 'have':
        this.markHave(peerId, userId, msg.keys)
        this.autoFetchSweep()
        break
      case 'end':
        if (this.isOurEpoch(msg.epoch)) {
          void this.teardown(this.labelFor(userId))
        }
        break
    }
  }

  private markHave(peerId: string, userId: string, keys: string[]): void {
    let uh = this.userHave.get(userId)
    if (!uh) this.userHave.set(userId, (uh = new Set()))
    for (const key of keys) {
      let s = this.holders.get(key)
      if (!s) this.holders.set(key, (s = new Set()))
      s.add(peerId)
      uh.add(key)
      const parsed = parseFileKey(key)
      const rec = parsed && this.items.get(parsed.itemId)
      if (rec) this.touch(rec)
    }
    for (const w of [...this.holderWaiters]) w()
    this.changed()
  }

  /* ---------------------------- items ---------------------------- */

  private makeRec(meta: ItemMeta, sources: Blob[] | null): ItemRec {
    return {
      meta,
      wanted: false,
      served: new Map(),
      zipping: null,
      version: 0,
      view: null,
      files: meta.files.map((entry, idx) => {
        const src = sources?.[idx] ?? null
        const all = src ? new Set(Array.from({ length: entry.chunks }, (_, i) => i)) : new Set<number>()
        return {
          key: fileKey(meta.id, idx),
          itemId: meta.id,
          idx,
          entry,
          chunkSize: meta.chunkSize,
          blob: src,
          parts: null,
          stored: new Set<number>(),
          got: all,
          complete: !!src,
          fetching: null,
          stalled: false,
          error: null,
          stream: null,
          root: null,
        }
      }),
    }
  }

  private insertRemote(meta: ItemMeta): ItemRec {
    const rec = this.makeRec(meta, null)
    this.items.set(meta.id, rec)
    void this.cache?.putItem(meta)
    this.changed()
    return rec
  }

  private touch(rec: ItemRec): void {
    rec.version++
    rec.view = null
  }

  private applyDelete(id: string): void {
    this.deleted.add(id)
    const rec = this.items.get(id)
    if (rec) this.dropItem(rec)
  }

  private dropItem(rec: ItemRec): void {
    this.items.delete(rec.meta.id)
    revokeObjectUrl(rec.meta.id, true)
    for (const f of rec.files) {
      f.blob = null
      f.parts = null
    }
    void this.cache?.deleteItem(rec.meta)
    this.changed()
  }

  get canSend(): boolean {
    // the epoch exists from the start; the signed identity resolves a moment later
    return !!this.epoch && !!this.selfUserId && !this.disposed
  }

  private newMeta(kind: ItemKind, files: FileEntry[], extra: Partial<ItemMeta> = {}): ItemMeta {
    return {
      id: randomId(16),
      kind,
      epoch: this.epoch!,
      createdAt: Date.now(),
      from: { userId: this.selfUserId ?? '', label: this.nickname || this.device.label, device: this.device.kind },
      files,
      totalSize: files.reduce((s, f) => s + f.size, 0),
      chunkSize: CHUNK_SIZE,
      ...extra,
    }
  }

  private publishLocal(meta: ItemMeta, sources: Blob[]): void {
    if (!this.canSend) throw new Error(this.disposed ? 'This session has ended.' : 'Still starting up. Try again in a moment.')
    const rec = this.makeRec(meta, sources)
    this.items.set(meta.id, rec)
    void this.cache?.putItem(meta)
    this.sendTo(null, { t: 'add', item: meta })
    void this.persistLocalSources(rec)
    this.changed()
  }

  sendText(text: string): void {
    const t = text.replace(/\r\n/g, '\n')
    if (!t.trim()) return
    const bytes = new TextEncoder().encode(t).byteLength
    if (bytes > INLINE_TEXT_MAX) {
      const ts = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)
      this.sendFiles([new File([t], `clipboard-${ts}.txt`, { type: 'text/plain' })])
      return
    }
    this.publishLocal(this.newMeta('text', [], { text: t, textFormat: classifyText(t) }), [])
  }

  sendFiles(files: File[]): void {
    for (const f of files) {
      const entry: FileEntry = { path: f.name, name: f.name, size: f.size, type: f.type || 'application/octet-stream', chunks: chunkCount(f.size) }
      const kind: ItemKind = isImageType(entry.type) ? 'image' : 'file'
      this.publishLocal(this.newMeta(kind, [entry]), [f])
    }
  }

  sendFolder(folder: IngestedFolder): void {
    if (!folder.files.length) return
    const sorted = [...folder.files].sort((a, b) => a.path.localeCompare(b.path))
    const entries: FileEntry[] = sorted.map(({ path, file }) => ({
      path,
      name: file.name,
      size: file.size,
      type: file.type || 'application/octet-stream',
      chunks: chunkCount(file.size),
    }))
    this.publishLocal(this.newMeta('folder', entries, { name: folder.name }), sorted.map((s) => s.file))
  }

  deleteItem(id: string): void {
    if (!this.canSend) return
    this.applyDelete(id)
    this.sendTo(null, { t: 'del', id })
    this.scheduleSave()
  }

  /** Encrypt + persist our own originals so a refresh can rehydrate them. */
  private async persistLocalSources(rec: ItemRec): Promise<void> {
    const cache = this.cache
    if (!cache) return
    for (const f of rec.files) {
      const blob = f.blob
      // large originals are served straight from the native File: never copied into OPFS
      if (!blob || isLiveSize(f.entry.size)) continue
      for (let i = 0; i < f.entry.chunks; i++) {
        if (this.disposed || !this.items.has(rec.meta.id) || cache.persistence === 'memory') return
        const buf = await blob.slice(i * f.chunkSize, Math.min(f.entry.size, (i + 1) * f.chunkSize)).arrayBuffer()
        if (await cache.putChunk(f.key, i, buf)) f.stored.add(i)
      }
    }
  }

  /* ---------------------------- pulling chunks ---------------------------- */

  private autoFetchSweep(): void {
    for (const rec of this.items.values()) {
      // strict manual pull (auto-preload off): only what the user asked for moves
      const auto = this.autoPreload && rec.meta.totalSize <= AUTO_FETCH_MAX && rec.meta.kind !== 'text'
      if (!(auto || rec.wanted)) continue
      if (rec.files.every((f) => f.complete || isLiveSize(f.entry.size))) continue
      if (rec.files.some((f) => f.error) && !rec.wanted) continue
      void this.fetchItem(rec.meta.id, false)
    }
  }

  /** Pulls every missing file of an item (sequentially, each with a sliding window). */
  async fetchItem(id: string, userInitiated = true): Promise<void> {
    const rec = this.items.get(id)
    if (!rec) return
    if (userInitiated) {
      rec.wanted = true
      for (const f of rec.files) f.error = null
    }
    for (const f of rec.files) {
      if (!this.items.has(id)) return
      if (!f.complete && isLiveSize(f.entry.size)) continue // streamed on Save, never pulled into memory
      try {
        await this.fetchFile(f)
      } catch {
        /* error recorded on the FileRec */
      }
    }
  }

  private fetchFile(f: FileRec): Promise<void> {
    if (f.complete) return Promise.resolve()
    if (isLiveSize(f.entry.size)) return Promise.reject(new Error('Large files stream straight to disk. Use Save.'))
    if (f.fetching) return f.fetching
    f.error = null
    const run = async () => {
      f.parts ??= new Array<Blob | undefined>(f.entry.chunks)
      const missing: number[] = []
      for (let i = 0; i < f.entry.chunks; i++) if (!f.got.has(i)) missing.push(i)
      let cursor = 0
      const lane = async () => {
        while (cursor < missing.length) {
          const i = missing[cursor++]!
          await this.pullChunk(f, i)
        }
      }
      this.updateWakeLock()
      await Promise.all(Array.from({ length: Math.min(PULL_WINDOW, missing.length) }, lane))
      await this.assemble(f)
      this.sendTo(null, { t: 'have', keys: [f.key] })
    }
    const p = run()
      .catch((e: unknown) => {
        if (this.items.has(f.itemId) && !this.disposed) {
          f.error = e instanceof Error ? e.message : 'Transfer failed'
        }
        throw e
      })
      .finally(() => {
        f.fetching = null
        f.stalled = false
        this.touchFile(f)
        this.updateWakeLock()
      })
    f.fetching = p
    this.touchFile(f)
    return p
  }

  private touchFile(f: FileRec): void {
    const rec = this.items.get(f.itemId)
    if (rec) this.touch(rec)
    this.changed()
  }

  private pickHolder(key: string, avoid: Set<string>): string | null {
    const set = this.holders.get(key)
    if (!set) return null
    let best: string | null = null
    let bestLoad = Infinity
    for (const peerId of set) {
      if (!this.peers.has(peerId) || avoid.has(peerId)) continue
      const load = this.inflight.get(peerId) ?? 0
      if (load < bestLoad) {
        best = peerId
        bestLoad = load
      }
    }
    return best
  }

  private waitForHolder(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(t)
        this.holderWaiters.delete(done)
        resolve()
      }
      const t = setTimeout(done, ms)
      this.holderWaiters.add(done)
    })
  }

  /**
   * Runs `send` against a peer holding `f` (least loaded first), trying other holders
   * on failure and waiting up to ~2 minutes for a holder to come back, so a brief
   * network blip resumes from the chunk it was on instead of restarting.
   */
  private async viaHolder<T>(f: FileRec, send: (peerId: string, signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<T> {
    const avoid = new Set<string>()
    let waits = 0
    for (let attempt = 0; ; attempt++) {
      if (this.disposed || signal.aborted || !this.items.has(f.itemId)) throw new Error('cancelled')
      const peerId = this.pickHolder(f.key, avoid)
      if (!peerId) {
        if (avoid.size) {
          avoid.clear()
          continue
        }
        if (waits++ >= 8) throw new Error('Source device is offline')
        f.stalled = true
        this.touchFile(f)
        await this.waitForHolder(15_000)
        f.stalled = false
        this.touchFile(f)
        continue
      }
      this.inflight.set(peerId, (this.inflight.get(peerId) ?? 0) + 1)
      try {
        return await send(peerId, signal)
      } catch (e) {
        if (this.disposed || signal.aborted || (e instanceof Error && e.message === 'cancelled')) throw new Error('cancelled', { cause: e })
        avoid.add(peerId)
        if (attempt > 12) throw new Error('Transfer kept failing. Try again.', { cause: e })
      } finally {
        this.inflight.set(peerId, Math.max(0, (this.inflight.get(peerId) ?? 1) - 1))
      }
    }
  }

  /** One chunk from a holder, length-checked, as an exact-size ArrayBuffer. */
  private requestChunk(f: FileRec, i: number, signal: AbortSignal): Promise<ArrayBuffer> {
    return this.viaHolder(
      f,
      async (target, sig) => {
        const raw: unknown = await this.handles!.chunk.request(asChunkReq({ key: f.key, index: i }), { target, timeoutMs: REQUEST_TIMEOUT_MS, signal: sig })
        // Trystero delivers binary as a Uint8Array view; normalise to an exact-size ArrayBuffer
        const view = toView(raw)
        if (!view || view.byteLength !== expectedChunkBytes(f, i)) throw new Error('bad chunk')
        return view.slice().buffer
      },
      signal,
    )
  }

  private async pullChunk(f: FileRec, i: number): Promise<void> {
    const buf = await this.requestChunk(f, i, this.abort.signal)
    if (!this.items.has(f.itemId)) throw new Error('cancelled')
    f.parts ??= new Array<Blob | undefined>(f.entry.chunks)
    f.parts[i] = new Blob([buf])
    f.got.add(i)
    this.touchFile(f)
    void this.cache?.putChunk(f.key, i, buf).then((ok) => ok && f.stored.add(i))
  }

  /* ---------------------------- streamed saves (large files) ---------------------------- */

  /**
   * Streams one file straight into `sinkP` (opened by the UI inside the click):
   * chunks are pulled with the sliding window, hashed, and written strictly in order,
   * so neither memory nor the cache ever holds the file. The sink is committed only
   * when the SHA-256 root matches the one a holder (normally the sender) computes
   * from its own copy; otherwise it is aborted and the partial file discarded.
   */
  async saveStreaming(itemId: string, idx: number, sinkP: Promise<SaveSink>): Promise<'saved' | 'cancelled' | 'failed'> {
    const rec = this.items.get(itemId)
    const f = rec?.files[idx]
    if (!rec || !f || (f.stream && STREAM_ACTIVE.has(f.stream.phase))) {
      void sinkP.then((sk) => sk.abort('duplicate')).catch(() => undefined)
      return 'cancelled'
    }
    const st: StreamRec = { phase: 'opening', written: 0, startedAt: Date.now(), samples: [], error: null, sink: null, ac: new AbortController() }
    f.stream = st
    this.touchFile(f)
    this.updateWakeLock()
    let sink: SaveSink | null = null
    try {
      sink = await sinkP
      st.sink = sink.kind
      sink.onCancel?.(() => st.ac.abort())
      if (st.ac.signal.aborted) throw new SaveCancelled()
      st.phase = 'saving'
      st.startedAt = Date.now()
      this.touchFile(f)
      const signal = anySignal(this.abort.signal, st.ac.signal)
      const n = f.entry.chunks
      const digests = new Array<Uint8Array | undefined>(n)
      const writer = new InOrderWriter(
        (buf) => sink!.write(buf),
        (bytes) => {
          st.written += bytes
          const now = Date.now()
          st.samples.push([now, st.written])
          while (st.samples.length > 2 && now - st.samples[0]![0] > 4_000) st.samples.shift()
          this.touchFile(f)
        },
      )
      let cursor = 0
      const lane = async () => {
        while (cursor < n) {
          if (signal.aborted) throw new SaveCancelled()
          const i = cursor++
          const buf = (f.got.has(i) ? await this.readChunk(f, i) : null) ?? (await this.requestChunk(f, i, signal))
          if (buf.byteLength !== expectedChunkBytes(f, i)) throw new Error('A piece arrived with the wrong size, so the file was discarded.')
          digests[i] = await chunkDigest(buf)
          await writer.put(i, new Uint8Array(buf))
        }
      }
      try {
        await Promise.all(Array.from({ length: Math.min(PULL_WINDOW, n) }, lane))
      } catch (e) {
        st.ac.abort() // stop the other lanes
        throw e
      }
      if (writer.position !== n || st.written !== f.entry.size) throw new Error('The file arrived incomplete, so it was discarded.')
      st.phase = 'verifying'
      this.touchFile(f)
      const mine = await rootDigest(digests)
      const theirs = await this.requestRoot(f, signal)
      if (!sameDigest(mine, theirs)) throw new Error('Integrity check failed, so the file was discarded. Try again.')
      await sink.close()
      st.phase = 'done'
      return 'saved'
    } catch (e) {
      const cancelled = e instanceof SaveCancelled || st.ac.signal.aborted || this.disposed || (e instanceof Error && e.message === 'cancelled')
      await sink?.abort(cancelled ? 'cancelled' : 'failed').catch(() => undefined)
      if (cancelled) {
        if (f.stream === st) f.stream = null
        return 'cancelled'
      }
      st.phase = 'error'
      st.error = e instanceof Error ? e.message : 'The transfer stopped.'
      return 'failed'
    } finally {
      this.touchFile(f)
      this.updateWakeLock()
    }
  }

  cancelStream(itemId: string, idx: number): void {
    const st = this.items.get(itemId)?.files[idx]?.stream
    if (st && STREAM_ACTIVE.has(st.phase)) {
      st.ac.abort()
      for (const w of [...this.holderWaiters]) w()
    }
  }

  private requestRoot(f: FileRec, signal: AbortSignal): Promise<Uint8Array> {
    return this.viaHolder(
      f,
      async (target, sig) => {
        // a holder may need a while to hash a multi-GB original
        const raw: unknown = await this.handles!.digest.request(asDigestReq({ key: f.key }), { target, timeoutMs: 180_000, signal: sig })
        const view = toView(raw)
        if (!view || view.byteLength !== 32) throw new Error('bad digest')
        return view.slice()
      },
      signal,
    )
  }

  /** SHA-256 over the chunk digests of a complete local file (cached per file). */
  private fileRoot(f: FileRec): Promise<Uint8Array<ArrayBuffer>> {
    if (!f.root) {
      const p = (async () => {
        const digests = new Array<Uint8Array | undefined>(f.entry.chunks)
        for (let i = 0; i < f.entry.chunks; i++) {
          if (this.disposed) throw new Error('cancelled')
          const buf = await this.readChunk(f, i)
          if (!buf) throw new Error('not available')
          digests[i] = await chunkDigest(buf)
        }
        return rootDigest(digests)
      })()
      f.root = p
      p.catch(() => {
        if (f.root === p) f.root = null
      })
    }
    return f.root
  }

  private async serveDigest(data: JsonValue): Promise<ArrayBuffer> {
    if (!isDigestRequest(data)) throw new Error('bad request')
    const parsed = parseFileKey(data.key)
    const f = parsed ? this.items.get(parsed.itemId)?.files[parsed.fileIdx] : undefined
    if (!f || !f.complete) throw new Error('not available')
    return (await this.fileRoot(f)).slice().buffer
  }

  /** Folds parts (+ persisted chunks) into one Blob without a giant ArrayBuffer. */
  private async assemble(f: FileRec): Promise<void> {
    if (f.blob) return
    const b = new BlobBuilder(BLOB_BATCH)
    for (let i = 0; i < f.entry.chunks; i++) {
      const part = f.parts?.[i]
      if (part) {
        b.push(part)
        continue
      }
      const buf = await this.cache?.getChunk(f.key, i)
      if (!buf) {
        f.got.delete(i)
        f.stored.delete(i)
        throw new Error('Local cache lost a piece; fetch again.')
      }
      b.push(buf)
    }
    f.blob = b.build(safeBlobType(f.entry.type))
    f.parts = null
    f.complete = true
    this.touchFile(f)
  }

  /* ---------------------------- serving chunks ---------------------------- */

  private async serveChunk(data: JsonValue, userId: string): Promise<ArrayBuffer> {
    if (!isChunkRequest(data)) throw new Error('bad request')
    const parsed = parseFileKey(data.key)
    const rec = parsed ? this.items.get(parsed.itemId) : undefined
    const f = parsed ? rec?.files[parsed.fileIdx] : undefined
    if (!rec || !f || data.index >= f.entry.chunks) throw new Error('not found')
    const buf = await this.readChunk(f, data.index)
    if (!buf) throw new Error('not available')
    // a streamed save will ask for the root at the end: hash alongside the transfer
    if (data.index === 0 && isLiveSize(f.entry.size)) void this.fileRoot(f).catch(() => undefined)
    this.lastServeAt = Date.now()
    rec.served.set(userId, (rec.served.get(userId) ?? 0) + buf.byteLength)
    this.touch(rec)
    this.changed()
    this.updateWakeLock()
    return buf
  }

  private async readChunk(f: FileRec, i: number): Promise<ArrayBuffer | null> {
    if (f.blob) return f.blob.slice(i * f.chunkSize, Math.min(f.entry.size, (i + 1) * f.chunkSize)).arrayBuffer()
    const part = f.parts?.[i]
    if (part) return part.arrayBuffer()
    if (f.stored.has(i)) return (await this.cache?.getChunk(f.key, i)) ?? null
    return null
  }

  /* ---------------------------- blobs for the UI ---------------------------- */

  getBlob(itemId: string, idx = 0): Blob | null {
    return this.items.get(itemId)?.files[idx]?.blob ?? null
  }

  /** Resolves the plaintext Blob, assembling from the encrypted cache or fetching from peers as needed. */
  async ensureBlob(itemId: string, idx = 0): Promise<Blob> {
    const rec = this.items.get(itemId)
    const f = rec?.files[idx]
    if (!rec || !f) throw new Error('Item no longer exists')
    if (f.blob) return f.blob
    if (f.complete) await this.assemble(f)
    else {
      rec.wanted = true
      await this.fetchFile(f)
    }
    if (!f.blob) throw new Error('Not available yet')
    return f.blob
  }

  async zipFolder(itemId: string): Promise<Blob> {
    const rec = this.items.get(itemId)
    if (!rec) throw new Error('Item no longer exists')
    if (rec.files.some((f) => !f.complete && isLiveSize(f.entry.size))) {
      throw new Error('This folder has files over 64 MB that stream live from the sender. Save those one by one from Browse files.')
    }
    rec.zipping = 0
    this.touch(rec)
    this.changed()
    try {
      await this.fetchItem(itemId, true)
      const files: { path: string; blob: Blob }[] = []
      for (let i = 0; i < rec.files.length; i++) {
        files.push({ path: `${rec.meta.name ?? 'folder'}/${rec.files[i]!.entry.path}`, blob: await this.ensureBlob(itemId, i) })
      }
      return await zipFiles(files, (p) => {
        rec.zipping = p
        this.touch(rec)
        this.changed()
      })
    } finally {
      rec.zipping = null
      this.touch(rec)
      this.changed()
    }
  }

  /* ---------------------------- device ---------------------------- */

  /** Off = strict manual pull: nothing is fetched until the user taps Fetch or Save. */
  setAutoPreload(on: boolean): void {
    this.autoPreload = on
    try {
      localStorage.setItem(AUTO_PRELOAD_KEY, on ? '1' : '0')
    } catch {
      /* ignore */
    }
    if (on) this.autoFetchSweep()
    this.changed()
  }

  setNickname(nick: string): void {
    saveNickname(nick)
    this.nickname = nick.trim().slice(0, 32)
    void this.handles?.profile.set(asProfile(this.profileValue()))
    this.changed()
  }

  /* ---------------------------- end & wipe ---------------------------- */

  /** Broadcast an authenticated end to every device, then wipe locally. */
  async endForEveryone(): Promise<void> {
    if (this.epoch && this.handles) {
      await withTimeout(this.handles.ctl.send(asCtl({ t: 'end', epoch: this.epoch })), 1_500).catch(() => undefined)
    }
    await this.teardown('you')
  }

  /** Disconnect and wipe this device only; the session continues for others. */
  async leaveAndWipe(): Promise<void> {
    await this.teardown(null)
  }

  private async teardown(by: string | null): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.abort.abort()
    for (const t of this.timers.splice(0)) clearInterval(t)
    if (this.saveTimer) clearTimeout(this.saveTimer)
    window.removeEventListener('online', this.onOnline)
    window.removeEventListener('offline', this.onOffline)
    document.removeEventListener('visibilitychange', this.onVisibility)
    for (const w of [...this.holderWaiters]) w()
    await this.disconnect()
    // wipe in-memory state
    for (const rec of this.items.values()) for (const f of rec.files) {
      f.blob = null
      f.parts = null
    }
    this.items.clear()
    this.deleted.clear()
    this.holders.clear()
    this.userHave.clear()
    revokeAllObjectUrls()
    setWakeLock(false)
    // wipe persisted state
    const epochs = [this.epoch, ...this.aliases].filter((e): e is string => !!e)
    await this.cache?.wipe().catch(() => undefined)
    await this.endedWrites
    if (by !== null) for (const e of epochs) await SessionCache.recordEnded(this.tag, e).catch(() => undefined)
    clearTabSession()
    await forgetDevice()
    await clearUserIdentity(APP_ID).catch(() => undefined)
    this.epoch = null
    this.aliases.clear()
    this.endedBy = by ?? 'left'
    this.status = 'ended'
    this.emitEvent({ type: 'ended', by: this.endedBy })
    this.changed()
  }

  /** Release resources without wiping (e.g. React StrictMode double-mount). */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.abort.abort()
    for (const t of this.timers.splice(0)) clearInterval(t)
    window.removeEventListener('online', this.onOnline)
    window.removeEventListener('offline', this.onOffline)
    document.removeEventListener('visibilitychange', this.onVisibility)
    await this.disconnect()
  }

  /* ---------------------------- persistence ---------------------------- */

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      if (this.disposed || !this.cache) return
      const state: CachedState = {
        epoch: this.epoch,
        createdAt: this.createdAt,
        deleted: [...this.deleted].slice(-5000),
        aliases: [...this.aliases].slice(-16),
      }
      void this.cache.saveState(state)
    }, 250)
  }

  /* ---------------------------- events & snapshot ---------------------------- */

  onEvent(fn: (e: SessionEvent) => void): () => void {
    this.eventListeners.add(fn)
    return () => this.eventListeners.delete(fn)
  }

  private emitEvent(e: SessionEvent): void {
    for (const fn of this.eventListeners) fn(e)
  }

  private changed(): void {
    this.snap = null
    this.notify()
  }

  private activeTransfers(): number {
    let n = 0
    for (const rec of this.items.values()) for (const f of rec.files) if (f.fetching || (f.stream && STREAM_ACTIVE.has(f.stream.phase))) n++
    if (Date.now() - this.lastServeAt < 4_000) n++
    return n
  }

  private updateWakeLock(): void {
    setWakeLock(!this.disposed && this.activeTransfers() > 0)
  }

  getSnapshot = (): SessionSnapshot => {
    if (this.snap) return this.snap
    const selfId = this.selfUserId

    // devices: self first, then every remote userId (tabs grouped)
    const profiles = (this.handles?.profile.getAll() ?? {}) as Readonly<Record<string, JsonValue>>
    const byUser = new Map<string, PeerView[]>()
    for (const [peerId, p] of this.peers) {
      let arr = byUser.get(p.userId)
      if (!arr) byUser.set(p.userId, (arr = []))
      arr.push({ peerId, latency: p.latency, path: p.path })
    }
    const devices: DeviceView[] = []
    const mkDevice = (userId: string, peers: PeerView[], self: boolean): DeviceView => {
      const prof = profiles[userId] as Partial<DeviceProfile> | null | undefined
      return {
        userId,
        label: self ? this.nickname || this.device.label : typeof prof?.label === 'string' ? prof.label : 'Device',
        device: self ? this.device.kind : typeof prof?.device === 'string' ? prof.device : 'unknown',
        browser: self ? this.device.browser : typeof prof?.browser === 'string' ? prof.browser : '',
        mobile: self ? this.device.mobile : prof?.mobile === true,
        self,
        peers,
      }
    }
    if (selfId) devices.push(mkDevice(selfId, byUser.get(selfId) ?? [], true))
    for (const [userId, peers] of byUser) if (userId !== selfId) devices.push(mkDevice(userId, peers, false))
    const labelOf = (uid: string) => devices.find((d) => d.userId === uid)?.label ?? 'Device'

    const items: ItemView[] = []
    for (const rec of this.items.values()) {
      if (!rec.view) rec.view = this.buildItemView(rec, selfId, labelOf)
      items.push(rec.view)
    }
    items.sort((a, b) => b.meta.createdAt - a.meta.createdAt)

    const now = Date.now()
    let issue: SessionIssue | null = null
    if (this.peers.size === 0) {
      if (now - this.lastDecryptFail < 30_000) {
        issue = { kind: 'passcode', message: "A device is in this session, but your passcode doesn't match. Check it and join again." }
      } else if (now - this.lastConnectFail < 60_000) {
        issue = {
          kind: 'connect',
          message: hasTurn()
            ? 'Found the other device but could not open a connection, even through the TURN relay.'
            : 'Found the other device but your networks block a direct link. Try the same Wi-Fi, or configure a TURN relay.',
        }
      } else if (now - this.lastRelayFail < 60_000) {
        issue = { kind: 'relay', message: 'Signaling relays are unreachable. Check your connection; retrying automatically.' }
      }
    }
    if (!issue && this.cache?.persistence === 'memory') {
      issue = { kind: 'storage', message: 'Local storage is full or unavailable: this session will not survive a refresh.' }
    }

    let status: ConnStatus = this.status
    if (status !== 'ended') {
      if (!navigator.onLine) status = 'offline'
      else if (this.reconnecting) status = 'reconnecting'
      else if (!selfId) status = 'starting'
      else if (this.peers.size > 0) status = 'live'
      else if (this.hadPeers && now - this.lastPeerSeen < 25_000) status = 'reconnecting'
      else status = 'waiting'
    }

    this.snap = {
      status,
      room: this.room,
      passcode: this.passcode,
      selfUserId: selfId,
      canSend: this.canSend,
      epoch: this.epoch,
      devices,
      items,
      activeTransfers: this.activeTransfers(),
      persistence: this.cache?.persistence ?? 'memory',
      issue,
      endedBy: this.endedBy,
      restoredCount: this.restoredCount,
      autoPreload: this.autoPreload,
      fingerprint: this.fingerprint,
    }
    return this.snap
  }

  private buildItemView(
    rec: ItemRec,
    selfId: string | null,
    labelOf: (uid: string) => string,
  ): ItemView {
    const files: FileView[] = rec.files.map((f) => ({
      key: f.key,
      entry: f.entry,
      received: f.got.size,
      complete: f.complete,
      fetching: !!f.fetching,
      stalled: f.stalled,
      error: f.error,
      live: isLiveSize(f.entry.size),
      stream: f.stream ? streamView(f.stream, f.entry.size) : null,
    }))
    let gotBytes = 0
    for (const f of rec.files) {
      gotBytes += f.complete ? f.entry.size : Math.min(f.entry.size, f.got.size * f.chunkSize)
    }
    const total = rec.meta.totalSize
    const progress = rec.meta.kind === 'text' ? 1 : total ? gotBytes / total : rec.files.every((f) => f.complete) ? 1 : 0
    const allComplete = rec.files.every((f) => f.complete)
    let state: ItemState = 'remote'
    if (rec.meta.kind === 'text' || allComplete) state = 'ready'
    else if (rec.files.some((f) => f.stream && STREAM_ACTIVE.has(f.stream.phase)) && !rec.files.some((f) => f.stalled)) state = 'saving'
    else if (rec.files.some((f) => f.stalled)) state = 'stalled'
    else if (rec.files.some((f) => f.fetching)) state = 'fetching'
    else if (rec.files.some((f) => f.error)) state = 'error'

    const sending: SendStatus[] = []
    // a streamed receiver writes to disk and never announces `have`: bytes served is the honest measure
    const cap = rec.files.some((f) => isLiveSize(f.entry.size)) ? 1 : 0.99
    if (rec.meta.from.userId === selfId && rec.meta.kind !== 'text') {
      for (const [uid, keys] of this.userHave) {
        if (uid === selfId) continue
        const delivered = rec.files.every((f) => keys.has(f.key))
        const served = rec.served.get(uid) ?? 0
        if (delivered || served > 0) {
          sending.push({ userId: uid, label: labelOf(uid), progress: delivered ? 1 : total ? Math.min(cap, served / total) : 0, delivered })
        }
      }
      for (const [uid, served] of rec.served) {
        if (uid !== selfId && !sending.some((s) => s.userId === uid)) {
          sending.push({ userId: uid, label: labelOf(uid), progress: total ? Math.min(cap, served / total) : 0, delivered: false })
        }
      }
    }

    return {
      meta: rec.meta,
      title: itemTitle(rec.meta),
      files,
      fromSelf: rec.meta.from.userId === selfId,
      progress,
      state,
      sending,
      zipping: rec.zipping,
      live: rec.files.some((f) => isLiveSize(f.entry.size)),
      orphan: rec.meta.from.userId === selfId && rec.files.some((f) => !f.complete && isLiveSize(f.entry.size)),
    }
  }
}

function streamView(st: StreamRec, total: number): StreamView {
  let bytesPerSec = 0
  const first = st.samples[0]
  const last = st.samples[st.samples.length - 1]
  if (first && last && last[0] > first[0]) bytesPerSec = ((last[1] - first[1]) * 1000) / (last[0] - first[0])
  else if (st.written && Date.now() > st.startedAt) bytesPerSec = (st.written * 1000) / (Date.now() - st.startedAt)
  const etaSec = bytesPerSec > 0 && st.phase === 'saving' ? Math.max(0, Math.round((total - st.written) / bytesPerSec)) : null
  return { phase: st.phase, written: st.written, total, bytesPerSec, etaSec, error: st.error, sink: st.sink }
}
