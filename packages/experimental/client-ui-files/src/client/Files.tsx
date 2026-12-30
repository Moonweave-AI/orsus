/* oxlint-disable @stylistic/max-len, typescript/no-non-null-assertion, typescript/no-confusing-void-expression -- Markup and handlers ported from the design lab stay single-expression lines and return state-setter calls; each assertion follows a lookup in the same expression. */
import { Illustration, isAppleDevice, keyHint, ViewOnlyBar, isComposingKey } from '@moonweaveai/orsus-client-ui-primitives'
import { k } from './cx.ts'
import { AgentAvatar, ApprovalBanner, Button, EmptyState, I, IconButton, PageFrame } from './kit.ts'
import { Dialog } from './dialogs.tsx'
import { pushToast, reasonText, runtime, useT, useToasts } from './runtime.tsx'
import { useViewportWidth } from './viewport.ts'
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { FilePlus2, FolderOpen, FolderPlus, FolderSymlink, LayoutList, Search, Trash2 } from 'lucide-react'

import { binaryViewer, MAX_EDIT, fuzzy, kindOf, langOf, pathStr, ancestors, type FNode } from './data.ts'
import { EditorGroup, type Bench, type Phase } from './Group.tsx'
import { FIcon, copyText } from './parts.tsx'
import { original, releaseClosed, saveOriginal, useOriginals } from './originals.ts'
import { FileActions, LinkFile } from './LinkedFiles.tsx'
import { FilesDialogs } from './Explorer.tsx'
import { extractTransferEntries, ReviewDialog, SearchFiles, UploadDialog, useExternalFileDrop, useMountFolder, type ImportEntry } from './Extra.tsx'
import { activate, agentDisplayName, closeStoreTab, closeTabs, discardDraft, dismissNotice, focusGroup, isDirty, keepMine, moveTab, openFileOp, openRight, openStoreTab, openTab, pinTab, prune, previewSide, reloadFromDisk, reorderTab, resizeGroups, restoreNode, saveFile, setFsState, splitRight, tabOf, textOf, useFs, useOpenDirs, useSyncMountedFolder, useWb, type Group, type Tab, type WB, stopWriter } from './store.ts'
import {
  deviceLabelOf,
  folderBaseName,
  formatWorkingFolderHeader,
  isSyncedHostSpaceFolder,
  locationKeyOf,
  useWorkingFolder,
  WorkingFolderBenchView,
} from './working-folder.tsx'

const F = (id: string): Tab => tabOf('file', id)
const D = (ref: string): Tab => tabOf('dir', ref)
const grp = (n: number, tabs: Tab[], active?: string): Group => ({ id: `g${n}`, tabs, active: active ?? tabs[0]!.key, w: 1 })
const mk = (groups: Group[], recent: string[] = []): WB => ({ groups, focus: groups[0]!.id, recent, n: groups.length + 1 })

