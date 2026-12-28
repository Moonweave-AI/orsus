/** Editable task fields: option lists and the picker that edits one field inline, in bulk, and from the context menu. */

import { useEffect, useRef, type ReactNode, type RefObject } from 'react'
import { CalendarDays, CalendarX } from 'lucide-react'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { Translate } from '../locales.ts'
import { PrioIcon, STATUSES, StatusIcon, Who } from './parts.tsx'
import { useFmtDate, useT, useWork, useName, type Person, type Prio, type Project, type Status, type Task, personFace } from './model.tsx'

export type FieldKind = 'status' | 'prio' | 'assignee' | 'due' | 'project'
type Trigger = (p: { ref: RefObject<HTMLButtonElement>; open: boolean; toggle: () => void }) => ReactNode

/** Statuses a person can move any task to from `from`; `canMove` adds Done. Canceled goes through a reason dialog. */
export const NEXT_STATUS: Record<Status, Status[]> = { backlog: ['todo'], todo: ['progress', 'backlog'], progress: ['todo', 'review'], review: ['progress', 'done'], done: ['progress'], canceled: ['backlog'] }

/**
 * Whether a task may move from one status to another. People finish their own tasks at once; the result of an agent is reviewed first.
 * @param from - current status.
 * @param to - wanted status.
 * @param byAgent - whether an agent does the task.
 * @returns whether the move is offered.
 */
export const canMove = (from: Status, to: Status, byAgent = false): boolean =>
  from === to || NEXT_STATUS[from].includes(to) || (to === 'done' && !byAgent && (from === 'todo' || from === 'progress'))

/**
 * Whether an agent is assigned to a task.
 * @param task - the task.
 * @param people - people and agents of the Space.
 * @returns whether the assignee is an agent.
 */
export const doneByAgent = (task: Pick<Task, 'assignee'>, people: readonly Person[]): boolean =>
  task.assignee !== null && people.find(person => person.id === task.assignee)?.kind === 'agent'

const nextMondayOffset = (): number => (8 - new Date().getDay()) % 7 || 7

const dueOffsets = (): readonly (readonly ['d0' | 'd1' | 'd5' | 'd7' | 'd14' | 'none', number | null])[] => [
  ['d0', 0],
  ['d1', 1],
  ['d5', nextMondayOffset()],
  ['d7', 7],
  ['d14', 14],
  ['none', null],
]

/** Status name. */
export const statusLabel = (t: Translate, status: Status): string => t(`status.${status}`)

/** Priority name. */
export const prioLabel = (t: Translate, prio: Prio): string => t(`prio.${prio}`)

/** Options, current value and patch mapper for one editable field. */
export interface FieldSpec
{ options: kit.Opt<string>[]
  value: string[]
  set: (id: string) => void
  searchable: boolean
  placeholder?: string }

/**
 * Build the spec of one field.
 * @param kind - field.
 * @param task - edited task; absent for bulk edits and the create dialog draft.
 * @param onPatch - receives the change.
 * @param ctx - translator, date formatter, people and projects.
 * @returns the spec.
 */
