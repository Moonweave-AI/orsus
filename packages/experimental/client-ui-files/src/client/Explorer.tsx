/* oxlint-disable @stylistic/max-len, typescript/no-non-null-assertion, typescript/no-confusing-void-expression -- Markup and handlers ported from the design lab stay single-expression lines and return state-setter calls; each assertion follows a lookup in the same expression. */
import { k } from './cx.ts'
import { Button, ContextMenu, Collapse, type MenuEntry } from './kit.ts'
import { Dialog, ConfirmDialog } from './dialogs.tsx'
import { runtime, useT, useToasts } from './runtime.tsx'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, Columns2, Copy, CopyPlus, ExternalLink, FilePlus2, FolderInput, FolderOpen, FolderPlus, FolderSearch, LayoutList, Pencil, Trash2 } from 'lucide-react'
import { ancestors, kids, pathStr, type FNode } from './data.ts'
import { FilesTrash, useMountFolder, useProblemText } from './Extra.tsx'
import { FIcon, copyText } from './parts.tsx'
import { type DeleteBindings, createNode, deleteNode, duplicateNode, nameProblem, undoDelete, isDirty, moveNode, openFileOp, openRight, openTab, renameNode, setFsState, tabOf, useFs, useOpenDirs, useWb } from './store.ts'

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
 */
