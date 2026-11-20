/** Shared task presentation pieces for the list, board, timeline, workload and calendar views. */
import { Avatar, cx, type AvatarPerson } from '../../ds/index.ts'
import { loc, useFormat, useLang, useT } from '../../i18n/index.ts'
import { usePeople, useStore, type Task } from '../../store/index.ts'
import { IconCalendar } from '../../ds/index.ts'
import { catVars, isOverdue, useProjectCat, type CatName } from './model.ts'
import css from './work.module.css'

/** Resolves display info (assignee avatar person, project name) for a task. */
export function useTaskCard(): (task: Task) => { who: AvatarPerson | undefined; project: string | undefined } {
  const lang = useLang()
  const people = usePeople()
  const projects = useStore((s) => s.c.projects)
  return (task) => {
    const who = people.find((p) => p.id === task.assigneeId)
    const project = projects.find((p) => p.id === task.projectId)
    return { who: who ? { kind: who.kind, name: loc(who.name, lang) } : undefined, project: project ? loc(project.name, lang) : undefined }
  }
}

export function DueBadge({ task }: { task: Task }) {
  const f = useFormat()
  const t = useT()
  if (!task.due) return null
  return <span className={cx(css.due, isOverdue(task) && css.overdue)} aria-label={t('work.a11y.dueOn', { d: f.date(task.due, 'monthDay') })}>{f.due(task.due)}</span>
}

export function PriorityDot({ priority }: { priority: Task['priority'] }) {
  const t = useT()
  return <span className={css.prio} data-priority={priority} title={t(`common.priority_${priority}`)} role="img" aria-label={t('work.a11y.priority', { p: t(`common.priority_${priority}`) })} />
}

/** Status glyph: dashed ring (to do), half ring (doing), ringed dot (review), check (done), cross (cancelled). */
export function StatusGlyph({ status, size = 16 }: { status: Task['status']; size?: number }) {
  const t = useT()
  const c = size / 2
  const r = c - 1.5
  return (
    <span className={css.glyph} data-s={status} role="img" aria-label={t(`common.status_${status}`)} style={{ '--g': `${size}px` } as React.CSSProperties}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        {status === 'todo' && <circle cx={c} cy={c} r={r} fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2.6 2.4" />}
        {status === 'doing' && <><circle cx={c} cy={c} r={r} fill="none" stroke="currentColor" strokeWidth="1.5" /><path d={`M${c} ${c - r / 2}a${r / 2} ${r / 2} 0 0 1 0 ${r}z`} fill="currentColor" /></>}
        {status === 'review' && <><circle cx={c} cy={c} r={r} fill="none" stroke="currentColor" strokeWidth="1.5" /><circle cx={c} cy={c} r={r / 2.4} fill="currentColor" /></>}
        {status === 'done' && <><circle cx={c} cy={c} r={r + 0.75} fill="currentColor" /><path d={`M${c - r / 2.2} ${c + 0.2}l${r / 3} ${r / 3}l${r / 1.6} -${r / 1.5}`} fill="none" stroke="var(--dsx-on-accent)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></>}
        {status === 'cancelled' && <><circle cx={c} cy={c} r={r} fill="none" stroke="currentColor" strokeWidth="1.5" /><path d={`M${c - r / 2} ${c - r / 2}l${r} ${r}M${c + r / 2} ${c - r / 2}l-${r} ${r}`} stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></>}
      </svg>
    </span>
  )
}

/** Priority mark: ascending bars (low 1, medium 2, high 3) and a filled square for urgent. */
export function PriorityMark({ priority }: { priority: Task['priority'] }) {
  const t = useT()
  const n = priority === 'low' ? 1 : priority === 'medium' ? 2 : 3
  return (
    <span className={css.pmark} data-p={priority} role="img" aria-label={t('work.a11y.priority', { p: t(`common.priority_${priority}`) })} title={t(`common.priority_${priority}`)}>
      {priority === 'urgent'
        ? <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><rect x="1" y="1" width="12" height="12" rx="3.5" fill="currentColor" /><path d="M7 3.8v3.9M7 9.6v.1" stroke="var(--dsx-on-accent)" strokeWidth="1.6" strokeLinecap="round" /></svg>
        : <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">{[0, 1, 2].map((i) => <rect key={i} x={1.5 + i * 4.3} y={9 - i * 3.2} width="2.6" height={3.6 + i * 3.2} rx="1" fill="currentColor" opacity={i < n ? 1 : 0.22} />)}</svg>}
    </span>
  )
}

/** Project tag: category dot and name on a tinted pill. */
export function ProjectTag({ name, cat }: { name: string; cat: CatName }) {
  return <span className={css.ptag} style={catVars(cat)}><i aria-hidden="true" />{name}</span>
}

/** Due date chip with a calendar glyph; overdue turns rose. */
export function DueChip({ task }: { task: Task }) {
  const f = useFormat()
  const t = useT()
  if (!task.due) return null
  const late = isOverdue(task)
  return <span className={cx(css.dueChip, late && css.dueLate)} aria-label={t('work.a11y.dueOn', { d: f.date(task.due, 'monthDay') })}><IconCalendar size={12} />{f.due(task.due)}</span>
}

/** Resolves a project's category colour for a task. */
export function useTaskCat(): (task: Task) => CatName { const cat = useProjectCat(); return (x) => cat(x.projectId) }
export { Avatar }

/** Text view switch: one button per view, the selected one in strong ink with an underline; no track or box. */
export function ViewSwitch({ label, value, onChange, options }: { label: string; value: string; onChange: (value: string) => void; options: readonly { value: string; label: string }[] }) {
  return (
    <div className={css.viewSwitch} role="radiogroup" aria-label={label}>
      {options.map((o) => <button key={o.value} type="button" role="radio" aria-checked={o.value === value} data-on={o.value === value || undefined} onClick={() => { onChange(o.value) }}>{o.label}</button>)}
    </div>
  )
}
