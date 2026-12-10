import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useController } from '../lib/session/store'
import { saveBlob } from '../lib/transfers/download'
import { openSaveSink } from '../lib/transfers/streamSave'
import type { FileEntry } from '../lib/transfers/items'

export const isPreviewable = (e: FileEntry): boolean =>
  /^(image|video|audio)\//.test(e.type) ||
  e.type === 'application/pdf' ||
  ((e.type.startsWith('text/') || /\.(txt|md|json|csv|log|js|ts|py|html|css|xml|ya?ml)$/i.test(e.name)) && e.size < 2 * 1024 * 1024)

export function useSaveFile() {
  const c = useController()
  return useCallback(
    async (itemId: string, idx: number, name: string) => {
      const f = c.getSnapshot().items.find((i) => i.meta.id === itemId)?.files[idx]
      if (f?.live && !f.complete) {
        // large file: stream straight to disk. The sink opens synchronously, inside the click.
        const sink = openSaveSink(name, f.entry.size)
        if (!sink) {
          toast.error('This browser can’t stream large files to disk. Open Connect in Chrome or Edge, or install it as an app.')
          return
        }
        const r = await c.saveStreaming(itemId, idx, sink)
        if (r === 'saved') {
          toast.success(`Saved ${name}`, { id: `saved-${itemId}-${idx}` })
          c.markReceipt(itemId, 'saved')
        }
        return
      }
      try {
        const blob = await c.ensureBlob(itemId, idx)
        saveBlob(blob, name)
        c.markReceipt(itemId, 'saved')
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Couldn’t save the file. Try again.')
      }
    },
    [c],
  )
}

/** Two-step destructive tap: first tap arms for 3 s, second tap confirms. */
export function useArmed(ms = 3000): [boolean, () => boolean] {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), ms)
    return () => clearTimeout(t)
  }, [armed, ms])
  const fire = () => {
    if (armed) {
      setArmed(false)
      return true
    }
    setArmed(true)
    return false
  }
  return [armed, fire]
}
