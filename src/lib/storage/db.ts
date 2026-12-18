import { openDB, type DBSchema, type IDBPDatabase } from 'idb'

export interface SessionCacheRow {
  tag: string
  salt: Uint8Array<ArrayBuffer>
  verifier: Uint8Array<ArrayBuffer>
  /** AES-GCM(JSON CachedState) */
  state: Uint8Array<ArrayBuffer> | null
  createdAt: number
  updatedAt: number
}

export interface ItemRow {
  tag: string
  id: string
  /** AES-GCM(JSON ItemMeta): metas contain clipboard text, so they are encrypted too. */
  data: Uint8Array<ArrayBuffer>
}

export interface ChunkRow {
  tag: string
  file: string
  index: number
  /** IV ‖ AES-GCM ciphertext */
  data: Blob
}

export interface EndedRow {
  tag: string
  /** Random epoch ids (no content) that were ended, with timestamps. */
  epochs: { epoch: string; at: number; proof?: string }[]
}

interface BridgeDB extends DBSchema {
  sessions: { key: string; value: SessionCacheRow }
  items: { key: [string, string]; value: ItemRow; indexes: { byTag: string } }
  chunks: {
    key: [string, string, number]
    value: ChunkRow
    indexes: { byTag: string; byFile: [string, string] }
  }
  ended: { key: string; value: EndedRow }
}

export const DB_NAME = 'connect-bridge'
let dbp: Promise<IDBPDatabase<BridgeDB>> | null = null

export function getDB(): Promise<IDBPDatabase<BridgeDB>> {
  dbp ??= openDB<BridgeDB>(DB_NAME, 1, {
    upgrade(db) {
      db.createObjectStore('sessions', { keyPath: 'tag' })
      const items = db.createObjectStore('items', { keyPath: ['tag', 'id'] })
      items.createIndex('byTag', 'tag')
      const chunks = db.createObjectStore('chunks', { keyPath: ['tag', 'file', 'index'] })
      chunks.createIndex('byTag', 'tag')
      chunks.createIndex('byFile', ['tag', 'file'])
      db.createObjectStore('ended', { keyPath: 'tag' })
    },
    blocking() {
      // another tab wants to upgrade/delete: let it
      void dbp?.then((d) => d.close())
      dbp = null
    },
  })
  return dbp
}

/** Close and forget the cached connection (before deleteDatabase). */
export async function closeDB(): Promise<void> {
  const p = dbp
  dbp = null
  if (p) (await p.catch(() => null))?.close()
}

export async function deleteByIndex(
  store: 'items' | 'chunks',
  index: 'byTag',
  key: string,
): Promise<void> {
  const db = await getDB()
  const tx = db.transaction(store, 'readwrite')
  let cursor = await tx.store.index(index).openKeyCursor(IDBKeyRange.only(key))
  while (cursor) {
    await tx.store.delete(cursor.primaryKey)
    cursor = await cursor.continue()
  }
  await tx.done
}