/** Workbench: editor groups (up to 3) with their own tab strips, breadcrumb, status bar, quick open and the empty watermark. The explorer is the shell sidebar Files tree (see Explorer.tsx). */
export function Files() {
  const t = useT(); const { push } = useToasts()
  const [wb, setWb] = useWb(); const [, setDirs] = useOpenDirs()
  const openIds = useMemo(() => [...new Set([...wb.groups.flatMap(g => g.tabs.filter(x => x.kind !== 'dir' && x.kind !== 'original').map(x => x.ref))])], [wb])
  const s = useFs(openIds)
  const rt = runtime()
  const workingFolder = useWorkingFolder()
  const syncedHostSpace = isSyncedHostSpaceFolder(workingFolder, s.mountedFolder)
  const revision = useOriginals()
  const scope = rt.memberScope?.()
  useLayoutEffect(() => {
    releaseClosed(wb)
    for (const group of wb.groups) {
      const stale: string[] = []
      for (const tab of group.tabs) {
        if (tab.kind !== 'original') continue
        const doc = original(tab.ref)
        if (doc) doc.restricted = doc.input.readOnly || s.role === 'viewer'
        else stale.push(tab.key)
      }
      if (stale.length) setWb(w => closeTabs(w, group.id, stale))
    }
  }, [wb, s.role, scope, revision])
  const vw = useViewportWidth(); const narrow = vw < 1024
  const fileView = useSyncExternalStore(l => rt.ws.subscribe(l), () => rt.ws.view('file'))
  const phase: Phase = fileView.status === 'error' ? 'error' : fileView.status === 'ready' ? 'ok' : 'loading'
  const [leaving, setLeaving] = useState<Set<string>>(new Set())
  const [closing, setClosing] = useState<{ gid: string; keys: string[]; files: string[] } | null>(null)
  const [quick, setQuick] = useState(false); const [compare, setCompare] = useState<string | null>(null)
  const [search, setSearch] = useState<string | null>(null); const [upload, setUpload] = useState<{ dir: string | null; entries?: readonly ImportEntry[]; autoStart?: boolean } | null>(null); const [reviewFile, setReviewFile] = useState<string | null>(null)
  const [jump, setJump] = useState<{ file: string; line: number; seq: number } | null>(null)
  const [cursors, setCursors] = useState<Record<string, { ln: number; col: number } | undefined>>({})
  const [noMount, setNoMount] = useState(false)
  const mountFolder = useMountFolder(() => { setNoMount(false) })
  const canMountFolder = rt.mountLocalFolder !== undefined || rt.openFolderSettings !== undefined
  const wbRef = useRef<HTMLDivElement>(null); const mounted = useRef(false); const known = useRef(new Set<string>())
  const fsAll = fileView.items as FNode[]
  const tabView = useSyncExternalStore(l => rt.ws.subscribe(l), () => rt.ws.view('tab'))
  const storeTabs = tabView.items
  const notices = useSyncExternalStore(l => rt.ws.subscribe(l), () => rt.ws.view('notice')).items.filter(n => n.kind === 'file-closed')
  const wsSnap = useSyncExternalStore(l => rt.ws.subscribe(l), () => rt.ws.getSnapshot())
  const fileApprovals = useMemo(() => {
    const kinds = wsSnap.kinds as Readonly<Record<string, { readonly items: readonly Record<string, unknown>[] } | undefined>>
    const out: { readonly id: string; readonly agent: string; readonly actorName: string; readonly title: string }[] = []
    for (const row of kinds['inbox']?.items ?? []) {
      const id = row['id']; const kind = row['kind']; const status = row['status'] ?? row['state']; const agent = row['agent']; const title = row['title']
      const target = row['target'] as { readonly kind?: string } | undefined
      const isFile = typeof row['file'] === 'string' || target?.kind === 'file' || row['entityKind'] === 'file'
      if (isFile && typeof id === 'string' && kind === 'approval' && status === 'open' && typeof agent === 'string' && typeof title === 'string') {
        out.push({ id, agent, actorName: agentDisplayName(agent), title })
      }
    }
    return out
  }, [wsSnap])

  useEffect(() => {
    const req = s.pendingOpen
    if (req === null) return
    setFsState({ pendingOpen: null })
    if (req.kind === 'folder') {
      setWb(w => openTab(w, tabOf('dir', req.id)))
    } else {
      setWb(w => openFileOp(w, req.id, true))
    }
    const up = ancestors(s.fs, req.id)
    if (up.length > 0) setDirs(d => [...new Set([...d, ...up])])
  }, [s.pendingOpen])

  useEffect(() => {
    void rt.ws.load('file')
    void rt.ws.load('file_access')
    void rt.ws.load('tab')
    void rt.ws.load('notice')
    void (rt.ws.load as (kind: string) => Promise<void>)('inbox')
  }, [rt])
  useSyncMountedFolder({ rt, mountedFolder: s.mountedFolder, fileCount: s.fs.length })
  useEffect(() => {
    if (s.fs.length > 0 || s.mountedFolder) { setNoMount(false); return }
    if (phase !== 'ok' || rt.hasMounts === undefined) return
    let active = true
    void rt.hasMounts().then((has) => { if (active && has !== undefined) setNoMount(!has) }).catch(() => undefined)
    return () => { active = false }
  }, [rt, phase, s.fs.length, s.mountedFolder])
  /* Hydrate from server tabs once available; never call closeStoreTab before file+tab views are ready and initial prune has run. */
  const hydratedFromStore = useRef(false)
  const firstSync = useRef(true)
  useLayoutEffect(() => {
    if (wb.groups.length === 0 && storeTabs.length > 0 && s.fs.length > 0) {
      const valid = storeTabs.filter(x => s.fs.some(f => f.id === x.fileId)).map(x => F(x.fileId))
      if (valid.length > 0) setWb(mk([grp(1, valid)]))
    }
    mounted.current = true
  }, [storeTabs.length > 0 && s.fs.length > 0])
  useEffect(() => {
    if (phase !== 'ok' || tabView.status !== 'ready') return
    setWb((w) => {
      const next = prune(w, s.fs)
      if (!hydratedFromStore.current && storeTabs.length > 0) {
        const valid = storeTabs.filter(x => s.fs.some(f => f.id === x.fileId)).map(x => F(x.fileId))
        if (valid.length > 0) {
          if (next.groups.length === 0) return mk([grp(1, valid)])
          const first = next.groups[0]!
          const existing = new Set(first.tabs.map(t => t.key))
          const extra = valid.filter(t => !existing.has(t.key))
          if (extra.length > 0) {
            return { ...next, groups: [{ ...first, tabs: [...first.tabs, ...extra] }, ...next.groups.slice(1)] }
          }
        }
      } else if (next.groups.length === 0 && storeTabs.length > 0 && w.groups.length > 0) {
        const valid = storeTabs.filter(x => s.fs.some(f => f.id === x.fileId)).map(x => F(x.fileId))
        if (valid.length > 0) return mk([grp(1, valid)])
      }
      return next
    })
    hydratedFromStore.current = true
  }, [s.fs, phase, tabView.status, storeTabs])
  // `#/files/folder` deep-links the root folder view; it opens after the shared tabs so it lands behind them.
  const ready = phase === 'ok' && tabView.status === 'ready'
  useEffect(() => {
    if (!ready) return undefined
    const open = (): void => {
      if (/^#\/files\/folder\/?(?:\?|$)/.test(window.location.hash)) setWb(w => openTab(w, D('')))
    }
    open()
    window.addEventListener('hashchange', open)
    return () => { window.removeEventListener('hashchange', open) }
  }, [ready])
  /* Open file tabs are shared state: mirror them into the store only after initial hydration completes. */
  useEffect(() => {
    if (firstSync.current) { firstSync.current = false; return }
    if (!hydratedFromStore.current || phase !== 'ok' || tabView.status !== 'ready') return
    const open = new Set(wb.groups.flatMap(g => g.tabs.filter(x => x.kind === 'file').map(x => x.ref)))
    open.forEach((id) => { if (s.fs.some(f => f.id === id) && !storeTabs.some(x => x.fileId === id)) void openStoreTab(id) })
    storeTabs.forEach((x) => { if (!open.has(x.fileId)) void closeStoreTab(x.fileId) })
  }, [wb])
  useEffect(() => { if (narrow && wb.groups.length > 1) setWb((w) => { const first = w.groups[0]!; const tabs = [...first.tabs]; w.groups.slice(1).forEach(g => g.tabs.forEach((x) => { if (!tabs.some(y => y.key === x.key)) tabs.push(x) })); const cur = w.groups.find(g => g.id === w.focus) ?? first; return { ...w, groups: [{ ...first, tabs, active: cur.active }], focus: first.id } }) }, [narrow, wb.groups.length])

  const groups = wb.groups
  const focusG = groups.find(g => g.id === wb.focus) ?? groups[0]; const focusTab = focusG?.tabs.find(x => x.key === focusG.active)
  const focusOriginal = focusTab?.kind === 'original' ? original(focusTab.ref) : undefined
  const focusFile = focusTab && focusTab.kind !== 'dir' && focusTab.kind !== 'original' ? s.fs.find(f => f.id === focusTab.ref) : undefined

  const startLeave = (gid: string, keys: string[]) => setLeaving(p => new Set([...p, ...keys.map(key => `${gid}:${key}`)]))
  const commit = (gid: string, key: string) => { setLeaving((p) => { const n = new Set(p); n.delete(`${gid}:${key}`); return n }); setWb(w => closeTabs(w, gid, [key])) }
  useEffect(() => { if (!leaving.size) return undefined; const h = window.setTimeout(() => { leaving.forEach((lk) => { const [g, ...r] = lk.split(':'); commit(g!, r.join(':')) }) }, 3000); return () => clearTimeout(h) }, [leaving])
  const requestClose = (gid: string, keys: string[]) => {
    const g = wb.groups.find(x => x.id === gid); if (!g || !keys.length) return
    if (g.tabs.some(x => keys.includes(x.key) && x.kind === 'original' && original(x.ref)?.busy)) return
    const stay = (ref: string) => wb.groups.some(x => x.tabs.some(y => (y.kind === 'file' || y.kind === 'original') && y.ref === ref && !(x.id === gid && keys.includes(y.key))))
    const files = [...new Set(g.tabs.filter(x => keys.includes(x.key) && (x.kind === 'original' ? original(x.ref)?.dirty : x.kind === 'file' && isDirty(s, x.ref)) && !stay(x.ref)).map(x => x.ref))]
    if (files.length) setClosing({ gid, keys, files }); else startLeave(gid, keys)
  }
  // The tree holds the name field; while it is not mounted (narrow window, rail) the folder view holds it.
  const startNew = (type: 'file' | 'folder') => {
    if (!narrow && s.tree) { setFsState({ edit: { kind: 'new', type, parent: null } }); return }
    setFsState({ edit: { kind: 'new', type, parent: null, in: 'folder' } })
    setWb(w => openTab(w, D('')))
  }
  const reveal = (id: string) => {
    setDirs(d => [...new Set([...d, ...ancestors(s.fs, id)])])
    window.setTimeout(() => { const el = document.querySelector<HTMLElement>(`[data-fid="${CSS.escape(id)}"]`); if (!el) return; el.scrollIntoView({ block: 'center' }); el.dataset.flash = '1'; window.setTimeout(() => { delete el.dataset.flash }, 1400) }, 120)
  }
  const copyPath = async (id: string) => { const p = pathStr(s.fs, id); push({ v: 'success', title: (await copyText(p)) ? t('pathCopied') : t('clipboardBlocked') + p }) }
  const save = (id: string) => {
    if (s.disk[id] != null) { push({ v: 'warning', title: t('changedOnDisk'), desc: t('compareFirstThenKeepYours') }); return }
    void saveFile(id).then((ok) => { if (ok) push({ v: 'success', title: t('saved') + (s.fs.find(f => f.id === id)?.name ?? '') }) })
  }

  const b: Bench = {
    wb, s, phase, leaving,
    focus: gid => setWb(w => focusGroup(w, gid)), activate: (gid, key) => setWb(w => activate(w, gid, key)), close: requestClose, commit,
    pin: (gid, key) => setWb(w => pinTab(w, gid, key)),
    openFile: (id, pin, gid) => setWb(w => openFileOp(w, id, pin, gid)), openDir: (ref, gid) => setWb(w => openTab(w, D(ref), gid)),
    replaceDir: (gid, key, ref) => setWb((w) => { const g = w.groups.find(x => x.id === gid)!; const nt = D(ref); const has = g.tabs.some(x => x.key === nt.key)
      const tabs = has ? g.tabs.filter(x => x.key !== key) : g.tabs.map(x => (x.key === key ? { ...nt, tmp: x.tmp } : x)); return { ...w, groups: w.groups.map(x => (x.id === gid ? { ...g, tabs, active: nt.key } : x)) } }),
    split: (gid, key) => setWb(w => splitRight(w, gid, key)), previewSide: (gid, id) => setWb(w => previewSide(w, gid, id)),
    reveal, copyPath: (id) => { void copyPath(id) },
    drop: (gid, zone, d) => setWb((w) => {
      if (d.tab) return moveTab(w, d.tab.g, d.tab.key, gid, zone === 'split')
      if (d.file) return zone === 'split' ? openRight(w, gid, tabOf('file', d.file)) : openFileOp(w, d.file, true, gid)
      return w
    }),
    reorder: (gid, fromKey, toKey) => setWb(w => reorderTab(w, gid, fromKey, toKey)),
    jump,
    setCursor: (file, c) => setCursors(p => (p[file]?.ln === c.ln && p[file].col === c.col ? p : { ...p, [file]: c })), compare: setCompare, review: setReviewFile, upload: dir => setUpload({ dir }), stopAgent: (file) => { void stopWriter(file) }, retry: () => { void rt.ws.refetch('file') },
  }

  const targetImportDir = (): string | null => {
    if (focusTab?.kind === 'dir') return focusTab.ref || null
    if (s.selected) {
      const sel = s.fs.find(f => f.id === s.selected)
      if (sel) return sel.kind === 'folder' ? sel.id : sel.parent
    }
    if (focusFile) return focusFile.parent
    return null
  }

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (s.role === 'viewer' || s.mountedFolder?.access === 'read') return
      const dt = e.clipboardData
      if (!dt) return
      const hasFileItems = Array.from(dt.items).some(item => item.kind === 'file') || dt.files.length > 0
      if (!hasFileItems) return
      const target = e.target as HTMLElement | null
      const inEditable = target !== null && (
        target instanceof HTMLInputElement
        || target instanceof HTMLTextAreaElement
        || target.isContentEditable
      )
      const hasText = dt.types.includes('text/plain')
      if (inEditable && hasText) return
      e.preventDefault()
      const dir = targetImportDir()
      void extractTransferEntries(dt).then((entries) => {
        if (entries.length > 0) setUpload({ dir, entries, autoStart: true })
      }, () => { pushToast({ v: 'warning', title: t('uploadReadFailed') }) })
    }
    window.addEventListener('paste', onPaste)
    return () => { window.removeEventListener('paste', onPaste) }
  })

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      // AltGr reports Ctrl and Alt on Windows and Linux; it types characters.
      if (e.getModifierState('AltGraph')) return
      const mod = e.metaKey || e.ctrlKey; if (!mod) return; const k = e.key.toLowerCase()
      if (e.altKey && !e.shiftKey && e.code === 'Backslash') { e.preventDefault(); e.stopPropagation(); if (focusG && focusTab) b.split(focusG.id, focusTab.key); return }
      if (e.altKey && e.code === 'KeyP') { e.preventDefault(); e.stopPropagation(); if (focusG && focusFile && (focusFile.kind === 'md' || focusFile.kind === 'html')) b.previewSide(focusG.id, focusFile.id); return }
      if (e.shiftKey && !e.altKey && k === 'f') { e.preventDefault(); e.stopPropagation(); setSearch(''); return }
      if (e.altKey || e.shiftKey) return
      if (k === 'p') { e.preventDefault(); setQuick(true) }
      else if (k === 's') { e.preventDefault(); if (focusOriginal && s.role !== 'viewer') void saveOriginal(focusOriginal); else if (focusTab?.kind === 'file' && isDirty(s, focusTab.ref) && s.agent?.file !== focusTab.ref) save(focusTab.ref) }
      else if (k === 'w' && focusG && focusTab) { e.preventDefault(); requestClose(focusG.id, [focusTab.key]) }
    }
    window.addEventListener('keydown', on, true); return () => window.removeEventListener('keydown', on, true)
  })

  /* sashes */
  const sum = groups.reduce((a, g) => a + g.w, 0)
  const dragSash = (i: number, e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault(); const el = e.currentTarget; const W = wbRef.current!.getBoundingClientRect().width; let x = e.clientX; el.dataset.dragging = '1'
    const move = (ev: PointerEvent) => { const dx = ev.clientX - x; x = ev.clientX; setWb(w => resizeGroups(w, i, (dx / W) * sum)) }
    const up = () => { delete el.dataset.dragging; window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
  }
  const newGroupIds = useMemo(() => { const fresh = new Set(groups.filter(g => mounted.current && !known.current.has(g.id)).map(g => g.id)); return fresh }, [groups.map(g => g.id).join()])
  useEffect(() => { groups.forEach(g => known.current.add(g.id)) }, [groups.length])

  const isOriginalText = focusOriginal?.content && !focusOriginal.content.media && (!focusOriginal.content.body || focusOriginal.content.body.kind === 'text')
  const lang = focusOriginal && isOriginalText ? langOf({ name: focusOriginal.name, kind: kindOf(focusOriginal.name) }) : focusFile && !binaryViewer(focusFile.name) ? langOf(focusFile) : null; const ownFile = focusTab?.kind === 'file' ? focusFile : undefined
  const { requestEditAccess } = runtime()
  // The editor's conflict note reports a change on disk; the status bar does not repeat it.
  const conflicted = ownFile !== undefined && s.disk[ownFile.id] != null
  const readableFile = ownFile !== undefined && !binaryViewer(ownFile.name) && ownFile.kind !== 'image' && ownFile.size <= MAX_EDIT
    && s.readErrors[ownFile.id] === undefined && s.loaded.has(ownFile.id) && ownFile.body !== undefined
    ? ownFile
    : undefined
  const cursorId = isOriginalText ? focusOriginal.id : phase === 'ok' ? readableFile?.id : undefined
  const state = focusOriginal ? (focusOriginal.dirty ? 'dirty' : focusOriginal.content?.save && !focusOriginal.issue ? 'saved' : null)
    : !ownFile || phase !== 'ok' ? null : s.agent?.file === ownFile.id ? 'agent' : isDirty(s, ownFile.id) ? 'dirty' : conflicted || readableFile === undefined ? null : 'saved'
  const viewOnly = s.accessReady && s.role === 'viewer' && !(ownFile !== undefined && s.writable.includes(ownFile.id))
  const folderReadOnly = !viewOnly && s.mountedFolder !== null && !s.mountedFolder.managedRoot && s.mountedFolder.access === 'read'
  const closeFiles = closing?.files ?? []
  const closeDlg = () => setClosing(null)
  const doClose = (mode: 'save' | 'discard') => {
    const { gid, keys } = closing!
    setClosing(null)
    void (async () => {
      for (const id of closeFiles) {
        const doc = original(id)
        if (doc) {
          if (mode === 'save' && !await saveOriginal(doc)) {
            setWb(w => activate(w, gid, tabOf('original', id).key))
            return
          }
          continue
        }
        if (mode === 'save') {
          const saved = await saveFile(id)
          if (!saved) return
        } else {
          discardDraft(id)
        }
      }
      startLeave(gid, keys)
    })()
  }
  const cmp = compare ? s.fs.find(f => f.id === compare) : undefined
  const mine = cmp ? textOf(s, cmp.id).split(/\r?\n/) : []; const theirs = cmp ? (s.disk[cmp.id] ?? cmp.body ?? '').split(/\r?\n/) : []
  const hasWorkingOriginalOpen = workingFolder !== undefined && groups.some(g => g.tabs.some((tab) => {
    if (tab.kind !== 'original') return false
    const doc = original(tab.ref)
    if (!doc) return false
    if (doc.input.kind !== 'working') return true
    return doc.input.locationKey === locationKeyOf(workingFolder.location)
      && (workingFolder.path === undefined || doc.input.absolutePath.startsWith(workingFolder.path))
  }))
  const showWorkingFolderBench = workingFolder !== undefined && !syncedHostSpace && !hasWorkingOriginalOpen
  const missingFolder = !showWorkingFolderBench
    && workingFolder === undefined
    && (s.noDirectory || noMount)
    && !groups.some(g => g.tabs.some(tab => tab.kind === 'original'))
  const wfHeader = workingFolder === undefined
    ? null
    : formatWorkingFolderHeader(
      workingFolder.path !== undefined ? folderBaseName(workingFolder.path) : t('chooseFolder'),
      deviceLabelOf(workingFolder.location, t),
      workingFolder.path,
    )

  const extDrop = useExternalFileDrop<HTMLDivElement>({
    state: s,
    onAcceptedDrop: () => {
      const dir = targetImportDir()
      return (entries) => {
        if (entries.length > 0) setUpload({ dir, entries, autoStart: true })
      }
    },
  })

  return (
    <PageFrame width="bleed" className={k('fl-frame')}><div className={k('fl')}>
      {wfHeader !== null && workingFolder !== undefined && (
        <div
          className={k('fl-wf-bar')}
          data-files-page-header
          data-files-location={workingFolder.location.kind}
        >
          <div className={k('fl-wf-lead')}>
            <FolderOpen size={14} />
            <span className={k('fl-wf-title')} title={wfHeader.title} data-files-header-title>
              {wfHeader.label}
            </span>
          </div>
          {canMountFolder && (
            <div className={k('fl-wf-acts')}>
              <IconButton
                icon={FolderSymlink}
                size="xs"
                disabled={s.role === 'viewer'}
                label={t(workingFolder.started ? 'useAsWorkingFolderNewSession' : 'chooseFolder')}
                onClick={() => { void mountFolder() }}
              />
            </div>
          )}
        </div>
      )}
      {(viewOnly || (syncedHostSpace && folderReadOnly) || fileApprovals.length > 0 || notices.length > 0) && (
        <div className={k('fl-bars')}>
          {viewOnly && <ViewOnlyBar
            key={ownFile?.id ?? ''}
            message={t('youAreAViewerIn')}
            request={ownFile === undefined || requestEditAccess === undefined ? undefined : {
              label: t('requestEditAccess'), pendingLabel: t('editAccessRequested'), failedText: t('editAccessRequestFailed'),
              pending: s.requested.includes(ownFile.id), send: () => requestEditAccess(ownFile.id),
            }} />}
          {syncedHostSpace && folderReadOnly && <ViewOnlyBar key="folder-ro" message={t('accessReadOnlyShellNote')} />}
          {fileApprovals.map(a => <ApprovalBanner key={a.id} actor={{ name: a.actorName, avatar: <AgentAvatar agentId={a.agent} name={a.actorName} size={18} presence={false} /> }} text={a.title} itemId={a.id} />)}
          {notices.map(n => <div key={n.id} className={k('dx-bar')} role="status"><span className={k('grow trunc')}>{reasonText(n.text)}</span>{n.target && fsAll.some(f => f.id === n.target && f.trashed) && <Button size="xs" variant="ghost" onClick={() => { void restoreNode(n.target!).then(() => dismissNotice(n.id)) }}>{t('restoreFile')}</Button>}<Button size="xs" variant="ghost" onClick={() => { void dismissNotice(n.id) }}>{t('dismiss2')}</Button></div>)}
        </div>)}
      <div
        className={k('fl-wb')}
        ref={wbRef}
        {...extDrop}
      >
        {showWorkingFolderBench ? (
          <WorkingFolderBenchView
            folder={workingFolder}
            readOnly={s.role === 'viewer'}
            onChooseFolder={canMountFolder ? () => { void mountFolder() } : undefined}
          />
        ) : groups.length === 0 || missingFolder
          ? missingFolder
            ? (
              <div className={k('fl-center')}>
                <EmptyState
                  illustration="folder"
                  title={t('file.no-directory')}
                  body={t('noLinkedFolderDesc')}
                  secondary={s.role === 'viewer' ? undefined : <LinkFile placement="start" readOnly={false} />}
                  action={canMountFolder && s.role !== 'viewer'
                    ? <Button variant="primary" icon={<FolderOpen size={16} />} onClick={() => { void mountFolder() }}>{t('linkLocalFolder')}</Button>
                    : undefined}
                />
              </div>
            )
            : (
              <Watermark
                recent={(() => { const r = wb.recent.filter(id => s.fs.some(f => f.id === id)).slice(0, 5); return r.length > 0 ? r : s.fs.filter(f => f.kind !== 'folder').slice(0, 5).map(f => f.id) })()}
                s={s}
                b={b}
                canMountFolder={canMountFolder}
                onMountFolder={() => { void mountFolder() }}
                onNewFile={() => { startNew('file') }}
                onNewFolder={() => { startNew('folder') }}
                onQuick={() => setQuick(true)}
                onSearch={() => setSearch('')}
              />
            )
          : groups.map((g, i) => (
            <Fragment key={g.id}>
              {i > 0 && <div className={k('fl-sash')} role="separator" aria-orientation="vertical" tabIndex={0} aria-label={t('resizeEditorGroups')} aria-valuenow={Math.round((groups[i - 1]!.w / (groups[i - 1]!.w + g.w)) * 100)} aria-valuemin={18} aria-valuemax={82}
                onPointerDown={e => dragSash(i - 1, e)} onDoubleClick={() => setWb(w => ({ ...w, groups: w.groups.map((x, k) => (k === i || k === i - 1 ? { ...x, w: 1 } : x)) }))}
                onKeyDown={(e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); setWb(w => resizeGroups(w, i - 1, (e.key === 'ArrowLeft' ? -0.05 : 0.05) * sum * (e.shiftKey ? 3 : 1))) } }} />}
              <div className={k('fl-gcell')} style={{ flex: `${g.w} 1 0` }}><EditorGroup g={g} b={{ ...b, viewOnlySaid: viewOnly || folderReadOnly }} focused={g.id === focusG!.id} isNew={newGroupIds.has(g.id)} /></div>
            </Fragment>))}
      </div>
      <div className={k('fl-status')} role="status" aria-label={t('statusBar')}>
        <span className={k('fl-st-i')} data-state={state ?? undefined}>{state && <span className={k('fl-st-dot')} />}{state === 'saved' ? t('saved2') : state === 'dirty' ? t('unsavedChanges') : state === 'agent' ? t('isEditing', { name: s.agent!.name }) : conflicted ? null : focusTab?.kind === 'pv' ? t('previewFollowsTheSource') : focusTab?.kind === 'dir' ? t('folderView') : t('files')}</span>
        <span className={k('grow')} />
        {s.offline && <span className={k('fl-st-i')} data-state="disk"><span className={k('fl-st-dot')} />{t('offlineChangesStayAsDrafts')}</span>}
        {cursorId && <span className={k('fl-st-i tnum')}>{t('lnCol', { ln: cursors[cursorId]?.ln ?? 1, col: cursors[cursorId]?.col ?? 1 })}</span>}
        {lang && <span className={k('fl-st-i')}>{t(lang)}</span>}
      </div>

      {search !== null && <SearchFiles s={s} q0={search} onClose={() => setSearch(null)} onOpen={(id, line) => { setSearch(null); b.openFile(id, true); if (line !== undefined) setJump(prev => ({ file: id, line, seq: (prev?.seq ?? 0) + 1 })) }} />}
      {upload && <UploadDialog s={s} dir={upload.dir} initialEntries={upload.entries} autoStart={upload.autoStart} onClose={() => setUpload(null)} />}
      {!s.tree && <FilesDialogs />}
      {reviewFile && <ReviewDialog s={s} file={reviewFile} onClose={() => setReviewFile(null)} />}
      {quick && <QuickOpen s={s} recent={wb.recent} onClose={() => setQuick(false)} onPick={(id, pin) => { setQuick(false); b.openFile(id, pin) }} />}
      {closing && (
        <Dialog title={closeFiles.length === 1 ? t('saveChangesTo', { name: original(closeFiles[0] ?? '')?.name ?? s.fs.find(f => f.id === closeFiles[0])?.name ?? '' }) : t('filesHaveUnsavedChanges', { length: closeFiles.length })} description={t('ifYouDonTSave')} size="sm" onClose={closeDlg} onSubmit={() => doClose('save')}
          footer={<><Button variant="danger-text" className={k('fl-edge-start')} onClick={() => doClose('discard')}>{t('donTSave')}</Button><span className={k('grow')} /><Button variant="ghost" onClick={closeDlg}>{t('cancel')}</Button><Button variant="primary" kbd="⌘↵" onClick={() => doClose('save')}>{t('save')}</Button></>}>{null}</Dialog>)}
      {cmp && (
        <Dialog title={t('compare', { name: cmp.name })} size="lg" onClose={() => setCompare(null)}
          footer={<><Button variant="ghost" onClick={() => setCompare(null)}>{t('close')}</Button><Button variant="secondary" onClick={() => { keepMine(cmp.id); setCompare(null) }}>{t('keepMine')}</Button><Button variant="primary" onClick={() => { reloadFromDisk(cmp.id); setCompare(null) }}>{t('reload')}</Button></>}>
          <div className={k('fl-cmp')}>
            {[[t('yoursUnsaved'), mine, theirs], [t('onDisk'), theirs, mine]].map(([title, a, o]) => (
              <div key={title as string}><div className={k('t-caption c3 fl-cmp-h')}>{title as string}</div><pre className={k('fl-cmp-b')}>{(a as string[]).map((l, i) => <span key={i} data-diff={l !== (o as string[])[i] || undefined}>{l || ' '}</span>)}</pre></div>))}
          </div>
        </Dialog>)}
    </div></PageFrame>
  )
}

