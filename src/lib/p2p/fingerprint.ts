import { APP_ID, PBKDF2_ITERATIONS } from '../config'

/**
 * Safety fingerprint: 4 symbols + 4 hex characters derived from the Session ID and
 * passcode. Devices that joined with exactly the same credentials (and therefore
 * share the same encrypted signalling key) show the same fingerprint.
 *
 * PBKDF2-SHA256 (600k iterations, domain-separated salt) keeps the short public code
 * from becoming a cheap oracle for brute-forcing the passcode. Only 40 bits are shown (4 × 6-bit symbols + 16-bit code).
 */

export const SYMBOLS: readonly (readonly [string, string])[] = [
  ['🐶', 'dog'], ['🐱', 'cat'], ['🐭', 'mouse'], ['🐹', 'hamster'], ['🐰', 'rabbit'], ['🦊', 'fox'], ['🐻', 'bear'], ['🐼', 'panda'],
  ['🐨', 'koala'], ['🐯', 'tiger'], ['🦁', 'lion'], ['🐮', 'cow'], ['🐷', 'pig'], ['🐸', 'frog'], ['🐵', 'monkey'], ['🐔', 'chicken'],
  ['🐧', 'penguin'], ['🐦', 'bird'], ['🦆', 'duck'], ['🦉', 'owl'], ['🐴', 'horse'], ['🦄', 'unicorn'], ['🐝', 'bee'], ['🦋', 'butterfly'],
  ['🐌', 'snail'], ['🐞', 'ladybug'], ['🐢', 'turtle'], ['🐍', 'snake'], ['🐙', 'octopus'], ['🦀', 'crab'], ['🐬', 'dolphin'], ['🐳', 'whale'],
  ['🌵', 'cactus'], ['🌲', 'tree'], ['🌴', 'palm'], ['🍀', 'clover'], ['🍁', 'leaf'], ['🌻', 'sunflower'], ['🌹', 'rose'], ['🍄', 'mushroom'],
  ['🌙', 'moon'], ['⭐', 'star'], ['🔥', 'fire'], ['🌈', 'rainbow'], ['🍩', 'donut'], ['⚡', 'lightning'], ['🍎', 'apple'], ['🍋', 'lemon'],
  ['🍉', 'watermelon'], ['🍇', 'grapes'], ['🍓', 'strawberry'], ['🍒', 'cherries'], ['🥕', 'carrot'], ['🌽', 'corn'], ['🎈', 'balloon'], ['🎁', 'gift'],
  ['🔑', 'key'], ['⚓', 'anchor'], ['🚀', 'rocket'], ['🚲', 'bicycle'], ['⛵', 'sailboat'], ['🎸', 'guitar'], ['🔔', 'bell'], ['💎', 'gem'],
]

export interface Fingerprint {
  symbols: string[]
  names: string[]
  code: string
}

export async function safetyFingerprint(room: string, passcode: string): Promise<Fingerprint> {
  const enc = new TextEncoder()
  const base = await crypto.subtle.importKey('raw', enc.encode(passcode), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(`${APP_ID}|safety-fingerprint|v1|${room}`), iterations: PBKDF2_ITERATIONS },
    base,
    48,
  )
  const b = new Uint8Array(bits)
  const picks = [0, 1, 2, 3].map((i) => SYMBOLS[b[i]! & 63]!)
  const code = Array.from(b.subarray(4, 6), (x) => x.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()
  return { symbols: picks.map((p) => p[0]), names: picks.map((p) => p[1]), code }
}
