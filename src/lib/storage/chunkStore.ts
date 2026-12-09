import { getDB, deleteByIndex } from './db'

/**
 * Persists already-encrypted chunk bytes. Two backends:
 *  - OPFS (preferred): one tiny file per chunk → resumable at chunk granularity,
 *    data lives on disk, never in the JS heap.
 *  - IndexedDB (fallback): Blob rows, for browsers without OPFS createWritable
 *    (older Safari, Firefox private windows).
 */
export interface ChunkStore {
  readonly kind: 'opfs' | 'idb'
  put(tag: string, file: string, index: number, data: Uint8Array<ArrayBuffer>): Promise<void>
  get(tag: string, file: string, index: number): Promise<ArrayBuffer | null>
  /** Session tags that currently hold chunks. */
  listTags(): Promise<string[]>
  /** fileKey → stored chunk indexes, for every file in the session. */
  listAll(tag: string): Promise<Map<string, Set<number>>>
  removeFile(tag: string, file: string): Promise<void>
  wipe(tag: string): Promise<void>
  wipeAll(): Promise<void>
}

const ROOT = 'cb'
// file keys are "itemId:fileIdx"; ':' is not allowed in some FS names
const dirName = (file: string) => file.replace(':', '~')
const fileFromDir = (dir: string) => dir.replace('~', ':')

class OpfsChunkStore implements ChunkStore {
  readonly kind = 'opfs' as const
  constructor(private readonly root: FileSystemDirectoryHandle) {}

  private async sessionDir(tag: string, create: boolean): Promise<FileSystemDirectoryHandle | null> {
    try {
      return await this.root.getDirectoryHandle(tag, { create })
    } catch {
      return null
    }
  }

  private async fileDir(tag: string, file: string, create: boolean): Promise<FileSystemDirectoryHandle | null> {
    const s = await this.sessionDir(tag, create)
    if (!s) return null
    try {
      return await s.getDirectoryHandle(dirName(file), { create })
    } catch {
      return null
    }
  }

  async put(tag: string, file: string, index: number, data: Uint8Array<ArrayBuffer>): Promise<void> {
    const dir = await this.fileDir(tag, file, true)
    if (!dir) throw new Error('OPFS unavailable')
    const h = await dir.getFileHandle(String(index), { create: true })
    const w = await h.createWritable()
    try {
      await w.write(data)
      await w.close()
    } catch (e) {
      await w.abort().catch(() => undefined)
      throw e
    }
  }

  async get(tag: string, file: string, index: number): Promise<ArrayBuffer | null> {
    const dir = await this.fileDir(tag, file, false)
    if (!dir) return null
    try {
      const h = await dir.getFileHandle(String(index))
      return await (await h.getFile()).arrayBuffer()
    } catch {
      return null
    }
  }

  async listTags(): Promise<string[]> {
    const tags: string[] = []
    for await (const [name, h] of this.root.entries()) if (h.kind === 'directory') tags.push(name)
    return tags
  }

  async listAll(tag: string): Promise<Map<string, Set<number>>> {
    const out = new Map<string, Set<number>>()
    const s = await this.sessionDir(tag, false)
    if (!s) return out
    for await (const [name, handle] of s.entries()) {
      if (handle.kind !== 'directory') continue
      const set = new Set<number>()
      for await (const [chunkName, ch] of (handle as FileSystemDirectoryHandle).entries()) {
        const n = Number(chunkName)
        if (ch.kind === 'file' && Number.isSafeInteger(n)) {
          // zero-length files are torn writes from a killed tab
          const f = await (ch as FileSystemFileHandle).getFile()
          if (f.size > 0) set.add(n)
        }
      }
      out.set(fileFromDir(name), set)
    }
    return out
  }

  async removeFile(tag: string, file: string): Promise<void> {
    const s = await this.sessionDir(tag, false)
    await s?.removeEntry(dirName(file), { recursive: true }).catch(() => undefined)
  }

  async wipe(tag: string): Promise<void> {
    await this.root.removeEntry(tag, { recursive: true }).catch(() => undefined)
  }

  async wipeAll(): Promise<void> {
    const names: string[] = []
    for await (const name of this.root.keys()) names.push(name)
    await Promise.all(names.map((n) => this.root.removeEntry(n, { recursive: true }).catch(() => undefined)))
  }
}

class IdbChunkStore implements ChunkStore {
  readonly kind = 'idb' as const

  async put(tag: string, file: string, index: number, data: Uint8Array<ArrayBuffer>): Promise<void> {
    const db = await getDB()
    await db.put('chunks', { tag, file, index, data: new Blob([data]) })
  }

  async get(tag: string, file: string, index: number): Promise<ArrayBuffer | null> {
    const db = await getDB()
    const row = await db.get('chunks', [tag, file, index])
    return row ? row.data.arrayBuffer() : null
  }

  async listTags(): Promise<string[]> {
    const db = await getDB()
    const keys = await db.getAllKeys('chunks')
    return [...new Set(keys.map((k) => k[0]))]
  }

  async listAll(tag: string): Promise<Map<string, Set<number>>> {
    const db = await getDB()
    const keys = await db.getAllKeysFromIndex('chunks', 'byTag', IDBKeyRange.only(tag))
    const out = new Map<string, Set<number>>()
    for (const [, file, index] of keys) {
      let s = out.get(file)
      if (!s) out.set(file, (s = new Set()))
      s.add(index)
    }
    return out
  }

  async removeFile(tag: string, file: string): Promise<void> {
    const db = await getDB()
    const tx = db.transaction('chunks', 'readwrite')
    let cursor = await tx.store.index('byFile').openKeyCursor(IDBKeyRange.only([tag, file]))
    while (cursor) {
      await tx.store.delete(cursor.primaryKey)
      cursor = await cursor.continue()
    }
    await tx.done
  }

  wipe(tag: string): Promise<void> {
    return deleteByIndex('chunks', 'byTag', tag)
  }

  async wipeAll(): Promise<void> {
    const db = await getDB()
    await db.clear('chunks')
  }
}

let storeP: Promise<ChunkStore> | null = null

async function probeOpfs(): Promise<FileSystemDirectoryHandle | null> {
  try {
    if (!navigator.storage?.getDirectory) return null
    if (typeof FileSystemFileHandle === 'undefined' || !('createWritable' in FileSystemFileHandle.prototype)) return null
    const origin = await navigator.storage.getDirectory()
    const root = await origin.getDirectoryHandle(ROOT, { create: true })
    // real write probe: some browsers expose the API but throw in private mode
    const probe = await root.getFileHandle('.probe', { create: true })
    const w = await probe.createWritable()
    await w.write(new Uint8Array([1]))
    await w.close()
    await root.removeEntry('.probe')
    return root
  } catch {
    return null
  }
}

export function getChunkStore(): Promise<ChunkStore> {
  storeP ??= probeOpfs().then((root) => (root ? new OpfsChunkStore(root) : new IdbChunkStore()))
  return storeP
}

/** Removes the OPFS root and IDB chunk rows regardless of backend. */
export async function wipeAllChunkStorage(): Promise<void> {
  try {
    const origin = await navigator.storage?.getDirectory?.()
    await origin?.removeEntry(ROOT, { recursive: true }).catch(() => undefined)
  } catch {
    /* no OPFS */
  }
  await new IdbChunkStore().wipeAll().catch(() => undefined)
  storeP = null
}
