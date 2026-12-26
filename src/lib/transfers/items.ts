import type { DeviceKind } from '../p2p/device'
import { CHUNK_SIZE } from '../config'

export type ItemKind = 'text' | 'image' | 'file' | 'folder'
export type TextFormat = 'plain' | 'url' | 'code'

export interface FileEntry {
  /** Relative path inside a folder ("photos/2024/a.jpg"); just the name for single files. */
  path: string
  name: string
  size: number
  type: string
  chunks: number
}

export interface ItemSender {
  userId: string
  label: string
  device: DeviceKind
}

/** Everything peers exchange about an item. Blobs are pulled separately by chunk. */
export interface ItemMeta {
  id: string
  kind: ItemKind
  epoch: string
  createdAt: number
  from: ItemSender
  text?: string
  textFormat?: TextFormat
  name?: string
  files: FileEntry[]
  totalSize: number
  chunkSize: number
  /** only these devices (userIds) receive it; absent = everyone in the session */
  to?: string[]
  /** every device deletes it at this time (ms since epoch); absent = kept */
  expiresAt?: number
  /** a big folder sent as one ZIP made on the fly: how many files are inside */
  packed?: number
  /** items sent together in one go (photos, files) share this id, so the feed shows them as one album */
  group?: string
}

export const chunkCount = (size: number, chunkSize = CHUNK_SIZE): number =>
  Math.max(1, Math.ceil(size / chunkSize))

const URL_RE = /^(https?:\/\/|www\.)[^\s<>"']+$/i

export function classifyText(text: string): TextFormat {
  const t = text.trim()
  if (!t.includes('\n') && URL_RE.test(t)) return 'url'
  if (looksLikeCode(t)) return 'code'
  return 'plain'
}

function looksLikeCode(t: string): boolean {
  if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
    try {
      JSON.parse(t)
      return true
    } catch {
      /* fall through */
    }
  }
  const lines = t.split('\n')
  if (lines.length < 2) return /^(\$ |> |npm |git |curl |docker |sudo )/.test(t)
  let score = 0
  for (const l of lines) {
    if (/^( {2,}|\t)\S/.test(l)) score++
    if (/[;{}]\s*$/.test(l)) score++
    if (/^\s*(import|export|const|let|var|function|def|class|return|if|for|while|public|private|#include|using|package|SELECT|FROM|WHERE)\b/.test(l)) score += 2
    if (/=>|::|<\/?[a-z][\w-]*[^>]*>/.test(l)) score++
  }
  return score / lines.length >= 0.6
}

export function normalizeUrl(t: string): string {
  const s = t.trim()
  return /^www\./i.test(s) ? `https://${s}` : s
}

/** Only http(s) links are ever made clickable. */
export function safeHref(t: string): string | null {
  try {
    const u = new URL(normalizeUrl(t))
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null
  } catch {
    return null
  }
}

/** Blob MIME used in-memory: active document types are neutralised so a blob URL can never render as HTML on our origin. */
export function safeBlobType(type: string): string {
  if (/^image\/svg\+xml$/i.test(type)) return type // only ever shown via <img>, where scripts never run
  return /html|xml|javascript|ecmascript/i.test(type) ? 'application/octet-stream' : type
}

export const isImageType = (type: string): boolean => /^image\/(png|jpe?g|gif|webp|avif|bmp|svg\+xml|x-icon)$/i.test(type)

export function itemTitle(item: ItemMeta): string {
  switch (item.kind) {
    case 'text':
      return item.textFormat === 'url' ? 'Link' : item.textFormat === 'code' ? 'Code' : 'Text'
    case 'image':
      return item.files[0]?.name ?? 'Image'
    case 'file':
      return item.files[0]?.name ?? 'File'
    case 'folder':
      return item.name ?? 'Folder'
  }
}

/* ---------- runtime validation of untrusted metas from peers ---------- */

const isStr = (v: unknown, max = 4096): v is string => typeof v === 'string' && v.length <= max
/** whole, exact and never negative: sizes, counts and times */
const isNum = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0
/** beyond this `new Date()` is invalid, and formatting it throws */
const isDate = (v: unknown): v is number => isNum(v) && v <= 8.64e15
/** No absolute, drive or parent paths, with either separator: a ZIP of the folder must unpack inside itself. */
const isSafePath = (p: string): boolean => !/^[\\/]|^[a-z]:|\0/i.test(p) && !p.split(/[\\/]/).some((seg) => seg === '..')
const KINDS: readonly string[] = ['text', 'image', 'file', 'folder']
const FORMATS: readonly string[] = ['plain', 'url', 'code']
export const MAX_FILES_PER_ITEM = 20_000

export function isValidItemMeta(v: unknown): v is ItemMeta {
  if (!v || typeof v !== 'object') return false
  const m = v as Record<string, unknown>
  if (!isStr(m.id, 64) || !isStr(m.epoch, 64) || !isDate(m.createdAt)) return false
  if (typeof m.kind !== 'string' || !KINDS.includes(m.kind)) return false
  if (!isNum(m.totalSize) || !isNum(m.chunkSize) || m.chunkSize < 1024 || m.chunkSize > 4 * 1024 * 1024) return false
  const from = m.from as Record<string, unknown> | undefined
  if (!from || !isStr(from.userId, 256) || !isStr(from.label, 64) || !isStr(from.device, 16)) return false
  if (m.text !== undefined && !isStr(m.text, 2 * 1024 * 1024)) return false
  if (m.textFormat !== undefined && (typeof m.textFormat !== 'string' || !FORMATS.includes(m.textFormat))) return false
  if (m.name !== undefined && !isStr(m.name, 512)) return false
  if (m.to !== undefined && (!Array.isArray(m.to) || m.to.length > 16 || !m.to.every((u) => isStr(u, 256)))) return false
  if (m.expiresAt !== undefined && !isDate(m.expiresAt)) return false
  if (m.group !== undefined && !isStr(m.group, 64)) return false
  if (m.packed !== undefined && !isNum(m.packed)) return false
  if (!Array.isArray(m.files) || m.files.length > MAX_FILES_PER_ITEM) return false
  let total = 0
  for (const f of m.files as unknown[]) {
    if (!f || typeof f !== 'object') return false
    const e = f as Record<string, unknown>
    if (!isStr(e.path, 2048) || !isStr(e.name, 512) || !isStr(e.type, 256) || !isNum(e.size) || !isNum(e.chunks)) return false
    if (e.chunks !== chunkCount(e.size, m.chunkSize)) return false
    if (!isSafePath(e.path)) return false
    total += e.size
  }
  if (total !== m.totalSize) return false
  if (m.kind === 'text' ? typeof m.text !== 'string' : m.files.length === 0) return false
  return true
}
