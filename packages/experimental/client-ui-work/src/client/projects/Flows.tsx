/** Task and project flows: the create dialogs, the delete confirmation, and the task context menu. */

import { useState, type ReactNode } from 'react'
import { CalendarDays, TriangleAlert } from 'lucide-react'
import { ConfirmDialog, CreateDialog, PropertyPill, type DiscardLabels } from '@moonweaveai/orsus-client-ui-primitives'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { Translate } from '../locales.ts'
import { FieldPop, fieldSpec, prioLabel, statusLabel, type FieldKind } from './cells.tsx'
import { LabelPicker } from './Labels.tsx'
import { PrioIcon, projectIcon, StatusIcon, Who } from './parts.tsx'
import { useFmtDate, useName, usePersonOf, useT, useWork, type Person, type Task, type TaskDef } from './model.tsx'
import { G } from './icons.tsx'
import css from './projects.module.css'

const { cx } = kit

/**
 * Labels of the "discard unsaved changes" confirmation.
 * @param t - page translator.
 * @returns the labels.
 */
export const discardLabels = (t: Translate): DiscardLabels => ({ title: t('discardUnsavedChanges'), body: t('closingNowDropsWhatYou'), confirm: t('discard'), cancel: t('keepEditing') })

const draftTask = (project: string): Task => ({ id: 'new', title: ['', ''], status: 'todo', prio: 0, assignee: null, project, labels: [], start: null, due: null, created: 0 })

/**
 * Full new-task form: title (required), description, properties and labels.
 * @param props.onCreate - receives the title, fields and whether to keep the dialog open.
 * @param props.onClose - closes the dialog.
 * @param props.showError - starts with the empty-title error.
 * @param props.preset - fields to start with.
 * @returns the dialog.
 */
export function
NewTaskDialog({ onCreate, onClose, showError, preset }:
{ onCreate: (title: string, def: TaskDef, more: boolean) => void; onClose: () => void; showError?: boolean; preset?: Partial<Task> }) {
  const t = useT(); const name = useName(); const work = useWork(); const fmt = useFmtDate(); const personOf = usePersonOf()
  const projects = work.projects.filter(x => x.status === 'active')
  const [edits, setEdits] = useState<Partial<Task>>({ ...preset })
  // The projects can load after the dialog opened; the first one stays the default until a project is chosen.
  const d: Task = { ...draftTask(projects[0]?.id ?? ''), ...edits }
  const [title, setTitle] = useState('')
  const [desc, setDesc] = useState('')
  const [err, setErr] = useState(showError === true)
  const [more, setMore] = useState(false)
  const [dupOk, setDupOk] = useState(false)
  const patch = (p: Partial<Task>) => { setEdits(x => ({ ...x, ...p })) }
  const dupe = title.trim() !== '' && work.tasks.some(x => x.project === d.project && x.title[0].toLowerCase() === title.trim().toLowerCase())
  const submit = () => {
    if (title.trim() === '') { setErr(true); return }
    if (dupe && !dupOk) { setDupOk(true); return }
    const activeProject = d.project.trim()
    onCreate(title.trim(), { ...(activeProject === '' ? {} : { project: activeProject }), status: d.status, prio: d.prio, assignee: d.assignee, labels: d.labels, due: d.due, ...(desc === '' ? {} : { desc: [desc, desc] as [string, string] }) }, more)
    if (more) { setTitle(''); setDesc(''); setErr(false) } else onClose()
  }
  const person = personOf(d.assignee)
  const project = projects.find(x => x.id === d.project)
  const pill = (kind: FieldKind, icon: ReactNode, value: ReactNode, label: string, placeholder?: string) => (
    <FieldPop kind={kind} task={d} onPatch={patch}
      render={({ ref, toggle, open }) => <PropertyPill ref={ref} {...(value === '' ? {} : { icon })} label={label}
        {...(placeholder === undefined ? {} : { placeholder })} {...(value === '' ? { variant: 'add' as const } : {})} aria-expanded={open} onClick={toggle}>{value}</PropertyPill>} />
  )
  const names = d.labels.map(k => work.labels.find(y => y.id === k)?.name[0]).filter(Boolean).join(', ')
  return (
    <CreateDialog heading={t('newTask')} dirty={title !== '' || desc !== ''} discard={discardLabels(t)} cancelLabel={t('cancel')} closeLabel={t('close')} onClose={onClose}
      context={<FieldPop kind="project" task={d} onPatch={patch} render={({ ref, toggle, open }) => <PropertyPill ref={ref} icon={<kit.I icon={projectIcon(d.project)} size={14} />} label={t('project')} placeholder={t('inboxProject')} chevron aria-expanded={open} onClick={toggle}>{project?.name[0] ?? ''}</PropertyPill>} />}
      title={title} onTitle={(v) => { setTitle(v); setErr(false); setDupOk(false) }} titlePlaceholder={t('taskTitle')} {...(err ? { titleError: t('giveTheTaskATitle') } : {})}
      desc={desc} onDesc={setDesc} descPlaceholder={t('addADescriptionAnAgent')}
      more={more} onMore={setMore} moreLabel={t('createMore')} createLabel={t('createTask')} onCreate={submit}
      pills={<>
        {pill('status', <StatusIcon status={d.status} />, statusLabel(t, d.status), t('status'))}
        {pill('prio', <PrioIcon prio={d.prio} />, d.prio === 0 ? '' : prioLabel(t, d.prio), t('priority'), t('priority'))}
        {pill('assignee', <Who id={d.assignee} size={16} />, person === undefined ? '' : name(person), t('assignee'), t('unassigned'))}
        {pill('due', <CalendarDays size={14} />, d.due === null ? '' : fmt(d.due), t('dueDate'), t('dueDate'))}
        <LabelPicker value={d.labels} onChange={(v) => { patch({ labels: v }) }}
          trigger={({ ref, onClick, open }) => <PropertyPill ref={ref} {...(names === '' ? { variant: 'add' as const } : {})} label={t('labels')} placeholder={t('labels')} aria-expanded={open} onClick={onClick}>{names}</PropertyPill>} />
      </>}>
      {dupe && <div className={css['banner']} data-v="warning" role="status"><TriangleAlert size={16} />{dupOk ? t('confirmOnceThisProjectAlready') : t('thisProjectAlreadyHasA')}</div>}
      {person?.kind === 'agent' && <p className={cx(css['t-caption'], css['c3'])} style={{ margin: 0 }}>{t('p1StartsOnlyAfterYou', { p1: name(person) })}</p>}
    </CreateDialog>
  )
}

