/** Task creation sheet over Space's authorized create command. */
import { appLocale } from './format-locale.ts'
import { useId, useRef, useState } from 'react'
import { Button, Input, Sheet, IconAgentPresetOutlineRegular } from '@moonweaveai/cantilune-client-ui-primitives'
import { randomUUID } from '@moonweaveai/cantilune-util-crypto'
import { teamMembers } from '@moonweaveai/cantilune-space/types'
import { Avatar } from './SpaceConversationIdentity.tsx'
import { SpaceValuePicker } from './SpaceDocumentBlocks.tsx'
import type { SpaceTranslate } from './SpacePage.tsx'
import type { SpaceActions, SpaceScreen } from './store.ts'
import css from './SpaceWorkPages.module.css'

type Priority = '1' | '2' | '3' | '4'
const PRIORITIES = ['1', '2', '3', '4'] as const
const INBOX_DESTINATION = 'reserved:inbox'

/** @param now - current local calendar date. @param dueAt - current deadline, if any. @param t - Space translator.
 * @returns localized deadline choices including a task's current deadline outside the preset range. */
export function workDueOptions(now: Date, dueAt: string | null, t: SpaceTranslate) {
  const choices = [{ id: '', label: t('work.page.noDue'), icon: null }, ...[0, 1, 3, 7, 14, 30].map((days) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days)
    const id = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())).toISOString()
    const relative = days === 0 ? t('workbench.projectMap.today') : days === 1 ? t('work.page.tomorrow') : t('work.page.days', { count: days })
    return { id, label: `${relative} · ${date.toLocaleDateString(appLocale(), { month: 'short', day: 'numeric' })}`, icon: null }
  })]
  if (dueAt !== null && !choices.some(choice => choice.id === dueAt)) {
    choices.push({ id: dueAt, label: new Date(dueAt).toLocaleDateString(appLocale(), { dateStyle: 'medium', timeZone: 'UTC' }), icon: null })
  }
  return choices
}

/**
 * List the principals the Space accepts as a task assignee: active non-guest people, every readable active Space agent
 * that may own tasks, whether or not it belongs to a team or project, then every readable active directory agent.
 * @param snapshot - current authorized Space snapshot.
 * @returns assignable identities for the create form and the task detail.
 */
export function taskAssigneeCandidates(snapshot: NonNullable<SpaceScreen['snapshot']>) {
  const people = teamMembers(snapshot).flatMap(person => person.kind !== 'human' || person.permissions.role === 'guest' ? []
    : [{ id: person.id, kind: 'human' as const, name: person.name, avatar: person.avatar }])
  const agents = snapshot.agents.flatMap(agent => agent.status !== 'active' || !agent.mayOwnTasks ? []
    : [{ id: agent.id, kind: 'ai' as const, name: agent.name, avatar: agent.avatar }])
  const directory = (snapshot.directoryAgents ?? []).flatMap(agent => agent.status !== 'active' ? []
    : [{ id: agent.id, kind: 'ai' as const, name: agent.name, avatar: { kind: 'monogram' as const } }])
  return [...people, ...agents, ...directory]
}

