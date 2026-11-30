/** Peek sections: sub-tasks and relations. Comments and attachments belong to the areas that own those kinds. */

import { useCallback, useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, ArrowUpFromLine, Check, Link2, Paperclip, Play, Plus, ShieldAlert, Square, Trash2, TriangleAlert } from 'lucide-react'
import { QuietField, lab } from '@moonweaveai/dsh-client-ui-primitives'
import { statusLabel } from './cells.tsx'
import { StatusIcon, Who } from './parts.tsx'
import { actions, useDo, useName, usePersonOf, useT, useWork, type Task } from './model.tsx'
import { G } from './icons.tsx'
import css from './projects.module.css'

const { cx } = lab

/**
 * Sub-tasks: add (Enter keeps adding), rename inline, tick, reorder, delete with Undo, and promote to a task.
 * @param props.task - the task.
 * @returns the section.
 */
export function Subtasks({ task: x }: { task: Task }) {
  const t = useT(); const d = useDo(); const push = lab.useLabToast()
  const subs = x.subs ?? []
  const nDone = subs.filter(s => s.done).length
  const [draft, setDraft] = useState<string | null>(null)
  const [dv, setDv] = useState('')
  const set = (next: NonNullable<Task['subs']>) => d.patch(x.id, { subs: next })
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
        <lab.IconButton icon={G.plus} size="xs" label={t('addSubTask')} onClick={() => { setDraft('') }} />
      </div>
      {subs.length > 0 && <div className={css['pj-prog']} aria-hidden><span style={{ width: `${(nDone / subs.length) * 100}%` }} /></div>}
      {subs.map((s, i) => (
        <div key={i} className={css['pj-subrow']} data-done={s.done}>
          <button type="button" className={css['pj-subchk']} aria-label={t('toggleDone')} onClick={() => { void set(subs.map((q, j) => (j === i ? { ...q, done: !q.done } : q))) }}><lab.Check on={s.done} /></button>
          <lab.InlineText className={cx(css['t-ui-reg'], css['trunc'], css['grow'])} value={s.title[0]} ariaLabel={t('subTaskTitle')}
            onCommit={(v) => { if (v.trim() !== '' && v !== s.title[0]) void set(subs.map((q, j) => (j === i ? { ...q, title: [v.trim(), v.trim()] } : q))) }} />
          <lab.Menu align="end" label={t('subTask')}
            trigger={({ ref, onClick }) => <lab.IconButton ref={ref} icon={G.more} size="xs" label={t('subTaskActions')} onClick={onClick} />}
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
          <span className={css['pj-subchk']}><lab.Check on={false} /></span>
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
  all: Task[]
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
        <lab.Picker<string> value={[]} onChange={(v) => { pick(v[0] as string) }} width={340} searchable searchPlaceholder={t('searchTasks')} ariaLabel={t('addRelation')}
          loadOptions={search} options={[]}
          trigger={({ ref, onClick, open }) => <button ref={ref} type="button" className={css['pj-plain']} aria-expanded={open} onClick={() => { setErr(''); onClick() }}><Plus size={12} />{t('add')}</button>}
          footer={(
            <span className={cx(css['row'], css['gap2'])} role="group" aria-label={t('linkType')}>
              {([['blockedBy', t('blockedBy')], ['relates', t('relatedNonBlocking')]] as const).map(([k, label]) => (
                <lab.Chip key={k} on={kind === k} onClick={() => { setKind(k); setErr('') }}>{label}</lab.Chip>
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
            <lab.IconButton icon={G.x} size="xs" label={`${t('removeLink')} ${id}`} onClick={() => { remove(k, id) }} />
          </div>
        )
      })}
      {links.length === 0 && <p className={cx(css['t-ui-reg'], css['c3'])}>{t('noLinkedTasksAddBlocked')}</p>}
    </>
  )
}

/**
 * Agent run card for a task assigned to an agent: shows running state or starts a run.
 * @param props.task - the task.
 * @returns the run card or null when unassigned to an agent and no runs exist.
 */
export function TaskRunCard({ task }: { task: Task }) {
  const t = useT(); const work = useWork(); const d = useDo(); const personOf = usePersonOf(); const name = useName()
  const assignee = personOf(task.assignee)
  const taskRuns = work.runs.filter(run => run.task === task.id)
  const active = taskRuns.find(run => run.status === 'running')
  if (assignee?.kind !== 'agent' && taskRuns.length === 0) return null
  const agent = active === undefined ? assignee : personOf(active.agent)
  return (
    <div style={{ marginTop: 12, padding: '10px 12px', borderRadius: 'var(--dsw-radius-8)', background: 'var(--dsw-bg-sunken)', boxShadow: 'inset 0 0 0 1px var(--dsw-border-subtle)', display: 'flex', alignItems: 'center', gap: 10 }}>
      <Who id={active === undefined ? task.assignee : active.agent} size={22} />
      <div className={cx(css['col'], css['grow'])} style={{ minWidth: 0 }}>
        <span className={cx(css['t-ui'], css['c1'], css['trunc'])}>{active === undefined ? t('startARunWithP1', { p1: name(agent) }) : active.title[0]}</span>
        <span className={cx(css['t-caption'], css['c3'])}>{active === undefined ? t('p1StartsOnlyAfterYou', { p1: name(agent) }) : t('runRunning')}</span>
      </div>
      {active === undefined
        ? <lab.Button size="xs" v="primary" icon={Play} onClick={() => { void d.act(() => actions.startRun({ agent: agent?.id, task: task.id, project: task.project }), { ok: t('runStarted') }) }}>{t('startRun')}</lab.Button>
        : <lab.Button size="xs" v="danger" icon={Square} onClick={() => { void d.act(() => actions.stopRun({ id: active.id }), { ok: t('runStoppedToast') }) }}>{t('stopRun')}</lab.Button>}
    </div>
  )
}

/**
 * Task comments section backed by the workspace `comment` kind.
 * @param props.task - the task.
 * @returns the comments section.
 */
export function TaskComments({ task }: { task: Task }) {
  const t = useT(); const work = useWork(); const d = useDo(); const personOf = usePersonOf(); const name = useName()
  const [draft, setDraft] = useState('')
  const items = work.comments.filter(comment => comment.on.kind === 'task' && comment.on.id === task.id)
  const submit = (): void => {
    const text = draft.trim()
    if (text === '') return
    setDraft('')
    void d.act(() => actions.createComment({ on: { kind: 'task', id: task.id }, text }))
  }
  return (
    <>
      <div className={cx(css['pj-sh'], css['row'], css['gap2'])}>
        <h3 className={cx(css['t-ui'], css['c1'], css['grow'])}>{t('comments')}{items.length > 0 && <span className={cx(css['c3'], css['tnum'])} style={{ marginLeft: 8, fontWeight: 400 }}>{items.length}</span>}</h3>
      </div>
      {items.length === 0 && <p className={cx(css['t-ui-reg'], css['c3'])}>{t('noCommentsYet')}</p>}
      {items.map(comment => (
        <div key={comment.id} className={css['pj-rel']} style={{ alignItems: 'flex-start', padding: '6px 0' }}>
          <Who id={comment.by} size={20} />
          <div className={cx(css['col'], css['grow'])} style={{ minWidth: 0, gap: 2 }}>
            <div className={cx(css['row'], css['gap2'])}>
              <span className={cx(css['t-caption'], css['c2'])}>{name(personOf(comment.by))}</span>
              {comment.resolved === true && <lab.Badge>{t('resolved')}</lab.Badge>}
            </div>
            <span className={cx(css['t-ui-reg'], css['c1'])}>{comment.text}</span>
          </div>
          <lab.IconButton icon={Check} size="xs" label={comment.resolved === true ? t('reopen') : t('resolve')}
            onClick={() => { void d.act(() => actions.resolveComment({ id: comment.id, resolved: comment.resolved !== true })) }} />
          <lab.IconButton icon={Trash2} size="xs" label={t('delete')}
            onClick={() => { void d.act(() => actions.deleteComment({ id: comment.id })) }} />
        </div>
      ))}
      <div className={cx(css['row'], css['gap2'])} style={{ marginTop: 8 }}>
        <span style={{ flex: 1, display: 'flex' }} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit() } }}>
          <QuietField size="sm" value={draft} label={t('addComment')} placeholder={t('commentPlaceholder')} onChange={setDraft} />
        </span>
        <lab.Button size="xs" disabled={draft.trim() === ''} onClick={submit}>{t('addComment')}</lab.Button>
      </div>
    </>
  )
}

