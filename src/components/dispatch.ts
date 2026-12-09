import { useCallback } from 'react'
import { toast } from 'sonner'
import { useController } from '../lib/session/store'
import { isEmptyIngest, type Ingested } from '../lib/transfers/ingest'

/** Sends whatever was pasted / dropped / picked. Errors surface as toasts. */
export function useDispatchIngest(): (ing: Ingested) => void {
  const c = useController()
  return useCallback(
    (ing: Ingested) => {
      if (isEmptyIngest(ing)) return
      try {
        if (ing.text?.trim()) c.sendText(ing.text)
        if (ing.files.length) c.sendFiles(ing.files)
        for (const folder of ing.folders) c.sendFolder(folder)
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Couldn’t send that. Try again.')
      }
    },
    [c],
  )
}
