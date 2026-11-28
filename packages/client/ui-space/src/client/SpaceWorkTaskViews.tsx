/** Work task lists, calendar, timeline and assignee load over authorized task records. */
import { appLocale } from './format-locale.ts'
import { useMemo, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { Button, EmptyState, Input, IconWarningOutlineRegular, IconChevronDownOutlineRegular, IconChevronLeftOutlineRegular,
  IconChevronRightOutlineRegular,
  IconClockOutlineRegular, StateDot, Tooltip } from '@moonweaveai/dsh-client-ui-primitives'
import { TASK_STATUSES, teamMembers, transitionTask } from '@moonweaveai/dsh-space/types'
import type { TaskStatus } from '@moonweaveai/dsh-space/types'
import type { TeamTask } from '@moonweaveai/dsh-space/types'
import { Avatar } from './SpaceConversationIdentity.tsx'
import type { SpaceTranslate } from './SpacePage.tsx'
import type { SpaceActions, SpaceScreen } from './store.ts'
import { SpaceValuePicker } from './SpaceDocumentBlocks.tsx'
import { TaskStatusField } from './SpacePage.tsx'
import { taskAssigneeCandidates, workDueOptions } from './SpaceWorkTaskForm.tsx'
import { workTaskOpen } from './SpaceWorkDashboard.tsx'
import css from './SpaceWorkPages.module.css'

type Snapshot = NonNullable<SpaceScreen['snapshot']>
type ViewsProps = { tasks: readonly TeamTask[]; snapshot: Snapshot; t: SpaceTranslate; onSelect: (id: string) => void }

/** Available grouping keys in the Work list. */
export const WORK_GROUPS = ['status', 'project', 'assignee', 'priority'] as const
/** Work list grouping. */
export type WorkGroup = typeof WORK_GROUPS[number]
type State = 'attention' | 'active' | 'todo' | 'done' | 'cancelled'
type ListState = State | 'review'
const LIST_STATES: readonly ListState[] = ['review', 'attention', 'active', 'todo', 'done', 'cancelled']
const TONES = { todo: 'idle', active: 'ongoing', attention: 'warning', done: 'done', cancelled: 'idle' } as const
const getState = (task: TeamTask): State => task.group === 'needsAttention' || task.status === 'review' ? 'attention'
  : task.status === 'done' || task.status === 'cancelled' ? task.status
    : task.group === 'inProgress' ? 'active' : 'todo'

function stepFocus(event: KeyboardEvent<HTMLDivElement>, toggle?: (id: string, on?: true) => void): void {
  const target = event.target instanceof HTMLElement ? event.target.dataset['workTaskRow'] : undefined
  if (target !== undefined && toggle !== undefined && !event.altKey && !event.ctrlKey && !event.metaKey && event.key === 'x') {
    event.preventDefault()
    toggle(target)
    return
  }
  const down = event.key === 'ArrowDown' || event.key === 'j'
  const up = event.key === 'ArrowUp' || event.key === 'k'
  if ((!down && !up) || event.altKey || event.ctrlKey || event.metaKey) return
  const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-work-task-row]')]
  const index = rows.findIndex(row => row === event.target)
  if (index < 0) return
  event.preventDefault()
  const next = rows[Math.max(0, Math.min(rows.length - 1, index + (down ? 1 : -1)))]
  if (event.shiftKey && toggle !== undefined && target !== undefined) {
    toggle(target, true)
    const nextId = next?.dataset['workTaskRow']
    if (nextId !== undefined) toggle(nextId, true)
  }
  next?.focus()
}

/** Bulk-safe status targets: transitions that need no acceptance, cancellation, review or run preparation prompt. */
const BULK_STATUSES: readonly TaskStatus[] = TASK_STATUSES.filter(status => status !== 'done' && status !== 'cancelled'
  && status !== 'review' && status !== 'running')

