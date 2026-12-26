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
  KEEP_FREE,
  KEEP_SENT_MAX,
  PACK_FILES,
  STREAM_MIN,
} from '../config'
import {
  generatePasscode,
  generateRoomCode,
  normalizePasscode,
  normalizeRoom,
  removeTabSession,
  renameTabSession,
  saveTabSession,
  validateCredentials,
  type Credentials,
} from '../p2p/credentials'
import { forgetDevice, rememberDevice } from '../p2p/resume'
import { FolderZip } from '../transfers/folderZip'
import { BUILD, NEWER_BUILD_EVENT } from '../util/build'
import { detectDevice, loadNickname, saveNickname, type DeviceInfo } from '../p2p/device'
import { startEndBeacon, startOldRoomGuard, stopEndBeacon } from '../p2p/endBeacon'
import { isChunkRequest, isDigestRequest, parseCtl, type ByeReason, type CtlMessage, type DeviceProfile, type Receipt, type ReceiptAction } from '../p2p/protocol'
import { safetyFingerprint, type Fingerprint } from '../p2p/fingerprint'
import { BulkError, BulkHub, type BulkSource } from '../p2p/bulk'
import { asChunkReq, asCtl, asDigestReq, asProfile, closePeer, detectPath, openRoom, type PathKind, type RoomHandles } from '../p2p/room'
import { edgeHealth, edgeUrl, type EdgeStatus } from '../p2p/edge'
import { forgetRoomKeys, type PairCode } from '../p2p/secure'
import { IceWatch, candidateTypes, stunCheck, firstRelayOpen, probeRelays, refreshRelays, relaySnapshot, relaysUnhealthy } from '../p2p/netwatch'
import { holdSessionLock, sessionLockName, startHeartbeat } from './keepAlive'
import { sessionTag } from '../storage/crypto'
import { SessionCache, type CachedState } from '../storage/sessionCache'
import { BlobBuilder } from '../transfers/download'
import type { IngestedFolder } from '../transfers/ingest'
import { chunkCount, classifyText, isImageType, itemTitle, safeBlobType, type FileEntry, type ItemKind, type ItemMeta } from '../transfers/items'
import { zipFiles } from '../transfers/zip'
import { chunkDigest, rootDigest, sameDigest } from '../transfers/integrity'
import { forgetAppClipboard, normalizeClipText, writeText as writeClipText } from '../transfers/clipboard'
import { SaveCancelled, type SaveSink } from '../transfers/streamSave'
import { Emitter } from '../util/emitter'
import { fileKey, parseFileKey, randomId } from '../util/ids'
import { revokeObjectUrl, revokeObjectUrlsFor } from '../util/objectUrls'
import { setWakeLock } from '../util/wakeLock'

/* ============================== public view types ============================== */

export type ConnStatus = 'starting' | 'waiting' | 'live' | 'reconnecting' | 'offline' | 'ended'

export interface PeerView {
  peerId: string
  latency: number | null
  path: PathKind
  /** per-link safety code from the end-to-end handshake (same on both ends) */
  pair: PairCode | null
}

/** Live connection readout (devices popover). Times in ms. */
export interface ConnDiag {
  /** silent: open sockets that missed two liveness probes in a row */
  relays: { total: number; open: number; silent: number; rttMs: number | null; readyMs: number | null }
  /** a device was found this long after the current join started (null: none yet) */
  foundMs: number | null
  peers: number
  ice: {
    state: RTCPeerConnectionState | null
    path: PathKind | null
    /** candidate types gathered here / offered by the other side */
    local: string[]
    remote: string[]
    /** from the other side's offer/answer to connected */
    setupMs: number | null
    /** found the device but no direct path in the last minute */
    blocked: boolean
  }
  edge: {
    /** a relay URL is built in (VITE_EDGE_RELAY_URL) */
    configured: boolean
    /** Smart mode with a relay: this session uses it */
    on: boolean
    status: EdgeStatus
    rttMs: number | null
    openedMs: number | null
    /** devices secured through the tunnel (they may also be direct) */
    devices: number
  }
  /** devices whose messages use each path now */
  paths: { direct: number; edge: number }
}

/** "Test edge & direct path" (diagnostics button). */
export interface PathTest {
  edgeMs: number | null
  edgeConfigured: boolean
  /** a public (server-reflexive) address was found through STUN: direct P2P across networks is possible */
  stun: 'ok' | 'none' | 'error'
  stunMs: number | null
  /** devices with a verified end-to-end session, per path */
  secured: { direct: number; edge: number }
}

export interface DeviceView {
  userId: string
  label: string
  device: string
  browser: string
  mobile: boolean
  self: boolean
  peers: PeerView[]
  /** stable per-device accent (dot next to its name) */
  color: string
  /** in the background on its side (app switch / other tab): still in the session, may be paused */
  away: boolean
  /** this device is the session's host */
  host: boolean
}

/** Who copied / saved an item, for the receipt strip. */
export interface ReceiptView {
  userId: string
  label: string
  color: string
  self: boolean
  action: ReceiptAction
  at: number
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
  /** connection the bytes travel over: same network, internet P2P, or a TURN relay */
  path: PathKind
  /** 'fast': dedicated binary channel; 'compat': request/response over the control channel */
  lane: 'fast' | 'compat' | null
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

export interface TransferSpeed {
  bytes: number
  ms: number
  path: PathKind | null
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
  /** sender's current device name ('You' for this device), falling back to the name it sent with */
  fromLabel: string
  fromColor: string
  /** newest first; one per device and action */
  receipts: ReceiptView[]
  /** sent from here while the other devices were reconnecting: goes out the moment one is back */
  pendingSync: boolean
  /** pinned on this device: stays at the top of the feed */
  pinned: boolean
  /** download paused by the user (Resume continues from the next missing chunk) */
  paused: boolean
  /** how the last download went: size, time, path */
  speed: TransferSpeed | null
  /** sent only to these devices (names), null = everyone */
  toLabels: string[] | null
}

export interface SessionIssue {
  kind: 'passcode' | 'connect' | 'relay' | 'storage'
  message: string
}

/** Joined with codes no device has answered for yet (see JoinGate). */
export interface JoiningView {
  since: number
  /** an end listener answered: this session was ended for everyone */
  ended: boolean
  /** a device is there, but with another passcode */
  wrongPasscode: boolean
}

export interface SessionSnapshot {
  /** null once a device answered, or for a session started here */
  joining: JoiningView | null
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
  /** this device was removed from the session by the host (not an End & wipe all) */
  removed: boolean
  /** the host's userId; null when none is known (a session from an older build) */
  host: string | null
  /** this device is the host: only it may end the session for everyone or remove a device */
  isHost: boolean
  restoredCount: number
  /** off = strict manual pull: no file bytes move until the user taps Fetch or Save */
  autoPreload: boolean
  /** received text goes straight onto this device's clipboard (opt-in, this device only) */
  autoCopy: boolean
  fingerprint: Fingerprint | null
}

export type SessionEvent =
  | { type: 'device-joined'; label: string }
  | { type: 'device-left'; label: string; left?: boolean }
  | { type: 'item-received'; title: string; from: string }
  | { type: 'auto-copied'; title: string }
  | { type: 'ended'; by: string }
  /** the session moved to new codes after a device was removed (`by`: the host's name, or 'you') */
  | { type: 'rekeyed'; from: string; to: string; by: string; removed?: string }
  /** the host role moved (`self`: to this device) */
  | { type: 'host-changed'; label: string; self: boolean }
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
  /** a folder this device sends as one ZIP: its bytes are made on demand */
  zip: FolderZip | null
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
  /** peer the bytes currently come from (for the Direct / Relayed readout) */
  peer: string | null
  lane: 'fast' | 'compat' | null
}

const STREAM_ACTIVE = new Set<StreamView['phase']>(['opening', 'saving', 'verifying'])
const AUTO_PRELOAD_KEY = 'cb.autopreload'
const AUTO_COPY_KEY = 'cb.autocopy'

/** A device that drops and returns within this window (refresh, app switch) gets no left / joined toasts. */
const LEAVE_GRACE_MS = 12_000
/**
 * `since` of a device that joined and has met nobody yet: later than any real session, so
 * it always converges onto the one it was looking for, whoever opened the app first.
 */
const JOINING_SINCE = 8e15
/**
 * A device that said it went to the background (app switch on a phone, another tab or app
 * on a PC) stays in the session this long even if its OS pauses it: listed as "in the
 * background", never toasted as left, its missed pings not counted. Anything sent meanwhile
 * waits and syncs the moment it is back.
 */
const BACKGROUND_GRACE_MS = 15 * 60_000

/**
 * Alone (e.g. waiting for a phone to scan the QR code): re-announce by rejoining this often
 * during the "pairing window" (after boot, after losing every peer, whenever the tab comes
 * to the front), then less often. A rejoin publishes Trystero's quick announcement burst
 * (~5 events per relay), so it is kept well under public relays' posting limits: a relay
 * that rate-limits puts every room of the tab on a 60 s+ cooldown.
 */
const WAIT_FAST_MS = 15_000
const WAIT_FAST_WINDOW_MS = 180_000
const WAIT_SLOW_MS = 30_000
/** in a background tab (the other device's arrival still reaches us via the relays) */
const WAIT_HIDDEN_MS = 60_000
/** while alone, check that the relay sockets still carry traffic this often */
const RELAY_CHECK_MS = 12_000
/**
 * A found device whose ICE has not connected this long after its offer/answer arrived:
 * drop the attempt and redial (rejoin) instead of waiting out Chrome's ~30 s ICE failure
 * and Trystero's 23 s handshake TTL. At most ICE_REDIALS_MAX per ICE_REDIAL_WINDOW_MS:
 * when no direct path exists (both sides behind strict NAT, no TURN) retrying can't help.
 */
const ICE_STUCK_MS = 9_000
const ICE_REDIALS_MAX = 3
const ICE_REDIAL_WINDOW_MS = 120_000
/**
 * Right after losing every peer: rejoin after these gaps (from the previous attempt), then
 * every 8 s for RECOVER_WINDOW_MS. Shorter gaps would cut off a handshake still in flight:
 * discovery plus ICE usually take 1–4 s.
 */
const RECOVER_GAPS_MS = [2_000, 4_000, 8_000]
const RECOVER_WINDOW_MS = 120_000
/** heartbeat period; keepalive pings every KEEPALIVE_TICKS ticks (9 s) */
const TICK_MS = 3_000
const KEEPALIVE_TICKS = 3

/** UI refresh budget for progress-only changes (speed, %, ETA). */
const PROGRESS_MS = 180
/** Streamed saves hand the sink writes of about this size. */
const WRITE_BATCH = 2 * 1024 * 1024

/** Coalesces sequential chunk writes into larger sink writes (fewer disk / service-worker round trips). */
class WriteBatcher {
  private buf: Uint8Array<ArrayBuffer> | null = null
  private len = 0

  constructor(
    private readonly sink: (buf: Uint8Array<ArrayBuffer>) => Promise<void>,
    private readonly size: number,
  ) {}

  async push(chunk: Uint8Array<ArrayBuffer>): Promise<void> {
    if (!this.buf && chunk.byteLength >= this.size) return this.sink(chunk)
    this.buf ??= new Uint8Array(Math.max(this.size, chunk.byteLength))
    if (this.len + chunk.byteLength > this.buf.byteLength) await this.flush()
    this.buf ??= new Uint8Array(Math.max(this.size, chunk.byteLength))
    this.buf.set(chunk, this.len)
    this.len += chunk.byteLength
    if (this.len >= this.size) await this.flush()
  }

  async flush(): Promise<void> {
    if (!this.buf || this.len === 0) return
    const out = this.len === this.buf.byteLength ? this.buf : this.buf.slice(0, this.len)
    this.buf = null
    this.len = 0
    await this.sink(out)
  }
}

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
  /** the user paused this download: nothing is pulled until Resume */
  paused: boolean
  /** last finished download: bytes, time taken, and the path it came over */
  speed: TransferSpeed | null
  /** `${userId}:${action}` → latest receipt */
  receipts: Map<string, Receipt>
}

