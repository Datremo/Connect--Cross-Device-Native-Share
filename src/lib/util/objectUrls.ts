/**
 * Central registry for every object URL the app creates, so that
 * End & Wipe (and item deletion) can revoke them all. Never call
 * URL.createObjectURL directly elsewhere.
 */
const urls = new Map<string, string>()

export function objectUrlFor(key: string, blob: Blob): string {
  const existing = urls.get(key)
  if (existing) return existing
  const url = URL.createObjectURL(blob)
  urls.set(key, url)
  return url
}

export function peekObjectUrl(key: string): string | undefined {
  return urls.get(key)
}

/** Revoke one key, or every key starting with `prefix:` when prefix=true. */
export function revokeObjectUrl(key: string, prefix = false): void {
  for (const [k, url] of urls) {
    if (k === key || (prefix && k.startsWith(`${key}:`))) {
      URL.revokeObjectURL(url)
      urls.delete(k)
    }
  }
}

/**
 * Revokes the URLs of these items only (keys `itemId` and `itemId:…`). Used when one of
 * several open sessions is left or wiped, so the others keep their previews.
 */
export function revokeObjectUrlsFor(itemIds: Iterable<string>): void {
  for (const id of itemIds) {
    revokeObjectUrl(id, true)
    revokeObjectUrl(id)
  }
}

export function revokeAllObjectUrls(): number {
  const n = urls.size
  for (const url of urls.values()) URL.revokeObjectURL(url)
  urls.clear()
  return n
}

/** Short-lived URL for a one-off download; revoked automatically. */
export function withTempUrl(blob: Blob, fn: (url: string) => void, ttlMs = 60_000): void {
  const key = `tmp:${crypto.randomUUID()}`
  const url = objectUrlFor(key, blob)
  fn(url)
  setTimeout(() => revokeObjectUrl(key), ttlMs)
}

export const objectUrlCount = (): number => urls.size