function Watermark({ recent, s, b, canMountFolder, onMountFolder, onNewFile, onNewFolder, onQuick, onSearch }: { recent: string[]; s: ReturnType<typeof useFs>; b: Bench; canMountFolder: boolean; onMountFolder: () => void; onNewFile: () => void; onNewFolder: () => void; onQuick: () => void; onSearch: () => void }) {
  const t = useT()
  const viewerOnly = s.role === 'viewer'
  const ro = viewerOnly || s.mountedFolder?.access === 'read'
  const row = (icon: typeof Search, label: string, keys: string[] | null, on: () => void, disabled = false) => <button type="button" className={k('fl-wm-row')} disabled={disabled} onClick={on}><I icon={icon} size={16} /><span className={k('grow')}>{label}</span>{keys && <span className={k('row gap1')}>{keys.map(key => <kbd key={key} className={k('kbd')}>{key}</kbd>)}</span>}</button>
  return (
    <div className={k('fl-wm')} onDragOver={(e) => { if (e.dataTransfer.types.includes('application/x-fl-file')) e.preventDefault() }} onDrop={(e) => { const id = e.dataTransfer.getData('application/x-fl-file'); if (id) { e.preventDefault(); b.openFile(id, true) } }}>
      <div className={k('fl-wm-in')}>
        <div className={k('fl-wm-head')}>
          <Illustration variant="folder" size={124} trim />
          <h2 className={k('fl-wm-title')}>{t('start.title')}</h2>
          <p className={k('fl-wm-body')}>{t('start.body')}</p>
        </div>
        <div className={k('fl-wm-list')}>
          {row(Search, t('openFile'), isAppleDevice() ? ['⌘', 'P'] : [keyHint('⌘P')], onQuick)}
          {canMountFolder && row(FolderOpen, t('linkLocalFolder'), null, onMountFolder, viewerOnly)}
          <LinkFile placement="start" readOnly={ro} />
          {row(FolderPlus, t('newFolder'), null, onNewFolder, ro)}
          {row(FilePlus2, t('newFile'), null, onNewFile, ro)}
          {row(Search, t('searchInFiles'), isAppleDevice() ? ['⇧', '⌘', 'F'] : [keyHint('⇧⌘F')], onSearch)}
          {row(LayoutList, t('openFolderView'), null, () => b.openDir(''))}
          {row(Trash2, t('recentlyDeleted'), null, () => setFsState({ dlg: { kind: 'trash', id: '' } }))}
          <FileActions start readOnly={ro} onImport={() => b.upload(null)} />
        </div>
        {recent.length > 0 && (
          <div className={k('fl-wm-rec')}><div className={k('t-caption c3 fl-wm-h')}>{t('recent')}</div>
            {recent.map((id) => { const f = s.fs.find(x => x.id === id)!; return <button key={id} className={k('fl-wm-row')} onClick={() => b.openFile(id, true)}><FIcon file={f} size={16} /><span className={k('trunc')}>{f.name}</span><span className={k('grow t-caption c3 trunc fl-wm-p')}>{pathStr(s.fs, f.parent)}</span></button> })}
          </div>)}
      </div>
    </div>
  )
}

