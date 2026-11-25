/** Work task lists, calendar, timeline and assignee load over authorized task records. */
import { useMemo, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { Button, EmptyState, IconChevronDownOutlineRegular, IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular,
  IconClockOutlineRegular, StateDot, Tooltip } from '@moonweaveai/dsh-client-ui-primitives'
import { teamMembers } from '@moonweaveai/dsh-space/types'
import type { TeamTask } from '@moonweaveai/dsh-space/types'
import { Avatar } from './SpaceConversationIdentity.tsx'
import type { SpaceTranslate } from './SpacePage.tsx'
import type { SpaceScreen } from './store.ts'
import { workTaskOpen } from './SpaceWorkDashboard.tsx'
import css from './SpaceWorkPages.module.css'

type Snapshot = NonNullable<SpaceScreen['snapshot']>
type ViewsProps = { tasks: readonly TeamTask[]; snapshot: Snapshot; t: SpaceTranslate; onSelect: (id: string) => void }

/** Available grouping keys in the Work list. */
export const WORK_GROUPS = ['status', 'project', 'assignee', 'priority'] as const
/** Work list grouping. */
export type WorkGroup = typeof WORK_GROUPS[number]
type State = 'attention' | 'active' | 'todo' | 'done' | 'cancelled'
const STATES: readonly State[] = ['attention', 'active', 'todo', 'done', 'cancelled']
const TONES = { todo: 'idle', active: 'ongoing', attention: 'warning', done: 'done', cancelled: 'idle' } as const
const getState = (task: TeamTask): State => task.group === 'needsAttention' || task.status === 'review' ? 'attention'
  : task.status === 'done' || task.status === 'cancelled' ? task.status
    : task.group === 'inProgress' ? 'active' : 'todo'

function stepFocus(event: KeyboardEvent<HTMLDivElement>): void {
  if ((event.key !== 'ArrowUp' && event.key !== 'ArrowDown') || event.altKey || event.ctrlKey || event.metaKey) return
  const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-work-task-row]')]
  const index = rows.findIndex(row => row === event.target)
  if (index < 0) return
  event.preventDefault()
  rows[Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus()
}

/** @param props - current task scope, persisted records, grouping and selection. @returns collapsible task rows. */
export function WorkTaskList({ tasks, snapshot, avatars, t, onSelect, grouping, selected }: ViewsProps & {
  avatars: SpaceScreen['avatars']
  grouping: WorkGroup
  selected: string | null
}) {
  const people = teamMembers(snapshot)
  const project = (task: TeamTask) => snapshot.projects.find(candidate => candidate.projectId
    === snapshot.taskRelations.find(relation => relation.taskPageId === task.id)?.primaryProjectId)
    ?? snapshot.projects.find(candidate => candidate.taskIds.includes(task.id))
  const owner = (task: TeamTask) => people.find(person => person.id === task.assigneeId)
  const priority = (task: TeamTask) => snapshot.taskMeta.find(meta => meta.pageId === task.id)?.priority ?? 0
  const priorityLabel = (value: number): string => {
    switch (value) {
      case 0: return t('work.page.priority.0')
      case 1: return t('work.page.priority.1')
      case 2: return t('work.page.priority.2')
      case 3: return t('work.page.priority.3')
      case 4: return t('work.page.priority.4')
      default: return String(value)
    }
  }
  const groups = new Map<string, { label: string; state?: State; tasks: TeamTask[] }>()
  if (grouping === 'status') for (const state of STATES) {
    groups.set(state, { label: t(`work.page.taskStatus.${state}`), state, tasks: [] })
  }
  for (const task of tasks) {
    const section = grouping === 'status' ? { id: getState(task), label: '' }
      : grouping === 'project' ? { id: project(task)?.projectId ?? '', label: project(task)?.title ?? t('work.page.noProject') }
        : grouping === 'assignee' ? { id: owner(task)?.id ?? '', label: owner(task)?.name ?? t('work.page.unassigned') }
          : { id: String(priority(task)), label: priorityLabel(priority(task)) }
    let group = groups.get(section.id)
    if (group === undefined) {
      group = { label: section.label, tasks: [] }
      groups.set(section.id, group)
    }
    group.tasks.push(task)
  }
  return <div onKeyDown={stepFocus}>{[...groups].map(([id, group]) => group.tasks.length === 0 ? null : <TaskGroup key={`${grouping}:${id}`} label={group.label}
    initialOpen={group.state !== 'cancelled' && group.state !== 'done'} count={group.tasks.length} state={group.state}>
    {group.tasks.map((task) => {
      const assignee = owner(task)
      const ownerAvatar = assignee?.avatar
      const due = snapshot.pages.find(page => page.id === task.id)?.dueAt
      const dueLabel = due == null ? '' : new Date(due).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
      const value = priority(task)
      return <button className={css.taskRow} type="button" data-work-task-row key={task.id} aria-current={selected === task.id ? true : undefined}
        aria-label={task.title} data-assignee-kind={assignee?.kind} onClick={() => { onSelect(task.id) }}>
        <StateDot state={TONES[getState(task)]} size={12} />
        <strong title={task.title}>{task.title}</strong>
        <span>{project(task)?.title}</span>
        <span aria-label={priorityLabel(value)}>{value > 0 ? '▂▅▇'.slice(0, Math.min(value, 3)) : ''}</span>
        <time dateTime={due ?? undefined}>{dueLabel}</time>
        <span>{assignee === undefined || ownerAvatar === undefined ? null : <Avatar name={assignee.name} avatar={ownerAvatar}
          src={ownerAvatar.kind === 'image' ? avatars[ownerAvatar.blobId] : undefined} />}</span>
      </button>
    })}
  </TaskGroup>)}</div>
}

function TaskGroup({ label, state, count, initialOpen, children }: {
  label: string
  state: State | undefined
  initialOpen: boolean
  count: number
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(initialOpen)
  return <section className={css.taskGroup} aria-label={label}>
    <button type="button" className={css.groupToggle} aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
      <IconChevronDownOutlineRegular size={13} />{state === undefined ? null : <StateDot state={TONES[state]} />}
      <strong>{label}</strong><span className={css.groupCount}>{count}</span>
    </button>
    {open && children}
  </section>
}

/** @param props - scoped tasks, members and selected assignee callback. @returns the open workload for each member. */
export function WorkTaskLoad({ tasks, snapshot, avatars, t, onPerson, compact = false }: Omit<ViewsProps, 'onSelect'> & {
  avatars: SpaceScreen['avatars']
  onPerson: (id: string) => void
  compact?: boolean
}) {
  const [now] = useState(() => Date.now())
  const due = new Map(snapshot.pages.map(page => [page.id, page.dueAt]))
  const open = tasks.filter(workTaskOpen)
  const counts = new Map<string | null, { todo: number; attention: number; active: number; total: number; overdue: number }>()
  for (const task of open) {
    const state = getState(task)
    if (state === 'done' || state === 'cancelled') continue
    let count = counts.get(task.assigneeId)
    if (count === undefined) {
      count = { todo: 0, attention: 0, active: 0, total: 0, overdue: 0 }
      counts.set(task.assigneeId, count)
    }
    const deadline = due.get(task.id)
    count[state]++
    count.total++
    if (deadline != null && Date.parse(deadline) < now) count.overdue++
  }
  const people = teamMembers(snapshot).filter(person => !compact || counts.has(person.id))
    .toSorted((a, b) => (counts.get(b.id)?.total ?? 0) - (counts.get(a.id)?.total ?? 0))
  const max = Math.max(1, ...[...counts.values()].map(count => count.total))
  const unassigned = counts.get(null)
  return <section className={css.workload} data-compact={compact || undefined} aria-label={t('work.page.load')}>
    {compact ? <header><h2>{t('work.page.load')}</h2><p>{t('work.page.loadHint')}</p></header> :
      <header className={css.loadHeader}><span>{t('work.page.loadMember')}</span><span>{t('work.page.loadStates')}</span>
        <span>{t('work.page.openTasks')}</span><span>{t('work.page.overdue')}</span></header>}
    {people.map((person) => {
      const count = counts.get(person.id)
      return <button type="button" className={compact ? css.compactLoad : css.loadRow} key={person.id}
        onClick={() => { onPerson(person.id) }}>
        <span className={css.loadPerson} data-assignee-kind={person.kind}>
          <Avatar avatar={person.avatar} name={person.name} src={person.avatar.kind === 'image' ? avatars[person.avatar.blobId] : undefined} />
          <strong>{person.name}</strong>
        </span>
        {compact ? <span>{t('work.page.loadCount', { count: count?.total ?? 0 })}</span> : <>
          <span className={css.loadBar} aria-hidden="true">
            {(['attention', 'active', 'todo'] as const).map(state => <i key={state} data-state={state}
              style={{ width: `${(count?.[state] ?? 0) / max * 100}%` }} />)}
          </span><span>{count?.total ?? 0}</span><span>{count?.overdue ?? 0}</span>
        </>}
      </button>
    })}
    {unassigned === undefined ? null : <Button variant="ghost" className={css.compactLoad} onClick={() => { onPerson('none') }}>
      <span className={css.loadPerson}><strong>{t('work.page.unassigned')}</strong></span>
      <span>{t('work.page.loadCount', { count: unassigned.total })}</span>
    </Button>}
  </section>
}

const monthDate = (anchor: Date, offset = 0): Date => new Date(anchor.getFullYear(), anchor.getMonth() + offset, 1)
const displayDay = (date: Date): string => date.toLocaleDateString('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' })

/** @param props - authorized tasks and their due dates. @returns a navigable calendar or timeline. */
export function WorkTaskDates({ tasks, snapshot, t, onSelect, calendar }: ViewsProps & { calendar: boolean }) {
  const [anchor, setAnchor] = useState(() => monthDate(new Date()))
  const start = anchor.getTime()
  const end = monthDate(anchor, 1).getTime()
  const dueTasks = useMemo(() => {
    const dates = new Map(snapshot.pages.map(page => [page.id, page.dueAt]))
    return tasks.flatMap((task) => {
      const due = dates.get(task.id)
      return due == null ? [] : [{ task, due }]
    })
  }, [tasks, snapshot.pages])
  const startDay = new Date(anchor.getFullYear(), anchor.getMonth(), 1 - (anchor.getDay() + 6) % 7)
  const days = Array.from({ length: 42 }, (_, index) => new Date(startDay.getFullYear(), startDay.getMonth(), startDay.getDate() + index))
  const today = displayDay(new Date())
  const timeline = dueTasks.filter(({ task, due }) => Date.parse(task.createdAt) < end && Date.parse(due) >= start)
  return <>
    <header className={css.calendarNav}>
      <strong>{anchor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</strong>
      <div>
        <Tooltip label={t('work.page.timelineBefore')}><Button size="sm" variant="ghost" aria-label={t('work.page.timelineBefore')}
          onClick={() => { setAnchor(date => monthDate(date, -1)) }}><IconChevronLeftOutlineRegular size={14} /></Button></Tooltip>
        <Button size="sm" variant="ghost" onClick={() => { setAnchor(monthDate(new Date())) }}>{t('workbench.projectMap.today')}</Button>
        <Tooltip label={t('work.page.timelineAfter')}><Button size="sm" variant="ghost" aria-label={t('work.page.timelineAfter')}
          onClick={() => { setAnchor(date => monthDate(date, 1)) }}><IconChevronRightOutlineRegular size={14} /></Button></Tooltip>
      </div>
    </header>
    {calendar ? <div className={css.calendar}>
      {days.slice(0, 7).map(day => <span key={day.getDay()} className={css.calendarWeekday}>{day.toLocaleDateString(undefined, { weekday: 'short' })}</span>)}
      {days.map((day) => {
        const date = displayDay(day)
        return <div key={date} data-outside={day.getMonth() !== anchor.getMonth() || undefined} data-today={date === today || undefined}>
          <time dateTime={date}>{day.getDate()}</time>
          {dueTasks.filter(({ due }) => due.slice(0, 10) === date).map(({ task }) => <Button size="sm" variant="ghost"
            key={task.id} aria-label={task.title} title={task.title} onClick={() => { onSelect(task.id) }}>{task.title}</Button>)}
        </div>
      })}
    </div> : timeline.length === 0 ? <EmptyState icon={<IconClockOutlineRegular size={22} />} title={t('work.page.emptyTime')} /> :
      <div className={css.taskTimeline}>
        {timeline.map(({ task, due }) => {
          const barStart = Math.max(start, Date.parse(task.createdAt))
          const barEnd = Math.max(barStart, Math.min(end, Date.parse(due)))
          const fraction = (at: number): string => `${(at - start) / (end - start) * 100}%`
          return <button type="button" key={task.id} onClick={() => { onSelect(task.id) }}
            style={{ '--work-start': fraction(barStart), '--work-end': fraction(barEnd) } as CSSProperties}><span>{task.title}</span><i /></button>
        })}
      </div>}
  </>
}
