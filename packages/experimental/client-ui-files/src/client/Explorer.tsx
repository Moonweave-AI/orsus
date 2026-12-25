/* oxlint-disable @stylistic/max-len, typescript/no-non-null-assertion, typescript/no-confusing-void-expression -- Markup and handlers ported from the design lab stay single-expression lines and return state-setter calls; each assertion follows a lookup in the same expression. */
import { k } from './cx.ts'
import { Button, ContextMenu, Collapse, type MenuEntry } from './kit.ts'
import { Dialog, ConfirmDialog } from './dialogs.tsx'
import { runtime, useT, useToasts } from './runtime.tsx'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, useCallback, useSyncExternalStore } from 'react'
import { ChevronRight, ChevronsDownUp, Columns2, Copy, CopyPlus, ExternalLink, FilePlus2, FolderInput, FolderOpen, FolderPlus, FolderSearch, History, LayoutList, Pencil, RefreshCw, Trash2 } from 'lucide-react'
import { ancestors, kids, pathStr, type FNode } from './data.ts'
import { FilesTrash, FileVersionsDialog, useMountFolder, useProblemText } from './Extra.tsx'
import { FIcon, copyText } from './parts.tsx'
import { type DeleteBindings, type FsState, createNode, deleteNode, restoreNode, duplicateNode, nameProblem, undoDelete, isDirty, moveNode, openFileOp, openRight, openTab, renameNode, setFsState, tabOf, useFs, useOpenDirs, useWb } from './store.ts'
import { isComposingKey } from '@moonweaveai/orsus-client-ui-primitives'

/** Id of the file shown in the focused group (file or live-preview tab), or null. */
export function useActiveFile(): string | null {
  const [wb] = useWb()
  const g = wb.groups.find(x => x.id === wb.focus) ?? wb.groups[0]
  const tab = g?.tabs.find(x => x.key === g.active)
  return tab && tab.kind !== 'dir' ? tab.ref : null
}

const sorted = (fs: FNode[], p: string | null) => kids(fs, p).sort((a, b) => (a.kind === 'folder' ? 0 : 1) - (b.kind === 'folder' ? 0 : 1) || a.name.localeCompare(b.name))
const within = (fs: FNode[], id: string, of: string): boolean => { let c = fs.find(f => f.id === id); while (c) { if (c.id === of) return true; c = fs.find(f => f.id === c!.parent) } return false }

/**
 * The single explorer of the workbench: the shell sidebar Files tree. Click opens a preview tab (italic, replaced by the next click), double-click or Enter pins it. The active file is highlighted and revealed. Rows drag onto an editor group (open there) or onto a folder (move). F2 renames inline; the context menu holds New file, New folder, Rename, Move, Copy path, Reveal in Finder, Open with system app and Delete.
 * @param props.panelActive - whether the Files main panel is active; when false, tree rows suppress selection highlights.
 * @param props.onOpened - called after a row opens a file or folder; creating one keeps the tree open.
 */
