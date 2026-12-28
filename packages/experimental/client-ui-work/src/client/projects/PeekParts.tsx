/** Peek sections: sub-tasks and relations. Comments and attachments belong to the areas that own those kinds. */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, ArrowDown, ArrowUp, ArrowUpFromLine, ArrowUpRight, AtSign, Check, Download, FileText, Image as ImageIcon, Link2, Paperclip, Pencil, Play, Plus, RotateCcw, Send, ShieldAlert, Square, Trash2, TriangleAlert, Undo2 } from 'lucide-react'
import { ErrorBar,
  EntityRichText, MenuSurface, ProgressTrack, QuietArea, QuietField, kit, Button, isComposingKey,
} from '@moonweaveai/orsus-client-ui-primitives'
import { formatEntityMarkdownLink } from '@moonweaveai/orsus-entity-ref/types'
import type { StoreResult } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { ActivityEntry, EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { ActivityEntrySentence, entryText, useActivityAuthor, useAgo } from './Activity.tsx'
import { statusLabel } from './cells.tsx'
import { startedRunIds } from './project-helpers.ts'
import { StatusIcon, Who } from './parts.tsx'
import { actions, storeResultError, useDo, useWithdrawUndo, useName, usePersonOf, useT, useWork, type Attachment, type Run, type Task } from './model.tsx'
import { G } from './icons.tsx'
import css from './projects.module.css'

const { cx } = kit
const MAX_ATTACH = 15 * 1024 * 1024
/** Most recorded changes a task's activity list reads. */
const EVENT_LIMIT = 20
const isLink = (name: string): boolean => /^https?:\/\//i.test(name)
const kb = (n: number): string => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)
const DOC_ASSET_URI_RE = /^orsus:\/\/(?:workspace\/)?doc_asset\/.+$/iu

const ATTACHMENT_MIMES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  txt: 'text/plain;charset=utf-8',
  md: 'text/markdown;charset=utf-8',
  csv: 'text/csv;charset=utf-8',
  json: 'application/json;charset=utf-8',
  html: 'text/html;charset=utf-8',
  zip: 'application/zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}

function guessAttachmentMime(name: string): string {
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  return ATTACHMENT_MIMES[ext] ?? 'application/octet-stream'
}

async function readFileBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function') {
    return new Uint8Array(await file.arrayBuffer())
  }
  return await new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) resolve(new Uint8Array(reader.result))
      else reject(new Error('Unsupported FileReader result'))
    }
    reader.onerror = () => { reject(reader.error ?? new Error('File read failed')) }
    reader.readAsArrayBuffer(file)
  })
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000
  const chunks: string[] = []
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize)))
  }
  return btoa(chunks.join(''))
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const out = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    out[index] = binary.charCodeAt(index)
  }
  return out
}

