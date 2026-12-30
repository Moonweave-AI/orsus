/* oxlint-disable @stylistic/max-len, typescript/no-confusing-void-expression -- Markup and handlers ported from the design lab stay single-expression lines and return state-setter calls. */
import { k } from './cx.ts'
import { Button, IconButton, I, EmptyState, Chip, SelectMenu, AgentAvatar, SkeletonRows } from './kit.ts'
import { Dialog } from './dialogs.tsx'
import { currentSpaceId, pushToast, reasonText, runtime, useT, useToasts } from './runtime.tsx'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent } from 'react'
import { FileUp, FolderUp, History, RotateCcw, Search, TriangleAlert, Undo2, Upload, X } from 'lucide-react'
import { MAX_EDIT, fmtSize, pathStr, type FNode } from './data.ts'
import { FIcon, downloadBlob, mimeOf } from './parts.tsx'
import { reportSync } from './sync.ts'
import { agentDisplayName, createNode, ensureBody, fileActivity, nameProblem, purgeNode, type NameProblem, restoreNode, requestOpenEntity, setFsState, undoFileActivity, useFs, useTrash, writeNode, type FsState } from './store.ts'
import { ErrorBar, isComposingKey, relativeTimeFormat } from '@moonweaveai/orsus-client-ui-primitives'
import type { ActivityEntry } from '@moonweaveai/orsus-experimental-workspace-domain/types'

/** Message for a name problem returned by `nameProblem`. */
export function useProblemText() {
  const t = useT()
  return (p: NameProblem) => ({
    empty: t('nameCannotBeEmpty'), invalid: t('nameCannotContain'),
    long: t('nameCanBeAtMost'), dup: t('somethingWithThatNameAlready'), reserved: t('nameReserved'),
  })[p]
}

const reviewOf = (s: FsState, file: string) => {
  const own = s.review
  if (own?.file !== file) return s.reviews[file]
  return own.rev === undefined || s.fs.find(f => f.id === file)?.rev === own.rev ? own : s.reviews[file]
}

/** Bar under the tab strip after an agent finished writing a file: who, what the policy said, review and undo. */
export function AgentReviewBar({ s, file, onReview }: { s: FsState; file: string; onReview: () => void }) {
  const t = useT(); const { push } = useToasts(); const r = reviewOf(s, file)
  if (r === undefined) return null
  const dismiss = () => { setFsState({ review: null, seen: { ...s.seen, [file]: s.base[file] ?? '' } }) }
  const undo = () => {
    const base = s.base[file]; const row = s.fs.find(f => f.id === file); if (base == null || row === undefined) return
    const now = row.body ?? ''
    // Each write names the revision it replaces, so a save made in between is reported as a conflict and kept.
    void writeNode(file, base, row.rev, now).then((res) => {
      if (!res.ok) return
      dismiss()
      const redo = () => {
        void writeNode(file, now, row.rev + 1, base).then((again) => {
          if (again.ok) setFsState({ review: { ...r, rev: row.rev + 2 }, base: { ...s.base, [file]: base }, seen: Object.fromEntries(Object.entries(s.seen).filter(([id]) => id !== file)) })
        })
      }
      push({ v: 'success', title: t('undidTheChangeBy', { name: r.name }), action: t('redo'), onAction: redo })
    })
  }
  return (
    <div className={k('fl-note')} role="status"><AgentAvatar agentId={r.id} name={r.name} size={16} presence={false} /><span className={k('grow trunc')}>{t('changedLines', { name: r.name, lines: r.lines })}</span>
      <Button size="xs" variant="ghost" onClick={onReview}>{t('review')}</Button><Button size="xs" variant="ghost" icon={<Undo2 size={14} />} onClick={undo}>{t('undo')}</Button><IconButton icon={X} size="xs" label={t('dismiss')} onClick={dismiss} /></div>
  )
}

/** Line diff of an agent's change against the body before it wrote. */
export function ReviewDialog({ s, file, onClose }: { s: FsState; file: string; onClose: () => void }) {
  const t = useT(); const f = s.fs.find(x => x.id === file); const base = (s.base[file] ?? '').split(/\r?\n/); const now = (f?.body ?? '').split(/\r?\n/)
  if (!f) return null
  return (
    <Dialog title={t('sChangeTo', { p1: reviewOf(s, file)?.name ?? '', name: f.name })} size="lg" onClose={onClose} footer={<Button variant="ghost" onClick={onClose}>{t('done')}</Button>}>
      <pre className={k('fl-cmp-b')}>{now.map((l, i) => <span key={i} data-diff={!base.includes(l) || undefined}>{(base.includes(l) ? '  ' : '+ ') + (l || ' ')}</span>)}</pre>
    </Dialog>
  )
}

