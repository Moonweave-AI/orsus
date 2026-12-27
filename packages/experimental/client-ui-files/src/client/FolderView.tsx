/* oxlint-disable @stylistic/max-len, typescript/no-confusing-void-expression -- Markup and handlers ported from the design lab stay single-expression lines and return state-setter calls. */
import { k } from './cx.ts'
import { Button, SearchField, IconButton, SkeletonRows, ErrorState, EmptyState, Segmented, Check, ContextMenu, Menu, SelectMenu, AgentAvatar, type MenuEntry } from './kit.ts'

import { runtime, useT, useToasts } from './runtime.tsx'
import { useEffect, useMemo, useRef, useState, type HTMLAttributes } from 'react'
import {
  Check as Confirm, Download, FilePlus2, FolderPlus, FolderSymlink, Grid2x2, History, LayoutList, Ellipsis, ArchiveRestore,
  Trash2, Upload, X,
} from 'lucide-react'

import { fmtSize, kids, pathStr, type FNode } from './data.ts'
import { fileArchive } from './archive.ts'
import { FIcon, copyText, downloadBlob } from './parts.tsx'
import { agentDisplayName, createNode, duplicateNode, nameProblem, renameNode, setFsState, isDirty, type FsState } from './store.ts'
import { FileActions, LinkFile } from './LinkedFiles.tsx'
import { syncFiles } from './sync.ts'
import { UploadDialog, useExternalFileDrop, useMountFolder, useProblemText, type ImportEntry } from './Extra.tsx'
import { ErrorBar, isComposingKey, relativeTimeFormat } from '@moonweaveai/orsus-client-ui-primitives'

const PAGE = 200
// Activating a tab removes the folder row. Keep it available for the second pointer click.
const PREVIEW_DELAY_MS = 350

type Sort = 'name' | 'owner' | 'mod' | 'size'

