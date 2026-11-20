/** Grouped task list (C7): group by status, project, assignee, priority or due week; groups collapse. */
import { useState } from 'react'
import { ListRow, StatusChip } from '../../ds/index.ts'
import { loc, useFormat, useLang, useT } from '../../i18n/index.ts'
import { type Task } from '../../store/index.ts'
import { navigate } from '../../app/router.ts'
import { CHIP, PRIORITIES, STATUS_ORDER, effStatus } from './model.ts'
import { Avatar, DueBadge, PriorityDot, useTaskCard } from './parts.tsx'
import css from './work.module.css'

export type GroupBy = 'status' | 'project' | 'assignee' | 'priority'

function TaskRow({ task, selected }: { task: Task; selected: boolean }) {
  const t = useT()
  const lang = useLang()
  const c = useTaskCard()(task)
  const s = effStatus(task)
  return (
    <ListRow selected={selected} onClick={() => { navigate(`/work/task/${task.id}`) }}
      leading={<StatusChip status={CHIP[s]} label={t(`common.status_${s}`)} className={css.rowChip} />}
      title={<span className={css.rowTitle}>{loc(task.title, lang)}</span>}
      subtitle={<span className={css.rowSub}><code>{task.key}</code>{c.project ? ` · ${c.project}` : ''}</span>}
      trailing={<span className={css.rowTrail}><PriorityDot priority={task.priority} /><DueBadge task={task} />{c.who ? <Avatar kind={c.who.kind} name={c.who.name} size={24} /> : <span className={css.unassigned}>{t('common.unassigned')}</span>}</span>} />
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
    <div className={css.groups}>
      {groups.map(([k, { label, items }]) => {
        const closed = collapsed.includes(k)
        return (
          <section key={k} className={css.group}>
            <h2 className={css.groupHead}>
              <button type="button" aria-expanded={!closed} onClick={() => { setCollapsed(closed ? collapsed.filter((x) => x !== k) : [...collapsed, k]) }}>
                <span className={css.chev} data-closed={closed || undefined} aria-hidden="true">▾</span>{label}<span className={css.count}>{items.length}</span>
              </button>
            </h2>
            {!closed && <div className={css.rows}>{items.map((x) => <TaskRow key={x.id} task={x} selected={x.id === selectedId} />)}</div>}
          </section>
        )
      })}
    </div>
  )
}
