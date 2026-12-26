/**
 * A folder as one ZIP file that never exists anywhere: every byte range is produced on
 * demand from the original files. A big folder (or one with thousands of files) is sent as
 * this single file, so it streams from the sender's disk to the receiver's like any large
 * file: nothing is copied into browser storage or held in memory, and the item describes
 * one file instead of tens of thousands.
 *
 * Entries are stored, not compressed, so the exact size is known before anything is read
 * (the fast lane compresses in transit instead). Checksums follow each file in a data
 * descriptor, computed while its bytes pass through. ZIP64 is used where it is needed.
 *
 * A file that can't be read (locked, deleted or changed since it was picked) is left out:
 * its place is filled with zeros nothing points to, and the archive's comment, padded to
 * keep the promised size, names it.
 */
export interface ZipSource {
  /** full path inside the archive, '/'-separated */
  path: string
  file: File
}

type Bytes = Uint8Array<ArrayBuffer>
const U32 = 0xffffffff
const te = new TextEncoder()

const CRC = (() => {
  const t = new Uint32Array(1024)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  for (let n = 0; n < 256; n++) for (let k = 1; k < 4; k++) t[k * 256 + n] = (t[(k - 1) * 256 + n]! >>> 8) ^ t[t[(k - 1) * 256 + n]! & 255]!
  return t
})()

/** Continues a CRC-32 (start with 0) over `b`, four bytes at a time. */
export function crc32(crc: number, b: Uint8Array): number {
  let c = ~crc
  let i = 0
  const n = b.length - 3
  for (; i < n; i += 4) {
    c ^= b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16) | (b[i + 3]! << 24)
    c = CRC[768 + (c & 255)]! ^ CRC[512 + ((c >>> 8) & 255)]! ^ CRC[256 + ((c >>> 16) & 255)]! ^ CRC[c >>> 24]!
  }
  for (; i < b.length; i++) c = CRC[(c ^ b[i]!) & 255]! ^ (c >>> 8)
  return ~c >>> 0
}