/** Folder view as an editor tab: list or grid, sort and filter. Click previews a file, double-click and Enter pin it; rows have the same actions as the explorer. */
export function FolderView({ s, dir, phase, onOpenFile, onEnter, onRetry, onUpload }: { s: FsState; dir: string | null; phase: 'ok' | 'loading' | 'error'; onOpenFile: (id: string, pin?: boolean) => void; onEnter: (id: string) => void; onRetry: () => void; onUpload?: () => void }) {
  const t = useT(); const rt = runtime(); const lang = rt.locale(); const { push } = useToasts()
  const mountFolder = useMountFolder()
  const [view, setView] = useState<'list' | 'grid'>('list'); const [sort, setSort] = useState<Sort>('name'); const [q, setQ] = useState('')
  const skipped = s.fs.find(f => f.id === dir)?.unwalked === true
  useEffect(() => { if (skipped && dir !== null) void syncFiles({ folder: dir }) }, [skipped, dir])
  const [sel, setSel] = useState<string | null>(null); const [ren, setRen] = useState<string | null>(null)
  const [droppedEntries, setDroppedEntries] = useState<readonly ImportEntry[] | null>(null)
  const extDrop = useExternalFileDrop<HTMLDivElement>({
    state: s,
    stopDropPropagation: true,
    onAcceptedDrop: () => (entries) => {
      if (entries.length > 0) setDroppedEntries(entries)
    },
  })
  const ro = s.role === 'viewer' || s.mountedFolder?.access === 'read'; const ptext = useProblemText(); const [rerr, setRerr] = useState<string | null>(null); const [chk, setChk] = useState<string[]>([]); const [shownN, setShownN] = useState(PAGE)
  const canMountFolder = rt.mountLocalFolder !== undefined || rt.openFolderSettings !== undefined
  const pending = s.edit?.kind === 'new' && s.edit.in === 'folder' && s.edit.parent === dir ? s.edit.type : null
  const [draft, setDraft] = useState('')
  const [draftError, setDraftError] = useState<string | null>(null)
  const draftField = useRef<HTMLInputElement>(null)
  const createButton = useRef<HTMLButtonElement>(null)
  const saving = useRef(false)
  const list = useRef<HTMLDivElement>(null)
  // A created or renamed row takes focus once it is listed.
  const [reveal, setReveal] = useState<string | null>(null)
  const freeName = (type: 'file' | 'folder'): string => {
    const suffix = type === 'file' ? '.md' : ''
    let name = `untitled${suffix}`
    for (let n = 2; nameProblem(s.fs, dir, name) === 'dup'; n++) name = `untitled ${String(n)}${suffix}`
    return name
  }
  const [seeded, setSeeded] = useState<string | null>(null)
  if (pending !== seeded) {
    setSeeded(pending)
    if (pending !== null) { setDraft(freeName(pending)); setDraftError(null); setChk([]) }
  }
  const startDraft = (type: 'file' | 'folder') => {
    if (pending === type) draftField.current?.focus()
    setFsState({ edit: { kind: 'new', type, parent: dir, in: 'folder' } })
  }
  const closeDraft = () => { setFsState({ edit: null }) }
  const cancelDraft = () => { closeDraft(); createButton.current?.focus() }
  // Only the draft row calls this, and it renders for a writable folder with a pending type.
  const saveDraft = (type: 'file' | 'folder') => {
    const name = draft.trim()
    const problem = nameProblem(s.fs, dir, name)
    if (problem !== null) { draftField.current?.focus(); setDraftError(ptext(problem)); return }
    if (saving.current) return
    saving.current = true
    let taken = false
    // The field stays until the Host answers, so a name it refuses as taken is corrected in place.
    void createNode(type, name, dir, undefined, () => { taken = true; setDraftError(ptext('dup')) }).then((id) => {
      if (!taken) closeDraft()
      if (id === null) return
      if (!name.toLowerCase().includes(q.toLowerCase())) setQ('')
      setShownN(n => Math.max(n, kids(s.fs, dir).length + 1))
      setSel(id)
      setReveal(id)
    }).finally(() => { saving.current = false })
  }
  const readContent = async (node: FNode): Promise<string | Uint8Array | undefined> => {
    if (node.kind !== 'image') return s.drafts[node.id] ?? node.body ?? await rt.readBody(node.id)
    const payload = await rt.readBinary?.(node.id, pathStr(s.fs, node.id), node.name)
    if (payload === undefined) return undefined
    try {
      return new Uint8Array(await (await fetch(payload.url)).arrayBuffer())
    } finally {
      payload.revoke?.()
    }
  }
  const downloadSelected = async () => {
    try {
      const archive = await fileArchive(s.fs, chk, readContent)
      if (archive === null) push({ v: 'warning', title: t('archiveMissing') })
      else if (downloadBlob('orsus-files.zip', archive.blob, 'application/zip')) push({ v: 'success', title: t('downloadedFiles', { length: archive.files }) })
      else push({ v: 'warning', title: t('downloadUnavailable') })
    } catch (_archiveFailed) {
      // A failed read or an archive too large to build: nothing is downloaded.
      push({ v: 'error', title: t('archiveFailed') })
    }
  }
  useEffect(() => { setChk(picked => picked.every(id => s.fs.some(f => f.id === id)) ? picked : picked.filter(id => s.fs.some(f => f.id === id))) }, [s.fs])
  const loc = lang === 'zh' ? 'zh-CN' : 'en-US'
  const ago = (ms: number) => { const d = Math.round((ms - Date.now()) / 86400000); return d === 0 ? t('today') : relativeTimeFormat(loc)(d, 'day') }
  const ownerOf = (f: FNode): string => (f.by === undefined || f.by === '' ? '' : agentDisplayName(f.by))
  const items = useMemo(() => kids(s.fs, dir).filter(f => f.name.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => (a.kind === 'folder' ? 0 : 1) - (b.kind === 'folder' ? 0 : 1)
      || (sort === 'name'
        ? a.name.localeCompare(b.name)
        : sort === 'owner'
          ? (ownerOf(a) === '' ? 1 : 0) - (ownerOf(b) === '' ? 1 : 0) || ownerOf(a).localeCompare(ownerOf(b)) || a.name.localeCompare(b.name)
          : sort === 'mod'
            ? b.mod - a.mod
            : b.size - a.size)), [s.fs, dir, q, sort])
  const page = items.slice(0, shownN)
  useEffect(() => {
    if (reveal === null) return
    const row = [...list.current?.querySelectorAll<HTMLElement>('[data-file-id]') ?? []].find(el => el.dataset['fileId'] === reveal)
    if (row === undefined) return
    row.focus({ preventScroll: true })
    row.scrollIntoView({ block: 'nearest' })
    setReveal(null)
  }, [reveal, page])
  const preview = useRef<number | undefined>(undefined)
  const cancelPreview = () => {
    window.clearTimeout(preview.current)
    preview.current = undefined
  }
  useEffect(() => cancelPreview, [dir, view, phase])
  const open = (f: FNode) => (f.kind === 'folder' ? onEnter(f.id) : onOpenFile(f.id, true))
  const toggleChecked = (id: string) => setChk(ids => ids.includes(id) ? ids.filter(item => item !== id) : [...ids, id])
  const rowActions = (f: FNode): HTMLAttributes<HTMLDivElement> => ({
    onClick(e) {
      if (ren === f.id || e.detail > 1) return
      setSel(f.id)
      if (e.ctrlKey || e.metaKey) { toggleChecked(f.id); return }
      if (f.kind === 'folder') { onEnter(f.id); return }
      if (e.detail === 0) { onOpenFile(f.id, false); return }
      const row = e.currentTarget
      preview.current = window.setTimeout(() => {
        preview.current = undefined
        if (row.isConnected) onOpenFile(f.id, false)
      }, PREVIEW_DELAY_MS)
    },
    onDoubleClick(e) {
      cancelPreview()
      if (ren !== f.id && f.kind !== 'folder' && !e.ctrlKey && !e.metaKey) open(f)
    },
    onKeyDown(e) {
      if (e.target !== e.currentTarget || ren === f.id || isComposingKey(e)) return
      if (e.key === 'Enter') { e.preventDefault(); open(f); return }
      if (e.key === ' ') { e.preventDefault(); toggleChecked(f.id); return }
      if (e.key === 'F2' && !ro) { e.preventDefault(); setRerr(null); setRen(f.id); return }
      if (!['Home', 'End', 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return
      const rows = [...list.current?.querySelectorAll<HTMLElement>('[data-file-id]') ?? []]
      const index = rows.indexOf(e.currentTarget)
      const nextLine = view === 'grid' ? rows.findIndex(row => row.offsetTop !== rows[0]?.offsetTop) : 1
      const step = Math.max(1, nextLine)
      const next = e.key === 'Home' ? rows[0] : e.key === 'End' ? rows.at(-1)
        : rows[index + (e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : e.key === 'ArrowRight' ? 1 : -1)]
      e.preventDefault()
      if (next) {
        setSel(next.dataset['fileId'] ?? null)
        next.focus()
      }
    },
  })
  const size = (f: FNode) => (f.kind === 'folder' ? t('items', { length: kids(s.fs, f.id).length }) : fmtSize(f.size))
  const menu = (f: FNode): MenuEntry[] => [
    { id: 'open', label: t('open'), onSelect: () => open(f) },
    ...(f.kind === 'folder' ? [] : [{ id: 'versions', label: t('versions'), icon: History, onSelect: () => setFsState({ dlg: { kind: 'versions', id: f.id } }) } as MenuEntry]),
    { id: 'dup', label: t('duplicate'), disabled: ro, onSelect: () => { void duplicateNode(f.id).then((id) => { if (id) push({ v: 'success', title: t('duplicated') }) }) } },
    { id: 'rename', label: t('rename'), disabled: ro, onSelect: () => setRen(f.id) },
    { id: 'move', label: t('moveTo'), disabled: ro, onSelect: () => setFsState({ dlg: { kind: 'move', id: f.id } }) },
    { id: 'copy', label: t('copyPath'), onSelect: () => void copyText(pathStr(s.fs, f.id)).then(ok => push({ v: 'success', title: ok ? t('pathCopied') : pathStr(s.fs, f.id) })) },
    { type: 'sep' },
    { id: 'delete', label: t('delete3'), danger: true, disabled: ro, onSelect: () => setFsState({ dlg: { kind: 'delete', id: f.id } }) },
  ]
  const commitRename = (id: string, value: string) => {
    let taken = false
    void renameNode(id, value, () => { taken = true; setRerr(ptext('dup')) }).then(() => { if (!taken) { setRen(null); setReveal(id) } })
  }
  const name = (f: FNode) => ren === f.id
    ? <input className={k('fl-tr-in')} autoFocus defaultValue={f.name} aria-label={t('newName')} onClick={e => e.stopPropagation()} onKeyDown={(e) => { e.stopPropagation(); if (isComposingKey(e)) return; if (e.key === 'Enter') { const v = e.currentTarget.value.trim(); const p = v ? nameProblem(s.fs, f.parent, v, f.id) : null; if (p) { setRerr(ptext(p)); return } setRerr(null); if (v) commitRename(f.id, v); else { setRen(null); setReveal(f.id) } } else if (e.key === 'Escape') { setRen(null); setReveal(f.id) } }} onBlur={() => setRen(null)} />
    : <span className={k('grow trunc')}>{f.name}{isDirty(s, f.id) && <span className={k('fl-dot')} style={{ marginLeft: 8 }} role="img" aria-label={t('unsaved')} />}</span>
  const [firstChecked, ...otherChecked] = chk
  const header = pending !== null && !ro
    ? (
      <div className={k('fl-bulk')}>
        {pending === 'file' ? <FilePlus2 size={16} /> : <FolderPlus size={16} />}
        <input ref={draftField} className={k('fl-tr-in')} autoFocus aria-label={pending === 'file' ? t('fileName') : t('folderName')} aria-invalid={draftError !== null} value={draft}
          onFocus={(e) => { const dot = e.target.value.lastIndexOf('.'); e.target.setSelectionRange(0, dot > 0 ? dot : e.target.value.length) }}
          onChange={(e) => { setDraft(e.target.value); setDraftError(null) }}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (isComposingKey(e)) return
            if (e.key === 'Enter') { e.preventDefault(); saveDraft(pending) }
            if (e.key === 'Escape') { e.preventDefault(); cancelDraft() }
          }} />
        <IconButton size="md" icon={Confirm} label={t('confirmCreation')} onClick={() => { saveDraft(pending) }} />
        <IconButton size="md" icon={X} label={t('cancel')} onClick={cancelDraft} />
      </div>
    )
    : firstChecked !== undefined
      ? (
        <div className={k('fl-bulk')} role="toolbar" aria-label={t('bulkActions')}>
          <span className={k('t-ui c1 grow')}>{t('selected', { length: chk.length })}</span>
          <IconButton size="md" icon={Download} label={t('downloadZip')} onClick={() => { void downloadSelected() }} />
          {!ro && <IconButton size="md" icon={Trash2} label={t('moveToTrash')} onClick={() => { setFsState({ dlg: { kind: 'delete', id: firstChecked, siblings: otherChecked } }) }} />}
          <IconButton size="md" icon={X} label={t('clearSelection')} onClick={() => { setChk([]) }} />
        </div>
      )
      : (
        <div className={k('fl-row fl-head t-caption c3')} data-grid={view === 'grid' || undefined}>
          <span className={k('grow')}>{view === 'list' && t('name')} <span>{t('items', { length: items.length })}</span></span>
          {view === 'list' && <><span className={k('fl-c-owner')}>{t('owner')}</span><span className={k('fl-c-mod')}>{t('modified')}</span><span className={k('fl-c-size')}>{t('size')}</span><span className={k('fl-menu-slot')} /></>}
        </div>
      )
  const background = (): MenuEntry[] => [
    { id: 'nf', label: t('newFile'), icon: FilePlus2, disabled: ro, onSelect: () => { startDraft('file') } },
    { id: 'nd', label: t('newFolder'), icon: FolderPlus, disabled: ro, onSelect: () => { startDraft('folder') } },
    ...(onUpload ? [{ id: 'import', label: t('uploadFiles'), icon: Upload, disabled: ro, onSelect: onUpload } as MenuEntry] : []),
    ...(canMountFolder ? [{ id: 'mount', label: t('mountFolder'), icon: FolderSymlink, disabled: ro, onSelect: () => { void mountFolder() } } as MenuEntry] : []),
  ]
  return (
    <ContextMenu items={(target) => { const file = page.find(f => f.id === target.closest<HTMLElement>('[data-file-id]')?.dataset['fileId']); return file === undefined ? background() : menu(file) }} width={220}>
      <div
        className={k('fl-fv')}
        {...extDrop}
        onClickCapture={cancelPreview}
        onPointerDownCapture={cancelPreview}
        onKeyDownCapture={cancelPreview}
        onContextMenuCapture={cancelPreview}
        onBlurCapture={cancelPreview}
      >
        <div className={k('fl-fv-bar')}>
          <SearchField className={k('fl-search')} value={q} onChange={(value) => { setQ(value); setChk([]) }} ariaLabel={t('filterFiles')} clearLabel={t('clearSearchText')} />
          <span className={k('grow')} />
          <span className={k('fl-sort')}><SelectMenu<Sort> quiet value={sort} onChange={setSort} size="sm" matchWidth={false} numberKeys ariaLabel={t('sort')} options={[{ id: 'name', label: t('sortName') }, { id: 'owner', label: t('sortOwner') }, { id: 'mod', label: t('sortModified') }, { id: 'size', label: t('sortSize') }]} /></span>
          <Segmented collapse value={view} onChange={setView} items={[{ id: 'list', label: t('list'), icon: LayoutList }, { id: 'grid', label: t('grid'), icon: Grid2x2 }]} />
          <IconButton icon={ArchiveRestore} label={t('recentlyDeleted')} onClick={() => setFsState({ dlg: { kind: 'trash', id: '' } })} />
          <LinkFile placement="bar" readOnly={ro} />
          <FileActions readOnly={ro} onImport={onUpload} />
          <Button ref={createButton} size="sm" variant="secondary" icon={<FilePlus2 size={16} />} disabled={ro} onClick={() => { startDraft('file') }}>{t('new')}</Button>
          {(items.length > 0 || pending !== null) && <IconButton icon={FolderPlus} label={t('newFolder')} disabled={ro} onClick={() => { startDraft('folder') }} />}
        </div>
        {skipped && <p className={k('t-ui c2')} role="note">{t('skippedFolder')}</p>}
        {droppedEntries !== null && !ro && (
          <UploadDialog
            s={s}
            dir={dir}
            initialEntries={droppedEntries}
            autoStart={droppedEntries.length > 0}
            onClose={() => { setDroppedEntries(null) }}
          />
        )}
        {phase === 'loading' ? <div className={k('fl-list')} aria-busy="true"><SkeletonRows rows={7} avatar delayMs={0} label={t('loading')} /></div>
          : phase === 'error' ? <ErrorState compact title={t('cannotReadThisFolder')} desc={t('theFileServiceDidNot')} onRetry={onRetry} retryLabel={t('retry')} />
            : items.length === 0 && pending === null ? (
              <EmptyState
                compact
                illustration={q ? 'search-none' : 'folder'}
                title={q ? t('noMatchingFiles') : t('thisFolderIsEmpty')}
                body={q ? t('tryAnotherWordOrClear') : undefined}
                action={q
                  ? <Button variant="primary" onClick={() => setQ('')}>{t('clearFilter')}</Button>
                  : ro ? undefined : (
                    <Button variant="primary" icon={<FilePlus2 size={16} />} onClick={() => { startDraft('file') }}>{t('newFile')}</Button>
                  )}
                secondary={q || ro ? undefined : (
                  <Button variant="ghost" icon={<FolderPlus size={16} />} onClick={() => { startDraft('folder') }}>{t('newFolder')}</Button>
                )}
              />
            )
              : (
                <div ref={list} className={k('fl-list')}>
                  <div className={k('fl-list-head')}>
                    {header}
                    {(draftError ?? rerr) !== null && <ErrorBar>{draftError ?? rerr}</ErrorBar>}
                  </div>
                  <div role="list" className={view === 'grid' ? k('fl-grid') : undefined}>
                    {page.map((f) => {
                      const ownerName = ownerOf(f)
                      const checkBtn = (
                        <button type="button" className={k('fl-chk')} data-any={chk.length > 0} aria-label={t('selectNamed', { name: f.name })} aria-pressed={chk.includes(f.id)} onDoubleClick={e => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); toggleChecked(f.id) }}>
                          <Check on={chk.includes(f.id)} />
                        </button>
                      )
                      const menuBtn = (
                        <span className={k('fl-menu-slot')} onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
                          <Menu align="end" label={f.name} items={menu(f)} trigger={({ ref, onClick, open: o }) => <IconButton ref={ref} icon={Ellipsis} size="xs" label={t('more2')} aria-expanded={o} onClick={onClick} />} />
                        </span>
                      )
                      if (view === 'grid') {
                        return (
                          <div key={f.id} data-file-id={f.id} role="listitem" className={k('fl-card')} data-sel={sel === f.id || undefined} tabIndex={0} {...rowActions(f)}>
                            <div className={k('fl-card-top')}>
                              {checkBtn}
                              <span className={k('fl-ic')}><FIcon file={f} size={16} /></span>
                              {name(f)}
                              {menuBtn}
                            </div>
                            <div className={k('fl-card-meta t-caption c3')}>
                              <span>{size(f)}</span>
                              <span aria-hidden="true">·</span>
                              <span className={k('trunc')}>{ago(f.mod)}</span>
                            </div>
                            {f.by !== undefined && ownerName !== '' && (
                              <div className={k('fl-card-owner t-caption c2')} title={t('lastWrittenByAnAgent')}>
                                <AgentAvatar agentId={f.by} name={ownerName} size={16} presence={false} />
                                <span className={k('trunc')}>{ownerName}</span>
                              </div>
                            )}
                          </div>
                        )
                      }
                      return (
                        <div key={f.id} data-file-id={f.id} role="listitem" className={k('fl-row')} data-sel={sel === f.id || undefined} tabIndex={0} {...rowActions(f)}>
                          {checkBtn}
                          <span className={k('fl-ic')}><FIcon file={f} size={16} /></span>
                          {name(f)}
                          <span className={k('fl-c-owner c2')}>
                            {f.by !== undefined && ownerName !== '' && (
                              <span className={k('fl-by')} title={t('lastWrittenByAnAgent')}>
                                <AgentAvatar agentId={f.by} name={ownerName} size={16} presence={false} />
                                <span className={k('trunc')}>{ownerName}</span>
                              </span>
                            )}
                          </span>
                          <span className={k('fl-c-mod c3')}>{ago(f.mod)}</span>
                          <span className={k('fl-c-size c3')}>{size(f)}</span>
                          {menuBtn}
                        </div>
                      )
                    })}
                  </div>
                  {items.length > shownN && <Button variant="ghost" size="sm" className={k('fl-more')} onClick={() => setShownN(shownN + PAGE)}>{t('showMoreTotal', { p1: Math.min(PAGE, items.length - shownN), length: items.length })}</Button>}
                </div>
              )}
      </div>
    </ContextMenu>
  )
}
