/* oxlint-disable @stylistic/max-len, typescript/no-confusing-void-expression -- Markup and handlers ported from the design lab stay single-expression lines and return state-setter calls. */
import { k } from './cx.ts'
import { Button, IconButton, I, EmptyState, Chip, SelectMenu, AgentAvatar } from './kit.ts'
import { Dialog } from './dialogs.tsx'
import { runtime, useT, useToasts } from './runtime.tsx'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check as CheckIcon, FilePlus2, FileUp, FolderPlus, Search, TriangleAlert, Undo2, Upload, X } from 'lucide-react'
import { MAX_EDIT, fmtSize, pathStr, type FNode } from './data.ts'
import { FIcon, downloadBlob, mimeOf } from './parts.tsx'
import { createNode, ensureBody, nameProblem, purgeNode, restoreNode, setFsState, useFs, useTrash, writeNode, type FsState } from './store.ts'

/** Message for a name problem returned by `nameProblem`. */
export function useProblemText() {
  const t = useT()
  return (p: 'empty' | 'invalid' | 'long' | 'dup') => ({
    empty: t('nameCannotBeEmpty'), invalid: t('nameCannotContain'),
    long: t('nameCanBeAtMost'), dup: t('somethingWithThatNameAlready'),
  })[p]
}

/** Bar under the tab strip after an agent finished writing a file: who, what the policy said, review and undo. */
export function AgentReviewBar({ s, file, onReview }: { s: FsState; file: string; onReview: () => void }) {
  const t = useT(); const { push } = useToasts(); const r = s.review
  if (!r || r.file !== file) return null
  const undo = () => {
    const base = s.base[file]; if (base == null) return
    const now = s.fs.find(f => f.id === file)?.body ?? ''
    void writeNode(file, base).then((res) => {
      if (!res.ok) return
      setFsState({ review: null })
      push({ v: 'success', title: t('undidTheChangeBy', { name: r.name }), action: t('redo'), onAction: () => { void writeNode(file, now).then(() => { setFsState({ review: r }) }) } })
    })
  }
  return (
    <div className={k('fl-note')} role="status"><AgentAvatar agentId={r.id} name={r.name} size={16} presence={false} /><span className={k('grow trunc')}>{t('changedLines', { name: r.name, lines: r.lines })}<span className={k('c3')}> · {t('allowedByWorkspacePolicy')}</span></span>
      <Button size="xs" variant="ghost" onClick={onReview}>{t('review')}</Button><Button size="xs" variant="ghost" icon={<Undo2 size={14} />} onClick={undo}>{t('undo')}</Button><IconButton icon={X} size="xs" label={t('dismiss')} onClick={() => setFsState({ review: null })} /></div>
  )
}

/** Line diff of an agent's change against the body before it wrote. */
export function ReviewDialog({ s, file, onClose }: { s: FsState; file: string; onClose: () => void }) {
  const t = useT(); const f = s.fs.find(x => x.id === file); const base = (s.base[file] ?? '').split('\n'); const now = (f?.body ?? '').split('\n')
  if (!f) return null
  return (
    <Dialog title={t('sChangeTo', { p1: s.review?.name ?? '', name: f.name })} size="lg" onClose={onClose} footer={<Button variant="primary" onClick={onClose}>{t('done')}</Button>}>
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
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose() }
          else if (e.key === 'ArrowDown') { e.preventDefault(); if (flat.length > 0) setActiveIdx(v => Math.min(v + 1, flat.length - 1)) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); if (flat.length > 0) setActiveIdx(v => Math.max(v - 1, 0)) }
          else if (e.key === 'Enter') { e.preventDefault(); const pick = flat[activeIdx]; if (pick) onOpen(pick.id, pick.ln) }
        }} style={{ width: 640 }}>
        <div className={k('cmd-in')}><I icon={Search} size={16} /><input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder={t('searchTextInAllFiles')} aria-label={t('searchTextInAllFiles2')} /></div>
        <div className={k('row gap2')} style={{ padding: '0 12px 8px' }}>
          {(['all', 'md', 'text'] as const).map(id => <Chip key={id} on={kind === id} onClick={() => setKind(id)}>{id === 'all' ? t('all') : id === 'md' ? t('markdown') : t('text')}</Chip>)}
          <Chip on={arch} onClick={() => setArch(!arch)}>{t('includeArchive')}</Chip><span className={k('grow')} /><span className={k('t-caption c3 tnum')}>{q.trim() ? t('matchesInFiles', { total, length: res.length }) : ''}</span>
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