interface PeerRec {
  userId: string
  latency: number | null
  path: PathKind
}

export interface StartOptions {
  discardMismatch?: boolean
  /** joining someone's session (not starting one): it counts only once a device answers */
  join?: boolean
}

const expectedChunkBytes = (f: FileRec, i: number): number =>
  i < f.entry.chunks - 1 ? f.chunkSize : f.entry.size - f.chunkSize * (f.entry.chunks - 1)

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T | undefined> =>
  Promise.race([p, new Promise<undefined>((r) => setTimeout(() => r(undefined), ms))])

/** Sessions open in this tab (up to MAX_SESSIONS), each fully isolated; see teardown. */
const openSessions = new Set<SessionController>()

/* ============================== controller ============================== */

export class SessionController extends Emitter {
  /** stable across new codes (React key, session switcher) */
  readonly uid = randomId(8)
  private _room: string
  private _passcode: string
  get room(): string {
    return this._room
  }
  get passcode(): string {
    return this._passcode
  }
  readonly device: DeviceInfo
  private nickname = loadNickname()

  private handles: RoomHandles | null = null
  /** binary fast lane for file bytes (dedicated data channel per peer) */
  private bulk: BulkHub | null = null
  private progressTimer: ReturnType<typeof setTimeout> | null = null
  private labelSig = ''
  private lastProgressAt = 0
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
  /** ended epoch → the host's end proof, so a returning device can be shown it */
  private endProofs = new Map<string, string>()
  /**
   * The host: the device that started the session (minted the winning epoch), or whoever
   * it handed the role to. Only its `end`, `kick` and `rekey` are obeyed. `hostAt` counts
   * handovers (higher wins when devices compare notes); `endHash` is the SHA-256 of the
   * host's end secret `endKey`, which only the host holds until it ends the session.
   */
  private host: string | null = null
  private hostAt = 0
  private endHash: string | null = null
  private endKey: string | null = null
  /** this device minted the session's epoch at start (it becomes host once its identity resolves) */
  private mintedHere = false
  private joining: JoiningView | null = null
  /** end listeners met in this room: connections, but not devices of the session */
  private ghosts = new Set<string>()
  private viaLink: boolean
  private removed = false
  private rekeying = false
  private tabs: BroadcastChannel | null = null
  /** bytes of our own originals copied into the cache */
  private keptBytes = 0
  /** the previous cache while it is copied into the new one after new codes */
  private oldCache: SessionCache | null = null
  private deleted = new Set<string>()

  private items = new Map<string, ItemRec>()
  private peers = new Map<string, PeerRec>()
  /** pinned item ids (this device only) */
  private pins = new Set<string>()
  /** applied to the next items sent from here: targets (userIds) and time to live */
  sendOptions: { to: string[] | null; ttlMs: number | null } = { to: null, ttlMs: null }
  private holders = new Map<string, Set<string>>() // fileKey → peerIds holding it complete
  private userHave = new Map<string, Set<string>>() // userId → fileKeys complete
  private inflight = new Map<string, number>() // peerId → in-flight chunk requests
  private holderWaiters = new Set<() => void>()
  private eventListeners = new Set<(e: SessionEvent) => void>()

  private status: ConnStatus = 'starting'
  private booted = false
  private bootedAt = 0
  private quietReconnect = false
  /** fast re-announcing while alone until this time (the "pairing window") */
  private fastUntil = 0
  /** every RTCPeerConnection Trystero makes for this session (handshakes, timings, candidates) */
  private ice = new IceWatch()
  /** when the current room join started, and how long until a relay socket was open */
  private connectStartedAt = 0
  private relayReadyMs: number | null = null
  private lastRelayCheck = 0
  private lastRelayRefresh = 0
  /** times of automatic redials after a stuck ICE handshake */
  private iceRedials: number[] = []
  /**
   * peer ids that left recently. Relays replay the last 60 s of events to every new
   * subscription, so after a rejoin we may answer such a peer's old offer; its ICE then
   * fails, which is not a real "could not connect".
   */
  private departed = new Map<string, number>()
  /** userId → when that device said it went to the background */
  private backgrounded = new Map<string, number>()
  /** when this page last became hidden (0 while visible) */
  private hiddenSince = 0
  private lastVisibleAt = 0
  /** how long the last background spell lasted */
  private wasHiddenFor = 0
  private early: (() => void)[] = []
  /** heartbeat ticks (3 s, from a worker so background tabs keep the pace) */
  private ticks = 0
  private stopHeartbeat: (() => void) | null = null
  private releaseLock: (() => void) | null = null
  /** fast rejoin steps used right after losing every peer */
  private recoverStep = 0
  private lastProbe = 0
  /** consecutive unanswered keepalive pings per peer */
  private misses = new Map<string, number>()
  /** automatic rejoins after "found the device but could not connect" (reset on success) */
  private connectRetries = 0
  /** userIds that said they left on purpose: their "left" toast shows at once */
  private leftOnPurpose = new Set<string>()
  /** the last device left on purpose: nothing to recover, so "Waiting", not "Reconnecting" */
  private aloneOnPurpose = false
  /** own items created while reconnecting; cleared once a peer has been sent the feed */
  private pendingSync = new Set<string>()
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
  private autoCopy = (() => {
    try {
      return localStorage.getItem(AUTO_COPY_KEY) === '1'
    } catch {
      return false
    }
  })()
  /** newest received text waiting for this page to get focus (browsers only write the clipboard of a focused page) */
  private copyPending: string | null = null
  private fingerprint: Fingerprint | null = null

  constructor(creds: Credentials) {
    super()
    this._room = normalizeRoom(creds.room)
    this._passcode = normalizePasscode(creds.key)
    this.viaLink = creds.viaLink === true
    if (this.viaLink) this.autoCopy = false
    this.device = detectDevice()
  }

  /* ---------------------------- lifecycle ---------------------------- */

