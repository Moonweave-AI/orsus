/** Peek sections: sub-tasks and relations. Comments and attachments belong to the areas that own those kinds. */

import { useCallback, useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, ArrowUpFromLine, Link2, Plus, ShieldAlert, Trash2, TriangleAlert } from 'lucide-react'
import { QuietField, lab } from '@moonweaveai/dsh-client-ui-primitives'
import { statusLabel } from './cells.tsx'
import { StatusIcon } from './parts.tsx'
import { useDo, useT, type Task } from './model.tsx'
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
    const a = n[i]; const b = n[j]
    if (a === undefined || b === undefined) return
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
    const next = (task[k] ?? []).filter(x => x !== id)
    onPatch(k === 'blockedBy' ? { blockedBy: next, blocked: next.length > 0 } : { relates: next })
  }
  useEffect(() => { setErr('') }, [task.id])
  return (
    <>
      <div className={cx(css['pj-sh'], css['row'], css['gap2'])}>
        <h3 className={cx(css['t-ui'], css['c1'], css['grow'])}>{t('relations')}</h3>
        <lab.Picker<string> value={[]} onChange={(v) => { if (v[0] !== undefined) pick(v[0]) }} width={340} searchable searchPlaceholder={t('searchTasks')} ariaLabel={t('addRelation')}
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
