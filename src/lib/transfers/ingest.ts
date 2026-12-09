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
  const text = entries.length || plainFiles.length ? undefined : dt.getData('text/plain') || undefined

  return async () => {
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