function QuickOpen({ s, recent, onClose, onPick }: { s: ReturnType<typeof useFs>; recent: string[]; onClose: () => void; onPick: (id: string, pin: boolean) => void }) {
  const t = useT(); const [q, setQ] = useState(''); const [i, setI] = useState(0); const list = useRef<HTMLDivElement>(null)
  const files = s.fs.filter(f => f.kind !== 'folder')
  const results = useMemo(() => {
    if (!q.trim()) { const r = recent.map(id => files.find(f => f.id === id)).filter(Boolean) as typeof files; return [...r, ...files.filter(f => !recent.includes(f.id)).sort((a, c) => pathStr(s.fs, a.id).localeCompare(pathStr(s.fs, c.id)))] }
    return files.map(f => ({ f, sc: Math.max(fuzzy(q, f.name) * 2, fuzzy(q, pathStr(s.fs, f.id))) })).filter(x => x.sc >= 0).sort((a, c) => c.sc - a.sc).map(x => x.f)
  }, [q, s.fs, recent])
  useEffect(() => setI(0), [q])
  useEffect(() => { list.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' }) }, [i])
  const nrec = q.trim() ? 0 : recent.filter(id => files.some(f => f.id === id)).length
  return (
    <div className={k('scrim')} data-pos="top" onClick={onClose}>
      <div className={k('cmd')} role="dialog" aria-label={t('quickOpen')} onClick={e => e.stopPropagation()}
        onKeyDown={(e) => { if (isComposingKey(e)) return; if (e.key === 'ArrowDown') { e.preventDefault(); setI(v => Math.min(v + 1, results.length - 1)) } else if (e.key === 'ArrowUp') { e.preventDefault(); setI(v => Math.max(v - 1, 0)) } else if (e.key === 'Enter') { e.preventDefault(); const f = results[i]; if (f) onPick(f.id, false) } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose() } }}>
        <div className={k('cmd-in')}><I icon={Search} size={16} /><input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder={t('openAFileByName')} aria-label={t('openAFileByName2')} /></div>
        <div className={k('cmd-list')} ref={list} role="listbox">
          {results.length === 0 && <div className={k('c2 t-ui-reg')} style={{ textAlign: 'center', padding: '20px 8px' }}>{t('noFileMatches', { q })}</div>}
          {results.map((f, idx) => (
            <Fragment key={f.id}>
              {nrec > 0 && idx === 0 && <div className={k('menu-label')}>{t('recentlyOpened')}</div>}
              {nrec > 0 && idx === nrec && <div className={k('menu-label')}>{t('allFiles')}</div>}
              <button className={k('cmd-item')} role="option" aria-selected={idx === i} data-active={idx === i} onMouseMove={() => setI(idx)} onClick={() => onPick(f.id, false)} onDoubleClick={() => onPick(f.id, true)}>
                <FIcon file={f} size={16} /><span className={k('trunc')}>{f.name}</span><span className={k('grow t-caption c3 trunc')}>{pathStr(s.fs, f.parent)}</span>{s.drafts[f.id] !== undefined && isDirty(s, f.id) && <span className={k('fl-dot')} />}
              </button>
            </Fragment>))}
        </div>
      </div>
    </div>
  )
}