/** Search in files: text across all readable files, grouped by file, with a filter on type and the archive. */
export function SearchFiles({ s, onClose, onOpen, q0 = '' }: { s: FsState; onClose: () => void; onOpen: (id: string, line?: number) => void; q0?: string }) {
  const t = useT(); const [q, setQ] = useState(q0); const [arch, setArch] = useState(true); const [kind, setKind] = useState<'all' | 'md' | 'text'>('all')
  const [activeIdx, setActiveIdx] = useState(0); const listRef = useRef<HTMLDivElement>(null)
  const liveFs = useFs()
  useEffect(() => {
    for (const f of s.fs) {
      if (f.kind !== 'folder' && f.kind !== 'image' && f.size <= MAX_EDIT && f.body === undefined && !s.loaded.has(f.id)) {
        ensureBody(f.id, f.rev)
      }
    }
  }, [s.fs, s.loaded])
  const res = useMemo(() => {
    const v = q.trim().toLowerCase(); if (!v) return []
    const liveBodies = new Map(liveFs.fs.map(f => [f.id, f.body]))
    return s.fs.filter(f => f.kind !== 'folder' && f.kind !== 'image' && (arch || !pathStr(s.fs, f.id).startsWith('archive')) && (kind === 'all' || f.kind === kind) && f.size <= MAX_EDIT)
      .map((f) => {
        const txt = s.drafts[f.id] ?? f.body ?? liveBodies.get(f.id) ?? ''
        return { f, hits: txt.split('\n').map((l, i) => ({ l, i })).filter(x => x.l.toLowerCase().includes(v)) }
      }).filter(x => x.hits.length)
      // Files nearer the root come first.
      .toSorted((a, b) => pathStr(s.fs, a.f.id).split('/').length - pathStr(s.fs, b.f.id).split('/').length)
  }, [q, arch, kind, s, liveFs])
  const flat = useMemo(() => res.flatMap(({ f, hits }) => hits.slice(0, 4).map(h => ({ id: f.id, ln: h.i + 1, key: `${f.id}:${h.i}` }))), [res])
  const indexByKey = useMemo(() => new Map(flat.map((item, idx) => [item.key, idx])), [flat])
  useEffect(() => { setActiveIdx(0) }, [q, arch, kind])
  useEffect(() => { if (flat.length > 0 && activeIdx >= flat.length) setActiveIdx(flat.length - 1) }, [flat.length, activeIdx])
  useEffect(() => { listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' }) }, [activeIdx])
  const total = res.reduce((a, r) => a + r.hits.length, 0)
  const hi = (l: string) => { const i = l.toLowerCase().indexOf(q.trim().toLowerCase()); return <>{l.slice(0, i)}<mark className={k('fl-mark')}>{l.slice(i, i + q.trim().length)}</mark>{l.slice(i + q.trim().length)}</> }
  return (
    <div className={k('scrim')} data-pos="top" onClick={onClose}>
      <div className={k('cmd')} role="dialog" aria-label={t('searchInFiles')} onClick={e => e.stopPropagation()}
        onKeyDown={(e) => {
          if (isComposingKey(e)) return
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose() }
          else if (e.key === 'ArrowDown') { e.preventDefault(); if (flat.length > 0) setActiveIdx(v => Math.min(v + 1, flat.length - 1)) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); if (flat.length > 0) setActiveIdx(v => Math.max(v - 1, 0)) }
          else if (e.key === 'Enter') { e.preventDefault(); const pick = flat[activeIdx]; if (pick) onOpen(pick.id, pick.ln) }
        }} style={{ width: 'min(640px, calc(100vw - 16px))' }}>
        <div className={k('cmd-in')}><I icon={Search} size={16} /><input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder={t('searchTextInAllFiles')} aria-label={t('searchTextInAllFiles2')} /></div>
        <div className={k('row gap2')} style={{ padding: '8px 16px', flexWrap: 'wrap' }}>
          {(['all', 'md', 'text'] as const).map(id => <Chip key={id} on={kind === id} onClick={() => setKind(id)}>{id === 'all' ? t('all') : id === 'md' ? t('markdown') : t('text')}</Chip>)}
          <Chip on={arch} onClick={() => setArch(!arch)}>{t('includeArchive')}</Chip>
          <span className={k('t-caption c3 tnum')} style={{ marginInlineStart: 'auto', whiteSpace: 'nowrap' }}>{q.trim() ? t('matchesInFiles', { total, length: res.length }) : ''}</span>
        </div>
        <div className={k('cmd-list')} ref={listRef} role="listbox">
          {!q.trim() && <div className={k('c3 t-ui-reg')} style={{ textAlign: 'center', padding: '20px 8px' }}>{t('imagesAndFilesOverMb')}</div>}
          {q.trim() && res.length === 0 && <div className={k('c2 t-ui-reg')} style={{ textAlign: 'center', padding: '20px 8px' }}>{t('nothingFoundFor', { q })}</div>}
          {res.map(({ f, hits }) => (
            <Fragment key={f.id}><div className={k('menu-label')}><FIcon file={f} size={12} /> {f.name} <span className={k('c3')}>{pathStr(s.fs, f.parent)}</span></div>
              {hits.slice(0, 4).map((h) => {
                const idx = indexByKey.get(`${f.id}:${h.i}`) ?? -1
                const isAct = idx === activeIdx
                return <button key={h.i} className={k('cmd-item')} role="option" aria-selected={isAct} data-active={isAct || undefined} onMouseMove={() => setActiveIdx(idx)} onClick={() => onOpen(f.id, h.i + 1)}><span className={k('c3 tnum')} style={{ width: 28 }}>{h.i + 1}</span><span className={k('trunc')}>{hi(h.l)}</span></button>
              })}
              {hits.length > 4 && <div className={k('t-caption c3')} style={{ padding: '0 12px 6px 40px' }}>{t('more', { p1: hits.length - 4 })}</div>}</Fragment>))}
        </div>
      </div>
    </div>
  )
}

// The dialog shows its drop hint only with a handler; the drop itself is read with directories by the wrapper.
const ignoreFlatFiles = (): void => {}

const TEXT_NAME = /\.(md|markdown|txt|csv|html?|json|ya?ml|tsx?|jsx?|css|log|toml|xml|sh|py)$/i
const MAX_PREVIEW_UPLOAD_ROWS = 100
const importKey = (parent: string | null, name: string) => JSON.stringify([parent, name.toLowerCase()])

/** One file or empty folder queued for copy import into the active Space. */
export type ImportEntry = { path: string; name: string; file: File | null }
type DirectoryPicker = { showDirectoryPicker?: (options: { mode: 'read' }) => Promise<FileSystemDirectoryHandle> }

