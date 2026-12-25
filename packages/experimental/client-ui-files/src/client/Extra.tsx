/* oxlint-disable @stylistic/max-len, typescript/no-confusing-void-expression -- Markup and handlers ported from the design lab stay single-expression lines and return state-setter calls. */
import { k } from './cx.ts'
import { Button, IconButton, I, EmptyState, Chip, SelectMenu, AgentAvatar, SkeletonRows } from './kit.ts'
import { Dialog } from './dialogs.tsx'
import { reasonText, runtime, useT, useToasts } from './runtime.tsx'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check as CheckIcon, FileUp, History, RotateCcw, Search, TriangleAlert, Undo2, Upload, X } from 'lucide-react'
import { MAX_EDIT, fmtSize, pathStr, type FNode } from './data.ts'
import { FIcon, downloadBlob, mimeOf } from './parts.tsx'
import { agentDisplayName, createNode, ensureBody, fileActivity, purgeNode, restoreNode, setFsState, undoFileActivity, useFs, useTrash, writeNode, type FsState } from './store.ts'
import { isComposingKey, relativeTimeFormat } from '@moonweaveai/orsus-client-ui-primitives'
import type { ActivityEntry } from '@moonweaveai/orsus-experimental-workspace-domain/types'

/** Message for a name problem returned by `nameProblem`. */
export function useProblemText() {
  const t = useT()
  return (p: 'empty' | 'invalid' | 'long' | 'dup') => ({
    empty: t('nameCannotBeEmpty'), invalid: t('nameCannotContain'),
    long: t('nameCanBeAtMost'), dup: t('somethingWithThatNameAlready'),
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
  const t = useT(); const f = s.fs.find(x => x.id === file); const base = (s.base[file] ?? '').split('\n'); const now = (f?.body ?? '').split('\n')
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

/** Largest file the upload dialog sends, matching the Host `maxInlineBytes` limit (1.5 MB). */
const MAX_UPLOAD = MAX_EDIT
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
      const body = await u.file.text()
      if (new TextEncoder().encode(body).byteLength > MAX_UPLOAD) {
        push({ v: 'warning', title: t('file.too-large') })
        continue
      }
      const dup = s.fs.find(f => f.parent === dir && f.name === u.file.name)
      if (u.state === 'dup' && choice[u.file.name] === 'replace' && dup) { if ((await writeNode(dup.id, body)).ok) done++ }
      else if (await createNode('file', u.state === 'dup' ? freeName(s.fs, dir, u.file.name) : u.file.name, dir, body)) done++
    }
    if (done > 0) {
      push({ v: 'success', title: t('uploadedFiles', { length: done }) })
      onClose()
    }
  }
  const dest = dir ? s.fs.find(f => f.id === dir)?.name ?? '' : t('theFilesRoot')
  return (
    <Dialog title={t('uploadFiles')} description={t('uploadingToUpToMb', { p1: dest })} onClose={onClose} size="md" onFiles={dropped => setFiles(p => [...p, ...dropped])}
      footer={<><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button><Button variant="primary" icon={<Upload size={16} />} disabled={ok.length === 0} onClick={() => { void go() }}>{ok.length > 0 ? t('upload', { length: ok.length }) : t('upload2')}</Button></>}>
      <label className={k('fl-pick')}><input type="file" multiple onChange={(e) => { const picked = [...(e.target.files ?? [])]; setFiles(p => [...p, ...picked]); e.target.value = '' }} /><I icon={FileUp} size={16} />{t('chooseFilesOrDropThem')}</label>
      <div className={k('col')} role="list">{items.map(u => (
        <div key={u.file.name} role="listitem" className={k('fl-upload-row')}>
          <I icon={u.state === 'ok' ? CheckIcon : u.state === 'dup' ? FileUp : TriangleAlert} size={14} />
          <div className={k('col grow')} style={{ minWidth: 0 }}><span className={k('t-ui-reg c1 trunc')} title={u.file.name}>{u.file.name}</span><span className={k('t-caption trunc')} style={{ color: u.state === 'big' || u.state === 'bad' ? 'var(--dsw-danger-fg)' : 'var(--dsw-text-3)' }}>{fmtSize(u.file.size)}{u.state === 'big' && ` · ${t('overMbCannotUpload')}`}{u.state === 'bad' && ` · ${t('onlyTextFilesCanBeUploaded')}`}{u.state === 'dup' && ((choice[u.file.name] ?? 'both') === 'both' ? ` → ${freeName(s.fs, dir, u.file.name)}` : ` · ${t('aFileWithThisName')}`)}</span></div>
          {u.state === 'dup' && <SelectMenu<'replace' | 'both' | 'skip'> quiet ariaLabel={t('nameConflict')} matchWidth={false} value={choice[u.file.name] ?? 'both'} onChange={v => setChoice({ ...choice, [u.file.name]: v })} options={[{ id: 'both', label: t('keepBoth') }, { id: 'replace', label: t('replace') }, { id: 'skip', label: t('skip') }]} />}
          <IconButton size="xs" icon={X} label={t('removeUpload', { name: u.file.name })} onClick={() => { setFiles(previous => previous.filter(file => file !== u.file)) }} />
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
      {errorText !== null && <div className={k('fl-tr-err')} role="alert">{errorText}</div>}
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
        {errorText !== null && <div className={k('fl-tr-err')} role="alert">{errorText}</div>}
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
