/**
 * Turns pastes, drops and picker selections into a normalised description:
 * loose files, folders (with relative paths), and text.
 */
export interface FolderFile {
  /** Path relative to the folder root, '/'-separated, e.g. "sub/a.jpg". */
  path: string
  file: File
}

export interface IngestedFolder {
  name: string
  files: FolderFile[]
}

export interface Ingested {
  files: File[]
  folders: IngestedFolder[]
  text?: string
}

const JUNK = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini'])
const isJunk = (name: string) => JUNK.has(name)

/* ---------- drag & drop ---------- */

/**
 * Must be called synchronously inside the drop handler: DataTransferItem
 * entries are only valid during the event dispatch.
 */
export function snapshotDrop(dt: DataTransfer): () => Promise<Ingested> {
  const entries: FileSystemEntry[] = []
  const plainFiles: File[] = []
  const items = dt.items ? Array.from(dt.items) : []
  if (items.length && typeof items[0]?.webkitGetAsEntry === 'function') {
    for (const it of items) {
      if (it.kind !== 'file') continue
      const entry = it.webkitGetAsEntry()
      if (entry) entries.push(entry)
      else {
        const f = it.getAsFile()
        if (f) plainFiles.push(f)
      }
    }
  } else {
    plainFiles.push(...Array.from(dt.files))
  }
  const noFiles = !entries.length && !plainFiles.length
  // a link or text dragged from another tab: the URL list first (browsers put the page
  // title in text/plain for some drags), then plain text
  const uri = noFiles ? firstUri(dt.getData('text/uri-list')) : undefined
  const plain = noFiles ? dt.getData('text/plain') || undefined : undefined
  // an image dragged from another page arrives as markup when the browser gives no file
  const imgSrc = noFiles ? imageSrc(dt.getData('text/html')) : undefined
  const text = plain && /^https?:\/\//i.test(plain.trim()) ? plain : (uri ?? plain)

  return async () => {
    if (noFiles && imgSrc && (!text || text === imgSrc)) {
      const img = await fetchImage(imgSrc)
      if (img) return { files: [img], folders: [], text: undefined }
    }
    const out: Ingested = { files: [...plainFiles], folders: [], text }
    for (const entry of entries) {
      if (entry.isDirectory) {
        const files: FolderFile[] = []
        await walk(entry as FileSystemDirectoryEntry, '', files)
        out.folders.push({ name: entry.name, files })
      } else if (entry.isFile && !isJunk(entry.name)) {
        out.files.push(await entryFile(entry as FileSystemFileEntry))
      }
    }
    return out
  }
}

function firstUri(list: string): string | undefined {
  return list
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#'))
}

function imageSrc(html: string): string | undefined {
  if (!html) return undefined
  const m = /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i.exec(html)
  const src = m?.[1]?.replace(/&amp;/g, '&')
  return src && /^(https?:|data:image\/)/i.test(src) ? src : undefined
}

/**
 * Turns an image dragged from another page into a file. Only works when that site allows
 * cross-origin reads (or for data: URLs); otherwise the caller sends the link instead.
 */
async function fetchImage(src: string): Promise<File | null> {
  try {
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), 8_000)
    const res = await fetch(src, { signal: ctrl.signal, credentials: 'omit', referrerPolicy: 'no-referrer' }).finally(() => clearTimeout(t))
    if (!res.ok) return null
    const blob = await res.blob()
    if (!blob.type.startsWith('image/') || blob.size > 64 * 1024 * 1024) return null
    const ext = blob.type.split('/')[1]?.split('+')[0] || 'png'
    const base = src.startsWith('data:') ? 'image' : decodeURIComponent(new URL(src).pathname.split('/').pop() || 'image').replace(/\.[a-z0-9]+$/i, '')
    return new File([blob], `${base.slice(0, 80) || 'image'}.${ext}`, { type: blob.type })
  } catch {
    return null
  }
}

const entryFile = (e: FileSystemFileEntry) => new Promise<File>((res, rej) => e.file(res, rej))

function readBatch(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((res, rej) => reader.readEntries(res, rej))
}

async function walk(dir: FileSystemDirectoryEntry, prefix: string, out: FolderFile[]): Promise<void> {
  const reader = dir.createReader()
  // readEntries returns at most ~100 entries per call: loop until empty
  for (;;) {
    const batch = await readBatch(reader)
    if (!batch.length) break
    for (const e of batch) {
      const path = prefix ? `${prefix}/${e.name}` : e.name
      if (e.isDirectory) await walk(e as FileSystemDirectoryEntry, path, out)
      else if (e.isFile && !isJunk(e.name)) out.push({ path, file: await entryFile(e as FileSystemFileEntry) })
    }
  }
}

/* ---------- <input webkitdirectory> ---------- */

export function fromDirectoryInput(list: FileList | File[]): Ingested {
  const byRoot = new Map<string, FolderFile[]>()
  const loose: File[] = []
  for (const file of Array.from(list)) {
    const rel = file.webkitRelativePath
    if (!rel || !rel.includes('/')) {
      // some Android pickers return flat files without relative paths
      if (!isJunk(file.name)) loose.push(file)
      continue
    }
    const [root, ...rest] = rel.split('/')
    if (!root || isJunk(file.name)) continue
    let arr = byRoot.get(root)
    if (!arr) byRoot.set(root, (arr = []))
    arr.push({ path: rest.join('/'), file })
  }
  return { files: loose, folders: [...byRoot].map(([name, files]) => ({ name, files })) }
}

/* ---------- paste ---------- */

export function fromClipboardEvent(e: ClipboardEvent): Ingested {
  const dt = e.clipboardData
  if (!dt) return { files: [], folders: [] }
  const files = Array.from(dt.files)
  const text = files.length ? undefined : dt.getData('text/plain') || undefined
  return { files: files.map(nameClipboardFile), folders: [], text }
}

/** Clipboard screenshots arrive as "image.png"; give them a timestamped name. */
export function nameClipboardFile(f: File): File {
  if (f.name && f.name !== 'image.png' && f.name !== 'blob') return f
  const ext = (f.type.split('/')[1] ?? 'bin').replace('jpeg', 'jpg').replace(/\+.*$/, '')
  const ts = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)
  return new File([f], `screenshot-${ts}.${ext}`, { type: f.type, lastModified: Date.now() })
}

export const isEmptyIngest = (i: Ingested): boolean =>
  !i.files.length && !i.folders.some((f) => f.files.length) && !i.text?.trim()

export const supportsDirectoryPicker = (): boolean => {
  const input = document.createElement('input')
  return 'webkitdirectory' in input
}