export function fieldSpec(
  kind: FieldKind, task: Task | undefined, onPatch: (p: Partial<Task>) => void,
  ctx: { t: Translate
    fmt: ReturnType<typeof useFmtDate>
    people: readonly Person[]
    projects: readonly Project[]
    name:
    (p: Person | undefined) => string },
): FieldSpec {
  const { t, fmt, people, projects, name } = ctx
  if (kind === 'status') {
    return { options: STATUSES.filter(s => (task ? canMove(task.status, s, doneByAgent(task, people)) : s !== 'done' && s !== 'canceled')).map(s => ({ id: s, label: statusLabel(t, s), art: <StatusIcon status={s} /> })), value: task ? [task.status] : [], set: (id) => { onPatch({ status: id as Status }) }, searchable: false }
  }
  if (kind === 'prio') {
    return { options: ([1, 2, 3, 4, 0] as Prio[]).map(p => ({ id: `${p}`, label: prioLabel(t, p), art: <PrioIcon prio={p} /> })), value: task ? [`${task.prio}`] : [], set: (id) => { onPatch({ prio: Number(id) as Prio }) }, searchable: false }
  }
  if (kind === 'assignee') {
    return {
      options: [{ id: 'none', label: t('unassigned'), art: <Who id={null} size={16} /> }, ...people.map(p => ({ id: p.id, label: name(p), art: <Who id={p.id} size={16} /> }))],
      value: task ? [task.assignee ?? 'none'] : [], set: (id) => { onPatch({ assignee: id === 'none' ? null : id }) }, searchable: true, placeholder: t('assignTo'),
    }
  }
  if (kind === 'project') {
    return { options: projects.map(p => ({ id: p.id, label: p.name[0] })), value: task ? [task.project] : [], set: (id) => { onPatch({ project: id }) }, searchable: true, placeholder: t('moveToProject') }
  }
  const offsets = dueOffsets()
  const label: Record<'d0' | 'd1' | 'd5' | 'd7' | 'd14' | 'none', string> = { d0: t('today'), d1: t('tomorrow'), d5: t('nextMonday'), d7: t('inAWeek'), d14: t('inTwoWeeks'), none: t('noDueDate') }
  return {
    options: offsets.map(([id, offset]) => ({ id, label: label[id], icon: offset === null ? CalendarX : CalendarDays, ...(offset === null ? {} : { hint: fmt(offset, { month: 'short', day: 'numeric', weekday: 'short' }) }) })),
    value: task ? [task.due === null ? 'none' : offsets.find(entry => entry[1] === task.due)?.[0] ?? ''] : [],
    set: (id) => { onPatch({ due: offsets.find(entry => entry[0] === id)?.[1] ?? null }) }, searchable: false,
  }
}

function OpenObserver({
  open,
  onOpenChange,
}: {
  readonly open: boolean
  readonly onOpenChange?: ((open: boolean) => void) | undefined
}): null {
  const prev = useRef(false)
  useEffect(() => {
    if (prev.current === open) return
    prev.current = open
    onOpenChange?.(open)
  }, [open, onOpenChange])
  return null
}

/**
 * A trigger wired to a shared Picker for one task field; with no `task` nothing is pre-selected.
 * @returns the trigger and its picker.
 */
export function
FieldPop({ kind, task, onPatch, render, onOpenChange }: {
  kind: FieldKind
  task?: Task
  onPatch: (p: Partial<Task>) => void
  render: Trigger
  onOpenChange?: ((open: boolean) => void) | undefined
}) {
  const t = useT(); const fmt = useFmtDate(); const work = useWork(); const name = useName()
  if (kind === 'assignee') {
    return (
      <kit.PersonPicker
        presence
        people={work.people.map(person => personFace(person.id, person, name, work.locale))}
        value={task?.assignee ?? null}
        onChange={(nextId) => { onPatch({ assignee: nextId }) }}
        allowUnassigned
        unassignedLabel={t('unassigned')}
        searchPlaceholder={t('assignTo')}
        ariaLabel={t('assignee')}
        trigger={({ ref, onClick, open }) => (
          <>
            <OpenObserver open={open} onOpenChange={onOpenChange} />
            {render({ ref, open, toggle: onClick })}
          </>
        )}
      />
    )
  }
  const spec = fieldSpec(kind, task, onPatch, { t, fmt, people: work.people, projects: work.projects.filter(p => p.status === 'active'), name })
  return (
    <kit.Picker options={spec.options} value={spec.value} onChange={(v) => { spec.set(v[0] as string) }}
      searchable={spec.searchable} searchPlaceholder={spec.placeholder} width={220}
      trigger={({ ref, onClick, open }) => (
        <>
          <OpenObserver open={open} onOpenChange={onOpenChange} />
          {render({ ref, open, toggle: onClick })}
        </>
      )} />
  )
}

/** Tone of a due date: `late` before today, `today` today, else none. Finished tasks have none. */
export const dueTone = (due: number | null, status: Status): string => (due === null || status === 'done' || status === 'canceled' ? '' : due < 0 ? 'late' : due === 0 ? 'today' : '')

/**
 * Due date text: relative words near today, a short date otherwise.
 * @returns the formatter.
 */
export function useDueText(): (due: number | null) => string {
  const t = useT(); const fmt = useFmtDate()
  return due => (due === null ? '' : due === 0 ? t('today') : due === 1 ? t('tomorrow') : due === -1 ? t('yesterday') : fmt(due))
}
