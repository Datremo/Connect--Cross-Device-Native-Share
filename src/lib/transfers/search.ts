import type { ItemView } from '../session/controller'

/**
 * Feed search: one lowercase, accent-free haystack per item, built from everything a
 * person might remember about it: the text itself, file and folder names, every path
 * inside a folder, extensions and MIME types, the kind ("photo", "link", "code"…) and the
 * device it came from. A query matches when every word appears somewhere (AND), so
 * "pdf invoice" finds invoice-march.pdf inside a folder. Runs on this device only.
 */

const KIND_WORDS: Record<string, string> = {
  text: 'text note message',
  url: 'link url website',
  code: 'code snippet',
  image: 'photo image picture',
  file: 'file document',
  folder: 'folder directory',
}

export const normalize = (s: string): string =>
  s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()

const ext = (name: string): string => {
  const i = name.lastIndexOf('.')
  return i > 0 ? name.slice(i + 1) : ''
}

interface Entry {
  /** the item as a whole */
  hay: string
  /** folders: each file's path, to say which file matched */
  files: { path: string; hay: string }[] | null
}

export type SearchIndex = Map<string, Entry>

export function buildIndex(items: ItemView[]): SearchIndex {
  const index: SearchIndex = new Map()
  for (const it of items) {
    const m = it.meta
    const parts = [it.title, it.fromLabel, KIND_WORDS[m.kind] ?? '', m.name ?? '']
    if (m.kind === 'text') {
      parts.push(m.text ?? '', KIND_WORDS[m.textFormat ?? 'text'] ?? '')
    }
    const files = m.kind === 'folder' ? ([] as { path: string; hay: string }[]) : null
    for (const f of m.files) {
      const fileHay = normalize(`${f.path} ${f.name} ${ext(f.name)} ${f.type}`)
      parts.push(fileHay)
      files?.push({ path: f.path, hay: fileHay })
    }
    index.set(m.id, { hay: normalize(parts.join('\n')), files })
  }
  return index
}

export const queryWords = (q: string): string[] => normalize(q).split(/\s+/).filter(Boolean)

export interface SearchHit {
  /** for a folder whose own name doesn't match: the files inside that do (first few) */
  files: string[]
  moreFiles: number
}

/** null: no match. */
export function matchItem(index: SearchIndex, id: string, words: string[]): SearchHit | null {
  const e = index.get(id)
  if (!e) return null
  if (!words.every((w) => e.hay.includes(w))) return null
  if (!e.files) return { files: [], moreFiles: 0 }
  // which files inside the folder match the words not found in the folder's own name
  const head = normalize(e.hay.split('\n', 4).join('\n'))
  const rest = words.filter((w) => !head.includes(w))
  if (!rest.length) return { files: [], moreFiles: 0 }
  const hits = e.files.filter((f) => rest.every((w) => f.hay.includes(w)))
  return { files: hits.slice(0, 3).map((f) => f.path), moreFiles: Math.max(0, hits.length - 3) }
}
