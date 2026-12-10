import { useMemo, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ChevronRight, Download, FileArchive, Folder, FolderOpen, Loader2, Maximize2 } from 'lucide-react'
import { toast } from 'sonner'
import type { FileView } from '../lib/session/controller'
import { useController, useSession } from '../lib/session/store'
import { saveBlob, safeFileName } from '../lib/transfers/download'
import { formatBytes, pluralize } from '../lib/util/format'
import { Button } from './ui/button'
import { ScrollArea } from './ui/scroll-area'
import { FileTypeIcon, Sheet, cn } from './kit'
import { isPreviewable, useSaveFile } from './fileActions'
import { useSessionUi } from './sessionUi'

interface TreeDir {
  name: string
  dirs: Map<string, TreeDir>
  files: { idx: number; view: FileView }[]
  size: number
  count: number
}

function buildTree(files: FileView[]): TreeDir {
  const root: TreeDir = { name: '', dirs: new Map(), files: [], size: 0, count: 0 }
  files.forEach((view, idx) => {
    const parts = view.entry.path.split('/')
    parts.pop()
    let node = root
    node.size += view.entry.size
    node.count++
    for (const p of parts) {
      let next = node.dirs.get(p)
      if (!next) node.dirs.set(p, (next = { name: p, dirs: new Map(), files: [], size: 0, count: 0 }))
      next.size += view.entry.size
      next.count++
      node = next
    }
    node.files.push({ idx, view })
  })
  return root
}

/** Folder explorer: bottom drawer on phones, centred dialog on desktop. */
export default function FolderSheet({ itemId, onClose }: { itemId: string | null; onClose: () => void }) {
  const s = useSession()
  const c = useController()
  const [lastId, setLastId] = useState(itemId)
  if (itemId && itemId !== lastId) setLastId(itemId) // keep content during the close animation
  const item = s.items.find((i) => i.meta.id === (itemId ?? lastId))
  const tree = useMemo(() => (item ? buildTree(item.files) : null), [item])

  const zip = async () => {
    if (!item) return
    try {
      const blob = await c.zipFolder(item.meta.id)
      saveBlob(blob, `${safeFileName(item.meta.name ?? 'folder')}.zip`)
      c.markReceipt(item.meta.id, 'saved')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t build the ZIP. Try again.')
    }
  }

  return (
    <Sheet
      open={itemId !== null && !!item}
      onOpenChange={(o) => !o && onClose()}
      title={item?.meta.name ?? 'Folder'}
      description={item ? `${pluralize(item.files.length, 'file')}, ${formatBytes(item.meta.totalSize)}` : undefined}
      size="lg"
      footer={
        item && (
          <Button onClick={() => void zip()} disabled={item.zipping !== null}>
            {item.zipping !== null ? <Loader2 className="animate-spin" aria-hidden /> : <FileArchive aria-hidden />} Download .zip
          </Button>
        )
      }
    >
      {item && tree && (
        <ScrollArea className="-mx-2 max-h-[min(56dvh,480px)] md:-mx-3">
          <div role="tree" aria-label={`Files in ${item.meta.name}`} className="py-1 text-[14px]">
            <TreeNode dir={tree} depth={0} itemId={item.meta.id} />
          </div>
        </ScrollArea>
      )}
    </Sheet>
  )
}

function TreeNode({ dir, depth, itemId }: { dir: TreeDir; depth: number; itemId: string }) {
  const [open, setOpen] = useState(depth < 1)
  const inner = depth + (dir.name ? 1 : 0)
  const children: ReactNode = (
    <>
      {[...dir.dirs.values()]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((d) => (
          <TreeNode key={d.name} dir={d} depth={inner} itemId={itemId} />
        ))}
      {dir.files.map(({ idx, view }) => (
        <FileRow key={view.key} idx={idx} view={view} itemId={itemId} depth={inner} />
      ))}
    </>
  )
  if (!dir.name) return children
  return (
    <div role="treeitem" aria-expanded={open} aria-selected={false}>
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-10 w-full items-center gap-2 rounded-[10px] pr-3 text-left text-ink transition-[background-color] hover:bg-mist pointer-coarse:min-h-12"
        style={{ paddingLeft: `${8 + depth * 18}px` }}
      >
        <ChevronRight size={15} className={cn('shrink-0 text-ink-3 transition-transform duration-200', open && 'rotate-90')} aria-hidden />
        {open ? <FolderOpen size={17} className="shrink-0 text-[#a16207]" aria-hidden /> : <Folder size={17} className="shrink-0 text-[#a16207]" aria-hidden />}
        <span className="truncate font-medium" translate="no">
          {dir.name}
        </span>
        <span className="tabular ml-auto shrink-0 text-[12.5px] text-ink-2">{pluralize(dir.count, 'file')}</span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            role="group"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 420, damping: 38 }}
            className="overflow-hidden"
          >
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

function FileRow({ idx, view, itemId, depth }: { idx: number; view: FileView; itemId: string; depth: number }) {
  const save = useSaveFile()
  const ui = useSessionUi()
  const pct = view.entry.chunks ? view.received / view.entry.chunks : 0
  return (
    <div
      role="treeitem"
      aria-selected={false}
      className="group/row flex min-h-10 items-center gap-2 rounded-[10px] pr-1.5 transition-[background-color] hover:bg-mist pointer-coarse:min-h-12"
      style={{ paddingLeft: `${31 + depth * 18}px` }}
    >
      <FileTypeIcon type={view.entry.type} name={view.entry.name} size={16} className="shrink-0 text-ink-2" />
      <span className="min-w-0 flex-1 truncate text-ink" title={view.entry.path} translate="no">
        {view.entry.name}
      </span>
      <span className={cn('tabular shrink-0 text-[12.5px]', view.fetching ? 'text-brand-ink' : 'text-ink-2')}>
        {view.fetching ? `${Math.floor(pct * 100)}%` : formatBytes(view.entry.size)}
      </span>
      {view.complete && isPreviewable(view.entry) && (
        <Button variant="ghost" size="icon-sm" onClick={() => ui.openPreview({ itemId, idx })} aria-label={`Preview ${view.entry.name}`}>
          <Maximize2 aria-hidden />
        </Button>
      )}
      <Button variant="ghost" size="icon-sm" disabled={view.fetching} onClick={() => void save(itemId, idx, view.entry.name)} aria-label={`Save ${view.entry.name}`}>
        {view.fetching ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />}
      </Button>
    </div>
  )
}
