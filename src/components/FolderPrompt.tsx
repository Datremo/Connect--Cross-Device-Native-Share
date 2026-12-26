import { useEffect, useState } from 'react'
import { formatBytes, pluralize } from '../lib/util/format'
import { FOLDER_ASK_EVENT, type FolderAsk } from './dispatch'
import { Button } from './ui/button'
import { Sheet } from './kit'

/**
 * Dropping a codebase usually drags along gigabytes that a tool can recreate. Asked once per
 * folder, never decided silently; closing the sheet sends nothing.
 */
export function FolderPrompt() {
  const [asks, setAsks] = useState<FolderAsk[]>([])
  useEffect(() => {
    const on = (e: Event) => setAsks((a) => [...a, (e as CustomEvent<FolderAsk>).detail])
    window.addEventListener(FOLDER_ASK_EVENT, on)
    return () => window.removeEventListener(FOLDER_ASK_EVENT, on)
  }, [])
  const ask = asks[0]
  const done = () => setAsks((a) => a.slice(1))
  if (!ask) return null
  const { folder, offer } = ask
  const names = offer.names.length > 3 ? `${offer.names.slice(0, 3).join(', ')} and more` : offer.names.join(', ')
  const rest = offer.rest.files.reduce((n, f) => n + f.file.size, 0)
  return (
    <Sheet
      open
      onOpenChange={(o) => !o && done()}
      title={`Leave out ${names}?`}
      description={`${folder.name} includes ${pluralize(offer.files, 'file')} (${formatBytes(offer.bytes)}) that your tools can download or build again on the other device.`}
      size="md"
      footer={
        <>
          <Button
            variant="ghost"
            onClick={() => {
              ask.send(folder)
              done()
            }}
          >
            Send everything
          </Button>
          <Button
            data-autofocus
            onClick={() => {
              ask.send(offer.rest)
              done()
            }}
          >
            Leave out, send {formatBytes(rest)}
          </Button>
        </>
      }
    />
  )
}
