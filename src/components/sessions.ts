import { createContext, useContext } from 'react'
import type { SessionController } from '../lib/session/controller'
import type { Credentials } from '../lib/p2p/credentials'
import type { StartError } from '../App'

/** One open session of this tab, as the switcher shows it. */
export interface SessionTab {
  room: string
  controller: SessionController
  /** local name ("Family"); null → the Session ID is shown */
  label: string | null
  /** items received while another session was on screen */
  unread: number
}

export type OpenResult = { ok: true; existed?: boolean } | { ok: false; error: StartError }

/** The tab's open sessions (up to MAX_SESSIONS): switching, naming, adding. */
export interface Sessions {
  list: SessionTab[]
  active: string
  max: number
  switchTo: (room: string) => void
  rename: (room: string, label: string) => void
  /** opens the "+ Session" sheet */
  openAdd: () => void
  /** starts (or, if already open, switches to) a session and puts it on screen */
  open: (creds: Credentials, opts?: { discardMismatch?: boolean; join?: boolean }) => Promise<OpenResult>
}

export const SessionsContext = createContext<Sessions | null>(null)

export function useSessions(): Sessions | null {
  return useContext(SessionsContext)
}