interface WebkitEntry {
  readonly isFile: boolean
  readonly isDirectory: boolean
  readonly name: string
  file?: (success: (file: File) => void, error?: (err: unknown) => void) => void
  createReader?: () => {
    readEntries: (success: (entries: readonly WebkitEntry[]) => void, error?: (err: unknown) => void) => void
  }
}

/**
 * Check whether a DragEvent carries external OS files rather than an internal workbench row or tab.
 * @param dt - drag event DataTransfer object.
 * @returns true when external files or folders are being dragged.
 */
export function hasExternalFiles(dt: DataTransfer | null): boolean {
  if (!dt) return false
  const types = Array.from(dt.types)
  if (types.includes('application/x-fl-file') || types.includes('application/x-fl-tab')) return false
  return types.includes('Files')
}

/** The file or folder behind one dropped item, where the browser tells. */
function droppedEntry(item: DataTransferItem): WebkitEntry | null {
  const reader = item as { webkitGetAsEntry?: () => WebkitEntry | null }
  return reader.webkitGetAsEntry?.() ?? null
}

async function readAllDirectoryEntries(reader: NonNullable<ReturnType<NonNullable<WebkitEntry['createReader']>>>): Promise<WebkitEntry[]> {
  const all: WebkitEntry[] = []
  for (;;) {
    const batch = await new Promise<readonly WebkitEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, (err) => { reject(err instanceof Error ? err : new Error('Directory read failed')) })
    })
    if (batch.length === 0) break
    all.push(...batch)
  }
  return all
}

async function walkWebkitEntry(entry: WebkitEntry, path: string, out: ImportEntry[]): Promise<void> {
  if (entry.isFile && entry.file) {
    const read = entry.file.bind(entry)
    const file = await new Promise<File>((resolve, reject) => {
      read(resolve, (err) => { reject(err instanceof Error ? err : new Error('File read failed')) })
    })
    out.push({ name: entry.name || file.name, path, file })
    return
  }
  if (entry.isDirectory && entry.createReader) {
    const children = await readAllDirectoryEntries(entry.createReader())
    if (children.length === 0) {
      out.push({ name: entry.name, path, file: null })
      return
    }
    for (const child of children) {
      await walkWebkitEntry(child, `${path}/${child.name}`, out)
    }
  }
}

/**
 * Extract files and nested directories (including >100-item directories and empty directories) from a drop or paste DataTransfer.
 * @param dt - drop or clipboard DataTransfer.
 * @returns flat list of import entries preserving relative folder paths.
 */
export async function extractTransferEntries(dt: DataTransfer | null): Promise<ImportEntry[]> {
  if (!dt) return []
  const rawFiles = Array.from(dt.files)
  const webkitRoots: WebkitEntry[] = []
  for (const item of Array.from(dt.items)) {
    if (item.kind !== 'file') continue
    const entry = droppedEntry(item)
    if (entry) webkitRoots.push(entry)
  }
  if (webkitRoots.length > 0) {
    const out: ImportEntry[] = []
    for (const root of webkitRoots) {
      await walkWebkitEntry(root, root.name, out)
    }
    if (out.length > 0) return out
  }
  return rawFiles.map((file) => {
    const fallbackName = file.name || `pasted-${Date.now()}.png`
    const normalized = file.name ? file : new File([file], fallbackName, { type: file.type, lastModified: file.lastModified })
    return {
      file: normalized,
      name: normalized.name,
      path: (normalized.webkitRelativePath || normalized.name).replaceAll('\\', '/'),
    }
  })
}

// A non-empty folder is implicit in its descendants. Only an empty leaf needs its own create.
async function readFolder(root: FileSystemDirectoryHandle, active: () => boolean): Promise<ImportEntry[]> {
  const entries: ImportEntry[] = []
  const visit = async (folder: FileSystemDirectoryHandle, path: string): Promise<void> => {
    let empty = true
    for await (const child of folder.values()) {
      if (!active()) return
      empty = false
      const childPath = path + '/' + child.name
      if (child.kind === 'directory') await visit(child, childPath)
      else entries.push({ name: child.name, path: childPath, file: await child.getFile() })
      if (!active()) return
    }
    if (empty) entries.push({ name: folder.name, path, file: null })
  }
  await visit(root, root.name)
  return entries
}

