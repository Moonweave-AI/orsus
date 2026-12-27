/* oxlint-disable @stylistic/max-len, typescript/no-non-null-assertion, typescript/no-confusing-void-expression -- Markup and handlers ported from the design lab stay single-expression lines and return state-setter calls; each assertion follows a lookup in the same expression. */
import { k } from './cx.ts'
import { Button, Collapse, ContextMenu, type MenuEntry } from './kit.ts'
import { Dialog, ConfirmDialog } from './dialogs.tsx'
import { currentSpaceId, pushToast, runtime, useT, useToasts } from './runtime.tsx'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, useCallback, useSyncExternalStore } from 'react'
import { ArchiveRestore, ChevronRight, ChevronsDownUp, Columns2, Copy, CopyPlus, ExternalLink, FilePlus2, FolderInput, FolderPlus, FolderSearch, FolderSymlink, History, LayoutList, Pencil, RefreshCw, Trash2, Upload } from 'lucide-react'
import { ancestors, pathStr, type FNode } from './data.ts'
import { extractTransferEntries, FilesTrash, FileVersionsDialog, hasExternalFiles, useMountFolder, useProblemText, type ImportEntry } from './Extra.tsx'
import { FIcon, copyText } from './parts.tsx'
import { syncFiles } from './sync.ts'
import { type DeleteBindings, type FsState, createNode, deleteNode, restoreNode, duplicateNode, nameProblem, undoDelete, isDirty, moveNode, openFileOp, openRight, openTab, renameNode, setFsState, tabOf, useFs, useOpenDirs, useWb } from './store.ts'
import { isComposingKey, formatUiPrimitiveText } from '@moonweaveai/orsus-client-ui-primitives'

/** Id of the file shown in the focused group (file or live-preview tab), or null. */
export function useActiveFile(): string | null {
  const [wb] = useWb()
  const g = wb.groups.find(x => x.id === wb.focus) ?? wb.groups[0]
  const tab = g?.tabs.find(x => x.key === g.active)
  return tab && tab.kind !== 'dir' ? tab.ref : null
}

const within = (fs: FNode[], id: string, of: string): boolean => { let c = fs.find(f => f.id === id); while (c) { if (c.id === of) return true; c = fs.find(f => f.id === c!.parent) } return false }
const withinMap = (byId: ReadonlyMap<string, FNode>, id: string, of: string): boolean => {
  let c = byId.get(id)
  let guard = 0
  while (c !== undefined && guard < 10_000) {
    if (c.id === of) return true
    c = c.parent === null ? undefined : byId.get(c.parent)
    guard += 1
  }
  return false
}

const BASE_INDENT_PX = 8
const LEVEL_INDENT_PX = 20
const GUIDE_OFFSET_PX = 7
const TREE_ROW_HEIGHT = 28
const VIRTUALIZE_THRESHOLD = 80
const VIRTUAL_OVERSCAN = 8

const savedTreeScrollBySpace = new Map<string, number>()

interface FlatNewItem {
  readonly kind: 'new'
  readonly key: string
  readonly parent: string | null
  readonly depth: number
  readonly nodeType: 'file' | 'folder'
}

interface FlatNodeItem {
  readonly kind: 'node'
  readonly key: string
  readonly node: FNode
  readonly depth: number
  readonly hasArrow: boolean
  readonly isOpen: boolean
  readonly posInSet: number
  readonly setSize: number
  readonly nodeIndex: number
}

type FlatTreeItem = FlatNewItem | FlatNodeItem

function findScrollContainer(treeEl: HTMLElement | null): HTMLElement | null {
  if (treeEl === null) return null
  let cur: HTMLElement | null = treeEl
  while (cur !== null) {
    const style = typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
      ? window.getComputedStyle(cur)
      : null
    if (style !== null && /(?:auto|scroll)/u.test(style.overflowY)) return cur
    if (cur.clientHeight > 0 && cur.scrollHeight > cur.clientHeight) return cur
    cur = cur.parentElement
  }
  return treeEl.parentElement ?? treeEl
}

function measureTreeOffsetTop(treeEl: HTMLElement, scroller: HTMLElement): number {
  if (treeEl === scroller) return 0
  const treeRect = treeEl.getBoundingClientRect()
  const scrollerRect = scroller.getBoundingClientRect()
  if (treeRect.height === 0 && scrollerRect.height === 0) {
    let offset = 0
    let cur: HTMLElement | null = treeEl
    while (cur !== null && cur !== scroller) {
      offset += cur.offsetTop
      cur = cur.offsetParent instanceof HTMLElement ? cur.offsetParent : null
    }
    return offset
  }
  return Math.max(0, treeRect.top - scrollerRect.top + scroller.scrollTop)
}

/**
 * The single explorer of the workbench: the shell sidebar Files tree. Click opens a preview tab (italic, replaced by the next click), double-click or Enter pins it. The active file is highlighted and revealed. Rows drag onto an editor group (open there) or onto a folder (move). F2 renames inline; the context menu holds New file, New folder, Rename, Move, Copy path, Reveal in Finder, Open with system app and Delete.
 * @param props.panelActive - whether the Files main panel is active; when false, tree rows suppress selection highlights.
 * @param props.onOpened - called after a row opens a file or folder; creating one keeps the tree open.
 * @param props.onRequestImport - optional trigger opening the copy-import dialog for `dir`.
 * @param props.onDropExternal - optional handler receiving external OS files/folders dropped onto `dir`.
 */