/**
 * Task attachments section backed by the workspace `attachment` kind.
 * @param props.task - the task.
 * @returns the attachments section.
 */
export function TaskAttachments({ task }: { task: Task }) {
  const t = useT(); const work = useWork(); const d = useDo()
  const [adding, setAdding] = useState(false)
  const [fileName, setFileName] = useState('')
  const items = work.attachments.filter(att => att.on.kind === 'task' && att.on.id === task.id)
  const submit = (): void => {
    const clean = fileName.trim()
    if (clean === '') { setAdding(false); return }
    setFileName(''); setAdding(false)
    void d.act(() => actions.addAttachment({ on: { kind: 'task', id: task.id }, name: clean, size: 0 }))
  }
  return (
    <>
      <div className={cx(css['pj-sh'], css['row'], css['gap2'])}>
        <h3 className={cx(css['t-ui'], css['c1'], css['grow'])}>{t('attachments')}{items.length > 0 && <span className={cx(css['c3'], css['tnum'])} style={{ marginLeft: 8, fontWeight: 400 }}>{items.length}</span>}</h3>
        <lab.IconButton icon={G.plus} size="xs" label={t('addAttachment')} onClick={() => { setAdding(true) }} />
      </div>
      {items.map(att => (
        <div key={att.id} className={css['pj-rel']}>
          <Paperclip size={14} />
          <span className={cx(css['t-ui-reg'], css['c1'], css['trunc'], css['grow'])}>{att.name}</span>
          <lab.IconButton icon={Trash2} size="xs" label={t('delete')} onClick={() => { void d.act(() => actions.deleteAttachment({ id: att.id })) }} />
        </div>
      ))}
      {adding && (
        <div className={cx(css['row'], css['gap2'])} style={{ marginTop: 6 }}>
          <span style={{ flex: 1, display: 'flex' }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit() } else if (e.key === 'Escape') { setAdding(false); setFileName('') } }}>
            <QuietField autoFocus size="sm" value={fileName} label={t('addAttachment')} placeholder={t('attachmentNamePlaceholder')} onChange={setFileName} />
          </span>
          <lab.Button size="xs" disabled={fileName.trim() === ''} onClick={submit}>{t('add')}</lab.Button>
        </div>
      )}
      {items.length === 0 && !adding && <p className={cx(css['t-ui-reg'], css['c3'])}>{t('noAttachmentsYet')}</p>}
    </>
  )
}
