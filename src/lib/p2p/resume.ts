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
 * writes here; it keeps the tab-scoped behaviour.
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

/** Encrypts and stores the credentials (installed app only); refreshes the 24 h window. */
export async function rememberDevice(c: Credentials): Promise<void> {
  if (!isInstalledApp()) return
  try {
    const db = await open()
    try {
      const prev = (await db.get(STORE, SLOT)) as Rec | undefined
      const key = prev?.key ?? (await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']))
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify({ room: c.room, key: c.key })))
      await db.put(STORE, { key, iv, ct, at: Date.now() } satisfies Rec, SLOT)
    } finally {
      db.close()
    }
  } catch {
    /* storage unavailable: the app just falls back to the lobby after a relaunch */
  }
}

/** Credentials to resume with after a relaunch of the installed app, or null. */
export async function recallDevice(): Promise<Credentials | null> {
  if (!isInstalledApp()) return null
  try {
    const db = await open()
    let rec: Rec | undefined
    try {
      rec = (await db.get(STORE, SLOT)) as Rec | undefined
    } finally {
      db.close()
    }
    if (!rec) return null
    if (Date.now() - rec.at > RESUME_TTL_MS) {
      await forgetDevice()
      return null
    }
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: rec.iv }, rec.key, rec.ct)
    const v = JSON.parse(new TextDecoder().decode(plain)) as Partial<Credentials>
    return typeof v.room === 'string' && typeof v.key === 'string' ? { room: v.room, key: v.key } : null
  } catch {
    await forgetDevice()
    return null
  }
}

/** Deletes the remembered credentials and the device key. */
export async function forgetDevice(): Promise<void> {
  try {
    await deleteDB(DB)
  } catch {
    /* nothing stored */
  }
}
