import { BLOB_BATCH } from '../config'
import { BlobBuilder } from './download'
import type { ZipEvent, ZipRequest } from './zip.worker'

/**
 * Builds a .zip of `files` in a dedicated worker (fflate, streaming).
 * The worker is created lazily per job and terminated afterwards, so it
 * costs nothing until someone clicks "Download as ZIP".
 */
export function zipFiles(
  files: ZipRequest['files'],
  onProgress?: (fraction: number) => void,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./zip.worker.ts', import.meta.url), { type: 'module', name: 'zip' })
    const out = new BlobBuilder(BLOB_BATCH)
    worker.onmessage = (ev: MessageEvent<ZipEvent>) => {
      const m = ev.data
      switch (m.type) {
        case 'chunk':
          out.push(m.data)
          break
        case 'progress':
          onProgress?.(m.total ? m.done / m.total : 1)
          break
        case 'done':
          worker.terminate()
          resolve(out.build('application/zip'))
          break
        case 'error':
          worker.terminate()
          reject(new Error(m.message))
          break
      }
    }
    worker.onerror = (e) => {
      worker.terminate()
      reject(new Error(e.message || 'ZIP worker failed'))
    }
    worker.postMessage({ files } satisfies ZipRequest)
  })
}
