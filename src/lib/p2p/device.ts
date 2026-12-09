export type DeviceKind = 'windows' | 'android' | 'ios' | 'mac' | 'linux' | 'chromeos' | 'unknown'

export interface DeviceInfo {
  kind: DeviceKind
  os: string
  browser: string
  mobile: boolean
  /** Default human label, e.g. "Windows PC" / "Android". */
  label: string
}

interface UADataLike {
  platform?: string
  mobile?: boolean
  brands?: { brand: string; version: string }[]
}

export function detectDevice(): DeviceInfo {
  const ua = navigator.userAgent
  const uad = (navigator as Navigator & { userAgentData?: UADataLike }).userAgentData
  const platform = (uad?.platform ?? '').toLowerCase()

  let kind: DeviceKind = 'unknown'
  if (/android/i.test(ua) || platform === 'android') kind = 'android'
  else if (/iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) kind = 'ios'
  else if (/windows/i.test(ua) || platform === 'windows') kind = 'windows'
  else if (/cros/i.test(ua) || platform === 'chrome os') kind = 'chromeos'
  else if (/macintosh|mac os x/i.test(ua) || platform === 'macos') kind = 'mac'
  else if (/linux/i.test(ua) || platform === 'linux') kind = 'linux'

  let browser = 'Browser'
  if (/samsungbrowser/i.test(ua)) browser = 'Samsung Internet'
  else if (/edg\//i.test(ua)) browser = 'Edge'
  else if (/opr\//i.test(ua)) browser = 'Opera'
  else if (/firefox|fxios/i.test(ua)) browser = 'Firefox'
  else if (uad?.brands?.some((b) => /brave/i.test(b.brand))) browser = 'Brave'
  else if (/chrome|crios/i.test(ua)) browser = 'Chrome'
  else if (/safari/i.test(ua)) browser = 'Safari'

  const mobile = uad?.mobile ?? /mobi|android|iphone|ipad/i.test(ua)
  const os: Record<DeviceKind, string> = {
    windows: 'Windows',
    android: 'Android',
    ios: /ipad/i.test(ua) ? 'iPadOS' : 'iOS',
    mac: 'macOS',
    linux: 'Linux',
    chromeos: 'ChromeOS',
    unknown: 'Device',
  }
  const labels: Record<DeviceKind, string> = {
    windows: 'Windows PC',
    android: mobile ? 'Android' : 'Android tablet',
    ios: /ipad/i.test(ua) ? 'iPad' : 'iPhone',
    mac: 'Mac',
    linux: 'Linux PC',
    chromeos: 'Chromebook',
    unknown: 'Device',
  }
  return { kind, os: os[kind], browser, mobile, label: labels[kind] }
}

const NICK_KEY = 'cb.nickname'

/** Nickname is a device preference (not session data), so it lives in localStorage. */
export function loadNickname(): string {
  try {
    return localStorage.getItem(NICK_KEY)?.slice(0, 32) ?? ''
  } catch {
    return ''
  }
}

export function saveNickname(nick: string): void {
  try {
    const v = nick.trim().slice(0, 32)
    if (v) localStorage.setItem(NICK_KEY, v)
    else localStorage.removeItem(NICK_KEY)
  } catch {
    /* ignore */
  }
}