/** Largest file the upload dialog sends; the Host refuses text above its inline limit as well. */
const MAX_UPLOAD = 25 * 1048576
interface Up { file: File; state: 'ok' | 'dup' | 'big' | 'bad' }
const TEXT_NAME = /\.(md|markdown|txt|csv|html?|json|ya?ml|tsx?|jsx?|css|log|toml|xml|sh|py)$/i
/** Upload dialog: pick or drop text files; each row shows its result, a replace or keep-both choice for a name that exists, the size limit, and unsupported types. */
export function UploadDialog({ s, dir, onClose }: { s: FsState; dir: string | null; onClose: () => void }) {
  const t = useT(); const { push } = useToasts()
  const [files, setFiles] = useState<File[]>([])
  const [choice, setChoice] = useState<Record<string, 'replace' | 'both' | 'skip'>>({})
  const items: Up[] = files.map(file => ({ file, state: file.size > MAX_UPLOAD ? 'big' : !TEXT_NAME.test(file.name) ? 'bad' : s.fs.some(f => f.parent === dir && f.name === file.name) ? 'dup' : 'ok' }))
  const ok = items.filter(u => u.state === 'ok' || (u.state === 'dup' && (choice[u.file.name] ?? 'both') !== 'skip'))
  const go = async () => {
    let done = 0
    for (const u of ok) {
      const body = await u.file.text(); const dup = s.fs.find(f => f.parent === dir && f.name === u.file.name)
      if (u.state === 'dup' && choice[u.file.name] === 'replace' && dup) { if ((await writeNode(dup.id, body)).ok) done++ }
      else if (await createNode('file', u.state === 'dup' ? freeName(s.fs, dir, u.file.name) : u.file.name, dir, body)) done++
    }
    push({ v: 'success', title: t('uploadedFiles', { length: done }) }); onClose()
  }
  const dest = dir ? s.fs.find(f => f.id === dir)?.name ?? '' : t('theFilesRoot')
  return (
    <Dialog title={t('uploadFiles')} description={t('uploadingToUpToMb', { p1: dest })} onClose={onClose} size="md" onFiles={dropped => setFiles(p => [...p, ...dropped])}
      footer={<><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button><Button variant="primary" icon={<Upload size={16} />} disabled={ok.length === 0} onClick={() => { void go() }}>{t('upload', { length: ok.length })}</Button></>}>
      <label className={k('fl-pick')}><input type="file" multiple onChange={(e) => { const picked = [...(e.target.files ?? [])]; setFiles(p => [...p, ...picked]); e.target.value = '' }} /><I icon={FileUp} size={16} />{t('chooseFilesOrDropThem')}</label>
      <div className={k('col')} role="list">{items.map(u => (
        <div key={u.file.name} role="listitem" className={k('row gap2')} style={{ minHeight: 40 }}>
          <I icon={u.state === 'ok' ? CheckIcon : u.state === 'dup' ? FileUp : TriangleAlert} size={14} />
          <div className={k('col grow')} style={{ minWidth: 0 }}><span className={k('t-ui-reg c1 trunc')}>{u.file.name}</span><span className={k('t-caption trunc')} style={{ color: u.state === 'big' || u.state === 'bad' ? 'var(--dsw-danger-fg)' : 'var(--dsw-text-3)' }}>{fmtSize(u.file.size)}{u.state === 'big' && ` · ${t('overMbCannotUpload')}`}{u.state === 'bad' && ` · ${t('onlyTextFilesCanBeUploaded')}`}{u.state === 'dup' && ` · ${t('aFileWithThisName')}`}</span></div>
          {u.state === 'dup' && <SelectMenu<'replace' | 'both' | 'skip'> quiet ariaLabel={t('nameConflict')} matchWidth={false} value={choice[u.file.name] ?? 'both'} onChange={v => setChoice({ ...choice, [u.file.name]: v })} options={[{ id: 'both', label: t('keepBoth') }, { id: 'replace', label: t('replace') }, { id: 'skip', label: t('skip') }]} />}
        </div>))}</div>
    </Dialog>
  )
}
const freeName = (fs: FNode[], dir: string | null, name: string) => { const dot = name.lastIndexOf('.'); let n = 2; let out = name; while (fs.some(f => f.parent === dir && f.name === out)) { out = dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`; n++ } return out }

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
          setFsState({ noDirectory: false, mountedFolder: mounted })
          onMounted?.()
          push({ v: 'success', title: t('folderMounted', { name: mounted.title || mounted.path }) })
          return true
        }
        return false
      } catch (error) {
        void error
        push({ v: 'warning', title: t('folderMountFailed') })
        return false
      }
    }
    rt.openFolderSettings?.()
    return false
  }, [onMounted, push, t])
}

/**
 * Modal dialog to create either a new file or a new folder inside a specific directory with name validation.
 * @param props.s - current file store snapshot.
 * @param props.type - node kind to create (`'file'` or `'folder'`).
 * @param props.dir - destination parent folder id, or `null` for the Space files root.
 * @param props.onClose - closes the dialog.
 * @param props.onCreated - optional callback receiving the created node id and kind.
 * @returns modal dialog element.
 */
export function CreateNodeDialog({
  s,
  type,
  dir,
  onClose,
  onCreated,
}: {
  s: FsState
  type: 'file' | 'folder'
  dir: string | null
  onClose: () => void
  onCreated?: (id: string, type: 'file' | 'folder') => void
}) {
  const t = useT()
  const { push } = useToasts()
  const ptext = useProblemText()
  const [name, setName] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const dest = dir ? pathStr(s.fs, dir) : t('theFilesRoot')
  const submit = async () => {
    if (busy) return
    const trimmed = name.trim()
    const problem = nameProblem(s.fs, dir, trimmed)
    if (problem !== null) {
      setErr(ptext(problem))
      return
    }
    setBusy(true)
    try {
      const id = await createNode(type, trimmed, dir)
      if (id !== null) {
        if (type === 'folder') {
          push({ v: 'success', title: t('createdFolder', { name: trimmed }) })
        }
        onClose()
        onCreated?.(id, type)
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      title={type === 'folder' ? t('newFolder') : t('newFile')}
      description={dest}
      size="sm"
      onClose={onClose}
      onSubmit={() => { void submit() }}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" icon={type === 'folder' ? <FolderPlus size={16} /> : <FilePlus2 size={16} />} disabled={busy} onClick={() => { void submit() }}>{t('create')}</Button>
        </>
      )}
    >
      <div className={k('col gap2')}>
        <label className={k('input')}>
          <I icon={type === 'folder' ? FolderPlus : FilePlus2} size={15} />
          <input
            data-autofocus
            autoFocus
            value={name}
            spellCheck={false}
            placeholder={type === 'folder' ? t('newFolderPlaceholder') : t('newFilePlaceholder')}
            aria-label={type === 'folder' ? t('folderName') : t('fileName')}
            aria-invalid={err !== null}
            onChange={(e) => { setName(e.target.value); if (err !== null) setErr(null) }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void submit() } }}
          />
        </label>
        {err !== null && <div className={k('fl-tr-err')} role="alert">{err}</div>}
      </div>
    </Dialog>
  )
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
    const body = s.drafts[f.id] ?? f.body ?? await rt.readBody(f.id)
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
  return <div className={k('fl-center')}><EmptyState icon={<FileUp size={20} />} title={t('isTooLargeToEdit', { name: f.name })} body={t('limitDownloadItOrLet', { p1: fmtSize(f.size), p2: fmtSize(MAX_EDIT) })} action={<Button variant="secondary" onClick={() => { void onDownload() }}>{t('download')}</Button>} /></div>
}

/** Recently deleted files and folders: restore (routine) or delete for good (sensitive: asks a person for an agent unless it has Full autonomy). */
export function FilesTrash({ onClose }: { onClose: () => void }) {
  const t = useT(); const { push } = useToasts(); const trash = useTrash()
  return (
    <Dialog title={t('recentlyDeleted')} description={t('filesStayHereForDays')} onClose={onClose} size="md" footer={<Button variant="primary" onClick={onClose}>{t('done')}</Button>}>
      {trash.roots.length === 0 ? <EmptyState icon={<FileUp size={20} />} title={t('nothingRecentlyDeleted')} body={t('deletedFilesLandHereFirst')} /> : (
        <div className={k('col')} role="list">{trash.roots.map(f => (
          <div key={f.id} role="listitem" className={k('row gap2')} style={{ minHeight: 44 }}>
            <FIcon file={f} size={16} /><div className={k('col grow')} style={{ minWidth: 0 }}><span className={k('t-ui-reg c1 trunc')}>{f.name}</span><span className={k('t-caption c3')}>{f.kind === 'folder' ? t('itemsInside', { length: trash.inside(f.id) }) : fmtSize(f.size)}</span></div>
            <Button size="sm" variant="ghost" onClick={() => { void restoreNode(f.id).then((r) => { if (r.ok) push({ v: 'success', title: t('restored') + f.name }) }) }}>{t('restore')}</Button>
            <Button size="sm" variant="ghost" onClick={() => { void purgeNode(f.id).then((r) => { if (r.ok) push({ v: 'success', title: t('deletedForGood') + f.name }) }) }}>{t('deleteForGood')}</Button>
          </div>))}</div>)}
    </Dialog>
  )
}