export function FilesExplorer({ panelActive = true }: { panelActive?: boolean } = {}) {
  const t = useT(); const s = useFs(); const { push } = useToasts()
  const [, setWb] = useWb(); const [dirs, setDirs] = useOpenDirs()
  const active = useActiveFile(); const box = useRef<HTMLDivElement>(null); const restoreFocus = useRef<string | null>(null)
  const open = useMemo(() => new Set(dirs), [dirs])
  const toggle = (id: string) => setDirs(d => (d.includes(id) ? d.filter(x => x !== id) : [...d, id]))
  const say = (title: string) => push({ v: 'success', title })
  const ro = s.role === 'viewer'; const ptext = useProblemText(); const [err, setErr] = useState<string | null>(null)
  const mountFolder = useMountFolder()
  const go = () => { runtime().openFilesPage() }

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
  const startNew = (type: 'file' | 'folder', parent: string | null) => { if (parent && !open.has(parent)) setDirs(d => [...d, parent]); setFsState({ edit: { kind: 'new', type, parent } }) }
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
      return canMount
        ? [...news, { type: 'sep' }, { id: 'mount', label: t('mountFolder'), icon: FolderOpen, disabled: ro, onSelect: () => { void mountFolder() } }]
        : news
    }
    return [
      ...(n.kind === 'folder'
        ? [{ id: 'view', label: t('openFolderView'), icon: LayoutList, onSelect: () => folderView(n.id) } as MenuEntry, { type: 'sep' } as MenuEntry]
        : [{ id: 'open', label: t('open'), icon: ExternalLink, onSelect: () => openNode(n, true) } as MenuEntry, { id: 'openSide', label: t('openToTheSide'), icon: Columns2, onSelect: () => openNodeSide(n) } as MenuEntry, { type: 'sep' } as MenuEntry]),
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
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') { const p = check?.(e.currentTarget.value); if (p) setErr(p); else onDone(e.currentTarget.value, true) } else if (e.key === 'Escape') onDone(null, true) }}
      onBlur={(e) => { const keep = e.relatedTarget === null || !!box.current?.contains(e.relatedTarget); const p = check?.(e.currentTarget.value); if (p && e.currentTarget.value.trim()) { push({ v: 'warning', title: p }); onDone(null, keep) } else onDone(e.currentTarget.value, keep) }} />
  ) }
  const commitNew = async (v: string | null, type: 'file' | 'folder', parent: string | null) => {
    setFsState({ edit: null })
    const name = v?.trim(); if (!name) return
    const id = await createNode(type, name, parent)
    if (id && type === 'file') { setWb(w => openFileOp(w, id, true)); go() }
  }
  const commitRename = (v: string | null, id: string, restore: boolean) => {
    if (restore) restoreFocus.current = id
    setFsState({ edit: null })
    const name = v?.trim()
    if (name) void renameNode(id, name)
  }

  const focusRow = (el: HTMLElement | null | undefined) => {
    if (!el) return
    const fid = el.dataset.fid
    if (fid) setFsState({ selected: fid })
    el.focus()
  }

  const newRow = (parent: string | null, depth: number, type: 'file' | 'folder') => (
    <div className={k('tree-row fl-tr')} style={{ paddingLeft: 8 + depth * 14 }}><span className={k('tree-chev')} /><FIcon {...(type === 'folder' ? { folder: true } : {})} size={14} />{input('', (v) => { void commitNew(v, type, parent) }, type === 'file' ? t('fileName') : t('folderName'), (v) => { const p = v.trim() ? nameProblem(s.fs, parent, v) : null; return p ? ptext(p) : null })}</div>
  )
  const errRow = (depth: number) => err ? <div className={k('fl-tr-err')} role="alert" style={{ paddingLeft: 28 + depth * 14 }}>{err}</div> : null
  const render = (parent: string | null, depth: number): ReactNode => (
    <>
      {s.edit?.kind === 'new' && s.edit.parent === parent && <>{newRow(parent, depth, s.edit.type)}{errRow(depth)}</>}
      {sorted(s.fs, parent).map((n) => {
        const folder = n.kind === 'folder'; const isOpen = open.has(n.id); const editing = s.edit?.kind === 'rename' && s.edit.id === n.id
        const isActive = panelActive && active === n.id
        const isSelected = panelActive && (s.selected ? s.selected === n.id : active === n.id)
        return (
          <div key={n.id}>
            <div role="treeitem" aria-level={depth + 1} aria-expanded={folder ? isOpen : undefined} aria-selected={isSelected} tabIndex={rovingId === n.id ? 0 : -1} data-fid={n.id} data-active={isActive || undefined} data-selected={isSelected} className={k('tree-row fl-tr')}
              style={{ paddingLeft: 8 + depth * 14 }} draggable={!editing}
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

/** Delete confirmation (permanent, no trash) and move picker, shared by the explorer, tab menus and the folder view. */
export function FilesDialogs() {
  const t = useT(); const s = useFs(); const { push } = useToasts()
  const d = s.dlg; const n = d ? s.fs.find(f => f.id === d.id) : undefined
  const [clash, setClash] = useState<string | null | undefined>(undefined)
  const [held, setHeld] = useState<DeleteBindings | null>(null)
  const close = () => setFsState({ dlg: null })
  if (d?.kind === 'trash') return <FilesTrash onClose={close} />
  if (!d || !n) return null
  const count = s.fs.filter(f => f.id !== n.id && within(s.fs, f.id, n.id)).length
  const subIds: string[] = s.fs.filter(f => within(s.fs, f.id, n.id)).map(f => f.id); const dirty = subIds.filter(id => isDirty(s, id)).length
  const tabsOpen = (held ?? []).filter(b => b.why === 'tab'); const usedBy = (held ?? []).filter(b => b.why !== 'tab').map(b => b.label ?? b.id)
  const agentBusy = !!s.agent && subIds.includes(s.agent.file); const many = count >= 50
  if (d.kind === 'delete') return (
    <ConfirmDialog title={t('delete2', { name: n.name })} confirmLabel={held !== null ? t('stopAndDelete') : t('moveToTrash')} onClose={() => { setHeld(null); close() }}
      onConfirm={() => { void deleteNode(n.id, held !== null).then((r) => { if (r.ok) { setHeld(null); close(); push({ v: 'success', title: t('movedToTrash') + n.name, action: t('undo'), onAction: undoDelete }) } else if (r.status === 'in-use') setHeld(r.bindings); else { setHeld(null); close() } }) }}>
      <ul>
        <li>{n.kind === 'folder' ? t('deletesTheFolderAndIts', { count }) : t('deletesThisFile')}</li>
        <li>{t('itMovesToTheTrash')}</li>
        {tabsOpen.length > 0 && <li>{t('openTabsWillClose', { length: tabsOpen.length, p2: tabsOpen.map(b => b.label ?? b.id).join(', ') })}</li>}
        {usedBy.length > 0 && <li>{t('usedByPagesTheReferences', { length: usedBy.length, p2: usedBy.join(', ') })}</li>}
        {dirty > 0 && <li>{t('filesHaveUnsavedChangesThat', { dirty })}</li>}
        {agentBusy && <li>{t('isWritingAFileInside', { name: s.agent!.name })}</li>}
        {many && <li>{t('thisIsALotOf')}</li>}
      </ul>
    </ConfirmDialog>
  )
  const dest = (to: string | null) => {
    if (nameProblem(s.fs, to, n.name, n.id) === 'dup' && clash === undefined) { setClash(to); return }
    const prev = n.parent; void moveNode(n.id, to).then((r) => { close(); if (r.ok) push({ v: 'success', title: t('movedTo') + (to ? s.fs.find(f => f.id === to)!.name : t('theRoot')), action: t('undo'), onAction: () => { void moveNode(n.id, prev) } }) })
  }
  const keepBoth = () => { const to = clash ?? null; const nm = n.name; const dot = nm.lastIndexOf('.'); let k = 2; let out = nm; while (nameProblem(s.fs, to, out)) { out = dot > 0 ? `${nm.slice(0, dot)} (${k})${nm.slice(dot)}` : `${nm} (${k})`; k++ } void renameNode(n.id, out).then(async (r) => { if (r.ok) await moveNode(n.id, to); close(); if (r.ok) push({ v: 'success', title: t('movedAndRenamedTo') + out }) }) }
  if (clash !== undefined) return (
    <ConfirmDialog title={t('alreadyExistsThere', { name: n.name })} confirmLabel={t('replace')} onClose={() => setClash(undefined)}
      onConfirm={() => { const dup = s.fs.find(f => f.parent === clash && f.name.toLowerCase() === n.name.toLowerCase() && f.id !== n.id); void (async () => { if (dup) await deleteNode(dup.id); const r = await moveNode(n.id, clash ?? null); close(); if (r.ok) push({ v: 'success', title: t('replaced'), action: t('undo'), onAction: undoDelete }) })() }}>
      {t('replacingDeletesTheOneAt')}
      <div className={k('row')} style={{ marginTop: 8 }}><Button v="ghost" size="sm" onClick={keepBoth}>{t('keepBoth')}</Button></div>
    </ConfirmDialog>
  )
  return (
    <Dialog title={t('move', { name: n.name })} size="sm" onClose={close} footer={<Button v="ghost" onClick={close}>{t('cancel')}</Button>}>
      <div className={k('fl-dest')} role="listbox" aria-label={t('destinationFolder')}>
        <button className={k('menu-item')} role="option" aria-selected={n.parent == null} onClick={() => dest(null)}><FIcon /><span className={k('grow')}>{t('filesRoot')}</span></button>
        {s.fs.filter(f => f.kind === 'folder' && f.id !== n.id && !within(s.fs, f.id, n.id)).map(f => <button key={f.id} className={k('menu-item')} role="option" aria-selected={n.parent === f.id} onClick={() => dest(f.id)}><FIcon /><span className={k('grow trunc')}>{pathStr(s.fs, f.id)}</span></button>)}
      </div>
    </Dialog>
  )
}
