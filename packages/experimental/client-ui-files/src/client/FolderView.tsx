/* oxlint-disable @stylistic/max-len, typescript/no-confusing-void-expression -- Markup and handlers ported from the design lab stay single-expression lines and return state-setter calls. */
import { k } from './cx.ts'
import { Button, IconButton, I, SkeletonRows, ErrorState, EmptyState, Segmented, Check, Menu, SelectMenu, AgentAvatar, type MenuEntry } from './kit.ts'

import { runtime, useT, useToasts } from './runtime.tsx'
import { useMemo, useState } from 'react'
import { Download, FilePlus2, Folder, FolderOpen, FolderPlus, Grid2x2, LayoutList, MoreHorizontal, Search, Trash2, Upload, X } from 'lucide-react'

import { fmtSize, kids, pathStr, type FNode } from './data.ts'
import { FIcon, copyText, downloadBlob, mimeOf } from './parts.tsx'
import { agentDisplayName, deleteNode, duplicateNode, nameProblem, renameNode, restoreNode, setFsState, isDirty, type FsState } from './store.ts'
import { CreateNodeDialog, useMountFolder, useProblemText } from './Extra.tsx'

const PAGE = 200

type Sort = 'name' | 'mod' | 'size'

/** Folder view as an editor tab: list or grid, sort and filter. Double-click or Enter opens a file (pinned) or enters a folder; rows have the same actions as the explorer. */
export function FolderView({ s, dir, phase, onOpenFile, onEnter, onRetry, onUpload }: { s: FsState; dir: string | null; phase: 'ok' | 'loading' | 'error'; onOpenFile: (id: string) => void; onEnter: (id: string) => void; onRetry: () => void; onUpload?: () => void }) {
  const t = useT(); const rt = runtime(); const lang = rt.locale(); const { push } = useToasts()
  const mountFolder = useMountFolder()
  const [view, setView] = useState<'list' | 'grid'>('list'); const [sort, setSort] = useState<Sort>('name'); const [q, setQ] = useState('')
  const [sel, setSel] = useState<string | null>(null); const [ren, setRen] = useState<string | null>(null)
  const [createKind, setCreateKind] = useState<'file' | 'folder' | null>(null)
  const ro = s.role === 'viewer'; const ptext = useProblemText(); const [rerr, setRerr] = useState<string | null>(null); const [chk, setChk] = useState<string[]>([]); const [shownN, setShownN] = useState(PAGE)
  const canMountFolder = rt.mountLocalFolder !== undefined || rt.openFolderSettings !== undefined
  const downloadSelected = async () => {
    const seen = new Set<string>()
    const filesToDownload: FNode[] = []
    const collect = (id: string) => {
      const node = s.fs.find(f => f.id === id)
      if (!node || seen.has(node.id)) return
      seen.add(node.id)
      if (node.kind === 'folder') {
        for (const child of kids(s.fs, node.id)) collect(child.id)
      } else {
        filesToDownload.push(node)
      }
    }
    for (const id of chk) collect(id)
    let downloaded = 0
    for (const target of filesToDownload) {
      const content = s.drafts[target.id] ?? target.body ?? await rt.readBody(target.id)
      if (content !== undefined && downloadBlob(target.name, content, mimeOf(target))) {
        downloaded++
      }
    }
    if (downloaded > 0) {
      push({ v: 'success', title: t('downloadedFiles', { length: downloaded }) })
    } else {
      push({ v: 'warning', title: t('downloadUnavailable') })
    }
  }
  const loc = lang === 'zh' ? 'zh-CN' : 'en-US'
  const ago = (ms: number) => { const d = Math.round((ms - Date.now()) / 86400000); return d === 0 ? t('today') : new Intl.RelativeTimeFormat(loc, { numeric: 'auto' }).format(d, 'day') }
  const items = useMemo(() => kids(s.fs, dir).filter(f => f.name.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => (a.kind === 'folder' ? 0 : 1) - (b.kind === 'folder' ? 0 : 1) || (sort === 'name' ? a.name.localeCompare(b.name) : sort === 'mod' ? b.mod - a.mod : b.size - a.size)), [s.fs, dir, q, sort])
  const page = items.slice(0, shownN)
  const open = (f: FNode) => (f.kind === 'folder' ? onEnter(f.id) : onOpenFile(f.id))
  const size = (f: FNode) => (f.kind === 'folder' ? t('items', { length: kids(s.fs, f.id).length }) : fmtSize(f.size))
  const menu = (f: FNode): MenuEntry[] => [
    { id: 'open', label: t('open'), onSelect: () => open(f) },
    { id: 'dup', label: t('duplicate'), disabled: ro, onSelect: () => { void duplicateNode(f.id).then((id) => { if (id) push({ v: 'success', title: t('duplicated') }) }) } },
    { id: 'rename', label: t('rename'), disabled: ro, onSelect: () => setRen(f.id) },
    { id: 'move', label: t('moveTo'), disabled: ro, onSelect: () => setFsState({ dlg: { kind: 'move', id: f.id } }) },
    { id: 'copy', label: t('copyPath'), onSelect: () => void copyText(pathStr(s.fs, f.id)).then(ok => push({ v: 'success', title: ok ? t('pathCopied') : pathStr(s.fs, f.id) })) },
    { type: 'sep' },
    { id: 'delete', label: t('delete3'), danger: true, disabled: ro, onSelect: () => setFsState({ dlg: { kind: 'delete', id: f.id } }) },
  ]
  const name = (f: FNode) => ren === f.id
    ? <input className={k('fl-tr-in')} autoFocus defaultValue={f.name} aria-label={t('newName')} onClick={e => e.stopPropagation()} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') { const v = e.currentTarget.value.trim(); const p = v ? nameProblem(s.fs, f.parent, v, f.id) : null; if (p) { setRerr(ptext(p)); return } if (v) void renameNode(f.id, v); setRerr(null); setRen(null) } else if (e.key === 'Escape') setRen(null) }} onBlur={() => setRen(null)} />
    : <span className={k('grow trunc')}>{f.name}{isDirty(s, f.id) && <span className={k('fl-dot')} style={{ marginLeft: 8 }} role="img" aria-label={t('unsaved')} />}</span>
  return (
    <div className={k('fl-fv')}>
      <div className={k('fl-fv-bar')}>
        <span className={k('t-caption c3 tnum')}>{t('items', { length: items.length })}</span><span className={k('grow')} />
        <label className={k('input')} data-size="sm" style={{ width: 180 }}><I icon={Search} size={14} /><input value={q} onChange={e => setQ(e.target.value)} placeholder={t('filterFiles')} aria-label={t('filterFiles')} /></label>
        <span className={k('pj-sel')}><SelectMenu<Sort> value={sort} onChange={setSort} size="sm" matchWidth={false} numberKeys ariaLabel={t('sort')} options={[{ id: 'name', label: t('sortName') }, { id: 'mod', label: t('sortModified') }, { id: 'size', label: t('sortSize') }]} /></span>
        <Segmented collapse value={view} onChange={setView} items={[{ id: 'list', label: t('list'), icon: LayoutList }, { id: 'grid', label: t('grid'), icon: Grid2x2 }]} />
        <IconButton icon={Trash2} size="xs" label={t('recentlyDeleted')} onClick={() => setFsState({ dlg: { kind: 'trash', id: '' } })} />
        <Button size="sm" variant="secondary" icon={<Upload size={16} />} disabled={ro} onClick={onUpload}>{t('upload2')}</Button>
        {canMountFolder && <Button size="sm" variant="secondary" icon={<FolderOpen size={16} />} disabled={ro} onClick={() => { void mountFolder() }}>{t('mountFolder')}</Button>}
        <Button size="sm" variant="secondary" icon={<FolderPlus size={16} />} disabled={ro} onClick={() => { setCreateKind('folder') }}>{t('newFolder')}</Button>
        <Button size="sm" variant="secondary" icon={<FilePlus2 size={16} />} disabled={ro} onClick={() => { setCreateKind('file') }}>{t('newFile')}</Button>
      </div>
      {phase === 'loading' ? <div className={k('fl-pad')} aria-busy="true"><SkeletonRows rows={7} avatar delayMs={0} label={t('loading')} /></div>
        : phase === 'error' ? <div className={k('fl-pad')}><ErrorState title={t('cannotReadThisFolder')} desc={t('theFileServiceDidNot')} onRetry={onRetry} retryLabel={t('retry')} /></div>
          : items.length === 0 ? (
            <EmptyState
              icon={q ? <Search size={20} /> : <Folder size={20} />}
              title={q ? t('noMatchingFiles') : t('thisFolderIsEmpty')}
              body={q ? t('tryAnotherWordOrClear') : t('emptyFolderDesc')}
              action={q ? <Button variant="secondary" onClick={() => setQ('')}>{t('clearFilter')}</Button> : (
                <div className={k('row gap2')}>
                  <Button variant="primary" icon={<FilePlus2 size={16} />} disabled={ro} onClick={() => { setCreateKind('file') }}>{t('newFile')}</Button>
                  <Button variant="secondary" icon={<FolderPlus size={16} />} disabled={ro} onClick={() => { setCreateKind('folder') }}>{t('newFolder')}</Button>
                  {canMountFolder && <Button variant="secondary" icon={<FolderOpen size={16} />} disabled={ro} onClick={() => { void mountFolder() }}>{t('mountFolder')}</Button>}
                </div>
              )}
            />
          )
            : view === 'list' ? (
              <div className={k('fl-list')} role="list">
                {chk.length > 0 && !ro && <div className={k('fl-bulk')} role="toolbar" aria-label={t('bulkActions')}><span className={k('t-ui c1 tnum')}>{t('selected', { length: chk.length })}</span><span className={k('grow')} /><Button size="xs" variant="secondary" icon={<Download size={14} />} onClick={() => { void downloadSelected() }}>{t('download')}</Button><Button size="xs" variant="danger" icon={<Trash2 size={14} />} onClick={() => { const ids = [...chk]; setChk([]); void (async () => { for (const id of ids) await deleteNode(id, true); push({ v: 'success', title: t('movedItemsToTrash', { length: ids.length }), action: t('undo'), onAction: () => { void (async () => { for (const id of ids) await restoreNode(id) })() } }) })() }}>{t('moveToTrash')}</Button><IconButton icon={X} size="xs" label={t('clearSelection')} onClick={() => setChk([])} /></div>}
                {rerr && <div className={k('fl-tr-err')} role="alert">{rerr}</div>}
                <div className={k('fl-row fl-head t-caption c3')}><span className={k('grow')}>{t('name')}</span><span className={k('fl-c-mod')}>{t('modified')}</span><span className={k('fl-c-size')}>{t('size')}</span><span style={{ width: 28 }} /></div>
                {page.map(f => (
                  <div key={f.id} role="listitem" className={k('fl-row')} data-sel={sel === f.id || undefined} tabIndex={0} onClick={() => setSel(f.id)} onDoubleClick={() => open(f)} onKeyDown={(e) => { if (e.key === 'Enter' && ren !== f.id) open(f) }}>
                    <button type="button" className={k('fl-chk')} data-any={chk.length > 0} aria-label={t('select')} aria-pressed={chk.includes(f.id)} onClick={(e) => { e.stopPropagation(); setChk(chk.includes(f.id) ? chk.filter(x => x !== f.id) : [...chk, f.id]) }}><Check on={chk.includes(f.id)} /></button><span className={k('fl-ic')}><FIcon file={f} size={16} /></span>{name(f)}{f.by && <span className={k('fl-by')} title={t('lastWrittenByAnAgent')}><AgentAvatar agentId={f.by} name={agentDisplayName(f.by)} size={16} presence={false} /></span>}
                    <span className={k('fl-c-mod c3')}>{ago(f.mod)}</span><span className={k('fl-c-size c3 tnum')}>{size(f)}</span>
                    <span onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}><Menu align="end" label={f.name} items={menu(f)} trigger={({ ref, onClick, open: o }) => <IconButton ref={ref} icon={MoreHorizontal} size="xs" label={t('more2')} aria-expanded={o} onClick={onClick} />} /></span>
                  </div>))}
                {items.length > shownN && <button className={k('fl-more')} onClick={() => setShownN(shownN + PAGE)}>{t('showMoreTotal', { p1: Math.min(PAGE, items.length - shownN), length: items.length })}</button>}
              </div>
            ) : (
              <div className={k('fl-grid')}>{page.map(f => (
                <button key={f.id} className={k('fl-card')} data-sel={sel === f.id || undefined} onClick={() => setSel(f.id)} onDoubleClick={() => open(f)} onKeyDown={e => e.key === 'Enter' && open(f)}>
                  <span className={k('fl-thumb')}><FIcon file={f} size={28} /></span><span className={k('trunc fl-cn')}>{f.name}</span><span className={k('t-caption c3 trunc')}>{size(f)}</span>
                </button>))}</div>
            )}
      {createKind !== null && (
        <CreateNodeDialog
          s={s}
          type={createKind}
          dir={dir}
          onClose={() => { setCreateKind(null) }}
          onCreated={(id, kind) => {
            if (kind === 'file') onOpenFile(id)
            else setSel(id)
          }}
        />
      )}
    </div>
  )
}
