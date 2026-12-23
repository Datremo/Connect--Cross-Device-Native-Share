import { isValidItemMeta, type ItemMeta } from '../transfers/items'

/**
 * Control messages on the `ctl` action. Every field is validated on receipt.
 * Any device may add or delete. One device is the session's host (the one that started
 * it, or whoever it handed the role to): only the host's `end`, `kick` and `rekey` are
 * obeyed. `end` may also carry the host's end proof (the secret behind the `endHash`
 * everyone holds), so a device that saw a valid end can pass it on to one that was away.
 * `hello.since` is when the sender's epoch was minted; when two peers meet with
 * different epochs, the older one (ties: smaller id) wins and the other converges.
 * `hello.ended` lists epochs the sender saw ended, so stale devices can't revive them.
 */
export type ByeReason = 'away' | 'leave'
export type ReceiptAction = 'copied' | 'saved'

/** "Copied / saved by <device>" on an item. One per (item, device, action); the latest wins. */
export interface Receipt {
  itemId: string
  userId: string
  name: string
  action: ReceiptAction
  at: number
}

export type CtlMessage =
  | {
      t: 'hello'
      epoch: string | null
      since: number
      items: ItemMeta[]
      deleted: string[]
      have: string[]
      ended: string[]
      receipts: Receipt[]
      /** the host's userId as the sender knows it (null: none known, an older build) */
      host: string | null
      /** host generation: 1 for the device that started the session, +1 per handover */
      hostAt: number
      /** SHA-256 (hex) of the host's end secret; null until the host announced one */
      endHash: string | null
      /** when the sender's app version was built (0: unknown); an older device checks for an update */
      build: number
    }
  | { t: 'add'; item: ItemMeta }
  | { t: 'del'; id: string }
  | { t: 'have'; keys: string[] }
  /** `proof`: the host's end secret, so any device can relay a valid end */
  | { t: 'end'; epoch: string; proof?: string }
  /** host only: the host role passes to `userId` (generation `at`); `endHash` of its end secret, when known */
  | { t: 'host'; userId: string; at: number; endHash: string | null }
  /** host only, to every device but a removed one: the session moves to these new codes */
  | { t: 'rekey'; room: string; key: string }
  /** host only, to the removed device: wipe this session and leave */
  | { t: 'kick' }
  /** from an end listener, to a device whose `hello` it doesn't know: the session here was ended, and I am not one of its devices */
  | { t: 'gone' }
  /** this device copied / saved an item; the device is the Trystero-authenticated sender */
  | { t: 'receipt'; itemId: string; action: ReceiptAction; at: number; name: string }
  /**
   * This tab is going away. `away`: page closing or reloading (it may be back in seconds);
   * `leave`: the user left the session on this device. Receivers drop the connection at once.
   */
  | { t: 'bye'; reason: ByeReason }
  /**
   * This device went to the background (app switch, other tab) or came back. While hidden
   * its OS may pause it, so it can't answer pings: receivers keep it as a device "in the
   * background" instead of dropping it, and it reconnects quietly on return if it must.
   */
  | { t: 'bg'; hidden: boolean }

const isAction = (v: unknown): v is ReceiptAction => v === 'copied' || v === 'saved'
/** beyond this `new Date()` is invalid, and formatting it throws */
const MAX_TIME = 8.64e15
const isTime = (v: unknown): v is number => typeof v === 'number' && v > 0 && v <= MAX_TIME
const shortStr = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

export function isReceipt(v: unknown): v is Receipt {
  if (!v || typeof v !== 'object') return false
  const r = v as Record<string, unknown>
  return shortStr(r.itemId, 64) && shortStr(r.userId, 256) && shortStr(r.name, 48) && isAction(r.action) && isTime(r.at)
}

/** Per-device profile (Trystero makeUserState): each device can only write its own slot. */
export interface DeviceProfile {
  label: string
  device: string
  browser: string
  mobile: boolean
}

/** `chunk` request action payload. Response is an ArrayBuffer. */
export interface ChunkRequest {
  key: string
  index: number
}