/** @param props - current task scope, persisted records, grouping and selection. @returns collapsible task rows. */
export function WorkTaskList({ tasks, snapshot, avatars, t, onSelect, grouping, selected, actions, onCreate }: ViewsProps & {
  avatars: SpaceScreen['avatars']
  grouping: WorkGroup
  selected: string | null
  /** Space operations behind inline edits and bulk changes; the list is read-only without them. */
  actions?: SpaceActions
  /** Create a task from the inline row; absent hides the row. Resolves to whether the task was created. */
  onCreate?: (title: string) => Promise<boolean>
}) {
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set())
  const [bulkBusy, setBulkBusy] = useState(false)
  const toggle = (id: string, on?: true): void => {
    setChecked((current) => {
      const next = new Set(current)
      if (on === true || !next.has(id)) next.add(id)
      else next.delete(id)
      return next
    })
  }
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
  const stateOf = (task: TeamTask): ListState => task.status === 'review' ? 'review' : getState(task)
  const stateLabel = (state: ListState): string => state === 'attention' ? t('work.page.risk')
    : t(`work.page.taskStatus.${state === 'review' ? 'attention' : state}`)
  const groups = new Map<string, { label: string; state?: ListState; tasks: TeamTask[] }>()
  if (grouping === 'status') for (const state of LIST_STATES) {
    groups.set(state, { label: stateLabel(state), state, tasks: [] })
  }
  for (const task of tasks) {
    const section = grouping === 'status' ? { id: stateOf(task), label: '' }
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
  const editable = (task: TeamTask): boolean => actions !== undefined && snapshot.creatableParentPageIds.includes(task.id)
    && snapshot.pages.find(page => page.id === task.id)?.locked !== true
  const assignees = taskAssigneeCandidates(snapshot)
  const bulk = tasks.filter(task => checked.has(task.id) && editable(task))
  const bulkStatuses = BULK_STATUSES.filter(next => bulk.length > 0 && bulk.every((task) => {
    const status = snapshot.pages.find(page => page.id === task.id)?.status ?? 'draft'
    return !task.human && transitionTask(status, next, false) === 'ok'
  }))
  const runBulk = async (write: (task: TeamTask) => Promise<void>): Promise<void> => {
    setBulkBusy(true)
    try {
      for (const task of bulk) await write(task)
      setChecked(new Set())
    } finally { setBulkBusy(false) }
  }
  return <div onKeyDown={(event) => { stepFocus(event, toggle) }}>
    {checked.size === 0 || actions === undefined ? null : <div className={css.bulkBar} role="toolbar" aria-label={t('work.list.selected', { count: checked.size })}>
      <strong>{t('work.list.selected', { count: checked.size })}</strong>
      {bulkStatuses.length === 0 ? null : <SpaceValuePicker t={t} label={t('work.list.bulkStatus')} value="" locked={bulkBusy}
        options={bulkStatuses.map(next => ({ id: next, label: t(`status.${next}`), icon: null }))}
        onSelect={(next) => { void runBulk(task => actions.transition(task.id, next)) }} />}
      {bulk.length === 0 ? null : <SpaceValuePicker t={t} label={t('work.list.bulkAssignee')} value="" locked={bulkBusy}
        options={[{ id: '', label: t('work.page.unassigned'), icon: null }, ...assignees.map(member => ({ id: member.id, label: member.name, icon: null }))]}
        onSelect={(id) => { void runBulk(task => actions.assignTask(task.id, id || null)) }} />}
      <Button size="sm" variant="ghost" onClick={() => { setChecked(new Set()) }}>{t('work.list.clearSelection')}</Button>
    </div>}
    {[...groups].map(([id, group]) => group.tasks.length === 0 ? null : <TaskGroup key={`${grouping}:${id}`} label={group.label}
      initialOpen={group.state !== 'cancelled' && group.state !== 'done'} count={group.tasks.length} state={group.state}>
      {group.tasks.map((task) => {
        const assignee = owner(task)
        const ownerAvatar = assignee?.avatar
        const due = snapshot.pages.find(page => page.id === task.id)?.dueAt
        const dueLabel = due == null ? '' : new Date(due).toLocaleDateString(appLocale(), { month: 'short', day: 'numeric', timeZone: 'UTC' })
        const value = priority(task)
        const projectTitle = project(task)?.title
        const state = stateOf(task)
        const facts = [stateLabel(state), projectTitle, value > 0 ? priorityLabel(value) : null, dueLabel, assignee?.name]
          .filter(Boolean).join(' · ')
        const page = snapshot.pages.find(item => item.id === task.id)
        const agreement = snapshot.taskMeta.find(item => item.pageId === task.id)
        const canEdit = actions !== undefined && editable(task) && page !== undefined
        const running = snapshot.runs.some(run => run.taskPageId === task.id && run.endedAt === null)
        const assignable = page?.status !== 'review' && page?.status !== 'done' && page?.status !== 'cancelled'
        && agreement?.verificationFor == null && !running
        return <div className={css.taskItem} key={task.id} data-checked={checked.has(task.id) || undefined}>
          <button className={css.taskRow} type="button" data-work-task-row={task.id} aria-current={selected === task.id ? true : undefined}
            aria-label={task.title} aria-description={facts} data-assignee-kind={assignee?.kind}
            data-metadata={projectTitle !== undefined || value > 0 || due != null || undefined}
            onClick={(event) => { if (event.metaKey || event.ctrlKey) toggle(task.id); else onSelect(task.id) }}>
            <StateDot className={css.taskState} appearance="step" state={task.status === 'failed' ? 'error'
              : TONES[state === 'review' ? 'attention' : state]} size={16} />
            <strong className={css.taskTitle} title={task.title}>{task.title}</strong>
            <span className={css.taskProject} title={projectTitle}>{projectTitle}</span>
            <span className={css.taskPriority} data-priority={value > 0 ? value : undefined}
              title={value > 0 ? priorityLabel(value) : undefined}>
              {value <= 0 ? null : value === 4
                ? <IconWarningOutlineRegular size={14} aria-label={priorityLabel(value)} /> : priorityLabel(value)}
            </span>
            <time className={css.taskDue} dateTime={due ?? undefined}>
              {due == null ? null : <><IconClockOutlineRegular size={12} />{dueLabel}</>}
            </time>
            <span className={css.taskAssignee}>{assignee === undefined || ownerAvatar === undefined ? null
              : <Avatar kind={assignee.kind === 'ai' ? 'agent' : 'human'} name={assignee.name} avatar={ownerAvatar}
                src={ownerAvatar.kind === 'image' ? avatars[ownerAvatar.blobId] : undefined} />}</span>
          </button>
          {!canEdit ? null : <div className={css.taskActions} role="group" aria-label={t('work.list.rowActions', { title: task.title })}>
            {task.human ? null : <TaskStatusField page={page} hasRun={running} actions={actions} t={t} />}
            {!assignable ? null : <SpaceValuePicker t={t} label={t('task.assignee')} value={task.assigneeId ?? ''} locked={false}
              options={[{ id: '', label: t('work.page.unassigned'), icon: null }, ...assignees.map(member => ({ id: member.id, label: member.name, icon: null })),
                ...(task.assigneeId === null || assignees.some(member => member.id === task.assigneeId) ? []
                  : [{ id: task.assigneeId, label: assignee?.name ?? task.assigneeId, icon: null }])]}
              onSelect={(id) => { if (id !== (task.assigneeId ?? '')) void actions.assignTask(task.id, id || null) }} />}
            <SpaceValuePicker t={t} label={t('teams.peek.due')} value={page.dueAt ?? ''} locked={false}
              options={workDueOptions(new Date(), page.dueAt, t)} onSelect={(next) => { void actions.setDue(next || null, task.id) }} />
            <SpaceValuePicker t={t} label={t('task.priority')} value={String(value)} locked={false}
              options={([0, 1, 2, 3, 4] as const).map(level => ({ id: String(level), label: priorityLabel(level), icon: null }))}
              onSelect={(next) => {
                const level = Number(next)
                if (level === value) return
                void actions.saveAgreement({ priority: level }, agreement?.revision ?? 1, task.id,
                  { priority: agreement?.priority ?? null })
              }} />
          </div>}
        </div>
      })}
    </TaskGroup>)}
    {onCreate === undefined ? null : <InlineTaskRow t={t} onCreate={onCreate} />}
  </div>
}

