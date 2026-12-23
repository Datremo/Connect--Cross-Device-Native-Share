import { deleteDB, openDB } from 'idb'
import type { Credentials } from './credentials'

/**
 * "Stay signed in" for the installed app only.
 *
 * Android kills a backgrounded PWA after a few minutes and relaunches it from
 * start_url, which starts a fresh browsing context: sessionStorage (where a tab
 * keeps its credentials) is gone and the user lands back in the lobby. When the
 * app runs installed (display-mode standalone), the credentials are also kept
 * here: AES-GCM encrypted under a random, non-extractable device key, in their
 * own IndexedDB database, for 24 h after the app was last used. Log out, End &
 * Wipe and "Erase all local data" delete the whole database. A browser tab never
 * writes here, except at the moment the user installs the app from it: the new app
 * window starts empty, so the open sessions are handed to it (`installing`).
 */

const DB = 'connect-resume'
const STORE = 'kv'
const SLOT = 'device'
export const RESUME_TTL_MS = 24 * 60 * 60 * 1000

interface Rec {
  key: CryptoKey
  iv: Uint8Array<ArrayBuffer>
  ct: ArrayBuffer
  at: number
}

export function isInstalledApp(): boolean {
  try {
    if ((navigator as Navigator & { standalone?: boolean }).standalone === true) return true
    return ['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay'].some((m) => matchMedia(`(display-mode: ${m})`).matches)
  } catch {
    return false
  }
}

const open = () =>
  openDB(DB, 1, {
    upgrade(db) {
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE)
    },
  })

async function readList(): Promise<{ key: CryptoKey | null; list: Credentials[]; at: number }> {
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
    (c): c is Credentials => !!c && typeof (c as Credentials).room === 'string' && typeof (c as Credentials).key === 'string',
  )
  return { key: rec.key, list: list.map((c) => ({ room: c.room, key: c.key, viaLink: c.viaLink === true })), at: rec.at }
}

async function writeList(key: CryptoKey | null, list: Credentials[]): Promise<void> {
  if (!list.length) return forgetDevice()
  const db = await open()
  try {
    const k = key ?? (await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']))
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, new TextEncoder().encode(JSON.stringify(list)))
    await db.put(STORE, { key: k, iv, ct, at: Date.now() } satisfies Rec, SLOT)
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

/** Encrypts and stores this open session (installed app only); refreshes the 24 h window. */
export function rememberDevice(c: Credentials, installing = false): Promise<void> {
  if (!installing && !isInstalledApp()) return Promise.resolve()
  return serial(async () => {
    try {
      const cur = await readList().catch(() => ({ key: null, list: [] as Credentials[], at: 0 }))
      const list = [...cur.list.filter((x) => x.room !== c.room), { room: c.room, key: c.key, viaLink: c.viaLink }].slice(-4)
      await writeList(cur.key, list)
    } catch {
      /* storage unavailable: the app just falls back to the lobby after a relaunch */
    }
  })
}

/** Sessions to resume after a relaunch of the installed app (empty when none or expired). */
export async function recallDevice(): Promise<Credentials[]> {
  if (!isInstalledApp()) return []
  try {
    const { list, at } = await serial(readList)
    if (list.length && Date.now() - at > RESUME_TTL_MS) {
      await forgetDevice()
      return []
    }
    return list
  } catch {
    await forgetDevice()
    return []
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
        await deleteDB(DB).catch(() => undefined)
      }
    })
  }
  try {
    await deleteDB(DB)
  } catch {
    /* nothing stored */
  }
}