function dosTime(ms: number): [time: number, date: number] {
  const d = new Date(ms)
  const y = d.getFullYear()
  if (!(y >= 1980 && y <= 2107)) return [0, 0x21]
  return [(d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()]
}

const u64 = (v: DataView, at: number, n: number) => {
  v.setUint32(at, n >>> 0, true)
  v.setUint32(at + 4, Math.floor(n / 2 ** 32), true)
}

const enum State {
  Open,
  Done,
  Skipped,
}

export class FolderZip {
  readonly size: number
  readonly fileCount: number
  private readonly names: Bytes[]
  /** where each entry's local header starts; one extra slot = start of the central directory */
  private readonly at: Float64Array
  private readonly tailSize: number
  /** the archive needs ZIP64 end records (decided once, so the size never changes) */
  private readonly wide: boolean
  private readonly crc: Uint32Array
  private readonly crcPos: Float64Array
  private readonly state: Uint8Array
  private tail: Bytes | null = null
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly files: ZipSource[],
    /** called once per file that had to be left out */
    private readonly onSkip: (path: string) => void = () => undefined,
  ) {
    const n = files.length
    this.fileCount = n
    this.names = files.map((f) => te.encode(f.path))
    this.at = new Float64Array(n + 1)
    this.crc = new Uint32Array(n)
    this.crcPos = new Float64Array(n)
    this.state = new Uint8Array(n)
    let off = 0
    let central = 0
    for (let i = 0; i < n; i++) {
      this.at[i] = off
      if (!files[i]!.file.size) this.state[i] = State.Done
      central += this.centralSize(i)
      off += this.headSize(i) + files[i]!.file.size + this.descSize(i)
    }
    this.at[n] = off
    this.wide = n >= 0xffff || off >= U32 || central >= U32
    this.tailSize = central + (this.wide ? 76 : 0) + 22
    this.size = off + this.tailSize
  }

  private big = (i: number): boolean => this.files[i]!.file.size >= U32
  private headSize = (i: number): number => 30 + this.names[i]!.length + (this.big(i) ? 20 : 0)
  private descSize = (i: number): number => (this.big(i) ? 24 : 16)
  private farOrBig = (i: number): boolean => this.big(i) || this.at[i]! >= U32
  private centralSize = (i: number): number => 46 + this.names[i]!.length + (this.farOrBig(i) ? 28 : 0)

  /** Bytes `from … to` of the archive. Reads overlap; checksums are computed in call order. */
  read(from: number, to: number): Promise<Bytes> {
    const io = this.load(from, to)
    io.catch(() => undefined)
    const p = this.queue.then(() => io).then((segs) => this.build(from, to, segs))
    this.queue = p.catch(() => undefined)
    return p
  }

  /** index of the entry that contains `pos` (binary search) */
  private entryAt(pos: number): number {
    let lo = 0
    let hi = this.files.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (this.at[mid]! <= pos) lo = mid
      else hi = mid - 1
    }
    return lo
  }

  /** File bytes inside the range: one combined read, since each read costs a fixed round trip. */
  private async load(from: number, to: number): Promise<{ i: number; a: number; b: number; data: Uint8Array | null }[]> {
    const segs: { i: number; a: number; b: number; data: Uint8Array | null }[] = []
    if (this.files.length) {
      for (let i = this.entryAt(from); i < this.files.length && this.at[i]! < to; i++) {
        const start = this.at[i]! + this.headSize(i)
        const a = Math.max(0, from - start)
        const b = Math.min(this.files[i]!.file.size, to - start)
        if (b > a) segs.push({ i, a, b, data: null })
      }
    }
    if (!segs.length) return segs
    const part = (s: { i: number; a: number; b: number }) => this.files[s.i]!.file.slice(s.a, s.b)
    try {
      const all = new Uint8Array(await new Blob(segs.map(part)).arrayBuffer())
      let off = 0
      for (const s of segs) {
        s.data = all.subarray(off, off + s.b - s.a)
        off += s.b - s.a
      }
      if (off !== all.length) throw new Error('short read')
    } catch {
      // one bad file fails the combined read: read them one by one to find it
      for (const s of segs) {
        s.data = await part(s)
          .arrayBuffer()
          .then((b) => (b.byteLength === s.b - s.a ? new Uint8Array(b) : null))
          .catch(() => null)
      }
    }
    return segs
  }

  private async build(from: number, to: number, segs: { i: number; a: number; b: number; data: Uint8Array | null }[]): Promise<Bytes> {
    const out = new Uint8Array(to - from)
    const put = (bytes: Uint8Array, at: number) => {
      const a = Math.max(0, from - at)
      const b = Math.min(bytes.length, to - at)
      if (b > a) out.set(bytes.subarray(a, b), at + a - from)
    }
    for (const s of segs) {
      if (this.state[s.i] === State.Skipped) continue
      if (!s.data) {
        this.skip(s.i)
        continue
      }
      put(s.data, this.at[s.i]! + this.headSize(s.i) + s.a)
      if (this.state[s.i] === State.Open && s.a === this.crcPos[s.i]) {
        this.crc[s.i] = crc32(this.crc[s.i]!, s.data)
        this.crcPos[s.i] = s.b
        if (s.b === this.files[s.i]!.file.size) this.state[s.i] = State.Done
      }
    }
    if (this.files.length) {
      for (let i = this.entryAt(from); i < this.files.length && this.at[i]! < to; i++) {
        put(this.head(i), this.at[i]!)
        const desc = this.at[i + 1]! - this.descSize(i)
        if (desc < to && this.at[i + 1]! > from) put(await this.descriptor(i), desc)
      }
    }
    const cd = this.at[this.files.length]!
    if (to > cd) put(await this.buildTail(), cd)
    return out
  }

  private skip(i: number): void {
    // it was already sent whole once: the archive can't change under a second receiver
    if (this.state[i] === State.Done) throw new Error(`“${this.files[i]!.path}” changed while sending. Send the folder again.`)
    this.state[i] = State.Skipped
    this.onSkip(this.files[i]!.path)
  }

  /** The checksum is ready when the file was read in order; after a resume it is read again. */
  private async settle(i: number): Promise<void> {
    if (this.state[i] !== State.Open) return
    const { file } = this.files[i]!
    let crc = 0
    try {
      for (let at = 0; at < file.size; at += 4 << 20) {
        const b = new Uint8Array(await file.slice(at, Math.min(file.size, at + (4 << 20))).arrayBuffer())
        crc = crc32(crc, b)
      }
    } catch {
      return this.skip(i)
    }
    this.crc[i] = crc
    this.state[i] = State.Done
  }

  private head(i: number): Bytes {
    const name = this.names[i]!
    const { size, lastModified } = this.files[i]!.file
    const big = this.big(i)
    const b = new Uint8Array(this.headSize(i))
    const v = new DataView(b.buffer)
    const [time, date] = dosTime(lastModified)
    v.setUint32(0, 0x04034b50, true)
    v.setUint16(4, big ? 45 : 20, true)
    v.setUint16(6, 0x0808, true) // checksum follows the data; UTF-8 names
    v.setUint16(10, time, true)
    v.setUint16(12, date, true)
    v.setUint32(18, big ? U32 : size, true)
    v.setUint32(22, big ? U32 : size, true)
    v.setUint16(26, name.length, true)
    v.setUint16(28, big ? 20 : 0, true)
    b.set(name, 30)
    if (big) {
      const x = 30 + name.length
      v.setUint16(x, 1, true)
      v.setUint16(x + 2, 16, true)
      u64(v, x + 4, size)
      u64(v, x + 12, size)
    }
    return b
  }

  private async descriptor(i: number): Promise<Bytes> {
    await this.settle(i)
    const b = new Uint8Array(this.descSize(i))
    if (this.state[i] === State.Skipped) return b
    const v = new DataView(b.buffer)
    const { size } = this.files[i]!.file
    v.setUint32(0, 0x08074b50, true)
    v.setUint32(4, this.crc[i]!, true)
    if (this.big(i)) {
      u64(v, 8, size)
      u64(v, 16, size)
    } else {
      v.setUint32(8, size, true)
      v.setUint32(12, size, true)
    }
    return b
  }

  /** Central directory and end records, always `tailSize` bytes. */
  private async buildTail(): Promise<Bytes> {
    if (this.tail) return this.tail
    const n = this.files.length
    for (let i = 0; i < n; i++) await this.settle(i)
    const b = new Uint8Array(this.tailSize)
    const v = new DataView(b.buffer)
    let p = 0
    let count = 0
    const missing: string[] = []
    for (let i = 0; i < n; i++) {
      if (this.state[i] === State.Skipped) {
        missing.push(this.files[i]!.path)
        continue
      }
      const name = this.names[i]!
      const { size, lastModified } = this.files[i]!.file
      const wide = this.farOrBig(i)
      const [time, date] = dosTime(lastModified)
      v.setUint32(p, 0x02014b50, true)
      v.setUint16(p + 4, 45, true)
      v.setUint16(p + 6, wide ? 45 : 20, true)
      v.setUint16(p + 8, 0x0808, true)
      v.setUint16(p + 12, time, true)
      v.setUint16(p + 14, date, true)
      v.setUint32(p + 16, this.crc[i]!, true)
      v.setUint32(p + 20, wide ? U32 : size, true)
      v.setUint32(p + 24, wide ? U32 : size, true)
      v.setUint16(p + 28, name.length, true)
      v.setUint16(p + 30, wide ? 28 : 0, true)
      v.setUint32(p + 38, 0x20, true)
      v.setUint32(p + 42, wide ? U32 : this.at[i]!, true)
      b.set(name, p + 46)
      if (wide) {
        const x = p + 46 + name.length
        v.setUint16(x, 1, true)
        v.setUint16(x + 2, 24, true)
        u64(v, x + 4, size)
        u64(v, x + 12, size)
        u64(v, x + 20, this.at[i]!)
      }
      p += this.centralSize(i)
      count++
    }
    const cdAt = this.at[n]!
    const cdSize = p
    if (this.wide) {
      v.setUint32(p, 0x06064b50, true)
      u64(v, p + 4, 44)
      v.setUint16(p + 12, 45, true)
      v.setUint16(p + 14, 45, true)
      u64(v, p + 24, count)
      u64(v, p + 32, count)
      u64(v, p + 40, cdSize)
      u64(v, p + 48, cdAt)
      v.setUint32(p + 56, 0x07064b50, true)
      u64(v, p + 64, cdAt + cdSize)
      v.setUint32(p + 72, 1, true)
      p += 76
    }
    v.setUint32(p, 0x06054b50, true)
    v.setUint16(p + 8, Math.min(count, 0xffff), true)
    v.setUint16(p + 10, Math.min(count, 0xffff), true)
    v.setUint32(p + 12, Math.min(cdSize, U32), true)
    v.setUint32(p + 16, Math.min(cdAt, U32), true)
    const pad = this.tailSize - p - 22
    if (pad > 0xffff) throw new Error('Too many files in this folder could not be read. Close the apps using them and send it again.')
    v.setUint16(p + 20, pad, true)
    if (pad) {
      b.fill(0x20, p + 22)
      b.set(te.encode(`Not included (could not be read): ${missing.join(', ')}`).subarray(0, pad), p + 22)
    }
    return (this.tail = b)
  }
}
