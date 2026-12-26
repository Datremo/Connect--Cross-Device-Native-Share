import { deleteDB, openDB } from 'idb'
import { CACHE_TTL_MS } from '../config'
import { MAX_SESSIONS, loadTabSessions, type StoredSession } from './credentials'

/**
 * Stay signed in: the sessions this device joined, until it leaves them.
 *
 * sessionStorage (credentials.ts) only survives a refresh of one tab. Closing the tab, a
 * browser or phone restart, Android killing the app, or simply coming back the next day
 * starts with an empty one. So the codes are also kept here: AES-GCM encrypted under a
 * random, non-extractable device key, in their own IndexedDB database, until 30 days after
 * the session was last open. Leave, End for me, End & Wipe and being removed forget that
 * session; "Erase all local data" deletes the whole database.
 */

const DB = 'connect-resume'
const STORE = 'kv'
const SLOT = 'device'
/** Says synchronously, before the first paint, that there is something to restore. Holds no codes. */
const HINT = 'cb.resume'

const setHint = (on: boolean): void => {
  try {
    if (on) localStorage.setItem(HINT, '1')
    else localStorage.removeItem(HINT)
  } catch {
    /* storage disabled */
  }
}

export function hasRemembered(): boolean {
  try {
    return localStorage.getItem(HINT) === '1'
  } catch {
    return false
  }
}

interface Rec {
  key: CryptoKey
  iv: Uint8Array<ArrayBuffer>
  ct: ArrayBuffer
  at: number
}

const open = () =>
  openDB(DB, 1, {
    upgrade(db) {
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE)
    },
  })

async function readList(): Promise<{ key: CryptoKey | null; list: StoredSession[]; at: number }> {
  const db = await open()
  let rec: Rec | undefined
  try {
    rec = (await db.get(STORE, SLOT)) as Rec | undefined
  } finally {
    db.close()
  }
  if (!rec) return { key: null, list: [], at: 0 }
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: rec.iv }, rec.key, rec.ct)
  const v = JSON.parse(new TextDecoder().decode(plain)) as unknown
  // older builds stored one { room, key }; now a list of open sessions
  const raw = Array.isArray(v) ? v : [v]
  const list = raw.filter(
    (c): c is StoredSession => !!c && typeof (c as StoredSession).room === 'string' && typeof (c as StoredSession).key === 'string',
  )
  return { key: rec.key, list: list.map((c) => ({ room: c.room, key: c.key, viaLink: c.viaLink === true, ...(typeof c.label === 'string' && c.label ? { label: c.label.slice(0, 32) } : {}) })), at: rec.at }
}

async function writeList(key: CryptoKey | null, list: StoredSession[]): Promise<void> {
  if (!list.length) return forgetDevice()
  const db = await open()
  try {
    const k = key ?? (await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']))
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, new TextEncoder().encode(JSON.stringify(list)))
    await db.put(STORE, { key: k, iv, ct, at: Date.now() } satisfies Rec, SLOT)
    setHint(true)
  } finally {
    db.close()
  }
}

// one writer at a time: several open sessions remember / forget themselves concurrently
let queue: Promise<unknown> = Promise.resolve()
const serial = <T>(fn: () => Promise<T>): Promise<T> => {
  const p = queue.then(fn, fn)
  queue = p.catch(() => undefined)
  return p
}

/** The stored record itself is damaged (as opposed to storage being busy for a moment). */
const isDamaged = (e: unknown): boolean => e instanceof SyntaxError || (e instanceof DOMException && e.name === 'OperationError')

/** Keeps this open session (with its local name) for the next visit; restarts its 30 days. */
export function rememberDevice(c: StoredSession): Promise<void> {
  return serial(async () => {
    try {
      const cur = await readList().catch((e: unknown) => {
        // never replace a good record because one read failed
        if (!isDamaged(e)) throw e
        return { key: null, list: [] as StoredSession[], at: 0 }
      })
      const tab = loadTabSessions()
      const label = tab.list.find((x) => x.room === c.room)?.label ?? c.label ?? cur.list.find((x) => x.room === c.room)?.label
      const entry: StoredSession = { room: c.room, key: c.key, viaLink: c.viaLink, ...(label ? { label } : {}) }
      // the session on screen goes last: it is the one shown first next time
      const known = cur.list.some((x) => x.room === c.room)
      const list =
        tab.active === c.room
          ? [...cur.list.filter((x) => x.room !== c.room), entry]
          : known
            ? cur.list.map((x) => (x.room === c.room ? entry : x))
            : [...cur.list.slice(-(MAX_SESSIONS - 1)), entry]
      await writeList(cur.key, list.slice(-MAX_SESSIONS))
    } catch {
      /* storage unavailable (private window): this tab still has them in sessionStorage */
    }
  })
}

/** Sessions to reopen, the last used one at the end (empty when none, or not opened for 30 days). */
export async function recallDevice(): Promise<StoredSession[]> {
  for (let attempt = 0; ; attempt++) {
    try {
      const { list, at } = await serial(readList)
      if (list.length && Date.now() - at > CACHE_TTL_MS) {
        await forgetDevice()
        return []
      }
      setHint(list.length > 0)
      return list
    } catch (e) {
      if (isDamaged(e)) {
        await forgetDevice()
        return []
      }
      // a phone that just woke the app can refuse storage for a moment: that must not sign anyone out
      if (attempt >= 2) return []
      await new Promise((r) => setTimeout(r, 400))
    }
  }
}

/**
 * Forgets one session (`room`), or everything (no argument: deletes the database and
 * the device key).
 */
export async function forgetDevice(room?: string): Promise<void> {
  if (room !== undefined) {
    return serial(async () => {
      try {
        const cur = await readList()
        if (!cur.list.length) return
        await writeList(cur.key, cur.list.filter((x) => x.room !== room))
      } catch {
        // leaving must really forget: if one entry can't be removed, all go
        setHint(false)
        await deleteDB(DB).catch(() => undefined)
      }
    })
  }
  setHint(false)
  try {
    await deleteDB(DB)
  } catch {
    /* nothing stored */
  }
}
