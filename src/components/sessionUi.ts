import { createContext, useContext } from 'react'

export interface PreviewTarget {
  itemId: string
  idx: number
  /** photos sent together (item ids, in card order): the preview pages through all of them */
  album?: string[]
}

/** UI-only actions shared across the session screen (no session state here). */
export interface SessionUi {
  openPair: () => void
  openPreview: (t: PreviewTarget) => void
  openFolder: (itemId: string) => void
  /** full-text reader with selective copy */
  openText: (itemId: string) => void
}

export const SessionUiContext = createContext<SessionUi | null>(null)

export function useSessionUi(): SessionUi {
  const ui = useContext(SessionUiContext)
  if (!ui) throw new Error('useSessionUi outside SessionView')
  return ui
}