export function FilesExplorer({ panelActive = true, onOpened }: { panelActive?: boolean; onOpened?: (() => void) | undefined } = {}) {
  const t = useT(); const s = useFs(); const { push } = useToasts()
  const [, setWb] = useWb(); const [dirs, setDirs] = useOpenDirs()
  const active = useActiveFile(); const box = useRef<HTMLDivElement>(null); const restoreFocus = useRef<string | null>(null)
  const open = useMemo(() => new Set(dirs), [dirs])
  const toggle = (id: string) => setDirs(d => (d.includes(id) ? d.filter(x => x !== id) : [...d, id]))
  const say = (title: string) => push({ v: 'success', title })
  const ro = s.role === 'viewer'; const ptext = useProblemText(); const [err, setErr] = useState<string | null>(null)
  const mountFolder = useMountFolder()
  useEffect(() => { setFsState({ tree: true }); return () => { setFsState({ tree: false }) } }, [])
  const go = () => { runtime().openFilesPage(); onOpened?.() }

  const visibleIds = useMemo(() => {
    const out: string[] = []
    const walk = (parent: string | null) => {
      for (const n of sorted(s.fs, parent)) {
        out.push(n.id)
        if (n.kind === 'folder' && open.has(n.id)) walk(n.id)
      }
    }
    walk(null)
    return out
  }, [s.fs, open])
  const rovingId = (s.selected && visibleIds.includes(s.selected))
    ? s.selected
    : (active && visibleIds.includes(active))
      ? active
      : (visibleIds[0] ?? null)

  useEffect(() => {
    if (!active || !panelActive) return
    setFsState({ selected: active })
    const up = ancestors(s.fs, active).filter(a => !open.has(a))
    if (up.length) setDirs(d => [...new Set([...d, ...up])])
    requestAnimationFrame(() => box.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' }))
  }, [active, panelActive])

  useLayoutEffect(() => {
    if (s.edit !== null || restoreFocus.current === null) return
    const id = restoreFocus.current
    restoreFocus.current = null
    box.current?.querySelector<HTMLElement>(`[data-fid="${CSS.escape(id)}"]`)?.focus()
  }, [s.edit])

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
    if (ok) say(t('revealedInFinder'))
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
    const id = el.closest('[data-fid]')?.getAttribute('data-fid'); const n = id ? s.fs.find(f => f.id === id) : undefined
    const parent = n ? (n.kind === 'folder' ? n.id : n.parent) : null
    const news: MenuEntry[] = [{ id: 'nf', label: t('newFile'), icon: FilePlus2, disabled: ro, onSelect: () => startNew('file', parent) }, { id: 'nd', label: t('newFolder'), icon: FolderPlus, disabled: ro, onSelect: () => startNew('folder', parent) }]
    if (!n) {
      const canMount = rt.mountLocalFolder !== undefined || rt.openFolderSettings !== undefined
      return [
        ...news, { type: 'sep' },
        ...(canMount ? [{ id: 'mount', label: t('mountFolder'), icon: FolderOpen, disabled: ro, onSelect: () => { void mountFolder() } } as MenuEntry] : []),
        { id: 'refresh', label: t('refreshFiles'), icon: RefreshCw, onSelect: () => { void rt.ws.act('syncFiles', {}) } },
        { id: 'collapse', label: t('collapseAll'), icon: ChevronsDownUp, onSelect: () => { setDirs([]) } },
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
      { id: 'reveal', label: t('revealInFinder'), icon: FolderSearch, onSelect: () => { void revealInSystem(n.id) } },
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

  const focusRow = (el: HTMLElement | null | undefined) => {
    if (!el) return
    const fid = el.dataset.fid
    if (fid) setFsState({ selected: fid })
    el.focus()
  }

  const errRow = (depth: number) => err ? <div className={k('fl-tr-err')} role="alert" style={{ paddingLeft: 48 + depth * 14 }}>{err}</div> : null
  const newRow = (parent: string | null, depth: number, type: 'file' | 'folder') => (
    <>
      <div className={k('tree-row fl-tr')} style={{ paddingLeft: 6 + depth * 14 }}>
        <span className={k('tree-chev')} />
        <FIcon />
        {input('', (v) => { commitNew(v, type, parent) }, type === 'file' ? t('fileName') : t('folderName'), (v) => { const p = v.trim() ? nameProblem(s.fs, parent, v) : null; return p ? ptext(p) : null })}
      </div>
      {errRow(depth)}
    </>
  )
  const render = (parent: string | null, depth: number): ReactNode => (
    <>
      {s.edit?.kind === 'new' && s.edit.in === undefined && s.edit.parent === parent && newRow(parent, depth, s.edit.type)}
      {sorted(s.fs, parent).map((n) => {
        const folder = n.kind === 'folder'; const isOpen = open.has(n.id); const editing = s.edit?.kind === 'rename' && s.edit.id === n.id
        const isActive = panelActive && active === n.id
        const isSelected = panelActive && (s.selected ? s.selected === n.id : active === n.id)
        return (
          <div key={n.id}>
            <div role="treeitem" aria-level={depth + 1} aria-expanded={folder ? isOpen : undefined} aria-selected={isSelected} tabIndex={rovingId === n.id ? 0 : -1} data-fid={n.id} data-active={isActive || undefined} data-selected={isSelected} className={k('tree-row fl-tr')}
              style={{ paddingLeft: 6 + depth * 14 }} draggable={!editing}
              onFocus={() => { if (s.selected !== n.id) setFsState({ selected: n.id }) }}
              onDragStart={(e) => { e.dataTransfer.setData('application/x-fl-file', n.id); e.dataTransfer.effectAllowed = 'copyMove' }}
              onDragOver={(e) => { if (folder && e.dataTransfer.types.includes('application/x-fl-file')) { e.preventDefault(); e.currentTarget.dataset.over = 'true' } }}
              onDragLeave={(e) => { delete e.currentTarget.dataset.over }}
              onDrop={(e) => { delete e.currentTarget.dataset.over; const id = e.dataTransfer.getData('application/x-fl-file'); const dragged = id ? s.fs.find(f => f.id === id) : undefined; if (folder && id && dragged && dragged.parent !== n.id && id !== n.id && !within(s.fs, n.id, id)) { e.preventDefault(); void moveNode(id, n.id).then((r) => { if (r.ok) say(t('movedTo') + n.name) }) } }}
              onClick={() => { if (!editing) { setFsState({ selected: n.id }); openNode(n, false) } }}
              onDoubleClick={() => { if (!editing && n.kind !== 'folder') { setFsState({ selected: n.id }); openNode(n, true) } }}
              onKeyDown={(e) => {
                const rows = [...box.current!.querySelectorAll<HTMLElement>('[role=treeitem]')].filter(el => !el.closest('[inert]'))
                const i = rows.indexOf(e.currentTarget)
                if (e.key === 'ArrowDown') { e.preventDefault(); focusRow(rows[i + 1]) }
                else if (e.key === 'ArrowUp') { e.preventDefault(); focusRow(rows[i - 1]) }
                else if (e.key === 'ArrowRight') {
                  if (folder && !isOpen) { e.preventDefault(); toggle(n.id) }
                  else if (folder && isOpen) { e.preventDefault(); const first = sorted(s.fs, n.id)[0]; if (first) focusRow(box.current!.querySelector<HTMLElement>(`[data-fid="${CSS.escape(first.id)}"]`)) }
                } else if (e.key === 'ArrowLeft') {
                  if (folder && isOpen) { e.preventDefault(); toggle(n.id) }
                  else if (n.parent) { e.preventDefault(); focusRow(box.current!.querySelector<HTMLElement>(`[data-fid="${CSS.escape(n.parent)}"]`)) }
                } else if (e.key === ' ') { e.preventDefault(); openNode(n, false) }
                else if (e.key === 'Enter') { e.preventDefault(); if (folder) toggle(n.id); else openNode(n, true) }
                else if (e.key === 'F2' && !ro) { e.preventDefault(); setFsState({ edit: { kind: 'rename', id: n.id } }) }
                else if (!ro && (e.key === 'Delete' || (e.key === 'Backspace' && e.metaKey))) { e.preventDefault(); setFsState({ dlg: { kind: 'delete', id: n.id } }) }
              }}>
              <span className={k('tree-chev')} style={{ visibility: folder ? 'visible' : 'hidden' }} onClick={(e) => { e.stopPropagation(); setFsState({ selected: n.id }); toggle(n.id) }}><ChevronRight size={12} className={k('tree-chev-ic')} data-open={isOpen} /></span>
              <FIcon file={n} open={isOpen} />
              {editing ? input(n.name, (v, restore) => { commitRename(v, n.id, restore) }, undefined, (v) => { const p = nameProblem(s.fs, n.parent, v, n.id); return p ? ptext(p) : null }) : <span className={k('grow trunc')}>{n.name}</span>}
              {!editing && isDirty(s, n.id) && <span className={k('fl-dot fl-tr-dot')} role="img" aria-label={t('unsaved')} />}
            </div>
            {editing && errRow(depth)}
            {folder && <Collapse open={isOpen}><div role="group" className={k('fl-tr-g')} style={{ ['--gx' as string]: `${14 + depth * 14}px` }}>{render(n.id, depth + 1)}</div></Collapse>}
          </div>
        )
      })}
    </>
  )
  return (
    <>
      <ContextMenu items={menuFor} width={230}>
        <div ref={box} role="tree" aria-label={t('files')} className={k('fl-tree')} onDragOver={(e) => { if (e.target === e.currentTarget && e.dataTransfer.types.includes('application/x-fl-file')) e.preventDefault() }}
          onDrop={(e) => { if (e.target !== e.currentTarget) return; const id = e.dataTransfer.getData('application/x-fl-file'); const dragged = id ? s.fs.find(f => f.id === id) : undefined; if (id && dragged && dragged.parent !== null) { void moveNode(id, null).then((r) => { if (r.ok) say(t('movedToTheRoot')) }) } }}>
          {render(null, 0)}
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
  for (const binding of held ?? []) if (binding.why !== 'tab') referrers.set(binding.id, binding.label ?? binding.id)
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
        {tabsOpen.length > 0 && <li>{t(tabsOpen.length === 1 ? 'openTabsWillCloseOne' : 'openTabsWillClose', { length: tabsOpen.length, p2: tabsOpen.map(b => b.label ?? b.id).join(t('listJoin')) })}</li>}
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
  const heldUses = (held ?? []).filter(b => b.why !== 'tab').map(b => b.label ?? b.id)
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
