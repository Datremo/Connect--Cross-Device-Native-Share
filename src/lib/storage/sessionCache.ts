import type { Receipt } from '../p2p/protocol'
import { CACHE_TTL_MS, ENDED_TTL_MS } from '../config'
import { forgetDevice } from '../p2p/resume'
import type { ItemMeta } from '../transfers/items'
import { getChunkStore, wipeAllChunkStorage, type ChunkStore } from './chunkStore'
import {
  checkVerifier,
  decryptBytes,
  decryptJson,
  deriveCacheKey,
  encryptBytes,
  encryptJson,
  makeVerifier,
  randomSalt,
} from './crypto'
import { DB_NAME, closeDB, deleteByIndex, getDB } from './db'

/** What survives a refresh (all of it encrypted at rest). */
export interface CachedState {
  epoch: string | null
  /** when this epoch was minted; the older epoch wins when peers converge */
  createdAt: number
  deleted: string[]
  /** epochs this device converged away from (same session, earlier id) */
  aliases?: string[]
  /** who copied / saved which item */
  receipts?: Receipt[]
}

export interface Restored {
  state: CachedState | null
  items: ItemMeta[]
  chunks: Map<string, Set<number>>
}

export class CacheMismatchError extends Error {
  constructor() {
    super('This device holds cached data for this session ID under a different passcode.')
    this.name = 'CacheMismatchError'
  }
}

/**
 * Encrypted, session-bound local cache used only for refresh / reopen recovery.
 * Everything is keyed by an opaque tag, encrypted with a passcode-derived key,
 * and removed by wipe(). Failures degrade to memory-only operation.
 */
export class SessionCache {
  private writeTail: Promise<unknown> = Promise.resolve()
  private disabled = false
  /** chunk writes in flight; wipe() waits for them so none lands after deletion */
  private inflight = new Set<Promise<boolean>>()

  private constructor(
    readonly tag: string,
    private readonly key: CryptoKey,
    readonly store: ChunkStore,
  ) {}

  get persistence(): 'opfs' | 'idb' | 'memory' {
    return this.disabled ? 'memory' : this.store.kind
  }

  /** Opens (or creates) the cache for `tag`. Throws CacheMismatchError on a wrong passcode unless `discard`. */
  static async open(tag: string, passcode: string, discard = false): Promise<{ cache: SessionCache; restored: Restored }> {
    const db = await getDB()
    const store = await getChunkStore()
    const row = await db.get('sessions', tag)
    if (row) {
      const key = await deriveCacheKey(passcode, row.salt)
      if (await checkVerifier(key, row.verifier)) {
        const cache = new SessionCache(tag, key, store)
        return { cache, restored: await cache.restore(row.state) }
      }
      if (!discard) throw new CacheMismatchError()
      await SessionCache.wipeTag(tag)
    }
    const salt = randomSalt()
    const key = await deriveCacheKey(passcode, salt)
    const now = Date.now()
    await db.put('sessions', { tag, salt, verifier: await makeVerifier(key), state: null, createdAt: now, updatedAt: now })
    return { cache: new SessionCache(tag, key, store), restored: { state: null, items: [], chunks: new Map() } }
  }

  private async restore(stateBlob: Uint8Array<ArrayBuffer> | null): Promise<Restored> {
    const db = await getDB()
    let state: CachedState | null = null
    if (stateBlob) {
      try {
        state = await decryptJson<CachedState>(this.key, stateBlob)
      } catch {
        state = null
      }
    }
    const items: ItemMeta[] = []
    for (const row of await db.getAllFromIndex('items', 'byTag', IDBKeyRange.only(this.tag))) {
      try {
        items.push(await decryptJson<ItemMeta>(this.key, row.data))
      } catch {
        /* corrupt row → drop */
      }
    }
    const chunks = await this.store.listAll(this.tag).catch(() => new Map<string, Set<number>>())
    return { state, items, chunks }
  }

  /** Serialises writes so a burst of updates can't reorder on disk. */
  private enqueue<T>(fn: () => Promise<T>): Promise<T | undefined> {
    if (this.disabled) return Promise.resolve(undefined)
    const next = this.writeTail.then(fn).catch((e: unknown) => {
      if (e instanceof DOMException && e.name === 'QuotaExceededError') this.disabled = true
      return undefined
    })
    this.writeTail = next
    return next
  }

