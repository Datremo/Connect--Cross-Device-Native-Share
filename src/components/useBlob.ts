import { useEffect, useState } from 'react'
import { useController } from '../lib/session/store'
import { objectUrlFor, peekObjectUrl } from '../lib/util/objectUrls'
import { fileKey } from '../lib/util/ids'

/**
 * Object URL for an item file once it's locally complete. Assembles from the
 * encrypted cache if needed. URLs are registry-managed (revoked on delete/wipe).
 */
export function useBlobUrl(itemId: string, idx: number, ready: boolean): string | null {
  const c = useController()
  const key = fileKey(itemId, idx)
  const [loaded, setLoaded] = useState<{ key: string; url: string } | null>(null)
  const cached = ready ? peekObjectUrl(key) : undefined
  useEffect(() => {
    if (!ready || peekObjectUrl(key)) return
    let alive = true
    c.ensureBlob(itemId, idx)
      .then((blob) => alive && setLoaded({ key, url: objectUrlFor(key, blob) }))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [c, itemId, idx, key, ready])
  if (!ready) return null
  return cached ?? (loaded?.key === key ? loaded.url : null)
}

export function useCopied(): [boolean, () => void] {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1200)
    return () => clearTimeout(t)
  }, [copied])
  return [copied, () => setCopied(true)]
}