/** Import copies through the workspace's text actions or the Host's create-only byte upload. */
export function UploadDialog({ s, dir, onClose, initialEntries, autoStart = false }: {
  s: FsState
  dir: string | null
  onClose: () => void
  initialEntries?: readonly ImportEntry[] | undefined
  autoStart?: boolean | undefined
}) {
  const t = useT(); const { push } = useToasts()
  const rt = runtime()
  const [progress, setProgress] = useState<{ path: string; count: number; total: number } | null>(null)
  const [failed, setFailed] = useState<Set<ImportEntry>>(new Set())
  const [scanning, setScanning] = useState(false)
  const [readFailed, setReadFailed] = useState(false)
  const scan = useRef<AbortController | null>(null)
  const autoStarted = useRef(false)
  const busy = progress !== null || scanning
  const batch = useRef<{ completed: Set<number>; path: string } | null>(null)
  useEffect(() => () => { batch.current = null; scan.current?.abort() }, [])
  const close = () => {
    scan.current?.abort()
    const pending = batch.current
    batch.current = null
    if (pending) push({ v: 'warning', title: t('uploadStopped', { count: pending.completed.size, name: pending.path }) })
    onClose()
  }
  const [files, setFiles] = useState<ImportEntry[]>(() => (initialEntries ? [...initialEntries] : []))
  const picker = window as Window & DirectoryPicker
  const choose = picker.showDirectoryPicker?.bind(picker)
  const pickFolder = async () => {
    if (!choose || busy || scan.current) return
    const controller = new AbortController()
    scan.current = controller
    const space = currentSpaceId()
    const scope = rt.memberScope?.()
    const active = () => !controller.signal.aborted && rt === runtime() && currentSpaceId() === space && rt.memberScope?.() === scope
    setScanning(true)
    setReadFailed(false)
    let selected = false
    try {
      const root = await choose({ mode: 'read' })
      if (!active()) return
      selected = true
      const entries = await readFolder(root, active)
      if (active()) setFiles(previous => [...previous, ...entries])
    } catch (error) {
      if (active() && (selected || !(error instanceof DOMException && error.name === 'AbortError'))) setReadFailed(true)
    } finally {
      scan.current = null
      if (!controller.signal.aborted) setScanning(false)
    }
  }
  const [choice, setChoice] = useState<Record<string, 'replace' | 'both' | 'skip'>>({})
  const add = (picked: File[]) => {
    if (busy) return
    const entries = picked.map(file => ({
      file,
      name: file.name,
      path: (file.webkitRelativePath || file.name).replaceAll('\\', '/'),
    }))
    setFiles(previous => [...previous, ...entries])
  }
  const items = useMemo(() => {
    const encoder = new TextEncoder()
    return files.map((entry, index) => {
      const { file, name } = entry
      const path = entry.path.replaceAll('\\', '/')
      const parts = path.split('/')
      const hasLongSegment = parts.some(part => part.length > 120)
      const binary = file !== null && (!TEXT_NAME.test(name) || file.size > MAX_EDIT || (hasLongSegment && Boolean(rt.importBytes)))
      const invalidSegment = (part: string): boolean => {
        const problem = nameProblem([], null, part)
        if (problem === 'long' && rt.importBytes && file !== null) return encoder.encode(part).byteLength > 255
        return problem !== null
      }
      const invalid = parts.some(part => invalidSegment(part) || part !== part.trim() || Array.from(part).some(char => char.charCodeAt(0) < 32))
        || parts.at(-1) !== name || (file !== null && (file.name !== name || /\.(?:exe|msi|com|scr|bat|cmd)$/iu.test(name)))
      const dup = parts.length === 1 ? s.fs.find(f => f.parent === dir && f.name.toLowerCase() === name.toLowerCase()) : undefined
      const state = invalid ? 'bad' : binary && !rt.importBytes ? file.size > MAX_EDIT ? 'big' : 'bad' : dup ? 'dup' : 'ok'
      return { entry, file, index, path, parts, state, binary, dup }
    })
  }, [files, dir, s.fs, rt.importBytes])
  const ok = items.filter(u => u.state === 'ok' || (u.state === 'dup' && choice[u.path] !== 'skip'))
  const go = async () => {
    if (busy || batch.current || s.role === 'viewer' || !ok.length) return
    const completed = new Set<number>()
    const run = { completed, path: '' }
    batch.current = run
    const space = currentSpaceId()
    const scope = rt.memberScope?.()
    const sameSpace = () => currentSpaceId() === space && rt.memberScope?.() === scope
    const active = () => batch.current === run && rt === runtime() && sameSpace()
    const parents = new Map<string, string>()
    const reserved = new Set<string>()
    let sync = false
    try {
      for (const u of ok) {
        if (!active()) return
        const { file, path, parts, binary, dup } = u
        run.path = path
        setProgress({ path, count: completed.size, total: ok.length })
        try {
          let body: string | undefined
          let decodeFallbackToBytes = false
          if (!binary && file) {
            try {
              body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer())
            } catch (_nonUtf8Err) {
              if (rt.importBytes) decodeFallbackToBytes = true
              else throw _nonUtf8Err
            }
          }
          if (!active()) return
          if (body !== undefined && new TextEncoder().encode(body).byteLength > MAX_EDIT) {
            if (rt.importBytes && file) {
              body = undefined
              decodeFallbackToBytes = true
            } else {
              push({ v: 'warning', title: t('file.too-large') })
              continue
            }
          }
          if (dup && dup.kind !== 'folder' && choice[path] === 'replace' && body !== undefined) {
            if ((await writeNode(dup.id, body)).ok) completed.add(u.index)
            continue
          }
          const needsByteUpload = Boolean(file && (binary || decodeFallbackToBytes) && rt.importBytes)
          let parent = dir
          let key = ''
          let prefix = ''
          // A byte upload needs its parent directories too: the Host creates the file only inside an existing one.
          for (const segment of parts.slice(0, -1)) {
            key += segment.toLowerCase() + '/'
            const found = s.fs.find(f => f.parent === parent && f.name.toLowerCase() === segment.toLowerCase())
            if (found && found.kind !== 'folder') throw new Error(t('file.exists'))
            prefix += (found?.name ?? segment) + '/'
            const id: string | null = parents.get(key) ?? found?.id ?? await createNode('folder', segment, parent)
            if (!id) throw new Error(t('refreshFailed'))
            if (!active()) return
            parents.set(key, id)
            parent = id
          }
          const name = freeName(s.fs, parent, u.entry.name, reserved)
          if (!file) {
            if (!await createNode('folder', name, parent)) continue
          } else if (body !== undefined && !needsByteUpload) {
            if (!await createNode('file', name, parent, body)) continue
          } else {
            if (!rt.importBytes || (dir !== null && !s.fs.some(f => f.id === dir && f.kind === 'folder'))) throw new Error(t('refreshFailed'))
            const root = pathStr(s.fs, dir)
            await rt.importBytes((root ? root + '/' : '') + prefix + name, file)
            sync = true
          }
          reserved.add(importKey(parent, name))
          completed.add(u.index)
        } catch (error) {
          void error
          // Failed rows remain visible for an explicit retry after checking the destination.
        }
      }
      if (!active()) return
      setFailed(new Set(ok.filter(u => !completed.has(u.index)).map(u => u.entry)))
      if (completed.size > 0) {
        push({ v: 'success', title: t(ok.some(u => !u.file && completed.has(u.index)) ? 'uploadedEntries' : 'uploadedFiles', { length: completed.size }) })
        setFiles(previous => previous.filter((_, index) => !completed.has(index)))
        if (completed.size === ok.length && !items.some(item => item.state === 'bad' || item.state === 'big')) onClose()
      }
    } finally {
      if (batch.current === run) {
        batch.current = null
        setProgress(null)
      }
      // Refresh confirmed byte copies independently of the dialog, including after a stop.
      if (sync && sameSpace()) {
        try {
          if (rt === runtime()) {
            const synced = await rt.ws.act('syncFiles', {})
            if (!synced.ok) throw new Error(t('refreshFailed'))
            reportSync(synced.value, false, rt)
          }
          if (sameSpace() && rt === runtime()) await rt.ws.refetch('file')
        } catch (error) {
          void error
          if (sameSpace()) push({ v: 'warning', title: t('refreshNeeded') })
        }
      }
    }
  }
  useEffect(() => {
    if (!autoStart || autoStarted.current || items.length === 0 || s.role === 'viewer') return
    if (items.every(item => item.state === 'ok')) {
      autoStarted.current = true
      void go()
    }
  }, [autoStart, items, s.role])
  const dest = dir ? s.fs.find(f => f.id === dir)?.name ?? '' : t('theFilesRoot')
  const shownItems = items.slice(0, MAX_PREVIEW_UPLOAD_ROWS)
  const hiddenCount = items.length - shownItems.length
  // React events bubble from the dialog to the page's own drop targets, which would restart the import elsewhere.
  const dropHere = (event: ReactDragEvent) => {
    event.preventDefault()
    event.stopPropagation()
    if (event.type !== 'drop' || busy) return
    const folders = Array.from(event.dataTransfer.items).some(item => droppedEntry(item)?.isDirectory === true)
    if (!folders) { add(Array.from(event.dataTransfer.files)); return }
    void extractTransferEntries(event.dataTransfer).then(
      (entries) => { setFiles(previous => [...previous, ...entries]) },
      () => { setReadFailed(true) },
    )
  }
  return (
    <div className={k('fl-drop-scope')} onDragOver={dropHere} onDrop={dropHere}>
      <Dialog title={t('uploadFiles')} description={t('uploadingToUpToMb', { p1: dest })} onClose={close} size="md" onFiles={ignoreFlatFiles}
        footer={<><Button variant="ghost" onClick={close}>{t('cancel')}</Button>{!busy && <Button variant="primary" icon={<Upload size={16} />} disabled={s.role === 'viewer' || ok.length === 0} onClick={() => { void go() }}>{ok.length > 0 ? t('upload', { length: ok.length }) : t('upload2')}</Button>}</>}>
        {scanning ? <div role="status">{t('uploadReading')}</div> : progress ? <div className={k('col')} role="status">
          <span>{t('uploadProgress', { count: progress.count, total: progress.total })}</span>
          <span className={k('t-caption trunc')} title={progress.path}>{progress.path}</span>
          <span className={k('t-caption')}>{t('uploadStopHint')}</span>
        </div> : <>
          {readFailed && <ErrorBar>{t('uploadReadFailed')}</ErrorBar>}
          {files.some(file => failed.has(file)) && <ErrorBar>{t('uploadRetryHint')}</ErrorBar>}
          <label className={k('fl-pick')}><input type="file" multiple onChange={(e) => { const picked = [...(e.target.files ?? [])]; add(picked); e.target.value = '' }} /><I icon={FileUp} size={16} />{t('chooseFilesOrDropThem')}</label>
          {choose ? <Button variant="ghost" icon={<FolderUp size={16} />} onClick={() => { void pickFolder() }}>{t('importFolder')}</Button> : <>
            <label className={k('fl-pick')}><input type="file" multiple ref={(input) => { input?.setAttribute('webkitdirectory', '') }}
              onChange={(e) => { add(Array.from(e.target.files ?? [])); e.target.value = '' }} /><I icon={FolderUp} size={16} />{t('importFolder')}</label>
            <span className={k('t-caption')}>{t('uploadNoEmptyFolders')}</span>
          </>}
          <div className={k('col')} role="list">{shownItems.map(u => (
            <div key={JSON.stringify([u.path, u.index])} role="listitem" className={k('fl-upload-row')}>
              <I icon={failed.has(u.entry) || u.state === 'bad' || u.state === 'big' ? TriangleAlert : u.file ? FileUp : FolderUp} size={14} />
              <div className={k('col grow')} style={{ minWidth: 0 }}><span className={k('t-ui-reg c1 trunc')} title={u.path}>{u.path}</span><span className={k('t-caption trunc')} style={{ color: u.state === 'big' || u.state === 'bad' ? 'var(--dsw-danger-fg)' : 'var(--dsw-text-3)' }}>{u.file ? fmtSize(u.file.size) : t('uploadEmptyFolder')}{failed.has(u.entry) && ` · ${t('uploadUnconfirmed')}`}{u.state === 'big' && ` · ${t('overMbCannotUpload')}`}{u.state === 'bad' && ` · ${t('importUnsupported')}`}{u.state === 'dup' && ((choice[u.path] ?? 'both') === 'both' ? ` → ${freeName(s.fs, dir, u.entry.name)}` : ` · ${t('aFileWithThisName')}`)}</span></div>
              {u.state === 'dup' && <SelectMenu<'replace' | 'both' | 'skip'> quiet ariaLabel={t('nameConflict')} matchWidth={false} value={choice[u.path] ?? 'both'} onChange={v => setChoice({ ...choice, [u.path]: v })} options={[{ id: 'both', label: t('keepBoth') }, ...!u.file || u.binary || u.dup?.kind === 'folder' ? [] : [{ id: 'replace' as const, label: t('replace') }], { id: 'skip', label: t('skip') }]} />}
              <IconButton size="xs" icon={X} label={t('removeUpload', { name: u.path })} onClick={() => { setFiles(previous => previous.filter(entry => entry !== u.entry)) }} />
            </div>))}{hiddenCount > 0 && <div className={k('t-caption c3')} style={{ padding: '8px 0' }}>{t('uploadMoreItems', { count: hiddenCount })}</div>}</div></>}
      </Dialog>
    </div>
  )
}
function freeName(fs: FNode[], dir: string | null, name: string, reserved = new Set<string>()): string {
  const dot = name.lastIndexOf('.')
  let out = name
  for (let n = 2; reserved.has(importKey(dir, out)) || fs.some(f => f.parent === dir && f.name.toLowerCase() === out.toLowerCase()); n++) {
    out = dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`
  }
  return out
}

/** Props returned by {@link useExternalFileDrop} for an external-file drop container. */
export interface ExternalFileDropHandlers<E extends HTMLElement = HTMLElement> {
  readonly 'data-ext-over': true | undefined
  readonly onDragOver: (event: ReactDragEvent<E>) => void
  readonly onDragLeave: (event: ReactDragEvent<E>) => void
  readonly onDrop: (event: ReactDragEvent<E>) => void
}

/**
 * Track external file drag-over state and extract dropped entries with read-only toast feedback.
 * @param options - current Files state, optional drop-event propagation stop flag, and drop preparation callback.
 * @returns data attribute and drag/drop event handlers for the container element.
 */
export function useExternalFileDrop<E extends HTMLElement = HTMLElement>(options: {
  readonly state: Pick<FsState, 'role' | 'mountedFolder'>
  readonly stopDropPropagation?: boolean | undefined
  readonly onAcceptedDrop: (event: ReactDragEvent<E>) => (entries: readonly ImportEntry[]) => void
}): ExternalFileDropHandlers<E> {
  const { state, stopDropPropagation, onAcceptedDrop } = options
  const t = useT()
  const [extDragOver, setExtDragOver] = useState(false)
  const readOnly = state.role === 'viewer' || state.mountedFolder?.access === 'read'
  return {
    'data-ext-over': extDragOver || undefined,
    onDragOver: (e) => {
      if (!hasExternalFiles(e.dataTransfer)) return
      e.preventDefault()
      if (!readOnly) {
        e.dataTransfer.dropEffect = 'copy'
        if (!extDragOver) setExtDragOver(true)
      }
    },
    onDragLeave: (e) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setExtDragOver(false)
    },
    onDrop: (e) => {
      if (!hasExternalFiles(e.dataTransfer)) return
      e.preventDefault()
      if (stopDropPropagation === true) e.stopPropagation()
      setExtDragOver(false)
      if (readOnly) {
        pushToast({
          v: 'warning',
          title: state.role === 'viewer'
            ? t('act.viewer')
            : t('dropReadOnlyRefused', { name: state.mountedFolder?.title || t('localFiles') }),
        })
        return
      }
      const handleEntries = onAcceptedDrop(e)
      void extractTransferEntries(e.dataTransfer).then((entries) => {
        handleEntries(entries)
      }, () => { pushToast({ v: 'warning', title: t('uploadReadFailed') }) })
    },
  }
}

/**
 * Return an action that opens the real Directory Picker to link a local folder into the active Space, falling back to Space folder settings when no direct picker is bound.
 * @param onMounted - optional callback invoked after a folder is mounted.
 * @returns async trigger function returning whether a folder was mounted.
 */
export function useMountFolder(onMounted?: () => void): () => Promise<boolean> {
  const t = useT()
  const { push } = useToasts()
  return useCallback(async () => {
    const rt = runtime()
    if (rt.mountLocalFolder !== undefined) {
      try {
        const mounted = await rt.mountLocalFolder()
        if (mounted !== null) {
          const isHost = (mounted.location?.kind ?? 'host') === 'host'
          if (mounted.secondary) {
            setFsState({ linkedFolder: mounted })
          } else if (isHost && rt.workingFolder === undefined) {
            setFsState({ noDirectory: false, mountedFolder: mounted, linkedFolder: null })
            if (!mounted.refreshFailed) requestOpenEntity('folder', '')
          } else if (isHost) {
            setFsState({ noDirectory: false, linkedFolder: null })
          }
          rt.openFilesPage()
          onMounted?.()
          const name = mounted.title && !/^[a-f0-9-]{36}$/iu.test(mounted.title) ? mounted.title : t('localFiles')
          push(mounted.openedNewConversation
            ? { v: 'info', title: t('openedNewConversationInFolder', { name }) }
            : mounted.alreadyLinked
              ? { v: 'info', title: t('folderAlreadyLinked', { name }) }
              : mounted.refreshFailed
                ? { v: 'warning', title: t('folderRefreshWarning', { name }) }
                : { v: 'success', title: t('folderMounted', { name }) })
          return true
        }
        return false
      } catch (error) {
        push({ v: 'warning', title: error instanceof Error && error.name === 'SpaceMountError' ? error.message : t('folderMountFailed') })
        return false
      }
    }
    rt.openFolderSettings?.()
    return false
  }, [onMounted, push, t])
}

/**
 * Placeholder for files too large to edit in the browser.
 * @param props.f - file node exceeding the inline edit limit.
 * @returns centered empty state with a real download or system-open action.
 */
export function TooLarge({ f }: { f: FNode }) {
  const t = useT(); const { push } = useToasts(); const s = useFs()
  const onDownload = async () => {
    const rt = runtime()
    const body = s.drafts[f.id] ?? f.body ?? await rt.readBody(f.id).catch(() => undefined)
    if (body !== undefined && downloadBlob(f.name, body, mimeOf(f))) {
      push({ v: 'success', title: t('downloadedFiles', { length: 1 }) })
      return
    }
    if (rt.openWithSystemApp !== undefined) {
      const opened = await rt.openWithSystemApp(pathStr(s.fs, f.id))
      if (opened) {
        push({ v: 'success', title: t('handedToTheSystemTo') })
        return
      }
    }
    push({ v: 'warning', title: t('downloadUnavailable') })
  }
  return <div className={k('fl-center')}><EmptyState compact illustration="docs" title={t('isTooLargeToEdit', { name: f.name })} body={t('limitDownloadItOrLet', { p1: fmtSize(f.size), p2: fmtSize(MAX_EDIT) })} action={<Button variant="primary" onClick={() => { void onDownload() }}>{t('download')}</Button>} /></div>
}

/** Recently deleted files and folders: restore (routine) or delete for good (sensitive: asks a person for an agent unless it has Full autonomy). */
export function FilesTrash({ onClose }: { onClose: () => void }) {
  const t = useT(); const { push } = useToasts(); const trash = useTrash(); const s = useFs()
  const rt = runtime()
  const loc = rt.locale() === 'zh' ? 'zh-CN' : 'en-US'
  const allNodes = rt.ws.all('file') as FNode[]
  const ro = s.role === 'viewer'
  const [errorText, setErrorText] = useState<string | null>(null)
  const relDay = (ms: number): string => {
    const d = Math.round((ms - Date.now()) / 86_400_000)
    return d === 0 ? t('today') : relativeTimeFormat(loc)(d, 'day')
  }
  const onRestore = (f: FNode): void => {
    setErrorText(null)
    void restoreNode(f.id).then((r) => {
      if (r.ok) push({ v: 'success', title: t('restored') + f.name })
      else if (r.status === 'unavailable') setErrorText(t('theFileServiceDidNot'))
      else if (r.status === 'pending') setErrorText(t('sentToTheInboxFor'))
      else if (r.status !== 'in-use') setErrorText(reasonText(r.reason))
    })
  }
  const onPurge = (f: FNode): void => {
    setErrorText(null)
    void purgeNode(f.id).then((r) => {
      if (r.ok) push({ v: 'success', title: t('deletedForGood') + f.name })
      else if (r.status === 'unavailable') setErrorText(t('theFileServiceDidNot'))
      else if (r.status === 'pending') setErrorText(t('sentToTheInboxFor'))
      else if (r.status !== 'in-use') setErrorText(reasonText(r.reason))
    })
  }
  return (
    <Dialog title={t('recentlyDeleted')} description={t('filesStayHereForDays')} onClose={onClose} size="md" footer={<Button variant="ghost" onClick={onClose}>{t('done')}</Button>}>
      {errorText !== null && <ErrorBar>{errorText}</ErrorBar>}
      {trash.roots.length === 0 ? <EmptyState compact illustration="trash" title={t('nothingRecentlyDeleted')} body={t('deletedFilesLandHereFirst')} /> : (
        <div className={k('col')} role="list">{trash.roots.map((f) => {
          const originPath = f.parent === null ? t('filesRoot') : (pathStr(allNodes, f.parent) || t('filesRoot'))
          const details = [
            f.kind === 'folder' ? t('itemsInside', { length: trash.inside(f.id) }) : fmtSize(f.size),
            t('trashedFrom', { path: originPath }),
            ...(f.trashedAt !== undefined ? [relDay(f.trashedAt)] : []),
            ...(f.trashedBy !== undefined && f.trashedBy !== '' ? [t('trashedByActor', { name: agentDisplayName(f.trashedBy) })] : []),
          ].filter(Boolean).join(' · ')
          return (
            <div key={f.id} role="listitem" className={k('fl-trash-row')}>
              <FIcon file={f} size={16} />
              <div className={k('col grow')} style={{ minWidth: 0 }}>
                <span className={k('t-ui-reg c1 trunc')}>{f.name}</span>
                <span className={k('t-caption c3 trunc')}>{details}</span>
              </div>
              <Button size="sm" variant="ghost" disabled={ro} onClick={() => { onRestore(f) }}>{t('restore')}</Button>
              <Button size="sm" variant="ghost" disabled={ro} onClick={() => { onPurge(f) }}>{t('deleteForGood')}</Button>
            </div>
          )
        })}</div>)}
    </Dialog>
  )
}

/**
 * Recorded version and change history of one file, backed by Space audit activity and pre-agent-edit snapshots.
 * @param props - target file id and close handler.
 * @returns modal dialog listing recorded file changes with revert actions.
 */
export function FileVersionsDialog({ fileId, onClose }: { readonly fileId: string; readonly onClose: () => void }) {
  const t = useT(); const { push } = useToasts(); const s = useFs([fileId])
  const rt = runtime()
  const loc = rt.locale() === 'zh' ? 'zh-CN' : 'en-US'
  const allNodes = rt.ws.all('file') as FNode[]
  const file = s.fs.find(item => item.id === fileId) ?? allNodes.find(item => item.id === fileId)
  const ro = s.role === 'viewer' && !s.writable.includes(fileId)
  const [entries, setEntries] = useState<readonly ActivityEntry[] | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [errorText, setErrorText] = useState<string | null>(null)

  const loadEntries = useCallback(async (): Promise<void> => {
    const items = await fileActivity(fileId)
    setEntries(items)
  }, [fileId])

  useEffect(() => {
    let active = true
    void fileActivity(fileId).then((items) => {
      if (active) setEntries(items)
    })
    return () => { active = false }
  }, [fileId, file?.rev])

  if (file === undefined) return null

  const relTime = (ms: number): string => {
    const diffMin = Math.round((ms - Date.now()) / 60_000)
    if (Math.abs(diffMin) < 60) return relativeTimeFormat(loc)(diffMin, 'minute')
    const diffHr = Math.round(diffMin / 60)
    if (Math.abs(diffHr) < 24) return relativeTimeFormat(loc)(diffHr, 'hour')
    return relativeTimeFormat(loc)(Math.round(diffHr / 24), 'day')
  }

  const revertEntry = async (entry: ActivityEntry): Promise<void> => {
    if (busyId !== null) return
    setBusyId(entry.id)
    setErrorText(null)
    const outcome = await undoFileActivity(file.id, entry.id)
    setBusyId(null)
    if (outcome.ok) {
      push({ v: 'success', title: t('versionsReverted', { name: file.name }) })
      await loadEntries()
    } else {
      setErrorText(outcome.message)
    }
  }

  const beforeText = file.written?.before
  const currentText = file.body
  const canRestoreBefore = beforeText !== undefined && currentText !== undefined && beforeText !== currentText

  const restoreBefore = async (): Promise<void> => {
    if (!canRestoreBefore || busyId !== null) return
    setBusyId('written-before')
    setErrorText(null)
    const res = await writeNode(file.id, beforeText, file.rev, currentText)
    setBusyId(null)
    if (res.ok) {
      push({ v: 'success', title: t('versionsReverted', { name: file.name }) })
      await loadEntries()
    } else if (res.status === 'unavailable') {
      setErrorText(t('theFileServiceDidNot'))
    } else if (res.status === 'pending') {
      setErrorText(t('sentToTheInboxFor'))
    } else if (res.status !== 'in-use') {
      setErrorText(reasonText(res.reason))
    }
  }

  return (
    <Dialog
      title={t('versionsOf', { name: file.name })}
      description={t('versionsDesc')}
      onClose={onClose}
      size="md"
      footer={<Button variant="ghost" onClick={onClose}>{t('done')}</Button>}
    >
      <div className={k('fl-ver-wrap')} data-file-versions={file.id}>
        <div className={k('fl-ver-cur')}>
          <FIcon file={file} size={16} />
          <div className={k('col grow')} style={{ minWidth: 0 }}>
            <span className={k('t-ui c1 trunc')}>{t('versionsCurrent', { rev: file.rev })}</span>
            <span className={k('t-caption c3 trunc')}>
              {[fmtSize(file.size), relTime(file.mod), ...(file.by ? [agentDisplayName(file.by)] : [])].filter(Boolean).join(' · ')}
            </span>
          </div>
        </div>
        {errorText !== null && <ErrorBar>{errorText}</ErrorBar>}
        {file.written !== undefined && canRestoreBefore && (
          <div className={k('fl-ver-card')}>
            <div className={k('row gap2')}>
              <AgentAvatar agentId={file.written.by} name={agentDisplayName(file.written.by)} size={16} presence={false} />
              <span className={k('t-ui-reg c1 grow trunc')}>{t('versionsAgentBefore', { name: agentDisplayName(file.written.by) })}</span>
              {!ro && (
                <Button size="xs" variant="secondary" icon={<RotateCcw size={14} />} disabled={busyId !== null} onClick={() => { void restoreBefore() }}>
                  {t('versionsRestoreBefore')}
                </Button>
              )}
            </div>
            <pre className={k('fl-cmp-b')}>{beforeText.split('\n').slice(0, 12).join('\n')}</pre>
          </div>
        )}
        {entries === null ? (
          <div className={k('fl-ver-skel')} aria-busy="true">
            <SkeletonRows rows={3} delayMs={0} label={t('loading')} />
          </div>
        ) : entries.length === 0 && !(file.written !== undefined && canRestoreBefore) ? (
          <EmptyState compact illustration="history" title={t('versionsEmpty')} body={t('versionsEmptyBody')} />
        ) : entries.length === 0 ? (
          <div className={k('fl-ver-empty t-ui-reg c3')}>
            <History size={16} />
            <span>{t('versionsEmpty')}</span>
          </div>
        ) : (
          <div className={k('col')} role="list">
            {entries.map((entry) => {
              const actorName = entry.actor.kind === 'agent' ? agentDisplayName(entry.actor.id) : entry.actor.id
              return (
                <div key={entry.id} role="listitem" className={k('fl-ver-row')}>
                  {entry.actor.kind === 'agent'
                    ? <AgentAvatar agentId={entry.actor.id} name={actorName} size={16} presence={false} />
                    : <History size={16} />}
                  <div className={k('col grow')} style={{ minWidth: 0 }}>
                    <span className={k('t-ui-reg c1 trunc')}>{reasonText(entry.text)}</span>
                    <span className={k('t-caption c3 trunc')}>{`${actorName} · ${relTime(entry.at)}`}</span>
                  </div>
                  {!ro && (
                    <Button size="xs" variant="ghost" icon={<Undo2 size={14} />} disabled={busyId !== null} onClick={() => { void revertEntry(entry) }}>
                      {t('versionsRevert')}
                    </Button>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </Dialog>
  )
}
