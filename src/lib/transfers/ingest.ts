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
  /** photos referenced by copied / dropped web content; resolvePhotos() turns them into files */
  photos?: string[]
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
      // the File itself for anything but a folder: an image dragged out of a web page is a
      // temporary file whose entry can no longer be read once the drop is over
      const f = entry?.isDirectory ? null : it.getAsFile()
      if (f) {
        if (!isJunk(f.name)) plainFiles.push(f)
      } else if (entry) entries.push(entry)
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
  const photos = noFiles ? photosIn(dt.getData('text/html')).urls : []
  const text = plain && isLink(plain) ? plain : (uri ?? plain)

  return async () => {
    // a dragged photo (often wrapped in a link): the photo itself, or its link if that fails
    if (photos.length === 1 && (!text || isLink(text))) return { files: [], folders: [], text, photos }
    const out: Ingested = { files: [...plainFiles], folders: [], text }
    let failed = 0
    for (const entry of entries) {
      try {
        if (entry.isDirectory) {
          const files: FolderFile[] = []
          await walk(entry as FileSystemDirectoryEntry, '', files)
          out.folders.push({ name: entry.name, files })
        } else if (entry.isFile && !isJunk(entry.name)) {
          out.files.push(await entryFile(entry as FileSystemFileEntry))
        }
      } catch {
        failed++ // one unreadable entry must not lose the rest of the drop
      }
    }
    if (failed && isEmptyIngest(out)) throw new Error('unreadable drop')
    return out
  }
}

const isLink = (t: string): boolean => /^https?:\/\/\S+$/i.test(t.trim())

function firstUri(list: string): string | undefined {
  return list
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#'))
}

/** Most photos taken from one copied selection. */
const MAX_PHOTOS = 20
/** A copied selection with more visible text than this is an article: only its text is sent. */
const CAPTION_MAX = 280