/** Fields of a new project. */
export interface NewProject { name: string; lead: string | null; members: string[]; description?: string }

/**
 * New project form: unique name, lead and team members.
 * @param props.onCreate - receives the project fields.
 * @param props.onClose - closes the dialog.
 * @returns the dialog.
 */
export function NewProjectDialog({ onCreate, onClose }: { onCreate: (p: NewProject) => void; onClose: () => void }) {
  const t = useT(); const name = useName(); const work = useWork(); const personOf = usePersonOf()
  const me = work.actor
  const [title, setTitle] = useState('')
  const [lead, setLead] = useState<string | null>(me)
  const [team, setTeam] = useState<string[]>([me])
  const [touched, setTouched] = useState(false)
  const [desc, setDesc] = useState('')
  const dupe = work.projects.some(x => x.name[0].toLowerCase() === title.trim().toLowerCase())
  const bad = touched && (title.trim() === '' || dupe)
  const submit = () => {
    setTouched(true)
    if (title.trim() === '' || dupe) return
    const validTeam = team.filter((id): id is string => typeof id === 'string' && id.trim() !== '')
    const members = [...new Set([...(lead === null ? [] : [lead]), ...validTeam])]
    onCreate({ name: title.trim(), lead, members, ...(desc.trim() === '' ? {} : { description: desc.trim() }) })
    onClose()
  }
  const people = work.people.some(x => x.id === me) ? work.people :
    [personOf(me), ...work.people].filter((x): x is Person => x !== undefined)
  const pickerPeople = people.map(x => ({
    id: x.id,
    name: name(x),
    kind: x.kind,
    ...(x.avatar === undefined ? {} : { avatar: x.avatar }),
  }))
  return (
    <CreateDialog heading={t('newProject')} dirty={title !== '' || desc !== ''} discard={discardLabels(t)} cancelLabel={t('cancel')} closeLabel={t('close')} onClose={onClose} size="md"
      title={title} onTitle={(v) => { setTitle(v); setTouched(true) }} titlePlaceholder={t('projectNameForExampleCustomer')}
      {...(bad ? { titleError: title.trim() === '' ? t('aProjectNeedsAName') : t('aProjectWithThisNameExists') } : {})}
      desc={desc} onDesc={setDesc} descPlaceholder={t('addADescriptionWhatThe')} createLabel={t('createProject')} onCreate={submit} disabled={title.trim() === ''}
      pills={<>
        <kit.PersonPicker
          presence
          people={pickerPeople}
          value={lead}
          onChange={setLead}
          allowUnassigned
          unassignedLabel={t('unassigned')}
          ariaLabel={t('lead')}
          trigger={({ ref, onClick, open }) => <PropertyPill ref={ref} icon={<Who id={lead} size={16} />} label={t('lead')} placeholder={t('unassigned')} aria-expanded={open} onClick={onClick}>{lead === null ? '' : name(personOf(lead))}</PropertyPill>}
        />
        <kit.PersonPicker
          presence
          people={pickerPeople}
          multiple
          value={team}
          onChange={setTeam}
          ariaLabel={t('team')}
          trigger={({ ref, onClick, open }) => <PropertyPill ref={ref} {...(team.length === 0 ? { variant: 'add' as const } : {})} label={t('team')} placeholder={t('team')} aria-expanded={open} onClick={onClick}>{team.length > 0 ? t(team.length === 1 ? 'p1Members.one' : 'p1Members', { p1: team.length }) : ''}</PropertyPill>}
        />
      </>}>
    </CreateDialog>
  )
}