  async start(opts: StartOptions): Promise<void> {
    openSessions.add(this)
    // Join the room right away: Trystero's passcode key derivation and relay discovery
    // run while the local cache unlocks (its own 600k-round PBKDF2). Peer events that
    // arrive meanwhile wait in `early` until the feed is restored.
    this.connect()
    this.tag = await sessionTag(this.room)
    const ended = await SessionCache.endedEpochs(this.tag).catch(() => new Map<string, string | null>())
    this.endedEpochs = new Set(ended.keys())
    for (const [e, proof] of ended) if (proof) this.endProofs.set(e, proof)
    const { cache, restored } = await SessionCache.open(this.tag, this.passcode, opts.discardMismatch)
    this.cache = cache
    if (restored.state) {
      this.epoch = restored.state.epoch
      this.createdAt = restored.state.createdAt
      for (const id of restored.state.deleted) this.deleted.add(id)
      for (const a of restored.state.aliases ?? []) this.aliases.add(a)
      this.host = restored.state.host ?? null
      this.hostAt = this.host ? (restored.state.hostAt ?? 1) : 0
      this.endHash = restored.state.endHash ?? null
      this.endKey = restored.state.endKey ?? null
    }
    if (!this.epoch) {
      // no saved state: mint a fresh epoch (or reuse the one restored items carry)
      this.epoch = restored.items[0]?.epoch ?? randomId(12)
      this.createdAt = Date.now()
      this.mintedHere = !restored.items.length
    }
    if (!restored.items.length && (restored.state?.joining || (opts.join && this.mintedHere))) {
      this.joining = { since: Date.now(), ended: false, wrongPasscode: false }
      this.createdAt = JOINING_SINCE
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
    for (const r of restored.state?.receipts ?? []) this.addReceipt(r)
    for (const id of restored.state?.pins ?? []) if (this.items.has(id)) this.pins.add(id)
    this.expireSweep()

    const self = await this.handles!.room.getSelf()
    this.selfUserId = self.userId
    // a fresh session: this device started it, so it is the host (until another device's
    // older epoch wins, whose host then takes over)
    if (this.mintedHere && !this.host && !this.joining) await this.claimHost(1)

    this.scheduleSave()
    this.rememberCodes()
    this.listenTabs()
    keepStorage()

    window.addEventListener('online', this.onOnline)
    window.addEventListener('offline', this.onOffline)
    document.addEventListener('visibilitychange', this.onVisibility)
    this.stopHeartbeat = startHeartbeat(this.tick, TICK_MS)
    this.releaseLock = holdSessionLock(sessionLockName(this.room))
    window.addEventListener('focus', this.onFocus)
    window.addEventListener('pagehide', this.onPageHide)
    window.addEventListener('pageshow', this.onPageShow)
    this.status = navigator.onLine ? 'waiting' : 'offline'
    this.booted = true
    this.bootedAt = Date.now()
    this.fastUntil = this.bootedAt + WAIT_FAST_WINDOW_MS
    for (const fn of this.early.splice(0)) fn()
    this.changed()
    // the safety code is another 600k-round PBKDF2: derived after the room key and
    // the cache key, so it never delays connecting
    setTimeout(() => {
      if (this.disposed) return
      void safetyFingerprint(this.room, this.passcode)
        .then((fp) => {
          this.fingerprint = fp
          this.changed()
        })
        .catch(() => undefined)
    }, 1_500)
    // restored complete items make this device a holder at once; wanted fetches resume when peers appear
  }

  /**
   * Several tabs of this browser can have the session open, and any of them would sign the
   * device in again. So leaving, wiping or moving to new codes in one applies to all.
   */
  private listenTabs(): void {
    if (typeof BroadcastChannel !== 'function') return
    this.tabs = new BroadcastChannel(TABS_CHANNEL)
    this.tabs.onmessage = (e: MessageEvent<TabNote & { room: string }>) => {
      const m = e.data
      if (this.disposed || m?.room !== this.room) return
      if (m.how === 'leave') void this.leave(undefined, true)
      else if (m.how === 'wipe') void this.sayGoodbye().then(() => this.teardown(null))
      else if (m.how === 'rekey') void this.rekey(m.next, 'you')
    }
  }

  private tellTabs(note: TabNote, room = this.room): void {
    try {
      this.tabs?.postMessage({ ...note, room })
    } catch {
      /* channel closed */
    }
  }

  /** Keeps this session on this device: for a refresh, and for the next visit until it is left. */
  rememberCodes(): void {
    if (this.disposed) return
    const creds = { room: this.room, key: this.passcode, ...(this.viaLink ? { viaLink: true } : {}) }
    saveTabSession(creds)
    // a mistyped or finished session must not come back on every visit: only once a device answered
    if (!this.joining) void rememberDevice(creds)
  }

  /** Auto-send and auto-copy may follow this device's saved preference in this session. */
  get allowsAuto(): boolean {
    return !this.viaLink
  }

  /** The user turned an automatic feature on in this very session. */
  allowAuto(): void {
    if (!this.viaLink) return
    this.viaLink = false
    this.rememberCodes()
  }

  /* ---------------------------- joining ---------------------------- */

  /** A device answered: the session exists. */
  private foundSession(epoch: string, since: number, host: string | null): void {
    this.joining = null
    this.rememberCodes()
    // two devices that both only joined: nobody started it, so the one whose epoch stays is the host
    if (!host && !this.host && epoch !== this.epoch && !this.yieldsTo(epoch, since)) {
      this.createdAt = Date.now()
      void this.claimHost(1).then(() => {
        for (const [pid, p] of this.peers) this.sendTo(pid, this.helloMessage(p.userId))
      })
    }
    this.scheduleSave()
    this.changed()
  }

  /** Nobody answered, and the user wants a session with these codes anyway. */
  openAnyway(): void {
    if (!this.joining || this.disposed) return
    this.joining = null
    this.rememberCodes()
    this.createdAt = Date.now()
    void this.claimHost(1)
    this.scheduleSave()
    this.changed()
  }

  /** Back to the codes: nothing was joined, so nothing is kept. */
  async giveUpJoin(): Promise<void> {
    if (!this.joining) return
    await this.teardown(null, { gaveUp: true })
  }

  private connect(): void {
    // this tab is back in the room: an end listener left from an earlier session here must not answer
    stopEndBeacon(this.room)
    this.ice.register()
    // the room hands each device's file lane (direct or tunnel) to this hub
    this.bulk = new BulkHub((peerId, key) => this.bulkSource(peerId, key))
    const h = openRoom(this.room, this.passcode, this.ice.Rtc, this.bulk)
    this.handles = h
    this.connectStartedAt = Date.now()
    this.relayReadyMs = null
    void firstRelayOpen().then((ms) => {
      if (this.handles === h) this.relayReadyMs = ms === null ? null : Math.round(ms)
    })
    const { room, ctl, chunk, profile } = h

    this.unsubs.push(
      room.onPeerJoin(({ peerId, userId }) => this.afterBoot(() => this.onPeerJoin(peerId, userId))),
      room.onPeerLeave(({ peerId }) => this.afterBoot(() => this.onPeerLeave(peerId))),
      room.onError((err) => {
        // wrong passcode: Trystero can't decrypt the signaling, or the relay handshake's MAC fails
        if (err.code === 'decrypt-failed' || err.code === 'auth-failed') {
          this.lastDecryptFail = Date.now()
          if (this.joining) this.joining = { ...this.joining, wrongPasscode: true }
        }
        else if (err.code === 'peer-connect-failed') {
          const leftAt = this.departed.get(err.peerId)
          if (leftAt !== undefined && Date.now() - leftAt < 90_000) return // a replayed offer from a device that left
          this.lastConnectFail = Date.now()
          // Found the other device but ICE failed. Two quick automatic retries (a fresh
          // handshake often picks a path that works); after that the banner offers Retry now.
          if (this.peers.size === 0 && this.connectRetries < 2) {
            this.connectRetries++
            setTimeout(() => {
              // not over a fresh attempt (a stuck-ICE redial may have just started one)
              if (this.peers.size === 0 && Date.now() - this.lastReconnect > 3_000 && !this.ice.handshaking()) void this.reconnect()
            }, 1_000 * this.connectRetries)
          }
        }
        else if (err.code === 'relay-failed') this.lastRelayFail = Date.now()
        this.changed()
      }),
      ctl.onMessage((data, ctx) => {
        const msg = parseCtl(data)
        if (msg) this.afterBoot(() => this.onCtl(msg, ctx.peerId, ctx.userId))
      }),
      chunk.onRequest(async (data, ctx) => this.serveChunk(data, ctx.userId)),
      h.digest.onRequest(async (data, ctx) => this.serveDigest(data, ctx.userId)),
      profile.onChange((_value, ctx) => {
        this.afterBoot(() => {
          if (!ctx.self && !ctx.removed) this.announceDevice(ctx.userId)
          this.changed()
        })
      }),
    )
    void profile.set(asProfile(this.profileValue()))
  }

  /** Runs `fn` now, or once start() has restored the feed (events from the early join). */
  private afterBoot(fn: () => void): void {
    if (this.booted) fn()
    else if (!this.disposed) this.early.push(fn)
  }

  /**
   * The page is going away (tab closed, app swiped away, navigation). Mobile browsers
   * often skip `beforeunload`, where Trystero says goodbye, so leave here: the other
   * devices drop this one at once instead of waiting for ICE to time out, and meet the
   * reopened tab as a fresh peer.
   */
  private onPageHide = (e: PageTransitionEvent) => {
    if (this.disposed || !this.handles) return
    // tell the others first, so they close this connection now instead of keeping a zombie
    this.sayBye('away')
    if (e.persisted) {
      // into the back/forward cache: leave now, rejoin on pageshow
      void this.disconnect()
      return
    }
    void this.handles.room.leave().catch(() => undefined)
  }

  /** Best-effort goodbye on the open channels (fire and forget: the page may be unloading). */
  private sayBye(reason: ByeReason): void {
    if (this.peers.size) this.sendTo(null, { t: 'bye', reason })
  }

  private onPageShow = (e: PageTransitionEvent) => {
    if (e.persisted && !this.disposed && !this.handles) {
      this.connect()
      this.changed()
    }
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
    this.bulk?.close()
    this.bulk = null
    this.peers.clear()
    this.holders.clear()
    this.inflight.clear()
    if (h) await withTimeout(h.room.leave(), 3_000).catch(() => undefined)
  }

  /** Leave + rejoin with the same identity. Used after Android backgrounding / network changes. */
  async reconnect(quiet = false): Promise<void> {
    if (this.reconnecting || this.disposed || !this.handles) return
    this.reconnecting = true
    this.quietReconnect = quiet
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
    // a network flip invalidates every ICE path: start over at once
    this.recoverStep = 0
    void this.reconnect()
  }
  private onOffline = () => this.changed()

  private onVisibility = () => {
    if (this.disposed) return
    const hidden = document.visibilityState === 'hidden'
    // tell the others first: while hidden this page may be paused and miss their pings
    if (this.peers.size) this.sendTo(null, { t: 'bg', hidden })
    if (hidden) {
      this.hiddenSince = Date.now()
      // staying signed in counts from last use
      if (!this.joining) void rememberDevice({ room: this.room, key: this.passcode, viaLink: this.viaLink })
      return
    }
    this.lastVisibleAt = Date.now()
    this.wasHiddenFor = this.hiddenSince ? this.lastVisibleAt - this.hiddenSince : 0
    this.hiddenSince = 0
    this.fastUntil = Date.now() + WAIT_FAST_WINDOW_MS
    // Android drops data channels while backgrounded, and a dead connection still
    // counts as a peer until ICE gives up (often 15–30 s). Probe instead of waiting.
    void this.probePeers()
  }

  private onFocus = () => {
    if (document.visibilityState !== 'visible') return
    this.fastUntil = Date.now() + WAIT_FAST_WINDOW_MS
    void this.probePeers()
  }

  /**
   * Pings every peer (2.5 s). Peers that don't answer are dropped one by one (their
   * connection is closed, so Trystero accepts their next handshake at once); if nobody is
   * left, rejoin now and keep retrying quickly (see watchdog).
   */
  private async probePeers(): Promise<void> {
    const h = this.handles
    const now = Date.now()
    if (this.disposed || !h || this.reconnecting || !navigator.onLine || now - this.lastProbe < 1_500) return
    this.lastProbe = now
    if (this.peers.size === 0) {
      if (this.hadPeers && !this.aloneOnPurpose && now - this.lastReconnect > 3_000 && !this.ice.handshaking()) {
        this.recoverStep = 0
        void this.reconnect(this.backFromBackground())
      }
      return
    }
    // bytes still moving prove the link is up even if a ping queued behind them
    if (this.activeTransfers() > 0 && now - this.lastProgressAt < 3_000) return this.pingAll()
    const ids = [...this.peers.keys()]
    const alive = await Promise.all(ids.map((id) => this.isAlive(h, id, 2_500)))
    if (this.disposed || h !== this.handles) return
    // a peer that is itself in the background can't answer: keep it
    const dead = ids.filter((id, i) => !alive[i] && !this.isBackgrounded(this.peers.get(id)?.userId ?? ''))
    dead.forEach((id) => this.evict(id))
    if (this.peers.size > 0 && (alive.some(Boolean) || dead.length === 0)) this.pingAll()
    else {
      this.recoverStep = 0
      // back from an app switch: reconnect without a "Reconnecting…" banner
      void this.reconnect(this.backFromBackground())
    }
  }

  /** A stored chunk; right after new codes, one not yet copied comes from the old cache. */
  private async readStored(key: string, i: number): Promise<ArrayBuffer | null> {
    return (await this.cache?.getChunk(key, i)) ?? (await this.oldCache?.getChunk(key, i)) ?? null
  }

  /** That device said it went to the background, within the grace period. */
  private isBackgrounded(userId: string): boolean {
    const at = this.backgrounded.get(userId)
    return at !== undefined && Date.now() - at < BACKGROUND_GRACE_MS
  }

  /** This page came back from the background in the last few seconds. */
  private backFromBackground(): boolean {
    return this.wasHiddenFor > 0 && Date.now() - this.lastVisibleAt < 10_000
  }

  private isAlive(h: RoomHandles, peerId: string, ms: number): Promise<boolean> {
    return withTimeout(h.room.ping(peerId), ms).then(
      (v) => typeof v === 'number',
      () => false,
    )
  }

  /** Drops a dead peer now: closes its connection (Trystero then accepts a fresh handshake from it). */
  private evict(peerId: string): void {
    if (!this.peers.has(peerId)) return
    if (this.handles) closePeer(this.handles.room, peerId)
    this.onPeerLeave(peerId)
  }

  /** Every TICK_MS, from the heartbeat worker (keeps its pace in background tabs). */
  private tick = () => {
    if (this.disposed) return
    this.ticks++
    if (this.ticks % KEEPALIVE_TICKS === 0) void this.keepalive()
    if (this.ticks % (PING_INTERVAL_MS / TICK_MS) === 0) this.pingAll()
    this.watchdog()
    this.expireSweep()
  }

  /**
   * Light liveness ping to every peer, visible or not. Keeps the channel warm and finds a
   * peer that vanished without saying goodbye (phone killed, network gone): after two
   * missed pings it is dropped instead of lingering as a zombie.
   */
  private async keepalive(): Promise<void> {
    const h = this.handles
    if (!h || this.reconnecting || this.peers.size === 0) return
    if (this.activeTransfers() > 0 && Date.now() - this.lastProgressAt < 3_000) return
    // A hidden page keeps checking: on a PC it keeps running (worker heartbeat, Web Lock),
    // and a link that died meanwhile must be rejoined now, not when the tab comes back. A
    // phone that pauses the page runs nothing anyway. Timers in a hidden page can lag, so
    // it gives a peer one more miss before dropping it.
    const limit = document.visibilityState === 'hidden' ? 3 : 2
    await Promise.all(
      [...this.peers.keys()].map(async (id) => {
        const ok = await this.isAlive(h, id, 5_000)
        if (h !== this.handles || !this.peers.has(id)) return
        // a device in the background can't answer; it is not gone
        if (!ok && this.isBackgrounded(this.peers.get(id)!.userId)) return
        const n = ok ? 0 : (this.misses.get(id) ?? 0) + 1
        this.misses.set(id, n)
        if (n >= limit) this.evict(id)
      }),
    )
  }

  private watchdog = () => {
    if (this.disposed || !navigator.onLine) return
    // which pending handshakes hear the other side (used from the next tick on)
    void this.ice.refreshLife()
    const now = Date.now()
    const visible = document.visibilityState === 'visible'
    if (this.peers.size > 0) {
      this.recoverStep = 0
    } else if (this.booted && !this.reconnecting) {
      if (this.redialStuckIce(now)) return this.updateWakeLock()
      // A found device is mid-handshake (STUN + ICE checks on mobile data can take several
      // seconds): never cut it off with a rejoin.
      if (this.ice.handshaking()) return this.updateWakeLock()
      // A device that just scanned the QR code announces itself within a second; we hear it
      // only if our relay sockets still work. Trystero never checks that, so we do.
      if (now - this.lastRelayCheck >= RELAY_CHECK_MS) {
        this.lastRelayCheck = now
        void this.checkRelays()
      }
      // After its first quick announcements Trystero only re-announces every 60 s, so a
      // device that missed them could wait a minute. Rejoining restarts the quick
      // announcements; the room key is cached, so it costs no new PBKDF2.
      const recovering = this.hadPeers && !this.aloneOnPurpose && now - this.lastPeerSeen < RECOVER_WINDOW_MS
      const gap = recovering
        ? RECOVER_GAPS_MS[Math.min(this.recoverStep, RECOVER_GAPS_MS.length - 1)]!
        : now < this.fastUntil
          ? WAIT_FAST_MS
          : visible
            ? WAIT_SLOW_MS
            : WAIT_HIDDEN_MS
      if (now - Math.max(this.lastPeerSeen, this.lastReconnect, this.bootedAt, this.lastRelayRefresh) > gap) {
        if (recovering) this.recoverStep++
        // a device that is simply alone keeps saying "Waiting"; one that lost its peers shows the rejoin
        void this.reconnect(!recovering)
      }
    }
    this.updateWakeLock()
  }

  /**
   * Relay sockets silently dropped by a proxy or carrier NAT look open but deliver nothing.
   * If one stops answering (or none is open), swap them all for fresh sockets: that also
   * resubscribes and re-announces this room, so it replaces this cycle's rejoin.
   */
  private async checkRelays(): Promise<void> {
    const health = await probeRelays()
    if (this.disposed || this.peers.size > 0 || this.ice.handshaking() || !relaysUnhealthy(health)) return
    if (refreshRelays()) {
      this.lastRelayRefresh = Date.now()
      this.changed()
    }
  }

  /**
   * ICE stuck in checking with a found, live device (it sends STUN checks, yet no candidate
   * pair works): close the
   * attempt and rejoin for a fresh offer within ~10 s. Trystero 0.27 can't restart ICE on a
   * live attempt (the answering side ignores a second offer until its 23 s TTL ends), so a
   * clean redial is the fast path. Only while alone: a rejoin would drop connected devices.
   */
  private redialStuckIce(now: number): boolean {
    const stuck = this.ice.stuck(ICE_STUCK_MS)
    if (!stuck.length) return false
    this.iceRedials = this.iceRedials.filter((t) => now - t < ICE_REDIAL_WINDOW_MS)
    for (const t of stuck) {
      t.endedAt ??= now
      try {
        t.pc.close()
      } catch {
        /* already closed */
      }
    }
    if (this.iceRedials.length >= ICE_REDIALS_MAX) {
      // no direct path on these networks: say so instead of looping
      this.lastConnectFail = now
      this.changed()
      return false
    }
    this.iceRedials.push(now)
    void this.reconnect(true)
    return true
  }

  /** Live connection readout for the devices popover (relays, discovery, ICE path). */
  private pathCounts(): { direct: number; edge: number } {
    const out = { direct: 0, edge: 0 }
    const h = this.handles
    if (!h) return out
    for (const id of this.peers.keys()) {
      const p = h.room.path(id)
      if (p) out[p]++
    }
    return out
  }

  /** Measures the relay round trip, checks STUN reachability and counts verified end-to-end links. */
  async testPaths(): Promise<PathTest> {
    const [edgeMs, stun] = await Promise.all([edgeHealth(4_000), stunCheck(4_000)])
    return { edgeMs, edgeConfigured: !!edgeUrl(), stun: stun.result, stunMs: stun.ms, secured: this.pathCounts() }
  }

  async diagnostics(): Promise<ConnDiag> {
    const snap = relaySnapshot()
    const health = await probeRelays()
    const t = this.ice.focus()
    const connected = t?.pc.connectionState === 'connected'
    const [types, path] = t ? await Promise.all([candidateTypes(t.pc), connected ? detectPath(t.pc) : Promise.resolve(null)]) : [null, null]
    const found = this.ice.foundAfter(this.connectStartedAt)
    return {
      relays: { total: snap.total, open: snap.open, silent: health.silent, rttMs: health.rttMs, readyMs: this.relayReadyMs },
      foundMs: found !== null ? found - this.connectStartedAt : null,
      peers: this.peers.size,
      edge: this.handles?.room.edgeState() ?? { configured: false, on: false, status: 'off', rttMs: null, openedMs: null, devices: 0 },
      paths: this.pathCounts(),
      ice: {
        state: t ? t.pc.connectionState : null,
        path: path ?? null,
        local: [...new Set([...(types?.local ?? []), ...(t?.local ?? [])])].sort(),
        remote: (types?.remote ?? []).sort(),
        setupMs: t?.connectedAt && t.remoteAt ? t.connectedAt - t.remoteAt : null,
        blocked: this.peers.size === 0 && Date.now() - this.lastConnectFail < 60_000,
      },
    }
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
        .then(() => (h.room.path(peerId) === 'edge' ? ('edge' as const) : detectPath(conns[peerId]?.connection ?? null)))
        .then((path) => {
          p.path = path
          this.changed()
        })
    }
  }