  saveState(state: CachedState): Promise<unknown> {
    return this.enqueue(async () => {
      const db = await getDB()
      const row = await db.get('sessions', this.tag)
      if (!row) return
      row.state = await encryptJson(this.key, state)
      row.updatedAt = Date.now()
      await db.put('sessions', row)
    })
  }

  putItem(meta: ItemMeta): Promise<unknown> {
    return this.enqueue(async () => {
      const db = await getDB()
      await db.put('items', { tag: this.tag, id: meta.id, data: await encryptJson(this.key, meta) })
    })
  }

  deleteItem(meta: ItemMeta): Promise<unknown> {
    return this.enqueue(async () => {
      const db = await getDB()
      await db.delete('items', [this.tag, meta.id])
      for (let i = 0; i < meta.files.length; i++) await this.store.removeFile(this.tag, `${meta.id}:${i}`)
    })
  }

  /** Encrypts + stores one plaintext chunk. Resolves true if it is now durable. */
  putChunk(file: string, index: number, plain: ArrayBuffer): Promise<boolean> {
    if (this.disabled) return Promise.resolve(false)
    const p = (async () => {
      try {
        const data = await encryptBytes(this.key, plain)
        if (this.disabled) return false
        await this.store.put(this.tag, file, index, data)
        return true
      } catch (e) {
        if (e instanceof DOMException && e.name === 'QuotaExceededError') this.disabled = true
        return false
      }
    })()
    this.inflight.add(p)
    void p.finally(() => this.inflight.delete(p))
    return p
  }

  async getChunk(file: string, index: number): Promise<ArrayBuffer | null> {
    const data = await this.store.get(this.tag, file, index)
    if (!data) return null
    try {
      return await decryptBytes(this.key, data)
    } catch {
      return null
    }
  }

  /** Forget everything for this session on this device. */
  async wipe(): Promise<void> {
    this.disabled = true
    await this.writeTail.catch(() => undefined)
    await Promise.allSettled([...this.inflight])
    await SessionCache.wipeTag(this.tag)
  }

  static async wipeTag(tag: string): Promise<void> {
    const store = await getChunkStore()
    await store.wipe(tag).catch(() => undefined)
    const db = await getDB()
    await db.delete('sessions', tag).catch(() => undefined)
    await deleteByIndex('items', 'byTag', tag).catch(() => undefined)
    await deleteByIndex('chunks', 'byTag', tag).catch(() => undefined)
  }

  /* ---------- ended-epoch memory (ids only, no content) ---------- */

  static async recordEnded(tag: string, epoch: string): Promise<void> {
    const db = await getDB()
    const now = Date.now()
    const row = (await db.get('ended', tag)) ?? { tag, epochs: [] }
    row.epochs = [...row.epochs.filter((e) => now - e.at < ENDED_TTL_MS && e.epoch !== epoch), { epoch, at: now }]
    await db.put('ended', row)
  }

  static async endedEpochs(tag: string): Promise<Set<string>> {
    const db = await getDB()
    const row = await db.get('ended', tag)
    const now = Date.now()
    return new Set((row?.epochs ?? []).filter((e) => now - e.at < ENDED_TTL_MS).map((e) => e.epoch))
  }

  /** On app start: drop caches abandoned for > TTL and expired ended-markers. */
  static async purgeExpired(): Promise<void> {
    try {
      const db = await getDB()
      const now = Date.now()
      const live = new Set<string>()
      for (const row of await db.getAll('sessions')) {
        if (now - row.updatedAt > CACHE_TTL_MS) await SessionCache.wipeTag(row.tag)
        else live.add(row.tag)
      }
      // chunk folders whose session row is gone (tab killed mid-wipe, etc.)
      const store = await getChunkStore()
      for (const tag of await store.listTags().catch(() => [] as string[])) {
        if (!live.has(tag)) await store.wipe(tag).catch(() => undefined)
      }
      for (const row of await db.getAll('ended')) {
        const live = row.epochs.filter((e) => now - e.at < ENDED_TTL_MS)
        if (!live.length) await db.delete('ended', row.tag)
        else if (live.length !== row.epochs.length) await db.put('ended', { ...row, epochs: live })
      }
    } catch {
      /* storage unavailable */
    }
  }
}

/** Nuclear option used by "wipe this device": every session cache + chunk store. */
export async function wipeAllLocalData(): Promise<void> {
  await forgetDevice()
  await wipeAllChunkStorage()
  await closeDB()
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(DB_NAME)
    req.onsuccess = req.onerror = req.onblocked = () => resolve()
  })
}