export function FilesExplorer({ panelActive = true, onOpened, onRequestImport, onDropExternal }: {
  panelActive?: boolean
  onOpened?: (() => void) | undefined
  onRequestImport?: ((dir: string | null) => void) | undefined
  onDropExternal?: ((entries: readonly ImportEntry[], dir: string | null) => void) | undefined
} = {}) {
  const t = useT(); const s = useFs(); const { push } = useToasts()
  const [, setWb] = useWb(); const [dirs, setDirs] = useOpenDirs()
  const active = useActiveFile(); const box = useRef<HTMLDivElement>(null); const restoreFocus = useRef<string | null>(null)
  const pendingFocusRef = useRef<string | null>(null)
  const open = useMemo(() => new Set(dirs), [dirs])
  const toggle = (id: string) => setDirs(d => (d.includes(id) ? d.filter(x => x !== id) : [...d, id]))
  const say = (title: string) => push({ v: 'success', title })
  const ro = s.role === 'viewer' || s.mountedFolder?.access === 'read'; const ptext = useProblemText(); const [err, setErr] = useState<string | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const mountFolder = useMountFolder()
  const spaceKey = currentSpaceId()
  useEffect(() => { setFsState({ tree: true }); return () => { setFsState({ tree: false }) } }, [])
  // A skipped folder is read each time it is opened.
  const read = useRef(new Set<string>())
  useEffect(() => {
    for (const id of read.current) if (!open.has(id)) read.current.delete(id)
    for (const node of s.fs) {
      if (!node.unwalked || node.kind !== 'folder' || !open.has(node.id) || read.current.has(node.id)) continue
      read.current.add(node.id)
      void syncFiles({ folder: node.id })
    }
  }, [open, s.fs])
  const go = () => { runtime().openFilesPage(); onOpened?.() }

  const { byId, childrenByParent } = useMemo(() => {
    const idMap = new Map<string, FNode>()
    const childMap = new Map<string | null, FNode[]>()
    for (const node of s.fs) {
      idMap.set(node.id, node)
      const list = childMap.get(node.parent)
      if (list !== undefined) list.push(node)
      else childMap.set(node.parent, [node])
    }
    for (const list of childMap.values()) {
      list.sort((a, b) => (a.kind === 'folder' ? 0 : 1) - (b.kind === 'folder' ? 0 : 1) || a.name.localeCompare(b.name))
    }
    return { byId: idMap, childrenByParent: childMap }
  }, [s.fs])

  const pendingNew = s.edit?.kind === 'new' && s.edit.in === undefined ? s.edit : null

  const { flatItems, visibleNodes, nodeIndexById, flatIndexById } = useMemo(() => {
    const items: FlatTreeItem[] = []
    const nodes: FlatNodeItem[] = []
    const nIdxMap = new Map<string, number>()
    const fIdxMap = new Map<string, number>()
    const walk = (parent: string | null, depth: number): void => {
      if (pendingNew !== null && pendingNew.parent === parent) {
        items.push({
          kind: 'new',
          key: `__new:${parent ?? 'root'}`,
          parent,
          depth,
          nodeType: pendingNew.type,
        })
      }
      const list = childrenByParent.get(parent) ?? []
      const setSize = list.length
      for (let idx = 0; idx < setSize; idx += 1) {
        const n = list[idx]!
        const folder = n.kind === 'folder'
        const hasChildren = (childrenByParent.get(n.id)?.length ?? 0) > 0
        const hasPendingChild = folder && pendingNew !== null && pendingNew.parent === n.id
        const hasArrow = folder && (hasChildren || hasPendingChild)
        const isOpen = folder && open.has(n.id)
        const nodeIndex = nodes.length
        const item: FlatNodeItem = {
          kind: 'node',
          key: n.id,
          node: n,
          depth,
          hasArrow,
          isOpen,
          posInSet: idx + 1,
          setSize,
          nodeIndex,
        }
        fIdxMap.set(n.id, items.length)
        nIdxMap.set(n.id, nodeIndex)
        items.push(item)
        nodes.push(item)
        if (folder && (isOpen || hasPendingChild)) {
          walk(n.id, depth + 1)
        }
      }
    }
    walk(null, 0)
    return { flatItems: items, visibleNodes: nodes, nodeIndexById: nIdxMap, flatIndexById: fIdxMap }
  }, [childrenByParent, open, pendingNew])

  const rovingId = (s.selected && nodeIndexById.has(s.selected))
    ? s.selected
    : (active && nodeIndexById.has(active))
      ? active
      : (visibleNodes[0]?.node.id ?? null)

  const isVirtualized = s.fs.length > VIRTUALIZE_THRESHOLD
  const [viewport, setViewport] = useState<{ readonly scrollTop: number; readonly height: number }>(() => ({
    scrollTop: savedTreeScrollBySpace.get(spaceKey) ?? 0,
    height: typeof window !== 'undefined' && window.innerHeight > 0 ? Math.min(window.innerHeight, 640) : 560,
  }))

  const syncViewportFromScroller = useCallback((scroller: HTMLElement | null) => {
    const treeEl = box.current
    if (!scroller || !treeEl) return
    const offsetTop = measureTreeOffsetTop(treeEl, scroller)
    const relScrollTop = Math.max(0, scroller.scrollTop - offsetTop)
    const height = scroller.clientHeight > 0
      ? scroller.clientHeight
      : (typeof window !== 'undefined' && window.innerHeight > 0 ? Math.min(window.innerHeight, 640) : 560)
    savedTreeScrollBySpace.set(spaceKey, scroller.scrollTop)
    setViewport((prev) => {
      const prevRow = Math.floor(prev.scrollTop / TREE_ROW_HEIGHT)
      const nextRow = Math.floor(relScrollTop / TREE_ROW_HEIGHT)
      if (prevRow === nextRow && Math.abs(prev.height - height) < TREE_ROW_HEIGHT) return prev
      return { scrollTop: relScrollTop, height }
    })
  }, [spaceKey])

  useLayoutEffect(() => {
    const treeEl = box.current
    const scroller = findScrollContainer(treeEl)
    if (!scroller || !treeEl) return
    const saved = savedTreeScrollBySpace.get(spaceKey)
    if (saved !== undefined && saved > 0 && scroller.scrollTop === 0) {
      scroller.scrollTop = saved
    }
    syncViewportFromScroller(scroller)
    const onScroll = (): void => { syncViewportFromScroller(scroller) }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    const roObs = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => { syncViewportFromScroller(scroller) })
      : null
    roObs?.observe(scroller)
    return () => {
      savedTreeScrollBySpace.set(spaceKey, scroller.scrollTop)
      scroller.removeEventListener('scroll', onScroll)
      roObs?.disconnect()
    }
  }, [spaceKey, isVirtualized, syncViewportFromScroller])

  const scrollFlatIndexIntoView = useCallback((flatIdx: number) => {
    const treeEl = box.current
    const scroller = findScrollContainer(treeEl)
    if (!treeEl || !scroller) return
    const offsetTop = measureTreeOffsetTop(treeEl, scroller)
    const rowTop = offsetTop + flatIdx * TREE_ROW_HEIGHT
    const rowBottom = rowTop + TREE_ROW_HEIGHT
    const viewH = scroller.clientHeight > 0 ? scroller.clientHeight : viewport.height
    if (rowTop < scroller.scrollTop) {
      scroller.scrollTop = rowTop
      syncViewportFromScroller(scroller)
    } else if (rowBottom > scroller.scrollTop + viewH) {
      scroller.scrollTop = Math.max(0, rowBottom - viewH)
      syncViewportFromScroller(scroller)
    }
  }, [viewport.height, syncViewportFromScroller])

  useEffect(() => {
    if (!active || !panelActive) return
    setFsState({ selected: active })
    const up = ancestors(s.fs, active).filter(a => !open.has(a))
    if (up.length) {
      setDirs(d => [...new Set([...d, ...up])])
      return
    }
    const flatIdx = flatIndexById.get(active)
    if (flatIdx !== undefined && isVirtualized) {
      scrollFlatIndexIntoView(flatIdx)
    }
    requestAnimationFrame(() => box.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' }))
  }, [active, panelActive])

  useLayoutEffect(() => {
    if (s.edit !== null || restoreFocus.current === null) return
    const id = restoreFocus.current
    restoreFocus.current = null
    const flatIdx = flatIndexById.get(id)
    if (flatIdx !== undefined && isVirtualized) scrollFlatIndexIntoView(flatIdx)
    box.current?.querySelector<HTMLElement>(`[data-fid="${CSS.escape(id)}"]`)?.focus()
  }, [s.edit, flatIndexById, isVirtualized, scrollFlatIndexIntoView])

  useLayoutEffect(() => {
    const targetId = pendingFocusRef.current
    if (targetId === null) return
    const el = box.current?.querySelector<HTMLElement>(`[data-fid="${CSS.escape(targetId)}"]`)
    if (el) {
      pendingFocusRef.current = null
      el.focus({ preventScroll: true })
    }
  })

  const focusNodeById = (id: string | undefined) => {
    if (!id) return
    setFsState({ selected: id })
    const flatIdx = flatIndexById.get(id)
    if (flatIdx !== undefined && isVirtualized) {
      scrollFlatIndexIntoView(flatIdx)
    }
    const existing = box.current?.querySelector<HTMLElement>(`[data-fid="${CSS.escape(id)}"]`)
    if (existing) {
      pendingFocusRef.current = null
      existing.focus()
    } else {
      pendingFocusRef.current = id
    }
  }

  const openNode = (n: FNode, pin: boolean) => {
    if (n.kind === 'folder') { toggle(n.id); return }
    setWb(w => openFileOp(w, n.id, pin)); go()
  }
  const openNodeSide = (n: FNode) => {
    setWb(w => (w.groups.length === 0 ? openFileOp(w, n.id, true) : openRight(w, w.focus || w.groups[0]!.id, tabOf('file', n.id))))
    go()
  }
  const folderView = (id: string) => { setWb(w => openTab(w, tabOf('dir', id))); go() }
  const startNew = (type: 'file' | 'folder', parent: string | null) => {
    if (parent && !open.has(parent)) setDirs(d => [...d, parent])
    setFsState({ edit: { kind: 'new', type, parent } })
  }
  const copyPath = async (id: string) => { const p = pathStr(s.fs, id); say((await copyText(p)) ? t('pathCopied') : t('clipboardBlocked') + p) }

  const revealInSystem = async (id: string) => {
    const rt = runtime()
    const ok = rt.revealInSystem === undefined ? false : await rt.revealInSystem(pathStr(s.fs, id))
    if (ok) say(t('revealedInFolder'))
    else push({ v: 'warning', title: t('revealUnavailable') })
  }
  const openWithSystem = async (id: string) => {
    const rt = runtime()
    const ok = rt.openWithSystemApp === undefined ? false : await rt.openWithSystemApp(pathStr(s.fs, id))
    if (ok) say(t('handedToTheSystemTo'))
    else push({ v: 'warning', title: t('openInAppUnavailable') })
  }

  const menuFor = (el: HTMLElement): MenuEntry[] => {
    const rt = runtime()
    const id = el.closest('[data-fid]')?.getAttribute('data-fid'); const n = id ? byId.get(id) : undefined
    const parent = n ? (n.kind === 'folder' ? n.id : n.parent) : null
    const news: MenuEntry[] = [
      { id: 'nf', label: t('newFile'), icon: FilePlus2, disabled: ro, onSelect: () => startNew('file', parent) },
      { id: 'nd', label: t('newFolder'), icon: FolderPlus, disabled: ro, onSelect: () => startNew('folder', parent) },
      ...(onRequestImport ? [{ id: 'import', label: t('uploadFiles'), icon: Upload, disabled: ro, onSelect: () => { onRequestImport(parent) } } as MenuEntry] : []),
    ]
    if (!n) {
      const canMount = rt.mountLocalFolder !== undefined || rt.openFolderSettings !== undefined
      return [
        ...news,
        ...(canMount ? [{ id: 'mount', label: t('mountFolder'), icon: FolderSymlink, disabled: s.role === 'viewer', onSelect: () => { void mountFolder() } } as MenuEntry] : []),
        { type: 'sep' },
        { id: 'refresh', label: t('refreshFiles'), icon: RefreshCw, onSelect: () => { void syncFiles({ asked: true }) } },
        { id: 'collapse', label: t('collapseAll'), icon: ChevronsDownUp, onSelect: () => { setDirs([]) } },
        { id: 'trash', label: t('recentlyDeleted'), icon: ArchiveRestore, onSelect: () => setFsState({ dlg: { kind: 'trash', id: '' } }) },
      ]
    }
    return [
      ...(n.kind === 'folder'
        ? [{ id: 'view', label: t('openFolderView'), icon: LayoutList, onSelect: () => folderView(n.id) } as MenuEntry, { type: 'sep' } as MenuEntry]
        : [{ id: 'open', label: t('open'), icon: ExternalLink, onSelect: () => openNode(n, true) } as MenuEntry, { id: 'openSide', label: t('openToTheSide'), icon: Columns2, onSelect: () => openNodeSide(n) } as MenuEntry, { id: 'versions', label: t('versions'), icon: History, onSelect: () => setFsState({ dlg: { kind: 'versions', id: n.id } }) } as MenuEntry, { type: 'sep' } as MenuEntry]),
      ...news, { type: 'sep' },
      { id: 'dupe', label: t('duplicate'), icon: CopyPlus, disabled: ro, onSelect: () => { void duplicateNode(n.id).then((nid) => { if (nid) say(t('duplicated')) }) } },
      { id: 'rename', label: t('rename'), icon: Pencil, shortcut: 'F2', disabled: ro, onSelect: () => setFsState({ edit: { kind: 'rename', id: n.id } }) },
      { id: 'move', label: t('moveTo'), icon: FolderInput, disabled: ro, onSelect: () => setFsState({ dlg: { kind: 'move', id: n.id } }) },
      { type: 'sep' },
      { id: 'copy', label: t('copyPath'), icon: Copy, onSelect: () => void copyPath(n.id) },
      { id: 'reveal', label: t('revealInFolder'), icon: FolderSearch, onSelect: () => { void revealInSystem(n.id) } },
      ...(n.kind === 'folder' ? [] : [{ id: 'sys', label: t('openWithSystemApp'), icon: ExternalLink, onSelect: () => { void openWithSystem(n.id) } } as MenuEntry]),
      { type: 'sep' },
      { id: 'delete', label: t('delete'), icon: Trash2, danger: true, disabled: ro, onSelect: () => setFsState({ dlg: { kind: 'delete', id: n.id } }) },
    ]
  }

  const input = (init: string, onDone0: (v: string | null, restore: boolean) => void, ph?: string, check?: (v: string) => string | null) => { let fired = false; const onDone = (v: string | null, restore: boolean) => { if (fired) return; fired = true; setErr(null); onDone0(v, restore) }; return (
    <input className={k('fl-tr-in')} autoFocus defaultValue={init} placeholder={ph} aria-label={t('name')} spellCheck={false}
      ref={(el) => { if (el && !el.dataset.sel) { el.dataset.sel = '1'; const dot = init.lastIndexOf('.'); el.setSelectionRange(0, dot > 0 ? dot : init.length) } }}
      onClick={e => e.stopPropagation()} aria-invalid={!!err} onChange={() => err && setErr(null)}
      onKeyDown={(e) => { e.stopPropagation(); if (isComposingKey(e)) return; if (e.key === 'Enter') { const p = check?.(e.currentTarget.value); if (p) setErr(p); else onDone(e.currentTarget.value, true) } else if (e.key === 'Escape') onDone(null, true) }}
      onBlur={(e) => { if (s.edit !== null && saving.current === s.edit) return; const keep = e.relatedTarget === null || !!box.current?.contains(e.relatedTarget); const p = check?.(e.currentTarget.value); if (p && e.currentTarget.value.trim()) { push({ v: 'warning', title: p }); onDone(null, keep) } else onDone(e.currentTarget.value, keep) }} />
  ) }
  // The field stays until the Host answers, so a name it refuses as taken is corrected in place.
  const saving = useRef<FsState['edit']>(null)
  const commit = (run: (onTaken: () => void) => Promise<boolean>) => {
    const field = s.edit
    if (field !== null && saving.current === field) return
    saving.current = field
    let taken = false
    // Another field can open before the Host answers, so an answer only closes the field it belongs to.
    void run(() => { taken = true; setErr(ptext('dup')) })
      .then(() => { if (!taken) setFsState(now => (now.edit === field ? { edit: null } : {})) })
      .finally(() => { if (saving.current === field) saving.current = null })
  }
  const commitNew = (v: string | null, type: 'file' | 'folder', parent: string | null) => {
    const name = v?.trim()
    if (!name) { setFsState({ edit: null }); return }
    commit(async (onTaken) => {
      const id = await createNode(type, name, parent, undefined, onTaken)
      if (id === null) return false
      if (type === 'folder') setDirs(d => (d.includes(id) ? d : [...d, id]))
      else { setWb(w => openFileOp(w, id, true)); runtime().openFilesPage() }
      return true
    })
  }
  const commitRename = (v: string | null, id: string, restore: boolean) => {
    if (restore) restoreFocus.current = id
    const name = v?.trim()
    if (!name) { setFsState({ edit: null }); return }
    commit(async onTaken => (await renameNode(id, name, onTaken)).ok)
  }

  const errRow = (depth: number) => err ? <div className={k('fl-tr-err')} role="alert" style={{ paddingLeft: BASE_INDENT_PX + 40 + depth * LEVEL_INDENT_PX }}>{err}</div> : null

  const renderNewItem = (depth: number, parent: string | null, key: string, nodeType: 'file' | 'folder', showGuides: boolean, pinnedStyle?: CSSProperties): ReactNode => (
    <div key={key} style={pinnedStyle}>
      <div className={k('tree-row fl-tr')} style={{ paddingLeft: BASE_INDENT_PX + depth * LEVEL_INDENT_PX }}>
        <span className={k('tree-gap')} aria-hidden="true" />
        {nodeType === 'file' ? <FilePlus2 size={14} /> : <FolderPlus size={14} />}
        {input('', (v) => { commitNew(v, nodeType, parent) }, nodeType === 'file' ? t('fileName') : t('folderName'), (v) => { const p = v.trim() ? nameProblem(s.fs, parent, v) : null; return p ? ptext(p) : null })}
        {showGuides && Array.from({ length: depth }, (_, lv) => (
          <i key={lv} aria-hidden="true" className={k('fl-tr-guide')} style={{ left: BASE_INDENT_PX + GUIDE_OFFSET_PX + lv * LEVEL_INDENT_PX }} />
        ))}
      </div>
      {errRow(depth)}
    </div>
  )

  const renderNodeRow = (item: FlatNodeItem, showGuides: boolean, childrenGroup?: ReactNode, pinnedStyle?: CSSProperties): ReactNode => {
    const { node: n, depth, hasArrow, isOpen, posInSet, setSize, nodeIndex } = item
    const folder = n.kind === 'folder'
    const editing = s.edit?.kind === 'rename' && s.edit.id === n.id
    const isActive = panelActive && active === n.id
    const isSelected = panelActive && (s.selected ? s.selected === n.id : active === n.id)

    return (
      <div key={n.id} style={pinnedStyle}>
        <div
          role="treeitem"
          aria-level={depth + 1}
          aria-posinset={posInSet}
          aria-setsize={setSize}
          aria-expanded={folder ? isOpen : undefined}
          aria-selected={isSelected}
          tabIndex={rovingId === n.id ? 0 : -1}
          data-fid={n.id}
          data-has-arrow={hasArrow || undefined}
          data-active={isActive || undefined}
          data-selected={isSelected}
          className={k('tree-row fl-tr')}
          style={{ paddingLeft: BASE_INDENT_PX + depth * LEVEL_INDENT_PX }}
          draggable={!editing}
          onFocus={() => { if (s.selected !== n.id) setFsState({ selected: n.id }) }}
          onDragStart={(e) => {
            setDraggingId(n.id)
            e.dataTransfer.setData('application/x-fl-file', n.id)
            e.dataTransfer.effectAllowed = 'copyMove'
          }}
          onDragEnd={() => { setDraggingId(null) }}
          onDragOver={(e) => {
            if (folder && (e.dataTransfer.types.includes('application/x-fl-file') || (!ro && onDropExternal && hasExternalFiles(e.dataTransfer)))) {
              e.preventDefault()
              e.currentTarget.dataset.over = 'true'
            }
          }}
          onDragLeave={(e) => { delete e.currentTarget.dataset.over }}
          onDrop={(e) => {
            delete e.currentTarget.dataset.over
            if (folder && !ro && onDropExternal && hasExternalFiles(e.dataTransfer)) {
              e.preventDefault()
              e.stopPropagation()
              void extractTransferEntries(e.dataTransfer).then((entries) => { onDropExternal(entries, n.id) }, () => { pushToast({ v: 'warning', title: t('uploadReadFailed') }) })
              return
            }
            const id = e.dataTransfer.getData('application/x-fl-file')
            const dragged = id ? byId.get(id) : undefined
            if (folder && id && dragged && dragged.parent !== n.id && id !== n.id && !withinMap(byId, n.id, id)) {
              e.preventDefault()
              void moveNode(id, n.id).then((r) => { if (r.ok) say(t('movedTo') + n.name) })
            }
          }}
          onClick={(e) => { if (e.detail < 2 && !editing) { setFsState({ selected: n.id }); openNode(n, false) } }}
          onDoubleClick={() => { if (!editing && n.kind !== 'folder') { setFsState({ selected: n.id }); openNode(n, true) } }}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget || isComposingKey(e)) return
            if (e.key === 'Home') { e.preventDefault(); focusNodeById(visibleNodes[0]?.node.id) }
            else if (e.key === 'End') { e.preventDefault(); focusNodeById(visibleNodes.at(-1)?.node.id) }
            else if (e.key === 'ArrowDown') { e.preventDefault(); if (nodeIndex >= 0) focusNodeById(visibleNodes[nodeIndex + 1]?.node.id) }
            else if (e.key === 'ArrowUp') { e.preventDefault(); if (nodeIndex > 0) focusNodeById(visibleNodes[nodeIndex - 1]?.node.id) }
            else if (e.key === 'ArrowRight') {
              if (folder && !isOpen) { e.preventDefault(); toggle(n.id) }
              else if (folder && isOpen) { e.preventDefault(); const first = childrenByParent.get(n.id)?.[0]; if (first) focusNodeById(first.id) }
            } else if (e.key === 'ArrowLeft') {
              if (folder && isOpen) { e.preventDefault(); toggle(n.id) }
              else if (n.parent) { e.preventDefault(); focusNodeById(n.parent) }
            } else if (e.key === ' ') { e.preventDefault(); openNode(n, false) }
            else if (e.key === 'Enter') { e.preventDefault(); if (folder) toggle(n.id); else openNode(n, true) }
            else if (e.key === 'F2' && !ro) { e.preventDefault(); setFsState({ edit: { kind: 'rename', id: n.id } }) }
            else if (!ro && (e.key === 'Delete' || (e.key === 'Backspace' && e.metaKey))) { e.preventDefault(); setFsState({ dlg: { kind: 'delete', id: n.id } }) }
          }}
        >
          {hasArrow && (
            <span className={k('tree-chev')} onClick={(e) => { e.stopPropagation(); if (e.detail < 2) { setFsState({ selected: n.id }); toggle(n.id) } }}>
              <ChevronRight size={12} className={k('tree-chev-ic')} data-open={isOpen} />
            </span>
          )}
          {!hasArrow && <span className={k('tree-gap')} aria-hidden="true" />}
          <FIcon file={n} open={isOpen} />
          {editing ? input(n.name, (v, restore) => { commitRename(v, n.id, restore) }, undefined, (v) => { const p = nameProblem(s.fs, n.parent, v, n.id); return p ? ptext(p) : null }) : <span className={k('grow trunc')}>{n.name}</span>}
          {folder && n.unwalked && !editing && <span className={k('t-ui c2')} title={t('skippedFolder')}>{t('skippedMark')}</span>}
          {!editing && isDirty(s, n.id) && <span className={k('fl-dot fl-tr-dot')} role="img" aria-label={t('unsaved')} />}
          {showGuides && Array.from({ length: depth }, (_, lv) => (
            <i key={lv} aria-hidden="true" className={k('fl-tr-guide')} style={{ left: BASE_INDENT_PX + GUIDE_OFFSET_PX + lv * LEVEL_INDENT_PX }} />
          ))}
        </div>
        {editing && errRow(depth)}
        {childrenGroup}
      </div>
    )
  }

  const renderFlatItem = (item: FlatTreeItem, pinnedStyle?: CSSProperties): ReactNode =>
    item.kind === 'new'
      ? renderNewItem(item.depth, item.parent, item.key, item.nodeType, true, pinnedStyle)
      : renderNodeRow(item, true, undefined, pinnedStyle)

  const renderNestedSubtree = (parent: string | null, depth: number): ReactNode => {
    const list = childrenByParent.get(parent) ?? []
    const setSize = list.length
    return (
      <>
        {pendingNew !== null && pendingNew.parent === parent && renderNewItem(depth, parent, `__new:${parent ?? 'root'}`, pendingNew.type, false)}
        {list.map((n, idx) => {
          const folder = n.kind === 'folder'
          const hasChildren = (childrenByParent.get(n.id)?.length ?? 0) > 0
          const hasPendingChild = folder && pendingNew !== null && pendingNew.parent === n.id
          const hasArrow = folder && (hasChildren || hasPendingChild)
          const isOpen = folder && open.has(n.id)
          const item: FlatNodeItem = {
            kind: 'node',
            key: n.id,
            node: n,
            depth,
            hasArrow,
            isOpen,
            posInSet: idx + 1,
            setSize,
            nodeIndex: nodeIndexById.get(n.id) ?? -1,
          }
          const group = folder && (hasChildren || hasPendingChild)
            ? (
              <Collapse open={isOpen || hasPendingChild}>
                <div role="group" className={k('fl-tr-g')} style={{ '--gx': `${BASE_INDENT_PX + GUIDE_OFFSET_PX + depth * LEVEL_INDENT_PX}px` } as CSSProperties}>
                  {renderNestedSubtree(n.id, depth + 1)}
                </div>
              </Collapse>
            )
            : undefined
          return renderNodeRow(item, false, group)
        })}
      </>
    )
  }

  const totalRows = flatItems.length
  let startIndex = 0
  let endIndex = totalRows
  if (isVirtualized) {
    const visibleCount = Math.max(1, Math.ceil(viewport.height / TREE_ROW_HEIGHT)) + VIRTUAL_OVERSCAN * 2
    startIndex = Math.max(0, Math.min(totalRows - 1, Math.floor(viewport.scrollTop / TREE_ROW_HEIGHT) - VIRTUAL_OVERSCAN))
    endIndex = Math.min(totalRows, startIndex + visibleCount)
  }
  const topPad = isVirtualized ? startIndex * TREE_ROW_HEIGHT : 0
  const bottomPad = isVirtualized ? Math.max(0, (totalRows - endIndex) * TREE_ROW_HEIGHT) : 0
  const windowSlice = isVirtualized ? flatItems.slice(startIndex, endIndex) : flatItems

  const pinnedItems: { readonly item: FlatTreeItem; readonly flatIdx: number }[] = []
  if (isVirtualized) {
    const mustKeepIds = new Set<string>()
    if (draggingId !== null) mustKeepIds.add(draggingId)
    if (s.edit?.kind === 'rename') mustKeepIds.add(s.edit.id)
    for (const keepId of mustKeepIds) {
      const idx = flatIndexById.get(keepId)
      if (idx !== undefined && (idx < startIndex || idx >= endIndex)) {
        pinnedItems.push({ item: flatItems[idx]!, flatIdx: idx })
      }
    }
    if (pendingNew !== null) {
      const newIdx = flatItems.findIndex(it => it.kind === 'new')
      if (newIdx >= 0 && (newIdx < startIndex || newIdx >= endIndex)) {
        pinnedItems.push({ item: flatItems[newIdx]!, flatIdx: newIdx })
      }
    }
  }

  return (
    <>
      <ContextMenu items={menuFor} width={230}>
        <div
          ref={box}
          role="tree"
          aria-label={t('files')}
          className={k('fl-tree')}
          style={isVirtualized ? { paddingTop: topPad, paddingBottom: bottomPad + 8 } : undefined}
          onDragOver={(e) => { if (e.target === e.currentTarget && e.dataTransfer.types.includes('application/x-fl-file')) e.preventDefault() }}
          onDrop={(e) => {
            if (e.target !== e.currentTarget) return
            const id = e.dataTransfer.getData('application/x-fl-file')
            const dragged = id ? byId.get(id) : undefined
            if (id && dragged && dragged.parent !== null) {
              void moveNode(id, null).then((r) => { if (r.ok) say(t('movedToTheRoot')) })
            }
          }}
        >
          {isVirtualized
            ? (
              <>
                {windowSlice.map(item => renderFlatItem(item))}
                {pinnedItems.map(({ item, flatIdx }) =>
                  renderFlatItem(item, { position: 'absolute', top: flatIdx * TREE_ROW_HEIGHT, left: 0, right: 0 }),
                )}
              </>
            )
            : renderNestedSubtree(null, 0)}
        </div>
      </ContextMenu>
      <FilesDialogs />
    </>
  )
}

