// Dependency-free icon generator: rasterises the Connect mark with signed
// distance functions + 4x4 supersampling and writes PNGs with node:zlib.
// Run: npm run icons
import { writeFileSync, mkdirSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'public')
mkdirSync(out, { recursive: true })

const BG = [0x1a, 0x73, 0xe8] // brand blue (maskable bleed)
const PANEL = [0x1a, 0x73, 0xe8] // tile
const EDGE = [0x1a, 0x73, 0xe8]
const CYAN = [0xff, 0xff, 0xff] // mark (white on blue)

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc32 = (buf) => {
  let c = 0xffffffff
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const chunk = (type, data) => {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}
const encodePng = (size, rgba) => {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const raw = Buffer.alloc((size * 4 + 1) * size)
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4)
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const sdRoundRect = (px, py, cx, cy, hw, hh, r) => {
  const qx = Math.abs(px - cx) - hw + r
  const qy = Math.abs(py - cy) - hh + r
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r
}
const sdCircle = (px, py, cx, cy, r) => Math.hypot(px - cx, py - cy) - r
const sdSegment = (px, py, ax, ay, bx, by) => {
  const pax = px - ax, pay = py - ay, bax = bx - ax, bay = by - ay
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)))
  return Math.hypot(pax - bax * h, pay - bay * h)
}

// Sample colour at unit coords (0..1). `full` = maskable (bleed to edges).
const sample = (x, y, full) => {
  const scale = full ? 0.78 : 1
  // map into the mark's local space
  const u = 0.5 + (x - 0.5) / scale
  const v = 0.5 + (y - 0.5) / scale
  let col = null
  if (full) col = BG
  const tile = sdRoundRect(u, v, 0.5, 0.5, 0.46, 0.46, 0.15)
  if (tile <= 0) col = tile > -0.012 ? EDGE : PANEL
  else if (!full) return null
  // nodes + link
  const left = sdCircle(u, v, 0.33, 0.5, 0.095)
  const rightRing = Math.abs(sdCircle(u, v, 0.67, 0.5, 0.082)) - 0.026
  const link = sdSegment(u, v, 0.4, 0.5, 0.56, 0.5) - 0.024
  if (left <= 0 || rightRing <= 0 || link <= 0) col = CYAN
  return col
}

const render = (size, full) => {
  const buf = Buffer.alloc(size * size * 4)
  const ss = 4
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const c = sample((x + (sx + 0.5) / ss) / size, (y + (sy + 0.5) / ss) / size, full)
          if (c) { r += c[0]; g += c[1]; b += c[2]; a += 1 }
        }
      }
      const i = (y * size + x) * 4
      const n = ss * ss
      if (a) { buf[i] = r / a; buf[i + 1] = g / a; buf[i + 2] = b / a }
      buf[i + 3] = Math.round((a / n) * 255)
    }
  }
  return encodePng(size, buf)
}

writeFileSync(join(out, 'pwa-192.png'), render(192, false))
writeFileSync(join(out, 'pwa-512.png'), render(512, false))
writeFileSync(join(out, 'pwa-maskable-512.png'), render(512, true))
writeFileSync(join(out, 'apple-touch-icon.png'), render(180, true))
writeFileSync(
  join(out, 'favicon.svg'),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="18" fill="#1a73e8"/>
  <circle cx="21.1" cy="32" r="6.1" fill="#fff"/>
  <circle cx="42.9" cy="32" r="5.25" fill="none" stroke="#fff" stroke-width="3.3"/>
  <line x1="25.6" y1="32" x2="35.8" y2="32" stroke="#fff" stroke-width="3.1" stroke-linecap="round"/>
</svg>
`,
)
console.log('icons written to public/')
