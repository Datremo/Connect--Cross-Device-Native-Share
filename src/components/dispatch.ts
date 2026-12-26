import { useCallback } from 'react'
import { toast } from 'sonner'
import { useController } from '../lib/session/store'
import { parseJoinInput } from '../lib/p2p/credentials'
import { isEmptyIngest, resolvePhotos, skippable, type Ingested, type IngestedFolder, type SkipOffer } from '../lib/transfers/ingest'

/** Asks the card for `itemId` to flash and scroll into view (ItemCard listens). */
export const PULSE_EVENT = 'connect:pulse'
export function pulseItem(itemId: string): void {
  window.dispatchEvent(new CustomEvent<string>(PULSE_EVENT, { detail: itemId }))
}

/** Asks (FolderPrompt) whether to leave out folders like node_modules before sending. */
export const FOLDER_ASK_EVENT = 'connect:folder-ask'
export interface FolderAsk {
  folder: IngestedFolder
  offer: SkipOffer
  send: (f: IngestedFolder) => void
}

export interface DispatchOptions {
  /**
   * The clipboard watcher: text already anywhere in the feed is skipped without a
   * word. Otherwise only a repeat of the newest item is held back, with a hint.
   */
  quiet?: boolean
}

/** Sends whatever was pasted / dropped / picked. Errors surface as toasts. */
export function useDispatchIngest(): (ing: Ingested, opts?: DispatchOptions) => void {
  const c = useController()
  return useCallback(
    function send(ing: Ingested, opts: DispatchOptions = {}): void {
      if (isEmptyIngest(ing)) return
      if (ing.photos?.length) {
        // photos inside copied web content: fetch them, then send everything in one go
        const slow = setTimeout(() => toast.loading('Getting the photos…', { id: 'photos' }), 400)
        void resolvePhotos(ing).then((r) => {
          clearTimeout(slow)
          toast.dismiss('photos')
          if (r.blocked && !opts.quiet) {
            toast(r.blocked === 1 ? 'That site blocks copying its photo' : `That site blocks copying ${r.blocked} photos`, {
              id: 'photos-blocked',
              duration: 7000,
              description: 'Sent the link instead. To send the photo itself, right-click it and choose Copy image.',
            })
          }
          send({ files: r.files, folders: r.folders, text: r.text }, opts)
        })
        return
      }
      // never auto-send a Connect join link: it holds another session's codes
      if (opts.quiet && ing.text && parseJoinInput(ing.text)) return
      try {
        if (ing.text?.trim()) {
          const dup = c.findText(ing.text, !opts.quiet)
          if (dup) {
            if (!opts.quiet) {
              pulseItem(dup)
              toast('Already in session', { id: 'dup', description: 'That text is the newest item.', duration: 1800 })
            }
          } else c.sendText(ing.text)
        }
        if (ing.files.length) c.sendFiles(ing.files)
        for (const folder of ing.folders) {
          const offer = skippable(folder)
          if (!offer) c.sendFolder(folder)
          else {
            const detail: FolderAsk = {
              folder,
              offer,
              send: (f) => {
                try {
                  c.sendFolder(f)
                } catch (e) {
                  toast.error(e instanceof Error ? e.message : 'Couldn’t send that folder. Try again.')
                }
              },
            }
            window.dispatchEvent(new CustomEvent<FolderAsk>(FOLDER_ASK_EVENT, { detail }))
          }
        }
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Couldn’t send that. Try again.')
      }
    },
    [c],
  )
}
