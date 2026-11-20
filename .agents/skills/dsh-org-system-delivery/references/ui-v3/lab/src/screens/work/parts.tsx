/** Shared task presentation pieces for the list, board, timeline, workload and calendar views. */
import { Avatar, cx, type AvatarPerson } from '../../ds/index.ts'
import { loc, useFormat, useLang, useT } from '../../i18n/index.ts'
import { usePeople, useStore, type Task } from '../../store/index.ts'
import { isOverdue } from './model.ts'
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
export { Avatar }
