/**
 * Text carried inside a link's #fragment (never sent to any server), so a phone that scans
 * Connect's QR opens a page with one Copy button instead of a web search.
 */
const PREFIX = '#copy='

/**
 * The address other phones can open: VITE_PUBLIC_URL when set (the deployed app), else this
 * page's own origin. `localhost` only means "this computer", so a phone can't open it.
 */
export function publicOrigin(): string {
  const env = (import.meta.env.VITE_PUBLIC_URL as string | undefined)?.trim().replace(/\/+$/, '')
  return env || window.location.origin
}

export const isLocalOnly = (origin = publicOrigin()): boolean => /^https?:\/\/(localhost|127\.|\[::1\]|[^/]*\.localhost)(:|\/|$)/i.test(origin)

export function copyLinkFor(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  const b64 = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `${publicOrigin()}/${PREFIX}${b64}`
}

/** Reads and strips a #copy= fragment; null when the page was not opened from such a link. */
export function takeCopyText(): string | null {
  const hash = window.location.hash
  if (!hash.startsWith(PREFIX)) return null
  // out of the address bar and history first, also when it can't be decoded
  history.replaceState(null, '', window.location.pathname + window.location.search)
  try {
    const b64 = hash.slice(PREFIX.length).replace(/-/g, '+').replace(/_/g, '/')
    const bin = atob(b64)
    const text = new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)))
    return text
  } catch {
    return null
  }
}
