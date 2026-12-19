/**
 * One-tap actions read from a text item: call or WhatsApp a phone number, copy a one-time
 * code, write an email, open an address in Maps. Purely local pattern matching; nothing
 * is looked up or sent anywhere until the user taps an action.
 */

export type QuickAction =
  | { kind: 'code'; label: string; value: string }
  | { kind: 'link'; label: string; href: string; icon: 'phone' | 'whatsapp' | 'mail' | 'map' }

const OTP_ALONE = /^\s*(\d{4,8})\s*$/
const OTP_IN_TEXT = /\b(?:code|otp|pin|passcode|verification)\b[^\d]{0,24}(\d{4,8})\b/i
const PHONE = /(?:^|[^\d+])(\+?\d[\d\s().-]{7,17}\d)(?!\d)/
const EMAIL = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i
const STREET =
  /\b\d{1,5}[A-Za-z]?\s+[^,\n]{2,40}\b(street|st|road|rd|avenue|ave|lane|ln|drive|dr|boulevard|blvd|way|nagar|marg|colony|sector|block|plaza|square|sq)\b/i
const PIN_ZIP = /\b\d{5,6}\b/

export function quickActions(raw: string): QuickAction[] {
  const text = raw.trim()
  if (!text || text.length > 600) return []
  const out: QuickAction[] = []

  const otp = OTP_ALONE.exec(text)?.[1] ?? OTP_IN_TEXT.exec(text)?.[1]
  if (otp) out.push({ kind: 'code', label: `Copy code ${otp}`, value: otp })

  const phoneMatch = !OTP_ALONE.test(text) ? PHONE.exec(text)?.[1] : undefined
  const digits = phoneMatch?.replace(/[^\d+]/g, '') ?? ''
  if (phoneMatch && digits.replace('+', '').length >= 8 && digits.replace('+', '').length <= 15 && digits !== otp) {
    out.push({ kind: 'link', label: 'Call', href: `tel:${digits}`, icon: 'phone' })
    out.push({ kind: 'link', label: 'WhatsApp', href: `https://wa.me/${digits.replace('+', '')}`, icon: 'whatsapp' })
  }

  const email = EMAIL.exec(text)?.[0]
  if (email) out.push({ kind: 'link', label: 'Email', href: `mailto:${email}`, icon: 'mail' })

  const singleBlock = text.split('\n').length <= 4
  if (singleBlock && !email && (STREET.test(text) || (text.includes(',') && PIN_ZIP.test(text) && /[a-z]{3}/i.test(text)))) {
    out.push({ kind: 'link', label: 'Maps', href: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(text.replace(/\s+/g, ' '))}`, icon: 'map' })
  }
  return out.slice(0, 3)
}