/** The Labels submenu both task menus offer, with the label manager when the page has one. */
function labelsEntry(
  task: Task,
  labels: readonly { id: string; name: [string, string] }[],
  t: Translate,
  patch: (change: { labels: string[] }) => void,
  manageLabels: (() => void) | undefined,
): kit.MenuEntry {
  return {
    type: 'submenu', id: 'labels', label: t('labels'), icon: G.tag,
    items: [
      ...labels.map((x): kit.MenuEntry => ({
        id: x.id, label: x.name[0], checked: task.labels.includes(x.id),
        onSelect: () => { patch({ labels: task.labels.includes(x.id) ? task.labels.filter(y => y !== x.id) : [...task.labels, x.id] }) },
      })),
      ...(manageLabels === undefined ? [] : [{ type: 'sep' } as const, { id: 'manage', label: t('manageLabels'), onSelect: manageLabels }]),
    ],
  }
}

/** The closing entries both task menus end with: duplicate, cancel while open, archive once done, and delete. */
function lifecycleEntries(
  task: Task,
  ops: {
    readonly dup: () => void
    readonly del: () => void
    readonly cancel?: (() => void) | undefined
    readonly archive?: (() => void) | undefined
  },
  t: Translate,
): kit.MenuEntry[] {
  return [
    { id: 'dup', label: t('duplicate'), icon: G.copy, onSelect: ops.dup },
    ...(task.status !== 'canceled' && task.status !== 'done' && ops.cancel !== undefined
      ? [{ id: 'cancel', label: t('cancelTask2'), icon: G.ban, onSelect: ops.cancel }]
      : []),
    ...(task.status === 'done' && ops.archive !== undefined
      ? [{ id: 'archive', label: t('archive'), icon: G.archive, onSelect: ops.archive }]
      : []),
    { id: 'del', label: t('delete2'), icon: G.trash, danger: true, shortcut: '⌫', onSelect: ops.del },
  ]
}

/** Handlers of the task context menu. */
export interface TaskMenuOps
{ patch: (p: Partial<Task>) => void
  open: () => void
  run: () => void
  del: () => void
  dup: () => void
  cancel?: () => void
  archive?:
  () => void
  manageLabels?: () => void }

/**
 * Entries of the task row/context menu; property rows are submenus built from the same specs as the inline pickers.
 * @param task - target task.
 * @param ops - handlers.
 * @param ctx - translator, formatter, people, projects, labels and name helper.
 * @returns the menu entries.
 */