/** `digest` request action payload. Response: 32-byte SHA-256 root over the file's chunk digests. */
export interface DigestRequest {
  key: string
}

const strArr = (v: unknown, maxLen: number, maxItem = 128): v is string[] =>
  Array.isArray(v) && v.length <= maxLen && v.every((s) => typeof s === 'string' && s.length <= maxItem)

export function parseCtl(v: unknown): CtlMessage | null {
  if (!v || typeof v !== 'object') return null
  const m = v as Record<string, unknown>
  switch (m.t) {
    case 'hello': {
      if (!(m.epoch === null || (typeof m.epoch === 'string' && m.epoch.length <= 64))) return null
      if (!Array.isArray(m.items) || m.items.length > 5000) return null
      if (!strArr(m.deleted, 20_000) || !strArr(m.have, 200_000)) return null
      const since = isTime(m.since) ? m.since : 0
      const ended = strArr(m.ended, 64, 64) ? m.ended : []
      const items = (m.items as unknown[]).filter(isValidItemMeta)
      // older builds send no receipts
      const receipts = Array.isArray(m.receipts) && m.receipts.length <= 20_000 ? (m.receipts as unknown[]).filter(isReceipt) : []
      // older builds send no host fields
      const host = shortStr(m.host, 256) ? m.host : null
      const hostAt = host && Number.isSafeInteger(m.hostAt) && (m.hostAt as number) > 0 ? (m.hostAt as number) : 0
      const endHash = typeof m.endHash === 'string' && /^[0-9a-f]{64}$/.test(m.endHash) ? m.endHash : null
      const build = Number.isSafeInteger(m.build) && (m.build as number) > 0 ? (m.build as number) : 0
      return { t: 'hello', epoch: m.epoch as string | null, since, items, deleted: m.deleted, have: m.have, ended, receipts, host, hostAt, endHash, build }
    }
    case 'add':
      return isValidItemMeta(m.item) ? { t: 'add', item: m.item } : null
    case 'del':
      return typeof m.id === 'string' && m.id.length <= 64 ? { t: 'del', id: m.id } : null
    case 'have':
      return strArr(m.keys, 200_000) ? { t: 'have', keys: m.keys } : null
    case 'end':
      if (!(typeof m.epoch === 'string' && m.epoch.length <= 64)) return null
      return shortStr(m.proof, 128) ? { t: 'end', epoch: m.epoch, proof: m.proof } : { t: 'end', epoch: m.epoch }
    case 'host':
      return shortStr(m.userId, 256) && Number.isSafeInteger(m.at) && (m.at as number) > 0
        ? { t: 'host', userId: m.userId, at: m.at as number, endHash: typeof m.endHash === 'string' && /^[0-9a-f]{64}$/.test(m.endHash) ? m.endHash : null }
        : null
    case 'rekey':
      return shortStr(m.room, 64) && shortStr(m.key, 64) ? { t: 'rekey', room: m.room, key: m.key } : null
    case 'kick':
      return { t: 'kick' }
    case 'gone':
      return { t: 'gone' }
    case 'receipt':
      return shortStr(m.itemId, 64) && isAction(m.action) && isTime(m.at) && shortStr(m.name, 48)
        ? { t: 'receipt', itemId: m.itemId, action: m.action, at: m.at, name: m.name }
        : null
    case 'bye':
      return m.reason === 'away' || m.reason === 'leave' ? { t: 'bye', reason: m.reason } : null
    case 'bg':
      return typeof m.hidden === 'boolean' ? { t: 'bg', hidden: m.hidden } : null
    default:
      return null
  }
}

export function isDigestRequest(v: unknown): v is DigestRequest {
  return !!v && typeof v === 'object' && typeof (v as Record<string, unknown>).key === 'string' && ((v as Record<string, unknown>).key as string).length <= 128
}

export function isChunkRequest(v: unknown): v is ChunkRequest {
  if (!v || typeof v !== 'object') return false
  const r = v as Record<string, unknown>
  return typeof r.key === 'string' && r.key.length <= 128 && Number.isSafeInteger(r.index) && (r.index as number) >= 0
}