const WINDOWS_RESERVED_BASENAME_RE = /^(con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(\..*)?$/iu

function sanitizeDownloadFilename(rawName: string): string {
  const mapped = Array.from(rawName, (ch) => {
    const code = ch.charCodeAt(0)
    return code < 32 || code === 127 || '<>:"/\\|?*'.includes(ch) ? '_' : ch
  }).join('')
  const cleaned = mapped.replace(/[. ]+$/gu, '').trim()
  if (cleaned === '') return 'attachment'
  return WINDOWS_RESERVED_BASENAME_RE.test(cleaned) ? `_${cleaned}` : cleaned
}

function triggerAttachmentDownload(name: string, payload: Uint8Array | string, mime: string): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return false
  }
  try {
    const part = typeof payload === 'string' ? payload : new Uint8Array(payload)
    const url = URL.createObjectURL(new Blob([part], { type: mime }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = sanitizeDownloadFilename(name)
    anchor.style.display = 'none'
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    if (typeof URL.revokeObjectURL === 'function') {
      window.setTimeout(() => { URL.revokeObjectURL(url) }, 1_000)
    }
    return true
  } catch (_downloadErr) {
    // Missing or restricted browser blob download APIs return false so the caller renders an in-place error.
    return false
  }
}

interface RunPageEntry { readonly docId: string; readonly title: string; readonly access: 'read' | 'edit' }

/**
 * Sub-tasks: add (Enter keeps adding), rename inline, tick, reorder, delete with Undo, and promote to a task.
 * @param props.task - the task.
 * @returns the section.
 */
export function Subtasks({ task: x, onPatch }: { task: Task; onPatch?: ((p: Partial<Task>) => Promise<StoreResult> | void) | undefined }) {
  const t = useT(); const d = useDo(); const push = kit.useLabToast(); const work = useWork()
  const subs = x.subs ?? []
  // A title held until its field unmounts must go into the newest list, where its row may have moved or be gone.
  const newest = useRef(subs)
  useLayoutEffect(() => { newest.current = subs })
  const nDone = subs.filter(s => s.done).length
  const [draft, setDraft] = useState<string | null>(null)
  const [dv, setDv] = useState('')
  const [openMenuIdx, setOpenMenuIdx] = useState<number | null>(null)
  const set = (next: NonNullable<Task['subs']>) => (onPatch !== undefined ? onPatch({ subs: next }) : d.patch(x.id, { subs: next }))
  const rename = (row: (typeof subs)[number], i: number, title: string) => {
    const now = newest.current
    const at = now[i]?.title[0] === row.title[0] ? i : now.findIndex(q => q.title[0] === row.title[0])
    if (at !== -1) void set(now.map((q, j) => (j === at ? { ...q, title: [title, title] } : q)))
  }
  const move = (i: number, by: -1 | 1) => {
    const n = [...subs]
    const j = i + by
    const a = n[i] as (typeof subs)[number]; const b = n[j] as (typeof subs)[number]
    n[i] = b; n[j] = a
    void set(n)
  }
  const add = () => {
    const v = dv.trim()
    if (v === '') { setDraft(null); return }
    void set([...subs, { title: [v, v], done: false }])
    setDv('')
  }
  const empty = subs.length === 0 && draft === null
  return (
    <>
      <div className={cx(css['pj-sh'], css['row'], css['gap2'])}>
        <h3 className={cx(css['t-ui'], css['c1'])}>{t('subTasks')}</h3>
        {subs.length > 0 && (
          <span className={css['pj-subprog']}>
            <ProgressTrack
              className={css['pj-subtrack']}
              value={nDone / subs.length}
              tone="data"
              label={t('subTasks')}
              valueText={`${nDone}/${subs.length}`}
            />
            <span>{nDone}/{subs.length}</span>
          </span>
        )}
        <span className={css['grow']} />
        {!empty && !work.readOnly && (
          <kit.IconButton icon={G.plus} size="xs" label={t('addSubTask')} onClick={() => { setDraft('') }} />
        )}
      </div>
      {subs.map((s, i) => (
        <div key={i} className={css['pj-subrow']} data-done={s.done} data-menu="true" data-expanded={openMenuIdx === i || undefined}>
          <button type="button" className={css['pj-subchk']} aria-label={t('toggleDone')} onClick={() => { void set(subs.map((q, j) => (j === i ? { ...q, done: !q.done } : q))) }}><kit.Check on={s.done} /></button>
          <kit.InlineText className={cx(css['t-ui-reg'], css['trunc'], css['grow'])} value={s.title[0]} ariaLabel={t('subTaskTitle')}
            onCommit={(v) => { if (v.trim() !== '' && v !== s.title[0]) rename(s, i, v.trim()) }} />
          <kit.Menu align="end" label={t('subTask')}
            onOpenChange={(isOpen) => { setOpenMenuIdx(prev => (isOpen ? i : prev === i ? null : prev)) }}
            trigger={({ ref, onClick, open }) => <span className={css['pj-subm']}><kit.IconButton ref={ref} aria-expanded={open} icon={G.more} size="xs" label={t('subTaskActions')} onClick={onClick} /></span>}
            items={[
              { id: 'up', label: t('moveUp'), icon: ArrowUp, disabled: i === 0, onSelect: () => { move(i, -1) } },
              { id: 'down', label: t('moveDown'), icon: ArrowDown, disabled: i === subs.length - 1, onSelect: () => { move(i, 1) } },
              { id: 'promote', label: t('convertToTask'), icon: ArrowUpFromLine, onSelect: () => {
                void d.create(s.title[0], { project: x.project, labels: x.labels, assignee: x.assignee, status: 'todo' }, {
                  quiet: true, onId: (id) => { void set(subs.filter((_, j) => j !== i)); push({ v: 'success', title: t('convertedTo', { id }) }) },
                })
              } },
              { type: 'sep' },
              { id: 'del', label: t('deleteSubTask'), icon: Trash2, danger: true, onSelect: () => {
                const old = subs
                void Promise.resolve(set(subs.filter((_, j) => j !== i))).then((res) => {
                  if (res === undefined || res.ok) {
                    push({ v: 'success', title: t('subTaskDeleted'), action: t('undo'), signal: d.undoOffer(), onAction: () => { void set(old) } })
                  }
                })
              } },
            ]} />
        </div>
      ))}
      {draft !== null && (
        <div className={css['pj-subrow']}>
          <span className={css['pj-subchk']}><kit.Check on={false} /></span>
          <span style={{ flex: 1, display: 'flex' }} onKeyDown={(e) => {
            if (isComposingKey(e)) return
            if (e.key === 'Enter') { e.preventDefault(); add() } else if (e.key === 'Escape') { e.stopPropagation(); setDv(''); setDraft(null) }
          }}>
            <QuietField autoFocus size="sm" value={dv} maxLength={200} label={t('newSubTask')} placeholder={t('subTaskTitleEnterTo')} onChange={setDv} onBlur={() => { if (dv.trim() === '') setDraft(null) }} />
          </span>
        </div>
      )}
      {empty && (
        <div className={css['pj-emptyLine']}>
          <p className={cx(css['t-ui-reg'], css['c3'])}>{t('breakTheTaskIntoSteps')}</p>
          {!work.readOnly && (
            <Button variant="ghost" size="xs" icon={<Plus size={12} />} aria-label={t('addSubTask')} onClick={() => { setDraft('') }}>
              {t('add')}
            </Button>
          )}
        </div>
      )}
    </>
  )
}

/**
 * Relations: blocked-by and related links with a loop check and removal.
 * @param props.task - the task.
 * @param props.all - every task, for search and names.
 * @param props.onPatch - receives the new links.
 * @param props.onOpen - opens a linked task.
 * @returns the section.
 */
export function RelationsEditor({ task, all, onPatch, onOpen }: {
  task: Task
  all: readonly Task[]
  onPatch: (p: Partial<Task>) => void
  onOpen: (id: string) => void
}) {
  const t = useT()
  const [kind, setKind] = useState<'blockedBy' | 'relates'>('blockedBy')
  const [err, setErr] = useState('')
  const links = [...(task.blockedBy ?? []).map(id => ({ id, k: 'blockedBy' as const })), ...(task.relates ?? []).map(id => ({ id, k: 'relates' as const }))]
  const taken = new Set([task.id, ...links.map(x => x.id)])
  const search = useCallback((q: string) => {
    const n = q.trim().toLowerCase()
    return Promise.resolve(all.filter(x => !taken.has(x.id) && (n === '' || `${x.id} ${x.title[0]}`.toLowerCase().includes(n))).slice(0, 8)
      .map(x => ({ id: x.id, label: x.title[0], sub: `${x.id} · ${statusLabel(t, x.status)}`, art: <StatusIcon status={x.status} /> })))
  // `taken` is rebuilt from the links each render.
  }, [all, task.blockedBy, task.relates, task.id, t])
  const reaches = (from: string, to: string, seen = new Set<string>()): boolean => {
    if (from === to) return true
    if (seen.has(from)) return false
    seen.add(from)
    return (all.find(x => x.id === from)?.blockedBy ?? []).some(n => reaches(n, to, seen))
  }
  const pick = (id: string) => {
    if (kind === 'blockedBy' && reaches(id, task.id)) { setErr(t('p1IsBlockedByThis', { p1: id })); return }
    onPatch(kind === 'blockedBy' ? { blockedBy: [...(task.blockedBy ?? []), id], blocked: true } : { relates: [...(task.relates ?? []), id] })
    setErr('')
  }
  const remove = (k: 'blockedBy' | 'relates', id: string) => {
    const next = (task[k] as string[]).filter(x => x !== id)
    onPatch(k === 'blockedBy' ? { blockedBy: next, blocked: next.length > 0 } : { relates: next })
  }
  useEffect(() => { setErr('') }, [task.id])
  const work = useWork()
  const addPicker = (
    <kit.Picker<string>
      value={[]} onChange={(v) => { pick(v[0] as string) }} width={340} searchable
      searchPlaceholder={t('searchTasks')} ariaLabel={t('addRelation')} loadOptions={search} options={[]}
      trigger={({ ref, onClick, open }) => (
        <Button ref={ref} variant="ghost" size="xs" aria-expanded={open} onClick={() => { setErr(''); onClick() }}>
          <kit.I icon={Plus} size={12} />{t('add')}
        </Button>
      )}
      footer={(
        <span className={cx(css['row'], css['gap2'])} role="group" aria-label={t('linkType')}>
          {([['blockedBy', t('blockedBy')], ['relates', t('relatedNonBlocking')]] as const).map(([k, label]) => (
            <kit.Chip key={k} on={kind === k} onClick={() => { setKind(k); setErr('') }}>{label}</kit.Chip>
          ))}
        </span>
      )}
    />
  )
  return (
    <>
      <div className={cx(css['pj-sh'], css['row'], css['gap2'])}>
        <h3 className={cx(css['t-ui'], css['c1'], css['grow'])}>{t('relations')}</h3>
        {links.length > 0 && !work.readOnly && addPicker}
      </div>
      {err !== '' && <ErrorBar onDismiss={() => { setErr('') }}>{err}</ErrorBar>}
      {links.map(({ id, k }) => {
        const r = all.find(x => x.id === id)
        if (r === undefined) return null
        return (
          <div key={k + id} className={css['pj-rel']} data-actions="true" role="group">
            <button type="button" className={css['pj-rel-link']} onClick={() => { onOpen(id) }}>
              <kit.I icon={k === 'blockedBy' ? ShieldAlert : Link2} size={14} />
              <span className={cx(css['t-caption'], css['c3'])}>{k === 'blockedBy' ? t('blockedBy') : t('related')}</span>
              <StatusIcon status={r.status} size={14} /><span className={cx(css['mono'], css['c3'])}>{r.id}</span>
              <span className={cx(css['t-ui-reg'], css['c1'])}>{r.title[0]}</span>
            </button>
            <kit.IconButton icon={G.x} size="xs" label={`${t('removeLink')} ${id}`} onClick={() => { remove(k, id) }} />
          </div>
        )
      })}
      {links.length === 0 && (
        <div className={css['pj-emptyLine']}>
          <p className={cx(css['t-ui-reg'], css['c3'])}>{t('noLinkedTasksAddBlocked')}</p>
          {!work.readOnly && addPicker}
        </div>
      )}
    </>
  )
}

/** Result of a finished run with Accept and Request rework; each section shows only what the run recorded. */
function RunReview({ run, agentId, agentName, onAccept, onRework, onOpenSession }: {
  run: Run | undefined
  agentId: string | null
  agentName: string
  onAccept: (basis: string) => void
  onRework: (note: string) => void
  onOpenSession: (() => void) | undefined
}) {
  const t = useT()
  const [asking, setAsking] = useState(false)
  const [note, setNote] = useState('')
  const [missing, setMissing] = useState(false)
  const [basis, setBasis] = useState('')
  const result = run?.status === 'done' ? run.result : undefined
  const seconds = result === undefined || run === undefined ? 0 : Math.max(0, Math.round((result.endedAt - run.startedAt) / 1000))
  const tests = result?.tests
  return (
    <section className={css['pj-run']} data-state="review" aria-label={t('runOutcome')}>
      <div className={css['pj-run-h']}>
        <Who id={agentId} size={28} activity="done" />
        <div className={cx(css['col'], css['grow'])} style={{ minWidth: 0 }}>
          <span className={cx(css['t-ui'], css['c1'])}>{t('runFinishedReview', { p1: agentName })}</span>
          {result !== undefined && (
            <span className={cx(css['t-caption'], css['c3'])}>{t('runTook', { p1: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` })}</span>
          )}
        </div>
      </div>
      {result?.summary !== undefined && <div className={cx(css['t-ui-reg'], css['c2'], css['pj-run-sum'])}><EntityRichText text={result.summary} /></div>}
      {result?.files !== undefined && (
        <>
          <div className={css['pj-run-g']}><span className={cx(css['t-caption-m'], css['c3'])}>{t('changedFiles')}</span><span className={cx(css['t-caption'], css['c3'], css['tnum'])}>{result.filesTotal ?? result.files.length}</span></div>
          {result.files.map(file => (
            <div key={file.path} className={css['pj-run-file']}>
              <span className={cx(css['t-ui-reg'], css['c1'], css['trunc'], css['grow'])} title={file.path}>{file.path}</span>
              {file.added !== undefined && <span className={cx(css['t-caption'], css['tnum'], css['pj-add'])}>+{file.added}</span>}
              {file.deleted !== undefined && <span className={cx(css['t-caption'], css['tnum'], css['pj-del'])}>−{file.deleted}</span>}
            </div>
          ))}
        </>
      )}
      {tests !== undefined && (
        <>
          <div className={css['pj-run-g']}><span className={cx(css['t-caption-m'], css['c3'])}>{t('checkReport')}</span></div>
          <div className={css['pj-run-file']} title={tests.command}>
            {tests.failed === 0 ? <Check size={14} /> : <TriangleAlert size={14} className={css['pj-del']} />}
            <span className={cx(css['t-ui-reg'], css['c1'], css['grow'])}>{t('testsPassed', { p1: tests.passed, p2: tests.passed + tests.failed })}</span>
          </div>
        </>
      )}
      {asking ? (
        <div className={cx(css['col'], css['gap2'])} style={{ marginTop: 8 }}>
          <textarea className={css['pj-dd']} rows={3} autoFocus value={note} placeholder={t('reworkPlaceholder')} aria-label={t('reworkNote')} aria-invalid={missing}
            onChange={(event) => { setNote(event.target.value); setMissing(false) }} />
          {missing && <p className={cx(css['t-caption'], css['pj-del'])} role="alert" style={{ margin: 0 }}>{t('reworkRequired')}</p>}
          <div className={css['pj-run-f']} style={{ paddingTop: 0 }}>
            <Button size="sm" variant="primary" onClick={() => { if (note.trim() === '') setMissing(true); else onRework(note.trim()) }}>{t('sendAndRerun')}</Button>
            <Button size="sm" variant="ghost" onClick={() => { setAsking(false) }}>{t('cancel')}</Button>
          </div>
        </div>
      ) : (
        <>
          <label className={cx(css['col'], css['gap2'])} style={{ marginTop: 8 }}>
            <span className={cx(css['t-caption'], css['c3'])}>{t('acceptanceBasis')}</span>
            <input className={css['pj-dd']} style={{ height: 28, padding: '0 8px' }} value={basis} placeholder={t('acceptanceBasisExample')} maxLength={2000} onChange={(event) => { setBasis(event.target.value) }} />
          </label>
          <div className={css['pj-run-f']}>
            <Button size="sm" variant="primary" icon={<Check size={16} />} onClick={() => { onAccept(basis.trim()) }}>{t('accept')}</Button>
            <Button size="sm" variant="secondary" icon={<RotateCcw size={16} />} onClick={() => { setAsking(true) }}>{t('requestRework')}</Button>
            {onOpenSession !== undefined && <Button size="sm" variant="ghost" onClick={onOpenSession}>{t('viewSession')}</Button>}
          </div>
        </>
      )}
    </section>
  )
}

/**
 * Agent run card for a task assigned to an agent: scoped page access, autonomy notice, run lifecycle, and review outcome.
 * @param props.task - the task.
 * @param props.onPatch - updates task fields (e.g. moving status to `progress`, `done`, or `review`).
 * @param props.openDoc - opens a referenced document by id or title.
 * @returns the run card or null when unassigned to an agent and no runs exist.
 */
export function TaskRunCard({ task, onPatch, openDoc }: {
  task: Task
  onPatch?: (p: Partial<Task>) => Promise<StoreResult> | void
  openDoc?: ((ref: string) => void) | undefined
}) {
  const [starting, setStarting] = useState(false)
  const t = useT(); const work = useWork(); const d = useDo(); const personOf = usePersonOf(); const name = useName()
  const push = kit.useLabToast()
  const openDocHandler = openDoc ?? work.openDoc
  const assignee = personOf(task.assignee)
  const taskRuns = work.runs.filter(run => run.task === task.id)
  const active = taskRuns.find(run => run.status === 'running')
  const latestRun = taskRuns.toSorted((a, b) => b.startedAt - a.startedAt)[0]
  const resolvedSessionId = active?.session ?? latestRun?.session ?? task.sessionId
  const [narrowed, setNarrowed] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => { setNarrowed(false) }, [task.id])
  useEffect(() => {
    if (active === undefined) { setElapsed(0); return }
    const update = (): void => { setElapsed(Math.max(0, Math.floor((Date.now() - active.startedAt) / 1000))) }
    update()
    const timer = window.setInterval(update, 1000)
    return () => { window.clearInterval(timer) }
  }, [active])
  const hasAgent = assignee?.kind === 'agent' || active !== undefined || latestRun !== undefined
  const hasCommsOrigin = (task.originChannelId !== undefined && task.originChannelId.trim() !== '')
    || work.commsTaskRefs?.has(task.id) === true
  const hasGenuineSession = (resolvedSessionId !== undefined && resolvedSessionId.trim() !== '') || hasCommsOrigin
  if (!hasAgent && !hasGenuineSession) return null
  const outcome = latestRun?.status === 'done' ? latestRun.result : undefined
  if (active === undefined && (task.status === 'done' || task.status === 'canceled') && !hasGenuineSession && outcome === undefined) return null
  const agentId = active?.agent ?? latestRun?.agent ?? task.assignee
  const agent = personOf(agentId)
  const agentName = name(agent)
  const mmss = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`
  const docPages: RunPageEntry[] = agentId === null ? [] : work.docs.flatMap((doc) => {
    const share = doc.shares.find(s => s.person === agentId)
    if (share === undefined) return []
    return [{ docId: doc.id, title: doc.title, access: share.role === 'edit' ? 'edit' : 'read' }]
  })
  const pages: RunPageEntry[] = narrowed ? docPages.map(page => ({ ...page, access: 'read' })) : docPages
  const readable = pages.filter(page => page.access === 'read')
  const editable = pages.filter(page => page.access === 'edit')
  const openSession = (overrides?: {
    readonly runId?: string | undefined
    readonly sessionId?: string | undefined
    readonly createIfMissing?: boolean | undefined
  }): void => {
    const sessionId = overrides?.sessionId ?? resolvedSessionId
    const runId = overrides?.runId ?? active?.id ?? latestRun?.id
    void work.openTaskSession?.({
      agent: agent?.id ?? agentId ?? undefined,
      task: task.id,
      project: task.project,
      title: task.title[0],
      ...(runId === undefined ? {} : { runId }),
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(task.sessionTurnSeq === undefined ? {} : { turnSeq: task.sessionTurnSeq }),
      ...(task.originChannelId === undefined ? {} : { originChannelId: task.originChannelId }),
      ...(task.originMessageId === undefined ? {} : { originMessageId: task.originMessageId }),
      ...(overrides?.createIfMissing === undefined ? {} : { createIfMissing: overrides.createIfMissing }),
    })
  }
  const canOpenSession = hasGenuineSession
  const canStartNewRun = !work.readOnly
    && active === undefined
    && task.status !== 'done'
    && task.status !== 'canceled'
  const start = (rework?: { readonly note: string }) => {
    setStarting(true)
    const runTitle = task.title[0]
    const runInput = {
      agent: agent?.id ?? agentId ?? undefined, task: task.id, project: task.project, title: runTitle,
      ...(rework === undefined ? {} : { note: rework.note, ...(resolvedSessionId === undefined ? {} : { session: resolvedSessionId }) }),
    }
    const started = d.act(() => actions.startRun(runInput), {
      ok: t(rework === undefined ? 'runStarted' : 'reworkSent'),
      onOk: (result) => {
        if (rework !== undefined) return
        const { sessionId, runId } = startedRunIds(result.value)
        openSession({ ...(runId === undefined ? {} : { runId }), ...(sessionId === undefined ? {} : { sessionId }), createIfMissing: true })
        if (task.status === 'todo' || task.status === 'backlog') void onPatch?.({ status: 'progress' })
      },
    })
    void started.finally(() => { setStarting(false) })
    return started
  }
  if (!hasAgent && (resolvedSessionId !== undefined || hasCommsOrigin)) {
    return (
      <section className={css['pj-run']} data-state="linked" aria-label={t('openSession')}>
        <div className={css['pj-run-h']}>
          <Who id={task.by ?? task.assignee} size={24} />
          <div className={cx(css['col'], css['grow'])} style={{ minWidth: 0 }}>
            <span className={cx(css['t-ui'], css['c1'], css['trunc'])}>{t('openSession')}</span>
          </div>
          <Button size="sm" variant="ghost" icon={<ArrowUpRight size={16} />} onClick={() => { openSession({ createIfMissing: false }) }}>{t('openSession')}</Button>
        </div>
      </section>
    )
  }
  const narrow = (): void => {
    const editableDocs = docPages.filter(page => page.access === 'edit')
    if (agentId === null || editableDocs.length === 0) return
    void Promise.all(
      editableDocs.map(page => d.act(() => actions.shareDoc({ doc: page.docId, who: agentId, role: 'view' }))),
    ).then((results) => {
      if (results.every(res => res.ok)) {
        setNarrowed(true)
        push({ v: 'success', title: t('accessNarrowed') })
      }
    })
  }
  if (active === undefined && task.status === 'done' && outcome !== undefined) {
    return (
      <section className={css['pj-run']} data-state="done" aria-label={t('runOutcome')}>
        <div className={css['pj-run-h']}>
          <Who id={agentId} size={28} live />
          <div className={cx(css['col'], css['grow'])} style={{ minWidth: 0 }}>
            <span className={cx(css['t-ui'], css['c1'])}>{t('acceptedDone')}</span>
            <span className={cx(css['t-caption'], css['c3'])}>{latestRun?.acceptance ?? t('acceptanceLogged')}</span>
          </div>
          <Button size="sm" variant="ghost" icon={<RotateCcw size={16} />} onClick={() => {
            void (async () => {
              const patched = await onPatch?.({ status: 'review' })
              if (patched !== undefined && !patched.ok) return
              if (latestRun?.acceptance !== undefined) {
                await d.act(() => actions.updateRun({ id: latestRun.id, acceptance: null }))
              }
            })()
          }}>{t('undo')}</Button>
        </div>
      </section>
    )
  }
  if (active === undefined && task.status === 'review' && hasAgent) {
    return (
      <RunReview key={task.id} run={latestRun} agentId={agentId} agentName={agentName}
        onAccept={(basis) => {
          void (async () => {
            const patched = await onPatch?.({ status: 'done' })
            if (patched !== undefined && !patched.ok) return
            if (basis !== '' && latestRun !== undefined) {
              const updated = await d.act(() => actions.updateRun({ id: latestRun.id, acceptance: basis }))
              if (!updated.ok) return
            }
            push({ v: 'success', title: t('acceptedTask', { p1: task.id }) })
          })()
        }}
        onRework={(note) => {
          void (async () => {
            const sent = await start({ note })
            if (sent.ok) await onPatch?.({ status: 'progress' })
          })()
        }}
        onOpenSession={canOpenSession ? () => { openSession({ createIfMissing: false }) } : undefined} />
    )
  }
  if (active === undefined && (task.status === 'done' || task.status === 'canceled')) {
    return (
      <section className={css['pj-run']} data-state={task.status} aria-label={t('agentRun')}>
        <div className={css['pj-run-h']}>
          <Who id={agentId} size={28} live />
          <div className={cx(css['col'], css['grow'])} style={{ minWidth: 0 }}>
            <span className={cx(css['t-ui'], css['c1'], css['trunc'])}>{t('agentRun')}</span>
            <span className={cx(css['t-caption'], css['c3'], css['trunc'])}>{latestRun?.sessionTitle ?? latestRun?.title[0] ?? agentName}</span>
          </div>
          {agent?.model !== undefined && <kit.Badge v="outline">{agent.model}</kit.Badge>}
        </div>
        {canOpenSession && (
          <div className={css['pj-run-f']} style={{ paddingTop: 8 }}>
            <Button size="sm" variant="ghost" icon={<ArrowUpRight size={16} />} onClick={() => { openSession({ createIfMissing: false }) }}>{t('openSession')}</Button>
          </div>
        )}
      </section>
    )
  }
  // A stored approval stays open after a Host restart stops the run that asked for it.
  const request = !hasAgent || resolvedSessionId === undefined ? undefined : work.waitingSessions.get(resolvedSessionId)
  if (request !== undefined) {
    return (
      <section className={css['pj-run']} data-state="approval" aria-label={t('agentRun')}>
        <div className={css['pj-run-h']}>
          <Who id={agentId} size={28} live />
          <div className={cx(css['col'], css['grow'])} style={{ minWidth: 0 }}>
            <span className={cx(css['t-ui'], css['c1'])}>{t('runNeedsApproval', { p1: agentName })}</span>
            <span className={cx(css['t-caption'], css['c3'], css['trunc'])}>{latestRun?.sessionTitle ?? latestRun?.title[0] ?? agentName}</span>
          </div>
        </div>
        <div className={css['pj-run-f']}>
          <Button size="sm" variant="ghost" icon={<ArrowUpRight size={16} />} onClick={() => {
            if (work.openInboxItem === undefined) openSession({ createIfMissing: false })
            else work.openInboxItem(request)
          }}>{t('reviewRequest')}</Button>
        </div>
      </section>
    )
  }
  return (
    <section className={css['pj-run']} data-state={active === undefined ? (latestRun?.status === 'stopped' ? 'stopped' : 'idle') : 'running'} aria-label={t('agentRun')}>
      <div className={css['pj-run-h']}>
        <Who id={agentId} size={28} live />
        <div className={cx(css['col'], css['grow'])} style={{ minWidth: 0 }}>
          <span className={cx(css['t-ui'], css['c1'], css['trunc'])}>
            {active === undefined ? t('runThisTaskWith', { p1: agentName }) : t('runIsWorkingTime', { p1: agentName, p2: mmss })}
          </span>
          <span className={cx(css['t-caption'], css['c3'], css['trunc'])}>
            {active === undefined
              ? (latestRun?.sessionTitle ?? t('runStartsSession'))
              : (active.sessionTitle ?? active.title[0])}
          </span>
        </div>
        {agent?.model !== undefined && <kit.Badge v="outline">{agent.model}</kit.Badge>}
      </div>
      {active === undefined ? (
        <>
          {pages.length > 0 && (
            <details className={css['pj-fields']}>
              <summary><ChevronDown size={14} />{t('pageAccess')}<span className={css['grow']} />{pages.length}</summary>
              {readable.length > 0 && (
                <>
                  <div className={css['pj-run-g']}><span className={cx(css['t-caption-m'], css['c3'])}>{t('canRead')}</span><span className={cx(css['t-caption'], css['c3'], css['tnum'])}>{readable.length}</span></div>
                  {readable.map(page => <button key={`r-${page.docId}`} type="button" className={css['pj-run-row']} onClick={() => { openDocHandler?.(page.docId) }}><FileText size={14} /><span className={cx(css['t-ui-reg'], css['c1'], css['trunc'], css['grow'])}>{page.title}</span><kit.Badge>{t('readOnlyBadge')}</kit.Badge></button>)}
                </>
              )}
              {editable.length > 0 && (
                <>
                  <div className={css['pj-run-g']}><span className={cx(css['t-caption-m'], css['c3'])}>{t('canEdit')}</span><span className={cx(css['t-caption'], css['c3'], css['tnum'])}>{editable.length}</span></div>
                  {editable.map(page => <button key={`e-${page.docId}`} type="button" className={css['pj-run-row']} onClick={() => { openDocHandler?.(page.docId) }}><FileText size={14} /><span className={cx(css['t-ui-reg'], css['c1'], css['trunc'], css['grow'])}>{page.title}</span><kit.Badge v="accent"><Pencil size={12} />{t('canEdit')}</kit.Badge></button>)}
                </>
              )}
              {agent?.autonomy !== 'full' && (
                <div className={cx(css['pj-run-note'], css['t-caption'])}><ShieldAlert size={12} />{t('sensitiveActionsAskYou')}</div>
              )}
              {editable.length > 0 && <div className={css['pj-run-f']}><Button size="sm" variant="ghost" onClick={narrow}>{t('narrowAccess')}</Button></div>}
            </details>
          )}
          <div className={css['pj-run-f']}>
            {canStartNewRun && (
              <Button size="sm" variant="secondary" icon={<Play size={16} />} kbd="⌘↵" disabled={starting}
                onClick={() => { void start() }}>
                {t(starting ? 'startingRun' : hasGenuineSession ? 'continueRun' : 'startRun')}
              </Button>
            )}
            {canOpenSession && (
              <Button size="sm" variant="ghost" icon={<ArrowUpRight size={16} />} onClick={() => { openSession({ createIfMissing: false }) }}>{t('openSession')}</Button>
            )}
          </div>
        </>
      ) : (
        <div className={css['pj-run-f']} style={{ paddingTop: 8 }}>
          <Button size="sm" variant="secondary" icon={<Square size={16} />} onClick={() => { void d.act(() => actions.stopRun({ id: active.id }), { ok: t('runStoppedToast') }) }}>{t('stop')}</Button>
          {canOpenSession && (
            <Button size="sm" variant="ghost" icon={<ArrowUpRight size={16} />} onClick={() => { openSession({ createIfMissing: false }) }}>{t('openSession')}</Button>
          )}
        </div>
      )}
    </section>
  )
}

/**
 * Notice shown when another actor (such as an agent) modified this task while the peek is open.
 * @param props.task - the task.
 * @param props.seen - revision the viewer has already acknowledged.
 * @param props.onSeen - acknowledges the current revision.
 * @returns the notice banner or null.
 */
export function ChangeNotice({ task, seen, onSeen }: { task: Task; seen: number; onSeen: () => void }) {
  const t = useT(); const work = useWork(); const authorOf = useActivityAuthor()
  const withdrawUndo = useWithdrawUndo(); const push = kit.useLabToast()
  const [entry, setEntry] = useState<ActivityEntry | null>(null)
  const dismissedIdRef = useRef<string | null>(null)
  const isSelf = (id: string | undefined): boolean => (
    id !== undefined && (id === work.actor || work.selfActors?.has(id) === true)
  )
  const rev = task.rev ?? 0
  const foreignEdit = rev > seen && (task.lastByAgent === true || (task.lastBy !== undefined && !isSelf(task.lastBy)))
  useEffect(() => {
    if (!foreignEdit) { setEntry(null); return }
    let live = true
    void work.activity({ entityId: task.id as EntityId, limit: 10 }).then((res) => {
      if (!live || !res.ok) return
      const newestApplied = res.value.items.find(item => item.result === 'applied')
      if (
        newestApplied === undefined
        || (newestApplied.actor.kind !== 'agent' && isSelf(newestApplied.actor.id))
        || (newestApplied.actor.kind !== 'agent' && newestApplied.actor.id !== task.lastBy)
        || newestApplied.id === dismissedIdRef.current
      ) {
        setEntry(null)
        return
      }
      setEntry(newestApplied)
    })
    return () => { live = false }
  }, [foreignEdit, rev, seen, task.id, task.lastBy, work])
  if (entry === null || !foreignEdit) return null
  const { name: rawWho, avatar, forText } = authorOf(entry.actor, 16)
  const who = forText === undefined ? rawWho : `${rawWho} (${forText})`
  const acknowledge = (): void => {
    dismissedIdRef.current = entry.id
    setEntry(null)
    onSeen()
  }
  const undoChange = (): void => {
    withdrawUndo()
    void work.undo(entry.id).then((result) => {
      if (!result.ok) { push({ v: 'error', title: storeResultError(result, t) }); return }
      push({ v: 'success', title: t('undone2') })
      acknowledge()
    })
  }
  return (
    <div className={css['pj-notice']} role="status">
      {avatar}
      <span className={css['pj-noticeBody']}>
        <EntityRichText text={t('changeNoticeText', { who, what: entryText(t, entry) })} includeShorthand={false} />
      </span>
      <span className={css['grow']} />
      {entry.undoable && <Button size="xs" variant="ghost" icon={<Undo2 size={14} />} onClick={undoChange}>{t('undoChange')}</Button>}
      <Button size="xs" variant="ghost" onClick={acknowledge}>{t('dismiss')}</Button>
    </div>
  )
}

/**
 * Task comments and activity section backed by the workspace `comment` kind.
 * @param props.task - the task.
 * @returns the activity and comments section.
 */
export function TaskComments({ task }: { task: Task }) {
  const authorOf = useActivityAuthor()
  const t = useT(); const work = useWork(); const d = useDo(); const personOf = usePersonOf(); const name = useName(); const ago = useAgo()
  const [draft, setDraft] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [openCommentMenuId, setOpenCommentMenuId] = useState<string | null>(null)
  const [mentionIdx, setMentionIdx] = useState(0)
  const [mentionDismissed, setMentionDismissed] = useState(false)
  const [now] = useState(() => Date.now())
  const items = work.comments.filter(comment => comment.on.kind === 'task' && comment.on.id === task.id)
  // Recorded changes of this task, newest first. Comments are listed from their own records above.
  const [events, setEvents] = useState<readonly ActivityEntry[]>([])
  useEffect(() => {
    let live = true
    void work.activity({ entityKind: 'task', entityId: task.id as EntityId, limit: EVENT_LIMIT }).then((r) => {
      if (live && r.ok) setEvents(r.value.items.filter(e => e.result === 'applied' && !e.op.startsWith('comment.')))
    })
    return () => { live = false }
  }, [work, task.id])
  const eventDay = new Intl.DateTimeFormat(work.locale, { month: 'short', day: 'numeric' })
  const mentionMatch = mentionDismissed ? null : /(?:^|\s)@([^\s@]*)$/u.exec(draft)
  const mentionQuery = mentionMatch?.[1]?.trim().toLowerCase() ?? ''
  const mentionCandidates = mentionMatch === null
    ? []
    : work.people.filter((person) => {
      if (mentionQuery === '') return true
      const label = name(person).toLowerCase()
      return label.includes(mentionQuery) || person.id.toLowerCase().includes(mentionQuery)
    }).slice(0, 8)
  const activeMentionIdx = mentionCandidates.length === 0 ? 0 : Math.min(mentionIdx, mentionCandidates.length - 1)
  const formatMention = (personId: string): string => {
    const person = personOf(personId)
    const label = person === undefined ? personId : name(person)
    return `${formatEntityMarkdownLink({ kind: 'person', id: personId, label })} `
  }
  const applyInlineMention = (personId: string): void => {
    if (mentionMatch === null) return
    const atOffset = draft.lastIndexOf(`@${mentionMatch[1] ?? ''}`)
    if (atOffset < 0) return
    setDraft(`${draft.slice(0, atOffset)}${formatMention(personId)}`)
    setMentionIdx(0)
    setMentionDismissed(false)
  }
  const submit = (): void => {
    const text = draft.trim()
    if (text === '') return
    setMentionDismissed(false)
    void d.act(() => actions.createComment({ on: { kind: 'task', id: task.id }, text }), {
      onOk: () => { setDraft('') },
    })
  }
  return (
    <>
      <h3 className={cx(css['pj-sh'], css['t-ui'], css['c1'])}>
        {t('activity')}
        {items.length > 0 && <span className={cx(css['c3'], css['tnum'])} style={{ marginLeft: 8, fontWeight: 400 }}>{t('commentCount', { length: items.length })}</span>}
      </h3>
      <ol className={css['pj-act']}>
        {[...items].reverse().map((comment) => {
          const rawAuthor = personOf(comment.by)
          const isUnboundAgent = comment.agentAuthored === true && rawAuthor?.kind !== 'agent'
          const isAgentComment = isUnboundAgent || rawAuthor?.kind === 'agent'
          const authorName = isUnboundAgent ? t('agent') : name(rawAuthor)
          const forId = comment.forMember
          const forName = isAgentComment && forId !== undefined && forId !== ''
            ? (name(personOf(forId)) || forId)
            : undefined
          const mine = comment.by === work.actor && !isAgentComment
          const mins = Math.max(0, Math.round((now - comment.at) / 60_000))
          return (
            <li key={comment.id} className={css['pj-actitem']} data-comment="true" data-expanded={openCommentMenuId === comment.id || undefined}>
              {isUnboundAgent ? <kit.PersonAvatar name={t('agent')} kind="agent" size={20} /> : <Who id={comment.by} size={20} />}
              <div className={cx(css['col'], css['grow'])} style={{ minWidth: 0 }}>
                <span className={cx(css['t-ui-reg'], css['c2'])}>
                  <b className={css['c1']} style={{ fontWeight: 500 }}>{authorName}</b>
                  {isAgentComment && <> <kit.Badge>{t('agent2')}</kit.Badge></>}
                  {forName !== undefined && <span className={css['c3']}> {t('forMember', { name: forName })}</span>}
                  <span className={cx(css['c3'], css['tnum'])}> · {ago(mins)}{comment.edited === true ? ` · ${t('edited')}` : ''}</span>
                  {comment.resolved === true && <> <kit.Badge>{t('resolved')}</kit.Badge></>}
                </span>
                {mine && editing === comment.id ? (
                  <kit.InlineText
                    as="p"
                    multiline
                    className={cx(css['pj-cmt'], css['t-ui-reg'], css['c1'])}
                    value={comment.text}
                    autoFocus
                    ariaLabel={t('commentBy', { p1: authorName })}
                    onCancel={() => { setEditing(null) }}
                    onCommit={(value) => {
                      setEditing(null)
                      const clean = value.trim()
                      if (clean !== '' && clean !== comment.text) void d.act(() => actions.editComment({ id: comment.id, text: clean }))
                    }}
                  />
                ) : (
                  <p
                    className={cx(css['pj-cmt'], css['t-ui-reg'], css['c1'])}
                    aria-label={t('commentBy', { p1: authorName })}
                    onDoubleClick={() => { if (mine && !work.readOnly) setEditing(comment.id) }}
                  >
                    <EntityRichText text={comment.text} />
                  </p>
                )}
              </div>
              <kit.Menu align="end" label={t('commentActions')}
                onOpenChange={(isOpen) => { setOpenCommentMenuId(prev => (isOpen ? comment.id : prev === comment.id ? null : prev)) }}
                trigger={({ ref, onClick, open }) => <span className={css['pj-subm']}><kit.IconButton ref={ref} aria-expanded={open} icon={G.more} size="xs" label={t('commentActions')} onClick={onClick} /></span>}
                items={[
                  ...(mine ? [{ id: 'edit', label: t('edit2'), icon: Pencil, onSelect: () => { setEditing(comment.id) } }] : []),
                  { id: 'del', label: t('deleteComment'), icon: Trash2, danger: true, onSelect: () => { void d.act(() => actions.deleteComment({ id: comment.id }), { ok: t('commentDeleted') }) } },
                ]} />
            </li>
          )
        })}
        {events.map((e) => {
          const author = authorOf(e.actor, 20)
          return (
            <li key={e.id}>
              {author.avatar}
              <div className={cx(css['col'], css['grow'])} style={{ minWidth: 0 }}>
                <ActivityEntrySentence
                  author={author}
                  entry={e}
                  suffix={<span className={cx(css['c3'], css['tnum'])}> · {eventDay.format(e.at)}</span>}
                />
              </div>
            </li>
          )
        })}
        {items.length === 0 && events.length === 0 && <li className={cx(css['t-ui-reg'], css['c3'])}>{t('noCommentsYet')}</li>}
      </ol>
      <form className={css['pj-compose']} onSubmit={(e) => { e.preventDefault(); submit() }}>
        {mentionCandidates.length > 0 && (
          <MenuSurface className={css['pj-mentionMenu']} role="listbox" aria-label={t('mention')}>
            {mentionCandidates.map((person, idx) => (
              <button
                key={person.id}
                type="button"
                role="option"
                aria-selected={idx === activeMentionIdx}
                data-active={idx === activeMentionIdx || undefined}
                className={css['pj-mentionItem']}
                onMouseDown={(e) => { e.preventDefault(); applyInlineMention(person.id) }}
              >
                <Who id={person.id} size={18} />
                <span className={cx(css['trunc'], css['grow'])}>{name(person)}</span>
                <span className={cx(css['t-caption'], css['c3'])}>{person.kind === 'agent' ? t('agent2') : t('member')}</span>
              </button>
            ))}
          </MenuSurface>
        )}
        <span
          style={{ flex: 1, display: 'flex' }}
          onKeyDown={(e) => {
            if (isComposingKey(e)) return
            if (mentionCandidates.length > 0) {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setMentionIdx((activeMentionIdx + 1) % mentionCandidates.length)
                return
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault()
                setMentionIdx((activeMentionIdx - 1 + mentionCandidates.length) % mentionCandidates.length)
                return
              }
              if (e.key === 'Enter' || e.key === 'Tab') {
                const chosen = mentionCandidates[activeMentionIdx]
                if (chosen !== undefined) {
                  e.preventDefault()
                  applyInlineMention(chosen.id)
                  return
                }
              }
              if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                setMentionDismissed(true)
                return
              }
            }
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit() }
          }}
        >
          <QuietArea
            rows={1}
            maxRows={6}
            maxLength={4000}
            value={draft}
            label={t('addComment')}
            placeholder={t('leaveACommentToMention')}
            onChange={(value) => { setDraft(value); setMentionDismissed(false); setMentionIdx(0) }}
          />
        </span>
        <kit.Picker<string>
          value={[]}
          onChange={(v) => {
            const picked = v[0]
            if (picked !== undefined) {
              const link = formatMention(picked)
              setDraft(prev => `${prev}${prev !== '' && !prev.endsWith(' ') ? ' ' : ''}${link}`)
            }
          }}
          width={220}
          ariaLabel={t('mention')}
          options={work.people.map(person => ({ id: person.id, label: name(person), sub: person.kind === 'agent' ? t('agent2') : t('member'), art: <Who id={person.id} size={16} /> }))}
          trigger={({ ref, onClick }) => <kit.IconButton ref={ref} icon={AtSign} size="xs" label={t('mentionPersonOrAgent')} onClick={onClick} />}
        />
        <kit.IconButton icon={Send} size="xs" label={t('sendComment')} disabled={draft.trim() === ''} onClick={submit} />
      </form>
    </>
  )
}

/**
 * Task attachments section backed by the workspace `attachment` kind.
 * @param props.task - the task.
 * @returns the attachments section.
 */
export function TaskAttachments({ task }: { task: Task }) {
  const t = useT(); const work = useWork(); const d = useDo(); const personOf = usePersonOf(); const name = useName()
  const fileInput = useRef<HTMLInputElement>(null)
  const [linkDraft, setLinkDraft] = useState<string | null>(null)
  const [err, setErr] = useState('')
  const [over, setOver] = useState(false)
  const items = work.attachments.filter(att => att.on.kind === 'task' && att.on.id === task.id)
  const ingest = (files: FileList | File[]): void => {
    const picked = Array.from(files)
    for (const file of picked) {
      if (file.size > MAX_ATTACH) { setErr(`${file.name}: ${t('fileTooLarge')}`); return }
    }
    setErr('')
    void (async () => {
      for (const file of picked) {
        const mediaType = file.type.trim() !== '' ? file.type.trim() : guessAttachmentMime(file.name)
        let content = ''
        if (file.size > 0) {
          let bytes: Uint8Array
          try {
            bytes = await readFileBytes(file)
          } catch (_readErr) {
            setErr(`${file.name}: ${t('attachmentReadFailed')}`)
            return
          }
          const uploaded = await work.run(
            actions.uploadDocAsset({ name: file.name, mediaType, dataBase64: bytesToBase64(bytes) }),
            false,
          )
          if (!uploaded.ok) {
            setErr(`${file.name}: ${storeResultError(uploaded, t)}`)
            return
          }
          const val = uploaded.value
          const rec = val !== null && typeof val === 'object' && !Array.isArray(val) ? val as Record<string, unknown> : undefined
          const uri = typeof rec?.['uri'] === 'string' && rec['uri'] !== ''
            ? rec['uri']
            : typeof rec?.['id'] === 'string' && rec['id'] !== ''
              ? `orsus://doc_asset/${rec['id']}`
              : typeof val === 'string' && val !== ''
                ? (val.startsWith('orsus://') ? val : `orsus://doc_asset/${val}`)
                : undefined
          if (uri === undefined) {
            setErr(`${file.name}: ${t('err.assetInvalid')}`)
            return
          }
          content = uri
        }
        const added = await d.act(() => actions.addAttachment({
          on: { kind: 'task', id: task.id },
          name: file.name,
          size: file.size,
          content,
          mediaType,
        }))
        if (!added.ok) {
          setErr(`${file.name}: ${storeResultError(added, t)}`)
          return
        }
      }
    })()
  }
  const addLink = (): void => {
    const clean = (linkDraft ?? '').trim()
    if (clean === '') { setLinkDraft(null); return }
    if (!/^https?:\/\/[^\s]+\.[^\s]+/i.test(clean)) { setErr(t('invalidLink')); return }
    setErr('')
    void d.act(() => actions.addAttachment({ on: { kind: 'task', id: task.id }, name: clean, size: 0 })).then((res) => {
      if (res.ok) setLinkDraft(null)
      else setErr(storeResultError(res, t))
    })
  }
  const downloadAttachment = async (att: Attachment): Promise<void> => {
    if (att.content === undefined) {
      setErr(`${att.name}: ${t('attachmentDownloadFailed')}`)
      return
    }
    setErr('')
    const fallbackMime = att.mediaType ?? guessAttachmentMime(att.name)
    if (DOC_ASSET_URI_RE.test(att.content.trim())) {
      const fetched = await work.run(actions.getDocAsset({ id: att.content.trim() }), false)
      if (!fetched.ok) {
        setErr(`${att.name}: ${storeResultError(fetched, t)}`)
        return
      }
      const rec = fetched.value !== null && typeof fetched.value === 'object' && !Array.isArray(fetched.value)
        ? fetched.value as Record<string, unknown>
        : undefined
      const b64 = typeof rec?.['dataBase64'] === 'string' ? rec['dataBase64'] : undefined
      const mime = typeof rec?.['mediaType'] === 'string' && rec['mediaType'] !== '' ? rec['mediaType'] : fallbackMime
      if (b64 === undefined) {
        setErr(`${att.name}: ${t('attachmentDownloadFailed')}`)
        return
      }
      let bytes: Uint8Array
      try {
        bytes = base64ToBytes(b64)
      } catch (_decodeErr) {
        setErr(`${att.name}: ${t('attachmentDownloadFailed')}`)
        return
      }
      if (!triggerAttachmentDownload(att.name, bytes, mime)) {
        setErr(`${att.name}: ${t('attachmentDownloadFailed')}`)
      }
      return
    }
    if (!triggerAttachmentDownload(att.name, att.content, fallbackMime)) {
      setErr(`${att.name}: ${t('attachmentDownloadFailed')}`)
    }
  }
  const addMenu = work.readOnly ? null : (
    <kit.Menu align="end" label={t('addAttachment')}
      trigger={({ ref, onClick }) => <Button ref={ref} variant="ghost" size="xs" onClick={onClick}><kit.I icon={Plus} size={12} />{t('add')}</Button>}
      items={[
        { id: 'file', label: t('uploadFile'), icon: Paperclip, onSelect: () => { fileInput.current?.click() } },
        { id: 'link', label: t('addLink'), icon: Link2, onSelect: () => { setLinkDraft('') } },
      ]} />
  )
  return (
    <div
      className={css['pj-att']}
      data-over={over || undefined}
      onDragOver={(e) => { e.preventDefault(); setOver(true) }}
      onDragLeave={() => { setOver(false) }}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        const dirEntry = Array.from(e.dataTransfer.items)
          .map(item => (typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null))
          .find(entry => entry?.isDirectory === true)
        if (dirEntry !== undefined && dirEntry !== null) {
          const label = dirEntry.name !== '' ? dirEntry.name : (e.dataTransfer.files[0]?.name ?? '')
          setErr(label !== '' ? `${label}: ${t('attachmentReadFailed')}` : t('attachmentReadFailed'))
          return
        }
        ingest(e.dataTransfer.files)
      }}
    >
      <div className={cx(css['pj-sh'], css['row'], css['gap2'])}>
        <h3 className={cx(css['t-ui'], css['c1'], css['grow'])}>
          {t('attachments')}
          {items.length > 0 && <span className={css['c3']} style={{ marginLeft: 8, fontWeight: 400 }}>{items.length}</span>}
        </h3>
        {(items.length > 0 || linkDraft !== null) && addMenu}
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => { if (e.target.files !== null) ingest(e.target.files); e.target.value = '' }} />
      </div>
      {linkDraft !== null && (
        <div className={css['pj-subrow']}>
          <Link2 size={14} />
          <span style={{ flex: 1, display: 'flex' }} onKeyDown={(e) => { if (isComposingKey(e)) return; if (e.key === 'Enter') { e.preventDefault(); addLink() } else if (e.key === 'Escape') { e.stopPropagation(); setLinkDraft(null); setErr('') } }}>
            <QuietField autoFocus size="sm" value={linkDraft} label={t('link')} placeholder={t('linkPlaceholder')} onChange={(v) => { setLinkDraft(v); setErr('') }} />
          </span>
          <Button size="xs" variant="secondary" onClick={addLink}>{t('add')}</Button>
        </div>
      )}
      {err !== '' && <ErrorBar onDismiss={() => { setErr('') }}>{err}</ErrorBar>}
      {items.map((att) => {
        const link = isLink(att.name)
        const canDownload = !link && att.content !== undefined
        const Icon = link ? Link2 : /\.(png|jpe?g|gif|webp|svg)$/i.test(att.name) ? ImageIcon : FileText
        const uploader = name(personOf(att.by))
        return (
          <div key={att.id} className={css['pj-subrow']}>
            <Icon size={14} />
            {link ? (
              <a
                href={att.name}
                target="_blank"
                rel="noopener noreferrer"
                className={cx(css['t-ui-reg'], css['c1'], css['trunc'], css['grow'])}
                title={att.name}
              >
                {att.name.replace(/^https?:\/\//i, '')}
              </a>
            ) : canDownload ? (
              <button
                type="button"
                className={cx(css['t-ui-reg'], css['c1'], css['trunc'], css['grow'])}
                style={{ border: 'none', background: 'none', padding: 0, textAlign: 'left', cursor: 'pointer', font: 'inherit' }}
                title={att.name}
                onClick={() => { void downloadAttachment(att) }}
              >
                {att.name}
              </button>
            ) : (
              <span className={cx(css['t-ui-reg'], css['c1'], css['trunc'], css['grow'])} title={att.name}>{att.name}</span>
            )}
            <span className={cx(css['t-caption'], css['c3'], css['tnum'])}>{link ? t('link') : kb(att.size)}</span>
            <span className={cx(css['t-caption'], css['c3'], css['row'], css['gap1'])} title={uploader}><Who id={att.by} size={14} /></span>
            {link && (
              <kit.IconButton
                icon={ArrowUpRight}
                size="xs"
                label={`${t('openAttachment')} ${att.name}`}
                onClick={() => { window.open(att.name, '_blank', 'noopener,noreferrer') }}
              />
            )}
            {canDownload && (
              <kit.IconButton
                icon={Download}
                size="xs"
                label={`${t('downloadAttachment')} ${att.name}`}
                onClick={() => { void downloadAttachment(att) }}
              />
            )}
            <kit.IconButton icon={G.x} size="xs" label={`${t('removeAttachment')} ${att.name}`} onClick={() => { void d.act(() => actions.deleteAttachment({ id: att.id }), { ok: t('removedAttachment', { p1: att.name }) }) }} />
          </div>
        )
      })}
      {items.length === 0 && linkDraft === null && (
        <div className={css['pj-emptyLine']}>
          <p className={cx(css['t-ui-reg'], css['c3'])}>{over ? t('dropToUpload') : t('dropOrAddFiles')}</p>
          {addMenu}
        </div>
      )}
    </div>
  )
}