  /* ---------------------------- peers ---------------------------- */

  private onPeerJoin(peerId: string, userId: string): void {
    if (this.ghosts.has(peerId)) return
    this.peers.set(peerId, { userId, latency: null, path: 'unknown' })
    this.hadPeers = true
    this.lastPeerSeen = Date.now()
    this.lastDecryptFail = 0
    this.lastConnectFail = 0
    this.connectRetries = 0
    this.aloneOnPurpose = false
    this.misses.delete(peerId)
    this.leftOnPurpose.delete(userId)
    // say whether this page is in the background: a device that reconnects while still
    // hidden stays "away" over there, and a refreshed (visible) page clears an old "away"
    this.sendTo(peerId, { t: 'bg', hidden: document.visibilityState === 'hidden' })
    // the feed (including anything sent while alone) goes out in hello
    void this.handles?.ctl
      .send(asCtl(this.helloMessage(userId)), { target: peerId })
      .then(() => this.flushPendingSync())
      .catch(() => undefined)
    this.evictStaleTabs(peerId, userId)
    // announce once the device's signed profile arrives (or after a grace period)
    if (userId !== this.selfUserId) setTimeout(() => this.announceDevice(userId), 3_000)
    setTimeout(this.pingAll, 1_200)
    this.changed()
  }

  /**
   * The same device is back under a new peer id (refresh, reopened tab). Its old
   * connection may still look open for a while: ping it, and drop it if it is dead.
   * Live extra tabs of the same browser profile answer and stay.
   */
  private evictStaleTabs(peerId: string, userId: string): void {
    const h = this.handles
    if (!h) return
    for (const [id, p] of this.peers) {
      if (id === peerId || p.userId !== userId) continue
      void this.isAlive(h, id, 2_000).then((ok) => !ok && h === this.handles && this.evict(id))
    }
  }

  private flushPendingSync(): void {
    if (!this.pendingSync.size) return
    for (const id of this.pendingSync) {
      const rec = this.items.get(id)
      if (rec) rec.view = null
    }
    this.pendingSync.clear()
    this.changed()
  }

  private onPeerLeave(peerId: string): void {
    const p = this.peers.get(peerId)
    const label = p ? this.displayLabel(p.userId) : '' // before the peer is gone from the device list
    if (!p) return
    this.peers.delete(peerId)
    this.departed.set(peerId, Date.now())
    for (const [id, at] of this.departed) if (Date.now() - at > 90_000) this.departed.delete(id)
    this.misses.delete(peerId)
    this.inflight.delete(peerId)
    this.bulk?.drop(peerId)
    for (const set of this.holders.values()) set.delete(peerId)
    this.lastPeerSeen = Date.now()
    if (this.peers.size === 0) this.fastUntil = this.lastPeerSeen + WAIT_FAST_WINDOW_MS
    if (p && p.userId !== this.selfUserId && ![...this.peers.values()].some((q) => q.userId === p.userId) && this.announced.has(p.userId)) {
      // A refresh or a quick app switch comes back within seconds as a new peer of the
      // same device: only say it left if it stays away (and then no "connected" either).
      const uid = p.userId
      const gone = () => {
        if (this.disposed || [...this.peers.values()].some((q) => q.userId === uid)) return
        if (this.announced.delete(uid)) this.emitEvent({ type: 'device-left', label, left: this.leftOnPurpose.has(uid) })
      }
      if (this.leftOnPurpose.has(uid)) gone()
      else {
        // a device in the background stays listed (paused) instead of "left"
        const bgAt = this.backgrounded.get(uid)
        const wait = bgAt !== undefined ? Math.max(LEAVE_GRACE_MS, bgAt + BACKGROUND_GRACE_MS - Date.now()) : LEAVE_GRACE_MS
        setTimeout(() => {
          if (this.backgrounded.get(uid) === bgAt) this.backgrounded.delete(uid)
          gone()
          this.changed()
        }, wait)
      }
    }
    this.changed()
  }

  private announced = new Set<string>()

  private announceDevice(userId: string): void {
    if (this.disposed || userId === this.selfUserId || this.announced.has(userId)) return
    if (![...this.peers.values()].some((p) => p.userId === userId)) return
    this.announced.add(userId)
    this.emitEvent({ type: 'device-joined', label: this.displayLabel(userId) })
  }

