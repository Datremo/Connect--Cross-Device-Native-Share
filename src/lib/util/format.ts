const UNITS = ['B', 'KB', 'MB', 'GB', 'TB']
const NBSP = ' '
const nf = (digits: number) => new Intl.NumberFormat(undefined, { maximumFractionDigits: digits, minimumFractionDigits: digits })
const NF = [nf(0), nf(1), nf(2)] as const
const COUNT = new Intl.NumberFormat()

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '–'
  if (n < 1024) return `${n}${NBSP}B`
  let v = n
  let u = 0
  while (v >= 1024 && u < UNITS.length - 1) {
    v /= 1024
    u++
  }
  return `${NF[v >= 100 ? 0 : v >= 10 ? 1 : 2].format(v)}${NBSP}${UNITS[u]}`
}

export function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export function formatRelative(ts: number, now = Date.now()): string {
  const s = Math.round((now - ts) / 1000)
  if (s < 10) return 'just now'
  if (s < 60) return `${s}s ago`
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m ago`
  return formatTime(ts)
}

export function pluralize(n: number, one: string, many = `${one}s`): string {
  return `${COUNT.format(n)}${NBSP}${n === 1 ? one : many}`
}
