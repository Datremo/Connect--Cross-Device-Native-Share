import { createContext, useContext, useSyncExternalStore } from 'react'
import type { SessionController, SessionSnapshot } from './controller'

export const SessionContext = createContext<SessionController | null>(null)

export function useController(): SessionController {
  const c = useContext(SessionContext)
  if (!c) throw new Error('useController outside SessionContext')
  return c
}

export function useSession(): SessionSnapshot {
  const c = useController()
  return useSyncExternalStore(c.subscribe, c.getSnapshot)
}