export function taskRowMenuItems(
  task: Task,
  ops: TaskMenuOps,
  ctx: Parameters<typeof fieldSpec>[3] & {
    labels: readonly { id: string; name: [string, string] }[]
    personOf: (id: string | null) => Person | undefined
    canRun?: boolean | undefined
  },
): kit.MenuEntry[] {
  const { t } = ctx
  const isAgent = ctx.personOf(task.assignee)?.kind === 'agent'
  const field = (kind: FieldKind, label: string, icon: kit.LabIcon): kit.MenuEntry => {
    const spec = fieldSpec(kind, task, ops.patch, ctx)
    return { type: 'submenu', id: kind, label, icon, items: spec.options.map(o => ({ id: o.id, label: o.label, checked: spec.value.includes(o.id), role: 'menuitemradio', onSelect: () => { spec.set(o.id) } })) }
  }
  return [
    { type: 'label', label: `${task.id} · ${task.title[0]}` },
    { id: 'open', label: t('openDetails'), icon: G.external, shortcut: '↵', onSelect: ops.open },
    ...(isAgent && task.status !== 'done' && task.status !== 'canceled' && ctx.canRun !== false
      ? [{ id: 'run', label: t('startAgentRun'), icon: G.play, onSelect: ops.run }]
      : []),
    { type: 'sep' },
    field('status', t('status'), G.circleDot), field('assignee', t('assignee'), G.user), field('prio', t('priority'), G.flag), field('due', t('dueDate'), G.calendarDays), field('project', t('project'), G.folder),
    labelsEntry(task, ctx.labels, t, ops.patch, ops.manageLabels),
    { type: 'sep' },
    { id: 'link', label: t('copyLink'), icon: G.link, shortcut: '⌘L', onSelect: () => { void navigator.clipboard.writeText(task.id) } },
    ...lifecycleEntries(task, ops, t),
  ]
}

/** Alias of {@link taskRowMenuItems} preserved for row and context menu callers. */
export const taskMenuItems = taskRowMenuItems

/** Handlers of the task detail drawer more menu (non-inline lifecycle actions only). */
export interface TaskDrawerMenuOps {
  /** Changes the task's labels from the Labels submenu. */
  readonly patch: (change: { labels: string[] }) => void
  readonly manageLabels?: (() => void) | undefined
  readonly dup: () => void
  readonly del: () => void
  readonly cancel?: (() => void) | undefined
  readonly archive?: (() => void) | undefined
  readonly onCopy?: (() => void) | undefined
}

/**
 * Entries of the task detail drawer more menu: labels, link, duplicate and the lifecycle actions. The other
 * properties are edited inline and a run starts from the drawer's run card.
 * @param task - target task.
 * @param ops - action handlers.
 * @param ctx - translator, person resolver and the labels to offer.
 * @returns the drawer menu entries.
 */
export function taskDrawerMenuItems(
  task: Task,
  ops: TaskDrawerMenuOps,
  ctx: {
    readonly t: Translate
    readonly personOf: (id: string | null) => Person | undefined
    readonly labels: readonly { id: string; name: [string, string] }[]
  },
): kit.MenuEntry[] {
  const { t } = ctx
  const { patch, manageLabels } = ops
  const link = (): void => {
    void navigator.clipboard.writeText(`#/projects/${task.id}`)
    ops.onCopy?.()
  }
  return [
    labelsEntry(task, ctx.labels, t, patch, manageLabels),
    { type: 'sep' },
    { id: 'link', label: t('copyLink'), icon: G.link, shortcut: '⌘L', onSelect: link },
    ...lifecycleEntries(task, ops, t),
  ]
}

/**
 * Delete confirmation that states what goes with the task; bindings the Host reports are confirmed afterwards.
 * @param props.tasks - tasks to delete.
 * @param props.onConfirm - runs the delete.
 * @param props.onClose - closes the dialog.
 * @returns the dialog.
 */
export function DeleteTaskDialog({ tasks, onConfirm, onClose }: { tasks: readonly Task[]; onConfirm: () => void; onClose: () => void }) {
  const t = useT(); const work = useWork()
  const one = tasks[0]
  if (one === undefined) return null
  const ids = tasks.map(x => x.id)
  const subs = tasks.reduce((n, x) => n + (x.subs?.length ?? 0), 0)
  const blocks = work.tasks.filter(x => !ids.includes(x.id) && (x.blockedBy ?? []).some(b => ids.includes(b)))
  return (
    <ConfirmDialog title={tasks.length === 1 ? t('deleteP1', { p1: one.id }) : t('deleteP1Tasks', { p1: tasks.length })} confirmLabel={t('delete')} cancelLabel={t('cancel')} closeLabel={t('close')} onClose={onClose} onConfirm={() => { onConfirm(); onClose() }}>
      <div className={css['col']} style={{ gap: 12 }}>
        <p style={{ margin: 0 }}>{tasks.length === 1 ? `“${one.title[0]}”` : ids.join(', ')}{t('itIsRemovedFromTheList')}</p>
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {subs > 0 && <li>{t('itsP1SubTasksAreDeleted', { p1: subs })}</li>}
          {blocks.length > 0 && <li style={{ color: 'var(--dsw-warn-fg)' }}>{t('p1BlockedByIt', { p1: blocks.map(x => x.id).join(', ') })}</li>}
        </ul>
      </div>
    </ConfirmDialog>
  )
}