/** @param props - authorized create targets, members, mutation callback and form feedback. @returns the task creation sheet. */
export function WorkTaskForm({ snapshot, actions, t, parentId, avatars, error, initialInbox, initialTitle, onClose, onCreated }: {
  snapshot: NonNullable<SpaceScreen['snapshot']>
  actions: Pick<SpaceActions, 'createTeamTask'>
  t: SpaceTranslate
  parentId: string | null
  avatars: SpaceScreen['avatars']
  error: string | null
  initialInbox: boolean
  initialTitle: string
  onClose: () => void
  onCreated: (id: string, title: string) => void
}) {
  const formId = useId()
  const request = useRef(randomUUID())
  const inFlight = useRef(false)
  const allowed = snapshot.creatableParentPageIds
  const inbox = snapshot.projects.find(project => project.purpose === 'inbox')
  const [title, setTitle] = useState(initialTitle)
  const [description, setDescription] = useState('')
  const [projectId, setProjectId] = useState(() => {
    if (snapshot.canCreateRoot && (initialInbox || parentId === inbox?.projectId)) return INBOX_DESTINATION
    if (parentId !== null && allowed.includes(parentId)) return parentId
    return snapshot.canCreateRoot ? '' : allowed[0] ?? ''
  })
  const [personId, setPersonId] = useState('')
  const [priority, setPriority] = useState<Priority>('2')
  const [due, setDue] = useState('')
  const [busy, setBusy] = useState(false)
  const [now] = useState(() => new Date())
  const members = taskAssigneeCandidates(snapshot)
  const inboxSelected = projectId === INBOX_DESTINATION
  const inboxTitle = inbox?.title ?? t('work.page.inboxProject')
  const eligible = projectId === '' || inboxSelected ? snapshot.canCreateRoot : allowed.includes(projectId)
  const projectOptions = [
    ...(snapshot.canCreateRoot ? [{ id: '', label: t('work.page.noProject'), icon: null },
      { id: INBOX_DESTINATION, label: inboxTitle, icon: null }] : []),
    ...snapshot.projects.filter(project => project.status === 'active' && allowed.includes(project.projectId)
      && (!snapshot.canCreateRoot || project.purpose !== 'inbox'))
      .map(project => ({ id: project.projectId, label: project.title, icon: null })),
    ...snapshot.pages.filter(page => page.lifecycle === 'active' && allowed.includes(page.id)
      && !snapshot.projects.some(project => project.projectId === page.id))
      .map(page => ({ id: page.id, label: page.title, icon: null })),
  ]
  if (projectId !== '' && !projectOptions.some(item => item.id === projectId)) {
    const page = snapshot.pages.find(item => item.id === projectId)
    if (page !== undefined) projectOptions.push({ id: page.id, label: page.title, icon: null })
  }
  const change = <T,>(write: (value: T) => void, value: T): void => {
    request.current = randomUUID()
    write(value)
  }
  const submit = async (): Promise<void> => {
    const normalized = title.trim()
    if (normalized === '' || !eligible || inFlight.current) return
    const selected = members.find(person => person.id === personId)
    if (personId !== '' && selected === undefined) return
    inFlight.current = true
    setBusy(true)
    try {
      const id = await actions.createTeamTask({
        title: normalized,
        description: description.trim(),
        parentId: inboxSelected ? null : projectId || null,
        ...(snapshot.projects.some(project => project.projectId === projectId) ? { projectId } : {}),
        ...(inboxSelected ? { inboxProjectTitle: inboxTitle } : {}),
        priority: Number(priority), dueAt: due || null, assignee: selected === undefined ? null : { id: selected.id, kind: selected.kind },
      }, request.current)
      if (id !== null) onCreated(id, normalized)
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  return <Sheet open title={t('work.page.newTask')} description={t('work.page.taskCreateHint')} closeLabel={t('reference.close')}
    className={css.taskFormSheet ?? ''} contentClassName={css.sheetBody ?? ''} onClose={() => { if (!inFlight.current) onClose() }}
    footer={<><Button variant="ghost" onClick={onClose} disabled={busy}>{t('confirm.cancel')}</Button>
      <Button variant="primary" form={formId} type="submit" disabled={busy || title.trim() === '' || !eligible}>{t('work.page.createTask')}</Button></>}>
    <form id={formId} className={css.taskForm} onSubmit={(event) => { event.preventDefault(); void submit() }}>
      <label><span>{t('work.page.taskTitle')} <span aria-hidden="true" className={css.required}>*</span></span>
        <Input data-modal-autofocus disabled={busy} required value={title} maxLength={200}
          placeholder={t('work.page.taskTitlePlaceholder')} onChange={(event) => { change(setTitle, event.target.value) }} />
      </label>
      <label>{t('work.page.taskDescription')}
        <textarea disabled={busy} className={css.descriptionInput} value={description} rows={4} maxLength={8000}
          onChange={(event) => { change(setDescription, event.target.value) }} />
        <small>{t('work.page.taskDescriptionHint')}</small>
      </label>
      <div className={css.formColumns}>
        <div><span>{t('workbench.projects')}</span><SpaceValuePicker t={t} label={t('workbench.projects')} value={projectId} options={projectOptions}
          locked={busy} onSelect={(value) => { change(setProjectId, value) }} /></div>
        <div><span>{t('task.priority')}</span><SpaceValuePicker<Priority> t={t} label={t('task.priority')} value={priority} locked={busy}
          options={PRIORITIES.map(id => ({ id, label: t(`work.page.priority.${id}`), icon: null }))}
          onSelect={(value) => { change(setPriority, value) }} /></div>
      </div>
      <div className={css.assigneeField}><span>{t('task.assignee')}</span>
        <SpaceValuePicker t={t} label={t('task.assignee')} value={personId} locked={busy}
          options={[{ id: '', label: t('work.page.unassigned'), icon: null }, ...members.map(person => ({
            id: person.id, label: person.name,
            icon: person.kind === 'ai' ? <IconAgentPresetOutlineRegular size={15} /> : <Avatar kind="human" avatar={person.avatar} name={person.name}
              src={person.avatar.kind === 'image' ? avatars[person.avatar.blobId] : undefined} />,
          }))]} onSelect={(value) => { change(setPersonId, value) }} />
        <small>{t('work.page.taskAssigneeHint')}</small>
      </div>
      <div className={css.dueField}><span>{t('work.page.due')}</span><SpaceValuePicker t={t} label={t('work.page.due')} value={due} locked={busy}
        options={workDueOptions(now, null, t)} onSelect={(value) => { change(setDue, value) }} /></div>
      {error === null ? null : <p role="alert">{error}</p>}
    </form>
  </Sheet>
}