  /** The name the UI shows for a device (nickname, numbered when two share one). */
  private displayLabel(userId: string): string {
    return this.getSnapshot().devices.find((d) => d.userId === userId)?.label ?? this.labelFor(userId)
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

  /** Whether `userId` may receive this item: everyone, unless it was sent to chosen devices only. */
  private visibleTo(meta: ItemMeta, userId: string | undefined): boolean {
    return !meta.to || !userId || meta.from.userId === userId || meta.to.includes(userId)
  }

  /** Whether `userId` may pull this item's bytes: the same rule as for its card. */
  private mayPull(rec: ItemRec | undefined, userId: string): rec is ItemRec {
    return !!rec && this.visibleTo(rec.meta, userId) && !expired(rec.meta)
  }

  /** To every device that may know about this item (all, unless it was sent to chosen ones). */
  private sendAbout(meta: ItemMeta | undefined, msg: CtlMessage): void {
    if (!meta?.to) return this.sendTo(null, msg)
    for (const [pid, p] of this.peers) if (this.visibleTo(meta, p.userId)) this.sendTo(pid, msg)
  }

  private helloMessage(forUser?: string): CtlMessage {
    const items: ItemMeta[] = []
    const have: string[] = []
    for (const rec of this.items.values()) {
      if (!this.visibleTo(rec.meta, forUser)) continue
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
      receipts: this.allReceipts(forUser),
      host: this.host,
      hostAt: this.hostAt,
      endHash: this.endHash,
      build: BUILD,
    }
  }

  /** Reloading now would lose something: a transfer in progress, or a large original only this tab holds. */
  get holdsUnsaved(): boolean {
    if (this.activeTransfers() > 0) return true
    for (const rec of this.items.values()) for (const f of rec.files) if ((f.blob || f.zip) && isLiveSize(f.entry.size)) return true
    return false
  }

  /* ---------------------------- host ---------------------------- */

  /** This device becomes host (generation `at`) with a fresh end secret, and tells everyone. */
  private async claimHost(at: number): Promise<void> {
    const self = this.selfUserId
    if (!self) return
    const key = randomId(32)
    const hash = await sha256Hex(key)
    if (this.disposed) return
    this.host = self
    this.hostAt = at
    this.endKey = key
    this.endHash = hash
    this.saveNow()
    if (this.peers.size) this.sendTo(null, { t: 'host', userId: self, at, endHash: hash })
    this.changed()
  }

  /** Compare notes from a hello: the later host generation wins. */
  private mergeHost(host: string | null, at: number, endHash: string | null): void {
    if (!host) return
    if (at > this.hostAt || (at === this.hostAt && this.host === null)) {
      const was = this.host
      this.host = host
      this.hostAt = at
      this.endHash = endHash
      if (host !== this.selfUserId) this.endKey = null
      // named host while away, without the secret: start a fresh generation
      else if (!this.endKey) void this.claimHost(at + 1)
      this.saveNow()
      if (was !== host) this.emitEvent({ type: 'host-changed', label: this.displayLabel(host), self: host === this.selfUserId })
      this.changed()
    } else if (at === this.hostAt && host === this.host && endHash && !this.endHash) {
      this.endHash = endHash
      this.saveNow()
    }
  }

  private get amHost(): boolean {
    return !!this.host && this.host === this.selfUserId
  }

  /** The host may act; with no known host (older build) everyone may, as before. */
  private mayAct(userId: string): boolean {
    return !this.host || userId === this.host
  }

  /** A valid end: from the host itself, or carrying its end secret (relayed by any device). */
  private async endIsValid(userId: string, proof: string | undefined): Promise<boolean> {
    if (this.mayAct(userId)) return true
    if (!proof || !this.endHash) return false
    return (await sha256Hex(proof)) === this.endHash
  }

  /**
   * Host only: hand the host role to another device in the session. Returns false if this
   * device isn't the host or the device isn't connected.
   */
  async handOver(userId: string): Promise<boolean> {
    if (!this.amHost || userId === this.selfUserId || !this.handles) return false
    if (![...this.peers.values()].some((p) => p.userId === userId)) return false
    const at = this.hostAt + 1
    this.host = userId
    this.hostAt = at
    this.endKey = null
    this.endHash = null
    // the new host announces its own end secret once it takes over
    await withTimeout(this.handles.ctl.send(asCtl({ t: 'host', userId, at, endHash: null })), 1_500).catch(() => undefined)
    this.saveNow()
    this.emitEvent({ type: 'host-changed', label: this.displayLabel(userId), self: false })
    this.changed()
    return true
  }

  /**
   * Host only: remove a device. It is told to wipe itself, and every other device (this
   * one included) moves to fresh codes it never learns, so it can't come back. A member
   * that was away gets the new codes from the old room when it returns (15 min).
   */
  async removeDevice(userId: string): Promise<boolean> {
    if (!this.amHost || userId === this.selfUserId || !this.handles || this.rekeying) return false
    const next = { room: generateRoomCode(), key: generatePasscode() }
    const members = new Set<string>()
    for (const p of this.peers.values()) members.add(p.userId)
    for (const uid of Object.keys(this.handles.profile.getAll())) members.add(uid)
    for (const uid of this.backgrounded.keys()) members.add(uid)
    for (const rec of this.items.values()) members.add(rec.meta.from.userId)
    members.delete(userId)
    if (this.selfUserId) members.delete(this.selfUserId)
    const label = this.displayLabel(userId)
    const sends: Promise<unknown>[] = []
    for (const [peerId, p] of this.peers) {
      const msg: CtlMessage = p.userId === userId ? { t: 'kick' } : { t: 'rekey', room: next.room, key: next.key }
      sends.push(this.handles.ctl.send(asCtl(msg), { target: peerId }).catch(() => undefined))
    }
    await withTimeout(Promise.all(sends), 1_500)
    const oldRoom = this._room
    const oldKey = this._passcode
    const session = { host: this.selfUserId!, epoch: this.epoch!, since: this.createdAt, hostAt: this.hostAt, endHash: this.endHash }
    await this.rekey(next, 'you', label)
    this.tellTabs({ how: 'rekey', next }, oldRoom)
    // the old room keeps answering: the removed device is told to wipe, a member gets the new codes
    startOldRoomGuard(oldRoom, oldKey, userId, members, next, session)
    return true
  }

  /**
   * Move this session to new codes (a device was removed): leave the old room, copy the
   * encrypted local copy under the new passcode, join the new room. The feed, transfers'
   * stored chunks and the host role carry over; the old codes are forgotten.
   */
  private async rekey(next: Credentials, by: string, removedLabel?: string): Promise<void> {
    const room = normalizeRoom(next.room)
    const key = normalizePasscode(next.key)
    if (this.disposed || this.rekeying || room === this._room || validateCredentials({ room, key })) return
    this.rekeying = true
    const oldRoom = this._room
    this.reconnecting = true
    this.quietReconnect = false
    this.changed()
    try {
      await this.disconnect()
      if (this.disposed) return
      this.releaseLock?.()
      setWakeLock(false, oldRoom)
      const tag = await sessionTag(room)
      const { cache } = await SessionCache.open(tag, key, true)
      if (this.disposed) {
        await cache.wipe().catch(() => undefined)
        return
      }
      const oldCache = this.cache
      this._room = room
      this._passcode = key
      this.tag = tag
      this.cache = cache
      this.oldCache = oldCache
      this.endedEpochs = new Set()
      this.fingerprint = null
      renameTabSession(oldRoom, { room, key }) // keeps its label and link flag
      await forgetDevice(oldRoom)
      void rememberDevice({ room, key, viaLink: this.viaLink })
      this.releaseLock = holdSessionLock(sessionLockName(room))
      this.saveNow()
      this.connect()
      this.fastUntil = Date.now() + WAIT_FAST_WINDOW_MS
      this.recoverStep = 0
      this.emitEvent({ type: 'rekeyed', from: oldRoom, to: room, by, removed: removedLabel })
      void safetyFingerprint(room, key)
        .then((fp) => {
          if (this._room !== room) return
          this.fingerprint = fp
          this.changed()
        })
        .catch(() => undefined)
      // copy the old local copy in the background (chunks not yet copied are read from it)
      if (oldCache) {
        const items = [...this.items.values()].map((rec) => ({ meta: rec.meta, files: rec.files.map((f) => ({ key: f.key, stored: [...f.stored] })) }))
        void oldCache
          .moveTo(cache, items)
          .catch(() => undefined)
          .finally(() => {
            if (this.oldCache === oldCache) this.oldCache = null
          })
      }
    } finally {
      this.rekeying = false
      this.reconnecting = false
      this.changed()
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
  private switchEpoch(epoch: string, since: number, from: { host: string | null; hostAt: number; endHash: string | null }): void {
    if (this.epoch) this.aliases.add(this.epoch)
    this.aliases.delete(epoch)
    this.epoch = epoch
    this.createdAt = since
    // the winning epoch's host is the session's host
    const was = this.host
    this.host = from.host
    this.hostAt = from.host ? from.hostAt : 0
    this.endHash = from.host ? from.endHash : null
    if (this.host !== this.selfUserId) this.endKey = null
    if (was !== this.host && this.host) this.emitEvent({ type: 'host-changed', label: this.displayLabel(this.host), self: this.host === this.selfUserId })
    for (const rec of this.items.values()) {
      if (rec.meta.epoch === epoch) continue
      rec.meta = { ...rec.meta, epoch }
      this.touch(rec)
      void this.cache?.putItem(rec.meta)
    }
    this.scheduleSave()
    for (const [pid, p] of this.peers) this.sendTo(pid, this.helloMessage(p.userId))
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
        if (msg.build > BUILD) window.dispatchEvent(new Event(NEWER_BUILD_EVENT))
        this.learnEnded(msg.ended)
        if (msg.epoch && this.endedEpochs.has(msg.epoch)) {
          // a stale device from a session that was ended: tell it to wipe
          const proof = this.endProofs.get(msg.epoch)
          this.sendTo(peerId, { t: 'end', epoch: msg.epoch, ...(proof ? { proof } : {}) })
          return
        }
        this.markHave(peerId, userId, msg.have)
        if (!msg.epoch) return // still starting: it says hello again once it has an epoch
        if (this.joining) this.foundSession(msg.epoch, msg.since, msg.host)
        if (!this.isOurEpoch(msg.epoch)) {
          // we hold the older epoch: our hello (already sent on join) makes the peer converge
          if (!this.yieldsTo(msg.epoch, msg.since)) return
          this.switchEpoch(msg.epoch, msg.since, msg)
        } else {
          if (msg.since > 0 && msg.since < this.createdAt) this.createdAt = msg.since
          this.mergeHost(msg.host, msg.hostAt, msg.endHash)
        }
        for (const id of msg.deleted) this.applyDelete(id)
        let added = 0
        for (const m of msg.items) {
          if (!this.isOurEpoch(m.epoch) || this.deleted.has(m.id) || this.items.has(m.id)) continue
          if (!this.visibleTo(m, this.selfUserId ?? undefined) || expired(m)) continue
          this.insertRemote(this.restamp(m))
          added++
        }
        let merged = 0
        for (const r of msg.receipts) if (this.addReceipt(r)) merged++
        if (added || merged) this.scheduleSave()
        if (merged) this.changed()
        this.autoFetchSweep()
        break
      }
      case 'add': {
        // any peer may add, but only as itself (userId is Trystero-authenticated)
        if (msg.item.from.userId !== userId) return
        if (!this.isOurEpoch(msg.item.epoch) || this.deleted.has(msg.item.id) || this.items.has(msg.item.id)) return
        if (!this.visibleTo(msg.item, this.selfUserId ?? undefined) || expired(msg.item)) return
        const rec = this.insertRemote(this.restamp(msg.item))
        // the origin holds every file of a fresh item
        this.markHave(peerId, userId, rec.files.map((f) => f.key))
        if (userId !== this.selfUserId) {
          this.emitEvent({ type: 'item-received', title: itemTitle(msg.item), from: msg.item.from.label })
          this.autoCopyItem(rec.meta)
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
      case 'gone':
        // an end listener, not a device: the session that used these codes is over
        this.ghosts.add(peerId)
        this.peers.delete(peerId)
        this.misses.delete(peerId)
        if (!this.peers.size && !this.announced.size) this.hadPeers = false
        if (this.joining) this.joining = { ...this.joining, ended: true }
        this.changed()
        break
      case 'end': {
        if (!this.isOurEpoch(msg.epoch)) break
        const proof = msg.proof
        void this.endIsValid(userId, proof).then((ok) => {
          if (!ok || this.disposed) return
          // a relayed end (throwaway identity) names the host, who ended it
          const by = this.host && userId !== this.host ? this.labelFor(this.host) : this.labelFor(userId)
          void this.teardown(by, { proof: proof ?? null })
        })
        break
      }
      case 'host':
        // only the current host hands the role on
        if (userId !== this.host || msg.at <= this.hostAt) break
        this.host = msg.userId
        this.hostAt = msg.at
        this.endHash = msg.endHash
        if (msg.userId === this.selfUserId) {
          // handed to this device: take over with a fresh end secret
          this.endKey = null
          void this.claimHost(msg.at + 1)
        } else this.endKey = null
        this.saveNow()
        this.emitEvent({ type: 'host-changed', label: this.displayLabel(msg.userId), self: msg.userId === this.selfUserId })
        this.changed()
        break
      case 'kick':
        if (!this.host || userId !== this.host || userId === this.selfUserId) break
        void this.teardown(this.labelFor(userId), { removed: true })
        break
      case 'rekey':
        if (!this.host || userId !== this.host || userId === this.selfUserId) break
        void this.rekey({ room: msg.room, key: msg.key }, this.labelFor(userId))
        break
      case 'bye':
        // this tab is closing, reloading or leaving: drop its connection now (no zombie)
        this.backgrounded.delete(userId)
        if (msg.reason === 'leave') this.leftOnPurpose.add(userId)
        this.evict(peerId)
        if (msg.reason === 'leave' && this.peers.size === 0) {
          this.aloneOnPurpose = true
          this.changed()
        }
        break
      case 'bg':
        if (msg.hidden) this.backgrounded.set(userId, Date.now())
        else this.backgrounded.delete(userId)
        this.changed()
        break
      case 'receipt':
        // the device is the authenticated sender, never a claim inside the message
        if (this.addReceipt({ itemId: msg.itemId, userId, name: msg.name, action: msg.action, at: msg.at })) {
          this.scheduleSave()
          this.changed()
        }
        break
    }
  }

  /* ---------------------------- receipts ---------------------------- */

  /** Keeps the latest receipt per (item, device, action). True if it changed anything. */
  private addReceipt(r: Receipt): boolean {
    const rec = this.items.get(r.itemId)
    if (!rec) return false
    const k = `${r.userId}:${r.action}`
    const cur = rec.receipts.get(k)
    if (cur && cur.at >= r.at) return false
    rec.receipts.set(k, r)
    this.touch(rec)
    return true
  }

  private allReceipts(forUser?: string): Receipt[] {
    const out: Receipt[] = []
    for (const rec of this.items.values()) if (this.visibleTo(rec.meta, forUser)) out.push(...rec.receipts.values())
    return out.slice(-5000)
  }

  /** This device copied / saved an item: record it and tell every device. */
  markReceipt(itemId: string, action: ReceiptAction): void {
    if (this.disposed || !this.selfUserId || !this.items.has(itemId)) return
    const name = (this.nickname || this.device.label).slice(0, 48)
    const at = Date.now()
    if (!this.addReceipt({ itemId, userId: this.selfUserId, name, action, at })) return
    this.sendAbout(this.items.get(itemId)?.meta, { t: 'receipt', itemId, action, at, name })
    this.scheduleSave()
    this.changed()
  }

  /**
   * Id of a text item whose content equals `text` (normalised), or null. With
   * `latestOnly`, only the newest item in the feed counts.
   */
  findText(text: string, latestOnly = false): string | null {
    const want = normalizeClipText(text)
    if (!want) return null
    let newest: ItemRec | null = null
    for (const rec of this.items.values()) {
      if (latestOnly) {
        if (!newest || rec.meta.createdAt > newest.meta.createdAt) newest = rec
        continue
      }
      if (rec.meta.kind === 'text' && normalizeClipText(rec.meta.text ?? '') === want) return rec.meta.id
    }
    return newest && newest.meta.kind === 'text' && normalizeClipText(newest.meta.text ?? '') === want ? newest.meta.id : null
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

  private makeRec(meta: ItemMeta, sources: Blob[] | null, zip: FolderZip | null = null): ItemRec {
    return {
      meta,
      wanted: false,
      served: new Map(),
      zipping: null,
      version: 0,
      view: null,
      paused: false,
      speed: null,
      receipts: new Map(),
      files: meta.files.map((entry, idx) => {
        const src = sources?.[idx] ?? null
        const all = src || zip ? new Set(Array.from({ length: entry.chunks }, (_, i) => i)) : new Set<number>()
        return {
          key: fileKey(meta.id, idx),
          itemId: meta.id,
          idx,
          entry,
          chunkSize: meta.chunkSize,
          blob: src,
          zip,
          parts: null,
          stored: new Set<number>(),
          got: all,
          complete: !!src || !!zip,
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
    this.pins.delete(rec.meta.id)
    revokeObjectUrl(rec.meta.id, true)
    for (const f of rec.files) {
      f.blob = null
      f.zip = null
      f.parts = null
    }
    void this.cache?.deleteItem(rec.meta)
    this.changed()
  }

  get canSend(): boolean {
    // the epoch exists from the start; the signed identity resolves a moment later
    return !!this.epoch && !!this.selfUserId && !this.disposed && !this.joining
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
      ...this.sendExtras(),
      ...extra,
    }
  }

  private sendExtras(): Partial<ItemMeta> {
    const out: Partial<ItemMeta> = {}
    const to = this.sendOptions.to?.filter((u) => u !== this.selfUserId)
    if (to?.length) out.to = [...to, this.selfUserId ?? '']
    if (this.sendOptions.ttlMs) out.expiresAt = Date.now() + this.sendOptions.ttlMs
    return out
  }

  setSendOptions(opts: Partial<{ to: string[] | null; ttlMs: number | null }>): void {
    this.sendOptions = { ...this.sendOptions, ...opts }
    this.changed()
  }

  /** Pin or unpin an item on this device (kept in the encrypted cache, never sent). */
  togglePin(id: string): void {
    const rec = this.items.get(id)
    if (!rec) return
    if (this.pins.has(id)) this.pins.delete(id)
    else this.pins.add(id)
    this.scheduleSave()
    this.touch(rec) // views are cached per item version: bump it so the card and feed see the pin
    this.changed()
  }

  /** Drops every item whose time is up, on this device (each device runs the same clock check). */
  private expireSweep(): void {
    const now = Date.now()
    let any = false
    for (const rec of [...this.items.values()]) {
      if (rec.meta.expiresAt && rec.meta.expiresAt <= now) {
        this.applyDelete(rec.meta.id)
        any = true
      }
    }
    if (any) this.scheduleSave()
  }

  private publishLocal(meta: ItemMeta, sources: Blob[], zip: FolderZip | null = null): void {
    if (!this.canSend) throw new Error(this.disposed ? 'This session has ended.' : 'Still starting up. Try again in a moment.')
    const rec = this.makeRec(meta, sources, zip)
    this.items.set(meta.id, rec)
    void this.cache?.putItem(meta)
    // alone for a moment (the others are reconnecting): kept here and sent in hello on their return
    if (this.peers.size === 0 && this.hadPeers) this.pendingSync.add(meta.id)
    this.sendAbout(meta, { t: 'add', item: meta })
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
    const group = files.length > 1 ? randomId(8) : undefined
    for (const f of files) {
      const entry: FileEntry = { path: f.name, name: f.name, size: f.size, type: f.type || 'application/octet-stream', chunks: chunkCount(f.size) }
      const kind: ItemKind = isImageType(entry.type) ? 'image' : 'file'
      this.publishLocal(this.newMeta(kind, [entry], group ? { group } : {}), [f])
    }
  }

  sendFolder(folder: IngestedFolder): void {
    if (!folder.files.length) return
    const total = folder.files.reduce((n, f) => n + f.file.size, 0)
    if (total >= STREAM_MIN || folder.files.length > PACK_FILES) return this.sendPacked(folder)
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

  /**
   * A big folder: one ZIP, made while it is sent. It streams from disk to disk like any
   * large file, instead of thousands of files going through both browsers' storage.
   */
  private sendPacked(folder: IngestedFolder): void {
    const skipped: string[] = []
    let t: ReturnType<typeof setTimeout> | undefined
    const zip = new FolderZip(
      folder.files.map((f) => ({ path: `${folder.name}/${f.path}`, file: f.file })),
      (path) => {
        skipped.push(path)
        clearTimeout(t)
        t = setTimeout(() => {
          const names = skipped.slice(0, 3).join(', ')
          this.emitEvent({ type: 'error', message: `Left out ${skipped.length} file${skipped.length > 1 ? 's' : ''} that couldn’t be read (open in another app, or changed): ${names}${skipped.length > 3 ? '…' : ''}` })
        }, 1_500)
      },
    )
    const name = `${folder.name}.zip`
    const entry: FileEntry = { path: name, name, size: zip.size, type: 'application/zip', chunks: chunkCount(zip.size) }
    this.publishLocal(this.newMeta('file', [entry], { packed: zip.fileCount }), [], zip)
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
      // large originals are served straight from the native File: never copied into OPFS
      if ((!f.blob && !f.zip) || isLiveSize(f.entry.size)) continue
      // sending must never fill the browser's storage: past the limit an item is simply not kept for a refresh
      if (this.keptBytes + f.entry.size > KEEP_SENT_MAX || !(await hasStorageFor(f.entry.size))) continue
      this.keptBytes += f.entry.size
      for (let i = 0; i < f.entry.chunks; i++) {
        if (this.disposed || !this.items.has(rec.meta.id) || cache.persistence === 'memory') return
        const buf = await this.readChunk(f, i).catch(() => null)
        if (!buf) break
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
      if (rec.paused) continue
      void this.fetchItem(rec.meta.id, false)
    }
  }

  /** Pulls every missing file of an item (sequentially, each with a sliding window). */
  async fetchItem(id: string, userInitiated = true): Promise<void> {
    const rec = this.items.get(id)
    if (!rec) return
    if (userInitiated) {
      rec.wanted = true
      rec.paused = false
      for (const f of rec.files) f.error = null
    }
    if (rec.paused) return
    const started = performance.now()
    const before = rec.files.reduce((n, f) => n + (f.complete ? f.entry.size : f.got.size * f.chunkSize), 0)
    for (const f of rec.files) {
      if (!this.items.has(id) || rec.paused) return
      if (!f.complete && isLiveSize(f.entry.size)) continue // streamed on Save, never pulled into memory
      try {
        await this.fetchFile(f)
      } catch {
        /* error recorded on the FileRec */
      }
    }
    // speed report: only for a download that actually moved bytes and finished here
    if (rec.files.every((f) => f.complete) && rec.meta.from.userId !== this.selfUserId) {
      const bytes = rec.meta.totalSize - Math.min(rec.meta.totalSize, before)
      if (bytes > 0) {
        const origin = [...this.peers.values()].find((p) => p.userId === rec.meta.from.userId)
        rec.speed = { bytes, ms: Math.max(1, Math.round(performance.now() - started)), path: origin?.path ?? null }
        this.touch(rec)
        this.changed()
      }
    }
  }

  /** Stops pulling an item's files; the chunks already here stay, and Resume picks up from there. */
  pauseItem(id: string): void {
    const rec = this.items.get(id)
    if (!rec || rec.files.every((f) => f.complete)) return
    rec.paused = true
    rec.wanted = false
    this.touch(rec)
    this.changed()
  }

  resumeItem(id: string): void {
    const rec = this.items.get(id)
    if (!rec) return
    rec.paused = false
    void this.fetchItem(id)
  }

  private fetchFile(f: FileRec): Promise<void> {
    if (f.complete) return Promise.resolve()
    if (isLiveSize(f.entry.size)) return Promise.reject(new Error('Large files stream straight to disk. Use Save.'))
    if (f.fetching) return f.fetching
    f.error = null
    const run = async () => {
      f.parts ??= new Array<Blob | undefined>(f.entry.chunks)
      this.updateWakeLock()
      await this.bulkFetch(f)
      const missing: number[] = []
      for (let i = 0; i < f.entry.chunks; i++) if (!f.got.has(i)) missing.push(i)
      let cursor = 0
      const lane = async () => {
        while (cursor < missing.length) {
          const i = missing[cursor++]!
          await this.pullChunk(f, i)
        }
      }
      await Promise.all(Array.from({ length: Math.min(PULL_WINDOW, missing.length) }, lane))
      await this.assemble(f)
      this.sendAbout(this.items.get(f.itemId)?.meta, { t: 'have', keys: [f.key] })
    }
    const p = run()
      .catch((e: unknown) => {
        if (this.items.has(f.itemId) && !this.disposed && !this.items.get(f.itemId)?.paused) {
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
    if (this.items.get(f.itemId)?.paused) throw new Error('paused')
    const buf = await this.requestChunk(f, i, this.abort.signal)
    if (!this.items.has(f.itemId)) throw new Error('cancelled')
    this.storeChunk(f, i, buf)
  }

  /** A received chunk of a cached (non-live) file: kept in memory, persisted encrypted in the background. */
  private storeChunk(f: FileRec, i: number, buf: ArrayBuffer): void {
    if (f.got.has(i)) return
    f.parts ??= new Array<Blob | undefined>(f.entry.chunks)
    f.parts[i] = new Blob([buf])
    f.got.add(i)
    this.progressed(f)
    void this.cache?.putChunk(f.key, i, buf).then((ok) => ok && f.stored.add(i))
  }

  /* ---------------------------- fast lane ---------------------------- */

  /**
   * Streams a file over the binary fast lane from a holder that supports it, resuming
   * from `from()` after a drop (up to three attempts). Returns the holder's SHA-256
   * root, or null when no fast lane is available or it keeps failing: the caller then
   * finishes over the request/response path. Consumer errors (disk) are rethrown.
   */
  private async bulkPull(
    f: FileRec,
    from: () => number,
    consume: (i: number, buf: Uint8Array<ArrayBuffer>) => Promise<void>,
    signal: AbortSignal,
    onPeer?: (peerId: string) => void,
  ): Promise<Uint8Array | null> {
    for (let failures = 0; failures < 3; ) {
      if (this.disposed || signal.aborted || !this.items.has(f.itemId)) throw new Error('cancelled')
      const peerId = await this.bulkHolder(f.key)
      if (!peerId || !this.bulk) return null
      onPeer?.(peerId)
      const start = from()
      this.inflight.set(peerId, (this.inflight.get(peerId) ?? 0) + 1)
      try {
        return await this.bulk.pull(peerId, {
          key: f.key,
          start,
          chunks: f.entry.chunks,
          chunkBytes: (i) => expectedChunkBytes(f, i),
          consume,
          signal,
        })
      } catch (e) {
        if (this.disposed || signal.aborted) throw new Error('cancelled', { cause: e })
        if (!(e instanceof BulkError)) throw e
        failures += from() > start ? 1 : 2 // no progress at all: give up on the lane sooner
      } finally {
        this.inflight.set(peerId, Math.max(0, (this.inflight.get(peerId) ?? 1) - 1))
      }
    }
    return null
  }

  /** A holder of `key` with a confirmed fast lane (waiting briefly for a fresh one). */
  private async bulkHolder(key: string): Promise<string | null> {
    const set = this.holders.get(key)
    const bulk = this.bulk
    if (!set || !bulk) return null
    const live = [...set].filter((p) => this.peers.has(p))
    const ready = live.find((p) => bulk.ready(p))
    if (ready) return ready
    for (const p of live) if (await bulk.whenReady(p, 2_500)) return p
    return null
  }

  /** Cached fetch over the fast lane: every chunk still missing, in one pipelined stream. */
  private async bulkFetch(f: FileRec): Promise<void> {
    const n = f.entry.chunks
    let pos = 0
    const from = () => {
      while (pos < n && f.got.has(pos)) pos++
      return pos
    }
    if (from() >= n) return
    await this.bulkPull(
      f,
      from,
      async (i, buf) => {
        if (!this.items.has(f.itemId)) throw new Error('cancelled')
        if (this.items.get(f.itemId)?.paused) throw new Error('paused')
        pos = Math.max(pos, i + 1)
        this.storeChunk(f, i, buf.buffer)
      },
      this.abort.signal,
    )
  }

  /** Adapts a complete local file to what the fast lane streams to `peerId`. */
  private bulkSource(peerId: string, key: string): BulkSource | null {
    const parsed = parseFileKey(key)
    const rec = parsed ? this.items.get(parsed.itemId) : undefined
    const f = parsed ? rec?.files[parsed.fileIdx] : undefined
    const peer = this.peers.get(peerId)
    if (!f || !f.complete || !peer || !this.mayPull(rec, peer.userId)) return null
    return {
      chunks: f.entry.chunks,
      chunkBytes: (i) => expectedChunkBytes(f, i),
      read: async (first, count) => {
        const sizes = Array.from({ length: count }, (_, k) => expectedChunkBytes(f, first + k))
        if (f.zip) {
          const from = first * f.chunkSize
          const all = await f.zip.read(from, from + sizes.reduce((a, b) => a + b, 0))
          let off = 0
          return sizes.map((len) => all.subarray(off, (off += len)))
        }
        if (f.blob) {
          // one read for the whole block, split into chunk views
          const from = first * f.chunkSize
          const all = await f.blob.slice(from, from + sizes.reduce((a, b) => a + b, 0)).arrayBuffer()
          let off = 0
          return sizes.map((len) => {
            const v = new Uint8Array(all, off, len)
            off += len
            return v
          })
        }
        const out: Uint8Array<ArrayBuffer>[] = []
        for (let k = 0; k < count; k++) {
          const buf = await this.readChunk(f, first + k)
          if (!buf) throw new Error('not available')
          out.push(new Uint8Array(buf))
        }
        return out
      },
      // digests computed while streaming, so a large original is read once, not twice
      root: async (fresh) => {
        if (f.root) return f.root
        const all = fresh.slice()
        for (let i = 0; i < f.entry.chunks; i++) {
          if (all[i]) continue
          const buf = await this.readChunk(f, i)
          if (!buf) throw new Error('not available')
          all[i] = await chunkDigest(buf)
        }
        const root = await rootDigest(all)
        f.root ??= Promise.resolve(root)
        return root
      },
      onSent: (bytes) => {
        this.lastServeAt = Date.now()
        rec.served.set(peer.userId, (rec.served.get(peer.userId) ?? 0) + bytes)
        this.touch(rec)
        this.progressTick()
      },
    }
  }

  /** Progress-only change: the card is refreshed, the UI re-renders at most every ~180 ms. */
  private progressed(f: FileRec): void {
    const rec = this.items.get(f.itemId)
    if (rec) this.touch(rec)
    this.progressTick()
  }

  private progressTick(): void {
    if (this.progressTimer) return
    const wait = Math.max(0, PROGRESS_MS - (Date.now() - this.lastProgressAt))
    this.progressTimer = setTimeout(() => {
      this.progressTimer = null
      this.lastProgressAt = Date.now()
      if (this.disposed) return
      this.updateWakeLock()
      this.changed()
    }, wait)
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
    const st: StreamRec = { phase: 'opening', written: 0, startedAt: Date.now(), samples: [], error: null, sink: null, ac: new AbortController(), peer: null, lane: null }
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
      // chunks are coalesced into ~2 MiB disk writes (one sink round trip each, not one per chunk)
      const batch = new WriteBatcher((buf) => sink!.write(buf), WRITE_BATCH)
      const writer = new InOrderWriter(
        (buf) => batch.push(buf),
        (bytes) => {
          st.written += bytes
          const now = Date.now()
          const last = st.samples[st.samples.length - 1]
          if (!last || now - last[0] >= 100) st.samples.push([now, st.written])
          while (st.samples.length > 2 && now - st.samples[0]![0] > 4_000) st.samples.shift()
          this.progressed(f)
        },
      )
      const watchPath = (peerId: string) => {
        if (st.peer === peerId) return
        st.peer = peerId
        const p = this.peers.get(peerId)
        const pc = this.handles?.room.getPeers()[peerId]?.connection ?? null
        if (p) void (this.handles?.room.path(peerId) === 'edge' ? Promise.resolve('edge' as const) : detectPath(pc)).then((path) => {
          if (path !== 'unknown') p.path = path
          this.progressed(f)
        })
      }
      // 1) fast lane: one pipelined stream; hashing runs alongside the write
      st.lane = 'fast'
      let theirs: Uint8Array | null = await this.bulkPull(
        f,
        () => writer.position,
        async (i, buf) => {
          if (i < writer.position) return // already written before a resume
          const d = chunkDigest(buf.buffer) // copies the bytes now: safe even if the sink transfers them
          await writer.put(i, buf)
          digests[i] = await d
        },
        signal,
        watchPath,
      )
      // 2) compatibility path: request/response sliding window for whatever is left
      if (!theirs) {
        st.lane = 'compat'
        const first = this.pickHolder(f.key, new Set())
        if (first) watchPath(first)
        this.progressed(f)
        let cursor = writer.position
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
          await Promise.all(Array.from({ length: Math.min(PULL_WINDOW, n - cursor) }, lane))
        } catch (e) {
          st.ac.abort() // stop the other lanes
          throw e
        }
      }
      await batch.flush()
      if (writer.position !== n || st.written !== f.entry.size) throw new Error('The file arrived incomplete, so it was discarded.')
      st.phase = 'verifying'
      this.touchFile(f)
      const mine = await rootDigest(digests)
      theirs ??= await this.requestRoot(f, signal)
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

  private async serveDigest(data: JsonValue, userId: string): Promise<ArrayBuffer> {
    if (!isDigestRequest(data)) throw new Error('bad request')
    const parsed = parseFileKey(data.key)
    const rec = parsed ? this.items.get(parsed.itemId) : undefined
    const f = parsed ? rec?.files[parsed.fileIdx] : undefined
    if (!f || !f.complete || !this.mayPull(rec, userId)) throw new Error('not available')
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
      const buf = f.zip ? await this.readChunk(f, i) : await this.readStored(f.key, i)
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
    if (!f || data.index >= f.entry.chunks || !this.mayPull(rec, userId)) throw new Error('not found')
    const buf = await this.readChunk(f, data.index)
    if (!buf) throw new Error('not available')
    // a streamed save will ask for the root at the end: hash alongside the transfer
    if (data.index === 0 && isLiveSize(f.entry.size)) void this.fileRoot(f).catch(() => undefined)
    this.lastServeAt = Date.now()
    rec.served.set(userId, (rec.served.get(userId) ?? 0) + buf.byteLength)
    this.touch(rec)
    this.progressTick()
    return buf
  }

  private async readChunk(f: FileRec, i: number): Promise<ArrayBuffer | null> {
    if (f.blob) return f.blob.slice(i * f.chunkSize, Math.min(f.entry.size, (i + 1) * f.chunkSize)).arrayBuffer()
    if (f.zip) return (await f.zip.read(i * f.chunkSize, Math.min(f.entry.size, (i + 1) * f.chunkSize))).buffer
    const part = f.parts?.[i]
    if (part) return part.arrayBuffer()
    if (f.stored.has(i)) return await this.readStored(f.key, i)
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

  /** Received text is copied to this device's clipboard on arrival (or when the page next gets focus). */
  setAutoCopy(on: boolean): void {
    this.autoCopy = on
    if (on) this.allowAuto()
    try {
      localStorage.setItem(AUTO_COPY_KEY, on ? '1' : '0')
    } catch {
      /* ignore */
    }
    if (!on) this.copyPending = null
    this.changed()
  }

  private autoCopyItem(meta: ItemMeta): void {
    if (!this.autoCopy || meta.kind !== 'text' || !meta.text) return
    this.copyPending = meta.id
    if (document.hasFocus()) void this.flushAutoCopy()
    else window.addEventListener('focus', this.flushAutoCopy, { once: true })
  }

  private flushAutoCopy = async (): Promise<void> => {
    const id = this.copyPending
    this.copyPending = null
    const rec = id ? this.items.get(id) : null
    if (!rec?.meta.text || this.disposed) return
    try {
      await writeClipText(rec.meta.text)
      this.markReceipt(rec.meta.id, 'copied')
      this.emitEvent({ type: 'auto-copied', title: itemTitle(rec.meta) })
    } catch {
      /* clipboard refused (no focus or permission): the card's Copy still works */
    }
  }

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

  /** The device name is one per device: every open session broadcasts it. */
  setNickname(nick: string): void {
    saveNickname(nick)
    for (const c of openSessions.size ? openSessions : [this]) c.applyNickname(nick)
  }

  private applyNickname(nick: string): void {
    this.nickname = nick.trim().slice(0, 32)
    void this.handles?.profile.set(asProfile(this.profileValue()))
    this.changed()
  }

  /* ---------------------------- end & wipe ---------------------------- */

  /** Broadcast an authenticated end to every device, then wipe locally. */
  async endForEveryone(): Promise<void> {
    // only the host ends the session for everyone (no known host: anyone, as before)
    if (this.host && !this.amHost) return
    const proof = this.endKey
    if (this.epoch && this.handles) {
      await withTimeout(this.handles.ctl.send(asCtl({ t: 'end', epoch: this.epoch, ...(proof ? { proof } : {}) })), 1_500).catch(() => undefined)
    }
    await this.teardown('you', { proof })
  }

  /**
   * The host leaving while others stay: hand the role on first (to `to`, else the first
   * connected device), so someone can still end the session or remove a device.
   */
  private async passHostOnExit(to?: string): Promise<void> {
    if (!this.amHost) return
    const target = to ?? [...this.peers.values()].find((p) => p.userId !== this.selfUserId)?.userId
    if (target) await this.handOver(target)
  }

  /** End for me: disconnect and wipe this device only; the session continues for the others. */
  async leaveAndWipe(handTo?: string): Promise<void> {
    this.tellTabs({ how: 'wipe' })
    await this.passHostOnExit(handTo)
    await this.sayGoodbye()
    await this.teardown(null)
  }

  /**
   * Leave (rejoin any time): disconnect this tab and stop auto-rejoining it, but keep the
   * encrypted local copy, so joining again with the same codes restores every item.
   * Nothing is broadcast except a goodbye; the other devices keep going.
   */
  async leave(handTo?: string, fromOtherTab = false): Promise<void> {
    if (this.disposed) return
    if (!fromOtherTab) this.tellTabs({ how: 'leave' })
    // Leave keeps the copy and may rejoin, but it can be gone for good: hand the role on only
    // when asked to (the UI asks the host), so a host coming back keeps it
    if (handTo) await this.passHostOnExit(handTo)
    await this.sayGoodbye()
    this.saveNow()
    this.stopBackground()
    this.disposed = true
    // passcode-derived keys of this room leave memory (link session keys die with their links)
    forgetRoomKeys(this.room)
    this.abort.abort()
    for (const w of [...this.holderWaiters]) w()
    await this.disconnect()
    for (const rec of this.items.values()) for (const f of rec.files) {
      f.blob = null
      f.zip = null
      f.parts = null
    }
    revokeObjectUrlsFor(this.items.keys())
    this.items.clear()
    setWakeLock(false, this.room)
    openSessions.delete(this)
    // no auto-rejoin on refresh or on the installed app's relaunch; the cache stays
    removeTabSession(this.room)
    await forgetDevice(this.room)
    this.endedBy = 'paused'
    this.status = 'ended'
    this.emitEvent({ type: 'ended', by: this.endedBy })
    this.changed()
  }

  /** A goodbye the other devices see at once ("left the session"), sent before closing. */
  private async sayGoodbye(): Promise<void> {
    if (!this.handles || this.peers.size === 0) return
    await withTimeout(this.handles.ctl.send(asCtl({ t: 'bye', reason: 'leave' })), 1_000).catch(() => undefined)
  }

  /** Stops the heartbeat, releases the Web Lock and drops window listeners. */
  private stopBackground(): void {
    // after the note about leaving, if any, went out
    this.tabs?.close()
    this.tabs = null
    for (const t of this.timers.splice(0)) clearInterval(t)
    this.stopHeartbeat?.()
    this.stopHeartbeat = null
    this.releaseLock?.()
    this.releaseLock = null
    if (this.saveTimer) clearTimeout(this.saveTimer)
    if (this.progressTimer) clearTimeout(this.progressTimer)
    window.removeEventListener('online', this.onOnline)
    window.removeEventListener('offline', this.onOffline)
    window.removeEventListener('focus', this.onFocus)
    document.removeEventListener('visibilitychange', this.onVisibility)
    window.removeEventListener('pagehide', this.onPageHide)
    window.removeEventListener('pageshow', this.onPageShow)
    this.ice.release()
  }

  /**
   * Wipe this session on this device. `by`: who ended it (null: End for me). `proof`: the
   * host's end secret, so this device can relay the end to one that was away. `removed`:
   * the host removed this device (no end to remember or relay).
   */
  private async teardown(by: string | null, opts: { proof?: string | null; removed?: boolean; gaveUp?: boolean } = {}): Promise<void> {
    if (this.disposed) return
    this.stopBackground()
    this.disposed = true
    // passcode-derived keys of this room leave memory (link session keys die with their links)
    forgetRoomKeys(this.room)
    this.abort.abort()
    for (const w of [...this.holderWaiters]) w()
    await this.disconnect()
    // wipe in-memory state
    for (const rec of this.items.values()) for (const f of rec.files) {
      f.blob = null
      f.zip = null
      f.parts = null
    }
    revokeObjectUrlsFor(this.items.keys())
    this.items.clear()
    this.deleted.clear()
    this.pendingSync.clear()
    this.holders.clear()
    this.userHave.clear()
    setWakeLock(false, this.room)
    openSessions.delete(this)
    // wipe persisted state
    const epochs = [this.epoch, ...this.aliases].filter((e): e is string => !!e)
    await this.cache?.wipe().catch(() => undefined)
    await this.endedWrites
    const proof = opts.proof ?? null
    if (by !== null && !opts.removed) {
      for (const e of epochs) await SessionCache.recordEnded(this.tag, e, proof ?? undefined).catch(() => undefined)
      // keep listening a while so a device that was away when it ended is told to wipe on return
      startEndBeacon(this.room, this.passcode, epochs, proof)
    }
    this.removed = !!opts.removed
    this.host = null
    this.endKey = null
    this.endHash = null
    removeTabSession(this.room)
    await forgetDevice(this.room)
    // Device-wide traces (clipboard fingerprints, nickname, Trystero identity) go with the
    // last open session only: other sessions in this tab still use them.
    if (openSessions.size === 0 && !opts.gaveUp) {
      forgetAppClipboard()
      saveNickname('')
      await clearUserIdentity(APP_ID).catch(() => undefined)
    }
    this.nickname = ''
    this.epoch = null
    this.aliases.clear()
    this.endedBy = by ?? (opts.gaveUp ? 'gave-up' : 'left')
    this.status = 'ended'
    this.emitEvent({ type: 'ended', by: this.endedBy })
    this.changed()
  }

  /** Release resources without wiping (e.g. React StrictMode double-mount). */
  async dispose(): Promise<void> {
    openSessions.delete(this)
    if (this.disposed) return
    this.stopBackground()
    this.disposed = true
    // passcode-derived keys of this room leave memory (link session keys die with their links)
    forgetRoomKeys(this.room)
    this.abort.abort()
    await this.disconnect()
  }

  /* ---------------------------- persistence ---------------------------- */

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      if (!this.disposed) this.saveNow()
    }, 250)
  }

  private saveNow(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
    if (!this.cache) return
    const state: CachedState = {
      epoch: this.epoch,
      createdAt: this.createdAt,
      deleted: [...this.deleted].slice(-5000),
      aliases: [...this.aliases].slice(-16),
      receipts: this.allReceipts(),
      pins: [...this.pins],
      host: this.host,
      hostAt: this.hostAt,
      endHash: this.endHash,
      endKey: this.amHost ? this.endKey : null,
      ...(this.joining ? { joining: true } : {}),
    }
    void this.cache.saveState(state)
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
    setWakeLock(!this.disposed && this.activeTransfers() > 0, this.room)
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
      arr.push({ peerId, latency: p.latency, path: p.path, pair: this.handles?.room.pairCode(peerId) ?? null })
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
        color: deviceColor(userId),
        away: !self && this.isBackgrounded(userId),
        host: !!this.host && userId === this.host,
      }
    }
    if (selfId) devices.push(mkDevice(selfId, byUser.get(selfId) ?? [], true))
    for (const [userId, peers] of byUser) if (userId !== selfId) devices.push(mkDevice(userId, peers, false))
    // a device paused in the background may have lost its connection: it is still in the session
    for (const userId of this.backgrounded.keys()) {
      if (userId !== selfId && !byUser.has(userId) && this.isBackgrounded(userId)) devices.push(mkDevice(userId, [], false))
    }
    const awayOnly = this.peers.size === 0 && devices.some((d) => d.away)
    // identical names (two "Windows PC"s) are numbered in userId order, the same on every device
    const byLabel = new Map<string, DeviceView[]>()
    for (const d of devices) byLabel.set(d.label, [...(byLabel.get(d.label) ?? []), d])
    for (const group of byLabel.values()) {
      if (group.length < 2) continue
      group.sort((a, b) => (a.userId < b.userId ? -1 : 1)).forEach((d, i) => i > 0 && (d.label = `${d.label} ${i + 1}`))
    }
    const labelOf = (uid: string): string | undefined => devices.find((d) => d.userId === uid)?.label
    // cards show live device names: a rename or a new duplicate refreshes them all
    const labelSig = devices.map((d) => `${d.userId}=${d.label}`).join('|')
    if (labelSig !== this.labelSig) {
      this.labelSig = labelSig
      for (const rec of this.items.values()) rec.view = null
    }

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
      issue = { kind: 'storage', message: 'This browser’s storage is full. Sending and saving still work, but don’t refresh this page: items here would be lost.' }
    }

    let status: ConnStatus = this.status
    if (status !== 'ended') {
      if (!navigator.onLine) status = 'offline'
      else if (this.reconnecting && !this.quietReconnect) status = 'reconnecting'
      else if (!selfId) status = 'starting'
      else if (this.peers.size > 0 || awayOnly) status = 'live'
      else if (this.hadPeers && !this.aloneOnPurpose && now - this.lastPeerSeen < 25_000) status = 'reconnecting'
      else status = 'waiting'
    }

    this.snap = {
      joining: this.joining,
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
      removed: this.removed,
      host: this.host,
      isHost: this.amHost,
      restoredCount: this.restoredCount,
      autoPreload: this.autoPreload,
      autoCopy: this.autoCopy,
      fingerprint: this.fingerprint,
    }
    return this.snap
  }

  private buildItemView(
    rec: ItemRec,
    selfId: string | null,
    labelOf: (uid: string) => string | undefined,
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
      stream: f.stream ? streamView(f.stream, f.entry.size, (f.stream.peer && this.peers.get(f.stream.peer)?.path) || 'unknown') : null,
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
          sending.push({ userId: uid, label: labelOf(uid) ?? 'Device', progress: delivered ? 1 : total ? Math.min(cap, served / total) : 0, delivered })
        }
      }
      for (const [uid, served] of rec.served) {
        if (uid !== selfId && !sending.some((s) => s.userId === uid)) {
          sending.push({ userId: uid, label: labelOf(uid) ?? 'Device', progress: total ? Math.min(cap, served / total) : 0, delivered: false })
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
      fromLabel: rec.meta.from.userId === selfId ? 'You' : (labelOf(rec.meta.from.userId) ?? rec.meta.from.label),
      fromColor: deviceColor(rec.meta.from.userId),
      pendingSync: this.pendingSync.has(rec.meta.id),
      pinned: this.pins.has(rec.meta.id),
      paused: rec.paused,
      speed: rec.speed,
      toLabels: rec.meta.to ? rec.meta.to.filter((u) => u !== rec.meta.from.userId).map((u) => (u === selfId ? 'You' : (labelOf(u) ?? 'Device'))) : null,
      receipts: [...rec.receipts.values()]
        .sort((a, b) => b.at - a.at)
        .map((r) => ({
          userId: r.userId,
          label: r.userId === selfId ? 'You' : (labelOf(r.userId) ?? r.name),
          color: deviceColor(r.userId),
          self: r.userId === selfId,
          action: r.action,
          at: r.at,
        })),
    }
  }
}

const TABS_CHANNEL = 'connect-tabs'
type TabNote = { how: 'leave' } | { how: 'wipe' } | { how: 'rekey'; next: Credentials }

/** Asks the browser not to clear this site's data when space runs low. Firefox would interrupt with a question, so it isn't asked there. */
function keepStorage(): void {
  if (!/firefox/i.test(navigator.userAgent)) void navigator.storage?.persist?.().catch(() => undefined)
}

/** Room for `bytes` in the browser's storage, with some left over. Unknown counts as yes: a failed write is handled. */
async function hasStorageFor(bytes: number): Promise<boolean> {
  const est = await navigator.storage?.estimate?.().catch(() => undefined)
  return !est?.quota || est.quota - (est.usage ?? 0) - bytes > KEEP_FREE
}

const expired = (m: ItemMeta): boolean => !!m.expiresAt && m.expiresAt <= Date.now()

const DEVICE_COLORS = ['#2878F0', '#16B879', '#875BFF', '#F08A24', '#E0457B', '#0E9FB8', '#C9A227', '#5B6B8C']

/** Stable accent per device: the same userId gets the same colour on every device. */
export function deviceColor(userId: string): string {
  let h = 2166136261
  for (let i = 0; i < userId.length; i++) h = Math.imul(h ^ userId.charCodeAt(i), 16777619)
  return DEVICE_COLORS[(h >>> 0) % DEVICE_COLORS.length]!
}

function streamView(st: StreamRec, total: number, path: PathKind): StreamView {
  let bytesPerSec = 0
  const first = st.samples[0]
  const last = st.samples[st.samples.length - 1]
  if (first && last && last[0] > first[0]) bytesPerSec = ((last[1] - first[1]) * 1000) / (last[0] - first[0])
  else if (st.written && Date.now() > st.startedAt) bytesPerSec = (st.written * 1000) / (Date.now() - st.startedAt)
  const etaSec = bytesPerSec > 0 && st.phase === 'saving' ? Math.max(0, Math.round((total - st.written) / bytesPerSec)) : null
  return { phase: st.phase, written: st.written, total, bytesPerSec, etaSec, error: st.error, sink: st.sink, path, lane: st.lane }
}
