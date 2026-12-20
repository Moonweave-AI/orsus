/** Peek sections: sub-tasks and relations. Comments and attachments belong to the areas that own those kinds. */

import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ArrowUpFromLine, ArrowUpRight, AtSign, Check, FileText, Image as ImageIcon, Link2, Paperclip, Pencil, Play, Plus, RotateCcw, Send, ShieldAlert, Square, Trash2, TriangleAlert, Undo2 } from 'lucide-react'
import { EntityRichText, MenuSurface, QuietField, kit, Button } from '@moonweaveai/orsus-client-ui-primitives'
import { formatEntityMarkdownLink } from '@moonweaveai/orsus-entity-ref/types'
import type { StoreResult } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { ActivityEntry, EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { entryText, useAgo } from './Activity.tsx'
import { statusLabel } from './cells.tsx'
import { StatusIcon, Who } from './parts.tsx'
import { actions, useDo, useName, usePersonOf, useT, useWork, type Task } from './model.tsx'
import { G } from './icons.tsx'
import css from './projects.module.css'

const { cx } = kit
const MAX_ATTACH = 25 * 1024 * 1024
const isLink = (name: string): boolean => /^https?:\/\//i.test(name)
const kb = (n: number): string => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)

interface RunPageEntry { readonly docId?: string; readonly title: string; readonly access: 'read' | 'edit' }

/**
 * Sub-tasks: add (Enter keeps adding), rename inline, tick, reorder, delete with Undo, and promote to a task.
 * @param props.task - the task.
 * @returns the section.
 */
