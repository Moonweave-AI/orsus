/** Grouped task list (C7): one card with sticky collapsible group headers and rich rows; group by status, project, assignee or priority. */
import { useState } from 'react'
import { IconChevronDown } from '../../ds/index.ts'
import { loc, useFormat, useLang, useT } from '../../i18n/index.ts'
import { type Task } from '../../store/index.ts'
import { navigate } from '../../app/router.ts'
import { PRIORITIES, STATUS_ORDER, effStatus, workHref } from './model.ts'
import { Avatar, DueChip, PriorityMark, ProjectTag, StatusGlyph, useTaskCard, useTaskCat } from './parts.tsx'
import css from './work.module.css'

export type GroupBy = 'status' | 'project' | 'assignee' | 'priority'

function TaskRow({ task, selected }: { task: Task; selected: boolean }) {
  const t = useT()
  const lang = useLang()
  const c = useTaskCard()(task)
  const cat = useTaskCat()(task)
  const s = effStatus(task)
  const open = (): void => { navigate(workHref(`/work/task/${task.id}`)) }
  return (
    <div className={css.trow} data-return-focus={`task-${task.id}`} role="button" tabIndex={0} aria-pressed={selected} data-selected={selected || undefined} onClick={open}
      onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open() } }}>
      <StatusGlyph status={s} />
      <code className={css.tkey}>{task.key}</code>
      <span className={css.ttitle} data-done={s === 'done' || s === 'cancelled' || undefined}>{loc(task.title, lang)}</span>
      <span className={css.tproj}>{c.project && <ProjectTag name={c.project} cat={cat} />}</span>
      <PriorityMark priority={task.priority} />
      <span className={css.tdue}><DueChip task={task} /></span>
      {c.who ? <Avatar kind={c.who.kind} name={c.who.name} size={24} /> : <span className={css.tnobody} role="img" aria-label={t('common.unassigned')} title={t('common.unassigned')} />}
    </div>
  )
}

export function ListView({ tasks, selectedId, groupBy = 'status' }: { tasks: Task[]; selectedId: string | undefined; groupBy?: GroupBy }) {
  const t = useT()
  const card = useTaskCard()
  const f = useFormat()
  const [collapsed, setCollapsed] = useState<string[]>(['done', 'cancelled'])
  const keyOf = (x: Task): { k: string; label: string } => {
    if (groupBy === 'status') { const s = effStatus(x); return { k: s, label: t(`work.group.${s}`) } }
    if (groupBy === 'project') { const n = card(x).project ?? t('work.noProject'); return { k: 'p:' + n, label: n } }
    if (groupBy === 'assignee') { const n = card(x).who?.name ?? t('common.unassigned'); return { k: 'a:' + n, label: n } }
    return { k: x.priority, label: t(`common.priority_${x.priority}`) }
  }
  const order = (k: string): number => groupBy === 'status' ? STATUS_ORDER.indexOf(k as never) : groupBy === 'priority' ? PRIORITIES.indexOf(k as never) : 0
  const map = new Map<string, { label: string; items: Task[] }>()
  for (const x of tasks) { const { k, label } = keyOf(x); const g = map.get(k) ?? { label, items: [] }; g.items.push(x); map.set(k, g) }
  const groups = [...map.entries()].sort((a, b) => order(a[0]) - order(b[0]) || a[1].label.localeCompare(b[1].label, f.lang))
  return (
    <div className={css.listCard}>
      {groups.map(([k, { label, items }]) => {
        const closed = collapsed.includes(k)
        const done = items.filter((x) => effStatus(x) === 'done').length
        return (
          <section key={k} className={css.group}>
            <h2 className={css.groupHead}>
              <button type="button" aria-expanded={!closed} onClick={() => { setCollapsed(closed ? collapsed.filter((x) => x !== k) : [...collapsed, k]) }}>
                <span className={css.chev} data-closed={closed || undefined}><IconChevronDown size={14} /></span>
                {groupBy === 'status' && <StatusGlyph status={k as Task['status']} size={14} />}
                <span className={css.groupName}>{label}</span><span className={css.count}>{items.length}</span>
                {groupBy !== 'status' && done > 0 && <span className={css.groupDone}>{t('work.group.doneN', { n: done })}</span>}
              </button>
            </h2>
            {!closed && <div className={css.rows}>{items.map((x) => <TaskRow key={x.id} task={x} selected={x.id === selectedId} />)}</div>}
          </section>
        )
      })}
    </div>
  )
}