/** Photos and visible text inside copied HTML. Parsed inertly: nothing loads and no script runs. */
function photosIn(html: string): { urls: string[]; text: string } {
  if (!html) return { urls: [], text: '' }
  const doc = new DOMParser().parseFromString(html, 'text/html')
  for (const el of doc.querySelectorAll('script,style,noscript')) el.remove()
  const urls = new Set<string>()
  for (const img of doc.querySelectorAll('img')) {
    // icons, avatars and tracking pixels
    const w = Number(img.getAttribute('width') ?? NaN)
    const h = Number(img.getAttribute('height') ?? NaN)
    if (w < 64 || h < 64) continue
    // lazy-loading pages keep a tiny placeholder in src and the photo in data-src
    const src = [img.getAttribute('src'), img.getAttribute('data-src')]
      .map((s) => (s ?? '').trim().replace(/^\/\//, 'https://'))
      .find((s) => /^https?:/i.test(s) || (/^data:image\//i.test(s) && s.length > 2_000))
    if (src) urls.add(src)
    if (urls.size >= MAX_PHOTOS) break
  }
  return { urls: [...urls], text: (doc.body.textContent ?? '').trim() }
}

/**
 * Downloads the photos of copied / dropped web content. Sites that don't let other pages
 * read their images can't be fetched: those photos are sent as links, and `blocked` says so.
 */
export async function resolvePhotos(ing: Ingested): Promise<Ingested & { blocked?: number }> {
  if (!ing.photos?.length) return ing
  const got = await Promise.all(ing.photos.map(fetchImage))
  const files = got.filter((f): f is File => !!f)
  const links = ing.photos.filter((u, i) => !got[i] && /^https?:/i.test(u))
  // a photo wrapped in a link: the page address is only useful when the photo itself is missing
  const caption = ing.text && !isLink(ing.text) ? ing.text : undefined
  const text = [caption, ...links].filter(Boolean).join('\n') || (files.length ? undefined : ing.text)
  return { files: [...ing.files, ...files], folders: ing.folders, text, ...(links.length ? { blocked: links.length } : {}) }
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
    return new File([blob], `${photoName(src) ?? 'photo'}.${extOf(blob.type)}`, { type: blob.type })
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
    const at = (e: FileSystemEntry) => (prefix ? `${prefix}/${e.name}` : e.name)
    // a codebase has tens of thousands of files: open each batch together, not one by one
    const files = await Promise.all(
      batch.map((e) => (e.isFile && !isJunk(e.name) ? entryFile(e as FileSystemFileEntry).then((file) => ({ path: at(e), file }), () => null) : null)),
    )
    for (const f of files) if (f) out.push(f)
    for (const e of batch) if (e.isDirectory) await walk(e as FileSystemDirectoryEntry, at(e), out)
  }
}

/* ---------- folders a tool can recreate ---------- */

/** Downloaded or generated by tools, never written by hand. Names that can also be real content (build, dist, target) are not here. */
const REBUILDABLE = new Set(['node_modules', '.next', '.nuxt', '.turbo', '.parcel-cache', '.gradle', '.venv', 'venv', '__pycache__', '.pytest_cache', '.mypy_cache'])

export interface SkipOffer {
  names: string[]
  files: number
  bytes: number
  /** the folder without them */
  rest: IngestedFolder
}

/** What could be left out of this folder, when it is worth asking (30 MB or 1,500 files). */
export function skippable(folder: IngestedFolder): SkipOffer | null {
  const names = new Set<string>()
  const rest: FolderFile[] = []
  let bytes = 0
  for (const f of folder.files) {
    const hit = f.path.split('/').slice(0, -1).find((d) => REBUILDABLE.has(d))
    if (hit) {
      names.add(hit)
      bytes += f.file.size
    } else rest.push(f)
  }
  const files = folder.files.length - rest.length
  if (!rest.length || (bytes < 30 * 1024 * 1024 && files < 1_500)) return null
  return { names: [...names], files, bytes, rest: { name: folder.name, files: rest } }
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
  return pickClipboard(Array.from(dt.files), dt.getData('text/plain'), dt.getData('text/html'))
}

/**
 * Decides what a clipboard holding several formats means:
 * - "Copy image" on a website: the image (plus markup we only use for its name).
 * - Cells or text from Office apps: text plus a picture of it. The text is what was copied.
 * - A selection on a web page with photos: the photos and their caption (`photos`, fetched
 *   by resolvePhotos). A long article stays text.
 */
export function pickClipboard(files: File[], plain: string, html: string): Ingested {
  const text = plain.trim() ? plain : undefined
  const page = photosIn(html)
  if (files.length) {
    const picture = files.length === 1 && files[0]!.type.startsWith('image/')
    if (picture && text && page.text && !isLink(text)) return { files: [], folders: [], text }
    return { files: files.map((f) => nameClipboardFile(f, picture ? page.urls[0] : undefined)), folders: [] }
  }
  if (page.urls.length && page.text.length <= CAPTION_MAX) return { files: [], folders: [], text, photos: page.urls }
  return { files: [], folders: [], text }
}

const extOf = (type: string): string => (type.split('/')[1] ?? 'bin').replace('jpeg', 'jpg').replace(/[+;].*$/, '')

/** A readable file name from an image address ("…/sunset-beach.jpg?w=800" → "sunset-beach"). */
function photoName(src: string): string | null {
  try {
    if (!/^https?:/i.test(src)) return null
    const base = decodeURIComponent(new URL(src).pathname.split('/').pop() ?? '')
      .replace(/\.[a-z0-9]{2,5}$/i, '')
      .replace(/[\\/:*?"<>|\s]+/g, '-')
      .slice(0, 60)
    // hashes and ids make worse names than "photo"
    return /[a-z]{3}/i.test(base) && !/^[0-9a-f-]{16,}$/i.test(base) ? base : null
  } catch {
    return null
  }
}

/** Clipboard images arrive as "image.png": name them after the web photo, or by time. */
export function nameClipboardFile(f: File, src?: string): File {
  if (f.name && f.name !== 'image.png' && f.name !== 'blob') return f
  const ts = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)
  const name = src ? (photoName(src) ?? `photo-${ts}`) : `screenshot-${ts}`
  return new File([f], `${name}.${extOf(f.type)}`, { type: f.type, lastModified: Date.now() })
}

export const isEmptyIngest = (i: Ingested): boolean =>
  !i.files.length && !i.folders.some((f) => f.files.length) && !i.text?.trim() && !i.photos?.length

export const supportsDirectoryPicker = (): boolean => {
  const input = document.createElement('input')
  return 'webkitdirectory' in input
}