export function Subtasks({ task: x, onPatch }: { task: Task; onPatch?: ((p: Partial<Task>) => Promise<StoreResult> | void) | undefined }) {
  const t = useT(); const d = useDo(); const push = kit.useLabToast()
  const subs = x.subs ?? []
  const nDone = subs.filter(s => s.done).length
  const [draft, setDraft] = useState<string | null>(null)
  const [dv, setDv] = useState('')
  const set = (next: NonNullable<Task['subs']>) => (onPatch !== undefined ? onPatch({ subs: next }) : d.patch(x.id, { subs: next }))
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
  return (
    <>
      <div className={cx(css['pj-sh'], css['row'], css['gap2'])}>
        <h3 className={cx(css['t-ui'], css['c1'], css['grow'])}>{t('subTasks')}{subs.length > 0 && <span className={cx(css['c3'], css['tnum'])} style={{ marginLeft: 8, fontWeight: 400 }}>{nDone}/{subs.length}</span>}</h3>
        <kit.IconButton icon={G.plus} size="xs" label={t('addSubTask')} onClick={() => { setDraft('') }} />
      </div>
      {subs.length > 0 && <div className={css['pj-prog']} aria-hidden><span style={{ width: `${(nDone / subs.length) * 100}%` }} /></div>}
      {subs.map((s, i) => (
        <div key={i} className={css['pj-subrow']} data-done={s.done}>
          <button type="button" className={css['pj-subchk']} aria-label={t('toggleDone')} onClick={() => { void set(subs.map((q, j) => (j === i ? { ...q, done: !q.done } : q))) }}><kit.Check on={s.done} /></button>
          <kit.InlineText className={cx(css['t-ui-reg'], css['trunc'], css['grow'])} value={s.title[0]} ariaLabel={t('subTaskTitle')}
            onCommit={(v) => { if (v.trim() !== '' && v !== s.title[0]) void set(subs.map((q, j) => (j === i ? { ...q, title: [v.trim(), v.trim()] } : q))) }} />
          <kit.Menu align="end" label={t('subTask')}
            trigger={({ ref, onClick }) => <kit.IconButton ref={ref} icon={G.more} size="xs" label={t('subTaskActions')} onClick={onClick} />}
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
                void set(subs.filter((_, j) => j !== i))
                push({ v: 'success', title: t('subTaskDeleted'), action: t('undo'), onAction: () => { void set(old) } })
              } },
            ]} />
        </div>
      ))}
      {draft !== null && (
        <div className={css['pj-subrow']}>
          <span className={css['pj-subchk']}><kit.Check on={false} /></span>
          <span style={{ flex: 1, display: 'flex' }} onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); add() } else if (e.key === 'Escape') { e.stopPropagation(); setDv(''); setDraft(null) }
          }}>
            <QuietField autoFocus size="sm" value={dv} maxLength={200} label={t('newSubTask')} placeholder={t('subTaskTitleEnterTo')} onChange={setDv} onBlur={() => { if (dv.trim() === '') setDraft(null) }} />
          </span>
        </div>
      )}
      {subs.length === 0 && draft === null && <p className={cx(css['t-ui-reg'], css['c3'])}>{t('breakTheTaskIntoSteps')}</p>}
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
  return (
    <>
      <div className={cx(css['pj-sh'], css['row'], css['gap2'])}>
        <h3 className={cx(css['t-ui'], css['c1'], css['grow'])}>{t('relations')}</h3>
        <kit.Picker<string> value={[]} onChange={(v) => { pick(v[0] as string) }} width={340} searchable searchPlaceholder={t('searchTasks')} ariaLabel={t('addRelation')}
          loadOptions={search} options={[]}
          trigger={({ ref, onClick, open }) => <button ref={ref} type="button" className={css['pj-plain']} aria-expanded={open} onClick={() => { setErr(''); onClick() }}><Plus size={12} />{t('add')}</button>}
          footer={(
            <span className={cx(css['row'], css['gap2'])} role="group" aria-label={t('linkType')}>
              {([['blockedBy', t('blockedBy')], ['relates', t('relatedNonBlocking')]] as const).map(([k, label]) => (
                <kit.Chip key={k} on={kind === k} onClick={() => { setKind(k); setErr('') }}>{label}</kit.Chip>
              ))}
            </span>
          )} />
      </div>
      {err !== '' && <div className={css['banner']} data-v="danger" role="alert"><TriangleAlert size={14} />{err}</div>}
      {links.map(({ id, k }) => {
        const r = all.find(x => x.id === id)
        if (r === undefined) return null
        return (
          <div key={k + id} className={css['pj-rel']} role="group">
            <button type="button" className={cx(css['row'], css['gap2'], css['grow'])} style={{ minWidth: 0, background: 'none', border: 0, font: 'inherit', color: 'inherit' }} onClick={() => { onOpen(id) }}>
              {k === 'blockedBy' ? <ShieldAlert size={14} /> : <Link2 size={14} />}
              <span className={cx(css['t-caption'], css['c3'], css['pj-nowrap'])} style={{ width: 64, textAlign: 'left' }}>{k === 'blockedBy' ? t('blockedBy') : t('relatedNonBlocking')}</span>
              <StatusIcon status={r.status} size={14} /><span className={cx(css['mono'], css['c3'])}>{r.id}</span>
              <span className={cx(css['t-ui-reg'], css['c1'], css['trunc'], css['grow'])} style={{ textAlign: 'left' }}>{r.title[0]}</span>
            </button>
            <kit.IconButton icon={G.x} size="xs" label={`${t('removeLink')} ${id}`} onClick={() => { remove(k, id) }} />
          </div>
        )
      })}
      {links.length === 0 && <p className={cx(css['t-ui-reg'], css['c3'])}>{t('noLinkedTasksAddBlocked')}</p>}
    </>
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
  onPatch?: (p: Partial<Task>) => void
  openDoc?: ((ref: string) => void) | undefined
}) {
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
  if (active === undefined && (task.status === 'done' || task.status === 'canceled') && !hasGenuineSession) return null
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
  const canStartNewRun = active === undefined
    && latestRun === undefined
    && task.status !== 'done'
    && task.status !== 'canceled'
  const start = (): void => {
    const runTitle = `${task.id}: ${task.title[0]}`
    const runInput = { agent: agent?.id ?? agentId ?? undefined, task: task.id, project: task.project, title: runTitle }
    void d.act(() => actions.startRun(runInput), {
      ok: t('runStarted'),
      onOk: (result) => {
        const value = result.value
        const sessionId = value !== null && typeof value === 'object' && 'session' in value && typeof (value as { session?: unknown }).session === 'string'
          ? (value as { session: string }).session
          : undefined
        const runId = value !== null && typeof value === 'object' && 'id' in value && typeof (value as { id?: unknown }).id === 'string'
          ? (value as { id: string }).id
          : undefined
        openSession({ ...(runId === undefined ? {} : { runId }), ...(sessionId === undefined ? {} : { sessionId }), createIfMissing: true })
      },
    })
    if (task.status === 'todo' || task.status === 'backlog') onPatch?.({ status: 'progress' })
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
    const editableDocs = docPages.filter((page): page is RunPageEntry & { readonly docId: string } => page.access === 'edit' && page.docId !== undefined)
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
  if (active === undefined && task.status === 'review' && hasAgent) {
    return (
      <section className={css['pj-run']} data-state="review" aria-label={t('runOutcome')}>
        <div className={css['pj-run-h']}>
          <Who id={agentId} size={28} live />
          <div className={cx(css['col'], css['grow'])} style={{ minWidth: 0 }}>
            <span className={cx(css['t-ui'], css['c1'], css['trunc'])}>{t('runOutcome')}</span>
            <span className={cx(css['t-caption'], css['c3'], css['trunc'])}>
              {latestRun?.sessionTitle !== undefined ? `${agentName} · ${latestRun.sessionTitle}` : agentName}
            </span>
          </div>
          {agent?.model !== undefined && <kit.Badge v="outline">{agent.model}</kit.Badge>}
        </div>
        <div className={css['pj-run-f']}>
          <Button size="sm" variant="primary" icon={<Check size={16} />} onClick={() => { onPatch?.({ status: 'done' }); push({ v: 'success', title: t('acceptedTask', { p1: task.id }) }) }}>{t('accept')}</Button>
          <Button size="sm" variant="secondary" icon={<RotateCcw size={16} />} onClick={() => { onPatch?.({ status: 'progress' }); start() }}>{t('requestRework')}</Button>
          <Button size="sm" variant="ghost" onClick={() => { onPatch?.({ status: 'review' }) }}>{t('reopenReview')}</Button>
          {canOpenSession && (
            <Button size="sm" variant="ghost" icon={<ArrowUpRight size={16} />} onClick={() => { openSession({ createIfMissing: false }) }}>{t('openSession')}</Button>
          )}
        </div>
      </section>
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
              ? (latestRun?.sessionTitle ?? (pages.length > 0 ? t('runStartsPages') : t('runStartsSession')))
              : (active.sessionTitle ?? active.title[0])}
          </span>
        </div>
        {agent?.model !== undefined && <kit.Badge v="outline">{agent.model}</kit.Badge>}
      </div>
      {active === undefined ? (
        <>
          {readable.length > 0 && (
            <>
              <div className={css['pj-run-g']}><span className={cx(css['t-caption-m'], css['c3'])}>{t('canRead')}</span><span className={cx(css['t-caption'], css['c3'], css['tnum'])}>{readable.length}</span></div>
              {readable.map(page => <button key={`r-${page.docId ?? page.title}`} type="button" className={css['pj-run-row']} onClick={() => { openDocHandler?.(page.docId ?? page.title) }}><FileText size={14} /><span className={cx(css['t-ui-reg'], css['c1'], css['trunc'], css['grow'])}>{page.title}</span><kit.Badge>{t('readOnlyBadge')}</kit.Badge></button>)}
            </>
          )}
          {editable.length > 0 && (
            <>
              <div className={css['pj-run-g']}><span className={cx(css['t-caption-m'], css['c3'])}>{t('canEdit')}</span><span className={cx(css['t-caption'], css['c3'], css['tnum'])}>{editable.length}</span></div>
              {editable.map(page => <button key={`e-${page.docId ?? page.title}`} type="button" className={css['pj-run-row']} onClick={() => { openDocHandler?.(page.docId ?? page.title) }}><FileText size={14} /><span className={cx(css['t-ui-reg'], css['c1'], css['trunc'], css['grow'])}>{page.title}</span><kit.Badge v="accent"><Pencil size={11} strokeWidth={1.75} />{t('canEdit')}</kit.Badge></button>)}
            </>
          )}
          {agent?.autonomy !== 'full' && (
            <div className={cx(css['pj-run-note'], css['t-caption'])}><ShieldAlert size={12} strokeWidth={1.75} />{t('sensitiveActionsAskYou')}</div>
          )}
          <div className={css['pj-run-f']}>
            {canStartNewRun && (
              <Button size="sm" variant="secondary" icon={<Play size={16} />} kbd="⌘↵" onClick={start}>{t('startRun')}</Button>
            )}
            {canOpenSession && (
              <Button size="sm" variant="ghost" icon={<ArrowUpRight size={16} />} onClick={() => { openSession({ createIfMissing: false }) }}>{t('openSession')}</Button>
            )}
            {editable.length > 0 && <Button size="sm" variant="ghost" onClick={narrow}>{t('narrowAccess')}</Button>}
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
  const t = useT(); const work = useWork(); const name = useName(); const personOf = usePersonOf()
  const [entry, setEntry] = useState<ActivityEntry | null>(null)
  const dismissedIdRef = useRef<string | null>(null)
  const isSelf = (id: string | undefined): boolean => (
    id !== undefined && (id === work.actor || work.selfActors?.has(id) === true)
  )
  const rev = task.rev ?? 0
  const foreignEdit = rev > seen && task.lastBy !== undefined && !isSelf(task.lastBy)
  useEffect(() => {
    if (!foreignEdit) { setEntry(null); return }
    let live = true
    void work.activity({ entityId: task.id as EntityId, limit: 10 }).then((res) => {
      if (!live || !res.ok) return
      const newestApplied = res.value.items.find(item => item.result === 'applied')
      if (
        newestApplied === undefined
        || isSelf(newestApplied.actor.id)
        || newestApplied.actor.id !== task.lastBy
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
  const who = name(personOf(entry.actor.id)) || entry.actor.id
  const acknowledge = (): void => {
    dismissedIdRef.current = entry.id
    setEntry(null)
    onSeen()
  }
  return (
    <div className={css['pj-notice']} role="status">
      <Who id={entry.actor.id} size={16} />
      <span className={css['pj-noticeBody']}>
        <EntityRichText text={t('changeNoticeText', { who, what: entryText(t, entry) })} includeShorthand={false} />
      </span>
      <span className={css['grow']} />
      {entry.undoable && <Button size="xs" variant="ghost" icon={<Undo2 size={14} />} onClick={() => { void work.undo(entry.id); acknowledge() }}>{t('undoChange')}</Button>}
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
  const t = useT(); const work = useWork(); const d = useDo(); const personOf = usePersonOf(); const name = useName(); const ago = useAgo()
  const [draft, setDraft] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [mentionIdx, setMentionIdx] = useState(0)
  const [mentionDismissed, setMentionDismissed] = useState(false)
  const [now] = useState(() => Date.now())
  const items = work.comments.filter(comment => comment.on.kind === 'task' && comment.on.id === task.id)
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
    setDraft('')
    setMentionDismissed(false)
    void d.act(() => actions.createComment({ on: { kind: 'task', id: task.id }, text }))
  }
  return (
    <>
      <h3 className={cx(css['pj-sh'], css['t-ui'], css['c1'])}>
        {t('activity')}
        {items.length > 0 && <span className={cx(css['c3'], css['tnum'])} style={{ marginLeft: 8, fontWeight: 400 }}>{t('commentCount', { length: items.length })}</span>}
      </h3>
      <ol className={css['pj-act']}>
        {[...items].reverse().map((comment) => {
          const author = personOf(comment.by)
          const authorName = name(author)
          const mine = comment.by === work.actor
          const mins = Math.max(0, Math.round((now - comment.at) / 60_000))
          return (
            <li key={comment.id} data-comment="true">
              <Who id={comment.by} size={20} />
              <div className={cx(css['col'], css['grow'])} style={{ minWidth: 0 }}>
                <span className={cx(css['t-ui-reg'], css['c2'])}>
                  <b className={css['c1']} style={{ fontWeight: 500 }}>{authorName}</b>
                  {author?.kind === 'agent' && <> <kit.Badge>{t('agent2')}</kit.Badge></>}
                  <span className={cx(css['c3'], css['tnum'])}> · {ago(mins)}{comment.edited === true ? ` · ${t('edited')}` : ''}</span>
                  {comment.resolved === true && <> <kit.Badge>{t('resolved')}</kit.Badge></>}
                </span>
                {mine ? (
                  <kit.InlineText
                    as="p"
                    multiline
                    className={cx(css['pj-cmt'], css['t-ui-reg'], css['c1'])}
                    value={comment.text}
                    autoFocus={editing === comment.id}
                    ariaLabel={t('commentBy', { p1: authorName })}
                    onCommit={(value) => {
                      setEditing(null)
                      const clean = value.trim()
                      if (clean !== '' && clean !== comment.text) void d.act(() => actions.editComment({ id: comment.id, text: clean }))
                    }}
                  />
                ) : (
                  <p className={cx(css['pj-cmt'], css['t-ui-reg'], css['c1'])} aria-label={t('commentBy', { p1: authorName })}>
                    <EntityRichText text={comment.text} />
                  </p>
                )}
              </div>
              <kit.Menu align="end" label={t('commentActions')}
                trigger={({ ref, onClick }) => <kit.IconButton ref={ref} icon={G.more} size="xs" label={t('commentActions')} onClick={onClick} />}
                items={[
                  ...(mine ? [{ id: 'edit', label: t('edit2'), icon: Pencil, onSelect: () => { setEditing(comment.id) } }] : []),
                  { id: 'del', label: t('deleteComment'), icon: Trash2, danger: true, onSelect: () => { void d.act(() => actions.deleteComment({ id: comment.id }), { ok: t('commentDeleted') }) } },
                ]} />
            </li>
          )
        })}
        {items.length === 0 && <li className={cx(css['t-ui-reg'], css['c3'])}>{t('noCommentsYet')}</li>}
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
          <QuietField
            size="sm"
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
    for (const file of Array.from(files)) {
      if (file.size > MAX_ATTACH) { setErr(`${file.name}: ${t('fileTooLarge')}`); return }
      void d.act(() => actions.addAttachment({ on: { kind: 'task', id: task.id }, name: file.name, size: file.size }))
    }
    setErr('')
  }
  const addLink = (): void => {
    const clean = (linkDraft ?? '').trim()
    if (clean === '') { setLinkDraft(null); return }
    if (!/^https?:\/\/[^\s]+\.[^\s]+/i.test(clean)) { setErr(t('invalidLink')); return }
    setLinkDraft(null); setErr('')
    void d.act(() => actions.addAttachment({ on: { kind: 'task', id: task.id }, name: clean, size: 0 }))
  }
  return (
    <div
      className={css['pj-att']}
      data-over={over || undefined}
      onDragOver={(e) => { e.preventDefault(); setOver(true) }}
      onDragLeave={() => { setOver(false) }}
      onDrop={(e) => { e.preventDefault(); setOver(false); ingest(e.dataTransfer.files) }}
    >
      <div className={cx(css['pj-sh'], css['row'], css['gap2'])}>
        <h3 className={cx(css['t-ui'], css['c1'], css['grow'])}>{t('attachments')}{items.length > 0 && <span className={cx(css['c3'], css['tnum'])} style={{ marginLeft: 8, fontWeight: 400 }}>{items.length}</span>}</h3>
        <kit.Menu align="end" label={t('addAttachment')}
          trigger={({ ref, onClick }) => <button ref={ref} type="button" className={css['pj-plain']} aria-label={t('addAttachment')} onClick={onClick}><Plus size={12} />{t('add')}</button>}
          items={[
            { id: 'file', label: t('uploadFile'), icon: Paperclip, onSelect: () => { fileInput.current?.click() } },
            { id: 'link', label: t('addLink'), icon: Link2, onSelect: () => { setLinkDraft('') } },
          ]} />
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => { if (e.target.files !== null) ingest(e.target.files); e.target.value = '' }} />
      </div>
      {linkDraft !== null && (
        <div className={css['pj-subrow']}>
          <Link2 size={14} />
          <span style={{ flex: 1, display: 'flex' }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addLink() } else if (e.key === 'Escape') { e.stopPropagation(); setLinkDraft(null); setErr('') } }}>
            <QuietField autoFocus size="sm" value={linkDraft} label={t('link')} placeholder={t('linkPlaceholder')} onChange={(v) => { setLinkDraft(v); setErr('') }} />
          </span>
          <Button size="xs" variant="secondary" onClick={addLink}>{t('add')}</Button>
        </div>
      )}
      {err !== '' && <p className={cx(css['t-caption'], css['pj-perr'])} role="alert"><TriangleAlert size={12} />{err}</p>}
      {items.map((att) => {
        const link = isLink(att.name)
        const Icon = link ? Link2 : /\.(png|jpe?g|gif|webp|svg)$/i.test(att.name) ? ImageIcon : FileText
        const uploader = name(personOf(att.by))
        return (
          <div key={att.id} className={css['pj-subrow']}>
            <Icon size={14} />
            <span className={cx(css['t-ui-reg'], css['c1'], css['trunc'], css['grow'])} title={att.name}>{link ? att.name.replace(/^https?:\/\//i, '') : att.name}</span>
            <span className={cx(css['t-caption'], css['c3'], css['tnum'])}>{link ? t('link') : kb(att.size)}</span>
            <span className={cx(css['t-caption'], css['c3'], css['row'], css['gap1'])} title={uploader}><Who id={att.by} size={14} /></span>
            <kit.IconButton icon={G.x} size="xs" label={`${t('removeAttachment')} ${att.name}`} onClick={() => { void d.act(() => actions.deleteAttachment({ id: att.id }), { ok: t('removedAttachment', { p1: att.name }) }) }} />
          </div>
        )
      })}
      {items.length === 0 && linkDraft === null && <p className={cx(css['t-ui-reg'], css['c3'])}>{over ? t('dropToUpload') : t('dropOrAddFiles')}</p>}
    </div>
  )
}