/** What the delete dialog reads of a page: the files its body references. */
interface PageRef {
  readonly id: string
  readonly title: string
  readonly trashed?: boolean
  readonly mentions?: { readonly files: readonly string[] }
}

const NO_PAGES: readonly PageRef[] = []

/** Pages the workspace store holds. The `doc` kind is declared by the Docs package, which Files does not depend on. */
function pageRefs(ws: object): readonly PageRef[] {
  return (ws as { view(kind: string): { readonly items: readonly PageRef[] } | undefined }).view('doc')?.items ?? NO_PAGES
}

/** Delete confirmation (permanent, no trash) and move picker, shared by the explorer, tab menus and the folder view. */
export function FilesDialogs() {
  const t = useT(); const s = useFs(); const { push } = useToasts()
  const [clash, setClash] = useState<string | null | undefined>(undefined)
  const [held, setHeld] = useState<DeleteBindings | null>(null)
  const [done, setDone] = useState<readonly string[]>([])
  const rt = runtime()
  const tabs = useSyncExternalStore(useCallback((l: () => void) => rt.ws.subscribe(l), [rt]), () => rt.ws.view('tab'))
  const pages = useSyncExternalStore(useCallback((l: () => void) => rt.ws.subscribe(l), [rt]), () => pageRefs(rt.ws))
  const d = s.dlg
  // Page references name the pages before the first delete attempt; the kind is not loaded by the Files page itself.
  useEffect(() => { if (d?.kind === 'delete') void rt.ws.load('doc' as never) }, [d?.kind, rt])
  const close = () => { setHeld(null); setDone([]); setClash(undefined); setFsState({ dlg: null }) }
  if (d?.kind === 'trash') return <FilesTrash onClose={close} />
  if (d?.kind === 'versions') return <FileVersionsDialog fileId={d.id} onClose={close} />
  const ids = d ? [d.id, ...d.siblings ?? []].filter(id => s.fs.some(f => f.id === id)) : []
  const n = s.fs.find(f => f.id === ids[0])
  if (!d || !n) return null
  const batch = ids.length > 1 || done.length > 0
  const subIds: string[] = s.fs.filter(f => ids.some(id => within(s.fs, f.id, id))).map(f => f.id); const count = subIds.length - ids.length; const dirty = subIds.filter(id => isDirty(s, id)).length
  const tabsOpen = held !== null ? held.filter(b => b.why === 'tab') : tabs.items.filter(x => subIds.includes(x.fileId)).map(x => ({ id: x.id, label: x.title }))
  // The pages the client holds name the files they reference; the Host's refusal adds any it knows beyond them.
  const referrers = new Map<string, string>(pages
    .filter(page => page.trashed !== true && page.mentions?.files.some(file => subIds.includes(file)) === true)
    .map(page => [page.id, page.title]))
  for (const binding of held ?? []) if (binding.why !== 'tab') referrers.set(binding.id, binding.label ?? formatUiPrimitiveText('unnamed.item'))
  const usedBy = [...referrers.values()]
  const agentBusy = !!s.agent && subIds.includes(s.agent.file); const many = count >= 50
  const trash = async () => {
    const trashed = [...done]
    const bindings: DeleteBindings[number][] = []
    for (const id of ids) {
      let r = await deleteNode(id, held !== null)
      // Confirming closes the tabs and drops the references the dialog named; any other use is shown first.
      const named = (binding: DeleteBindings[number]): boolean => referrers.has(binding.id) || tabsOpen.some(x => x.id === binding.id)
      if (!r.ok && r.status === 'in-use' && r.bindings.every(named)) r = await deleteNode(id, true)
      if (r.ok) trashed.push(id)
      else if (r.status === 'in-use') bindings.push(...r.bindings)
    }
    if (bindings.length > 0) { setDone(trashed); setHeld(bindings); return }
    close()
    if (trashed.length === 0) return
    const many = trashed.length > 1
    push({
      v: 'success', title: t('movedToTrash') + (many ? t('items', { length: trashed.length }) : n.name), action: t('undo'),
      onAction: many ? () => { void (async () => { for (const id of trashed) await restoreNode(id) })() } : undoDelete,
    })
  }
  if (d.kind === 'delete') return (
    <ConfirmDialog title={batch ? t('moveItemsToTrash', { count: ids.length }) : t('delete2', { name: n.name })} confirmLabel={held !== null || tabsOpen.length > 0 || usedBy.length > 0 ? t('stopAndDelete') : t('moveToTrash')} onClose={close}
      onConfirm={() => { void trash() }}>
      <ul>
        <li>{batch ? s.fs.filter(f => ids.includes(f.id)).map(f => f.name).join(t('listJoin')) : n.kind === 'folder' ? (count === 1 ? t('deletesTheFolderAndItsOne') : t('deletesTheFolderAndIts', { count })) : t('deletesThisFile')}</li>
        <li>{t('itMovesToTheTrash')}</li>
        {tabsOpen.length > 0 && <li>{t(tabsOpen.length === 1 ? 'openTabsWillCloseOne' : 'openTabsWillClose', { length: tabsOpen.length, p2: tabsOpen.map(b => b.label ?? formatUiPrimitiveText('unnamed.item')).join(t('listJoin')) })}</li>}
        {usedBy.length > 0 && <li>{t(usedBy.length === 1 ? 'usedByPagesTheReferencesOne' : 'usedByPagesTheReferences', { length: usedBy.length, p2: usedBy.join(t('listJoin')) })}</li>}
        {dirty > 0 && <li>{dirty === 1 ? t('filesHaveUnsavedChangesThatOne') : t('filesHaveUnsavedChangesThat', { dirty })}</li>}
        {agentBusy && <li>{t('isWritingAFileInside', { name: s.agent!.name })}</li>}
        {many && <li>{t('thisIsALotOf')}</li>}
      </ul>
    </ConfirmDialog>
  )
  const dest = (to: string | null) => {
    if (nameProblem(s.fs, to, n.name, n.id) === 'dup' && clash === undefined) { setClash(to); return }
    const prev = n.parent
    // The Host can know a taken name this window has not loaded yet; its refusal asks the same question.
    let taken = false
    void moveNode(n.id, to, () => { taken = true; setClash(to) }).then((r) => { if (taken) return; close(); if (r.ok) push({ v: 'success', title: t('movedTo') + (to ? s.fs.find(f => f.id === to)!.name : t('theRoot')), action: t('undo'), onAction: () => { void moveNode(n.id, prev) } }) })
  }
  const keepBoth = () => {
    const to = clash ?? null; const nm = n.name; const prev = n.parent; const dot = nm.lastIndexOf('.'); let k = 2; let out = nm
    do { out = dot > 0 ? `${nm.slice(0, dot)} (${k})${nm.slice(dot)}` : `${nm} (${k})`; k++ }
    while (nameProblem(s.fs, to, out) !== null || nameProblem(s.fs, prev, out, n.id) !== null)
    const undo = () => { void moveNode(n.id, prev).then(async (r) => { if (r.ok) await renameNode(n.id, nm) }) }
    void renameNode(n.id, out).then(async (renamed) => { const moved = renamed.ok && (await moveNode(n.id, to)).ok; close(); if (moved) push({ v: 'success', title: t('movedAndRenamedTo') + out, action: t('undo'), onAction: undo }) })
  }
  const replace = async () => {
    const dup = s.fs.find(f => f.parent === clash && f.name.toLowerCase() === n.name.toLowerCase() && f.id !== n.id); const prev = n.parent
    if (dup) {
      let r = await deleteNode(dup.id)
      // Replacing closes the open tabs; any other use is shown before it is dropped.
      const named = (binding: DeleteBindings[number]): boolean => binding.why === 'tab' || held?.some(x => x.id === binding.id) === true
      if (!r.ok && r.status === 'in-use' && r.bindings.every(named)) r = await deleteNode(dup.id, true)
      if (!r.ok) {
        if (r.status === 'in-use') setHeld(r.bindings)
        else close()
        return
      }
    }
    const r = await moveNode(n.id, clash ?? null); close()
    if (r.ok) push({ v: 'success', title: t('replaced'), action: t('undo'), onAction: () => { void moveNode(n.id, prev).then(async (back) => { if (back.ok && dup) await restoreNode(dup.id) }) } })
  }
  const heldUses = (held ?? []).filter(b => b.why !== 'tab').map(b => b.label ?? formatUiPrimitiveText('unnamed.item'))
  if (clash !== undefined) return (
    <ConfirmDialog title={t('alreadyExistsThere', { name: n.name })} confirmLabel={held === null ? t('replace') : t('stopAndDelete')} onClose={() => { setHeld(null); setClash(undefined) }}
      onConfirm={() => { void replace() }}>
      {t('replacingDeletesTheOneAt')}
      {heldUses.length > 0 && <p>{t(heldUses.length === 1 ? 'usedByPagesTheReferencesOne' : 'usedByPagesTheReferences', { length: heldUses.length, p2: heldUses.join(t('listJoin')) })}</p>}
      <div className={k('row')} style={{ marginTop: 8 }}><Button variant="ghost" size="sm" className={k('fl-edge-start')} onClick={keepBoth}>{t('keepBoth')}</Button></div>
    </ConfirmDialog>
  )
  return (
    <Dialog title={t('move', { name: n.name })} size="sm" onClose={close} footer={<Button variant="ghost" onClick={close}>{t('cancel')}</Button>}>
      <div className={k('fl-dest')} role="listbox" aria-label={t('destinationFolder')}>
        <button className={k('menu-item')} role="option" aria-selected={n.parent == null} onClick={() => dest(null)}><FIcon /><span className={k('grow')}>{t('filesRoot')}</span></button>
        {s.fs.filter(f => f.kind === 'folder' && f.id !== n.id && !within(s.fs, f.id, n.id)).map(f => <button key={f.id} className={k('menu-item')} role="option" aria-selected={n.parent === f.id} onClick={() => dest(f.id)}><FIcon /><span className={k('grow trunc')}>{pathStr(s.fs, f.id)}</span></button>)}
      </div>
    </Dialog>
  )
}