function InlineTaskRow({ t, onCreate }: { readonly t: SpaceTranslate; readonly onCreate: (title: string) => Promise<boolean> }) {
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  return <div className={css.createRow}>
    <Input value={title} disabled={busy} aria-label={t('work.list.createLabel')} placeholder={t('work.list.createPlaceholder')}
      onChange={(event) => { setTitle(event.target.value); setFailed(false) }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing || title.trim() === '' || busy) return
        event.preventDefault()
        setBusy(true)
        void onCreate(title.trim()).then((created) => { if (created) setTitle(''); else setFailed(true) }).finally(() => { setBusy(false) })
      }} />
    {failed ? <small role="alert">{t('work.list.createFailed')}</small> : null}
  </div>
}

function TaskGroup({ label, state, count, initialOpen, children }: {
  label: string
  state: ListState | undefined
  initialOpen: boolean
  count: number
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(initialOpen)
  return <section className={css.taskGroup} aria-label={label}>
    <button type="button" className={css.groupToggle} aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
      <IconChevronDownOutlineRegular size={13} />{state === undefined ? null
        : <StateDot appearance="step" size={12} state={TONES[state === 'review' ? 'attention' : state]} />}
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
          <Avatar kind={person.kind === 'ai' ? 'agent' : 'human'} avatar={person.avatar} name={person.name} src={person.avatar.kind === 'image' ? avatars[person.avatar.blobId] : undefined} />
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
  const [selectedDay, setSelectedDay] = useState(() => displayDay(new Date()))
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
  const timeline = dueTasks.filter(({ task, due }) => Date.parse(task.startedAt ?? task.createdAt) < end && Date.parse(due) >= start)
  const fraction = (at: number): string => `${(at - start) / (end - start) * 100}%`
  const selectedTasks = dueTasks.filter(({ due }) => due.slice(0, 10) === selectedDay)
  const selectedLabel = new Date(`${selectedDay}T00:00:00.000Z`).toLocaleDateString(appLocale(),
    { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })
  const shiftMonth = (offset: number): void => {
    const next = monthDate(anchor, offset)
    setAnchor(next)
    const now = new Date()
    setSelectedDay(displayDay(monthDate(now).getTime() === next.getTime() ? now : next))
  }
  return <>
    <header className={css.calendarNav}>
      <strong>{anchor.toLocaleDateString(appLocale(), { month: 'long', year: 'numeric' })}</strong>
      <div>
        <Tooltip label={t('work.page.timelineBefore')}><Button size="sm" variant="ghost" aria-label={t('work.page.timelineBefore')}
          onClick={() => { shiftMonth(-1) }}><IconChevronLeftOutlineRegular size={14} /></Button></Tooltip>
        <Button size="sm" variant="ghost" onClick={() => {
          const now = new Date()
          setAnchor(monthDate(now)); setSelectedDay(displayDay(now))
        }}>{t('workbench.projectMap.today')}</Button>
        <Tooltip label={t('work.page.timelineAfter')}><Button size="sm" variant="ghost" aria-label={t('work.page.timelineAfter')}
          onClick={() => { shiftMonth(1) }}><IconChevronRightOutlineRegular size={14} /></Button></Tooltip>
      </div>
    </header>
    {calendar ? <><div className={css.calendar}>
      {days.slice(0, 7).map(day => <span key={day.getDay()} className={css.calendarWeekday}>{day.toLocaleDateString(appLocale(), { weekday: 'short' })}</span>)}
      {days.map((day) => {
        const date = displayDay(day)
        return <div key={date} data-outside={day.getMonth() !== anchor.getMonth() || undefined} data-today={date === today || undefined}
          data-selected={date === selectedDay || undefined}>
          <button type="button" className={css.calendarDay} aria-pressed={date === selectedDay}
            aria-label={day.toLocaleDateString(appLocale(), { dateStyle: 'full' })} onClick={() => { setSelectedDay(date) }}>
            <time dateTime={date}>{day.getDate()}</time></button>
          {dueTasks.filter(({ due }) => due.slice(0, 10) === date).map(({ task }) => <Button size="sm" variant="ghost"
            key={task.id} aria-label={task.title} title={task.title} onClick={() => { onSelect(task.id) }}>{task.title}</Button>)}
        </div>
      })}
    </div>
    <section className={css.calendarSummary} aria-label={selectedLabel}>
      <h2>{selectedLabel}</h2>
      {selectedTasks.length === 0 ? <p>{t('work.page.noTasksOnDay')}</p>
        : <ul>{selectedTasks.map(({ task }) => <li key={task.id}><Button size="sm" variant="ghost"
          onClick={() => { onSelect(task.id) }}><StateDot state={TONES[getState(task)]} />{task.title}</Button></li>)}</ul>}
    </section>
    </> : timeline.length === 0 ? <EmptyState icon={<IconClockOutlineRegular size={22} />} title={t('work.page.emptyTime')} /> :
      <div className={css.taskTimeline}>
        <div className={css.taskTimelineDates} aria-hidden="true"><span />
          <div>{[1, 8, 15, 22, 29].filter(day => day <= new Date(end - 1).getDate()).map((day) => {
            const date = new Date(anchor.getFullYear(), anchor.getMonth(), day)
            return <time key={day} dateTime={displayDay(date)} style={{ insetInlineStart: fraction(date.getTime()) }}>
              {day}</time>
          })}</div></div>
        {timeline.map(({ task, due }) => {
          const barStart = Math.max(start, Date.parse(task.startedAt ?? task.createdAt))
          const barEnd = Math.max(barStart, Math.min(end, Date.parse(due)))
          return <button type="button" key={task.id} onClick={() => { onSelect(task.id) }}
            style={{ '--work-start': fraction(barStart), '--work-end': fraction(barEnd) } as CSSProperties}>
            <span title={task.title}>{task.title}</span><i data-state={getState(task)} />
          </button>
        })}
      </div>}
  </>
}
