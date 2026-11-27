/** Creation sheet for a durable logical project and its optional planning kickoff. */
import { useId, useRef, useState } from 'react'
import { Button, ConflictNotice, Input, Sheet, Switch } from '@moonweaveai/dsh-client-ui-primitives'
import { randomUUID } from '@moonweaveai/dsh-util-crypto'
import { teamMembers, type ProjectApplyRequest, type ProjectObjectiveId, type ProjectOverview, type ProjectTeamId } from '@moonweaveai/dsh-space/types'
import type { SpaceInjected } from './index.ts'
import type { ProjectLinkReader } from './project-links.ts'
import { SpaceProjectLinks, useProjectLinks } from './SpaceProjectLinks.tsx'
import type { SpaceScreen } from './store.ts'
import css from './SpaceTeamWorkbench.module.css'
import pageCss from './SpaceWorkPages.module.css'

/**
 * Supply the project fields, bind an existing mount, and hand the committed project back to Work.
 * @param props - authorized members and mounts, project actions, and scoped dismissal and completion callbacks.
 * @returns the creation sheet.
 */
export function SpaceProjectForm({ snapshot, actorId, actions, t, error, planningAvailable, loadProjectLinks, linksIdentity,
  onClose, onCreated }: {
  loadProjectLinks?: ProjectLinkReader | undefined
  linksIdentity: string
  snapshot: NonNullable<SpaceScreen['snapshot']>
  actorId: string
  actions: Pick<SpaceInjected['actions'], 'applyTeamProject' | 'refresh'>
  t: SpaceInjected['t']
  error: string | null
  planningAvailable: boolean
  onClose: () => void
  onCreated: (project: ProjectOverview, agentId: string | null) => void
}) {
  const people = teamMembers(snapshot).filter(member => member.status === 'active')
  const humans = people.filter(member => member.kind === 'human')
  // Project agent bindings name Space agent records.
  const agents = people.filter(member => member.kind === 'ai' && member.directory !== true)
  const projectLead = humans.find(member => member.id === actorId)?.id
    ?? (actorId === 'owner' ? humans.find(member => member.permissions.role === 'owner')?.id : undefined)
  const [title, setTitle] = useState('')
  const [touched, setTouched] = useState(false)
  const titleError = useId()
  const invalidTitle = touched && title.trim() === ''
  const [goal, setGoal] = useState('')
  const [lead, setLead] = useState<string | null>(null)
  const [members, setMembers] = useState<readonly string[]>([])
  const [mountId, setMountId] = useState('')
  const { links, retry: retryLinks } = useProjectLinks(loadProjectLinks, linksIdentity)
  const [teamId, setTeamId] = useState<ProjectTeamId | null>(null)
  const [objectiveIds, setObjectiveIds] = useState<readonly ProjectObjectiveId[]>([])
  const [planner, setPlanner] = useState('')
  const [autoPlan, setAutoPlan] = useState(true)
  const [pending, setPending] = useState(false)
  const [created, setCreated] = useState<ProjectOverview | null>(null)
  const [failedRevision, setFailedRevision] = useState<number | null>(null)
  const request = useRef({ create: randomUUID(), resource: randomUUID() })
  const binding = useRef<(Omit<ProjectApplyRequest, 'actorId'> & { readonly expectedRevision: number }) | null>(null)
  const submitting = useRef(false)
  const activePlanner = agents.find(agent => agent.id === planner) ?? agents[0]
  const selectedPlanner = autoPlan && planningAvailable ? activePlanner?.id ?? null : null
  const leadId = lead ?? projectLead ?? ''
  const mount = snapshot.mounts.find(mount => mount.status === 'active' && mount.id === mountId)
  const latestProject = created === null ? undefined : snapshot.projects.find(project => project.projectId === created.projectId)
  const alreadyLinked = latestProject?.resourceRefs.some(resource => resource.type === 'mount' && resource.objectId === mountId) === true
  const targetUnavailable = failedRevision !== null && (latestProject === undefined || latestProject.status !== 'active')
  const conflict = !targetUnavailable && failedRevision !== null && latestProject !== undefined
    && latestProject.revision !== failedRevision && !alreadyLinked
  const form = useRef<HTMLFormElement>(null)
  const change = (): void => { request.current.create = randomUUID() }
  const submit = async (confirmLatest = false): Promise<void> => {
    if (submitting.current || title.trim() === '' || (conflict && !confirmLatest)) return
    submitting.current = true
    setPending(true)
    try {
      if (created !== null && latestProject === undefined) return
      const project = latestProject ?? await actions.applyTeamProject({
        spaceId: snapshot.space.id, action: 'create', requestId: request.current.create,
        project: { title: title.trim(), description: goal.trim(), leadPersonId: leadId || null,
          memberPersonIds: humans.filter(member => member.id !== leadId && members.includes(member.id)).map(member => member.id),
          agentBindings: agents.filter(member => members.includes(member.id) || member.id === selectedPlanner)
            .map(member => ({ agentId: member.id, role: member.responsibility })),
          ...(teamId === null ? {} : { teamId }), ...(objectiveIds.length === 0 ? {} : { objectiveIds }) },
      })
      if (project === null) return
      setCreated(project)
      if (mountId === '' || alreadyLinked) {
        onCreated(project, selectedPlanner)
        return
      }
      if (mount === undefined || project.status !== 'active') {
        setFailedRevision(project.revision)
        return
      }
      const attempt = binding.current?.expectedRevision === project.revision ? binding.current : {
        spaceId: project.spaceId, projectId: project.projectId, action: 'bind_resource' as const, expectedRevision: project.revision,
        requestId: randomUUID(), resource: { id: request.current.resource, type: 'mount' as const, objectId: mount.id,
          label: mount.label ?? mount.directoryWorkspaceId, version: null },
      }
      binding.current = attempt
      const bound = await actions.applyTeamProject(attempt)
      if (bound === null) {
        setFailedRevision(attempt.expectedRevision)
        await actions.refresh()
        return
      }
      onCreated(bound, selectedPlanner)
    } finally {
      submitting.current = false
      setPending(false)
    }
  }
  const close = (): void => {
    if (pending) return
    if (created === null || targetUnavailable) onClose()
    else onCreated(latestProject ?? created, selectedPlanner)
  }
  return <Sheet open title={t('workbench.newProject')} description={t('work.project.createDescription')}
    className={pageCss.taskFormSheet ?? ''} contentClassName={pageCss.sheetBody ?? ''}
    closeLabel={t('reference.close')} onClose={close} footer={<>
      <Button variant="ghost" disabled={pending} onClick={close}>{t(created === null ? 'confirm.cancel' : 'reference.close')}</Button>
      {conflict ? null : <Button variant="primary" disabled={pending || title.trim() === '' || targetUnavailable || (created !== null && latestProject === undefined)}
        onClick={() => { form.current?.requestSubmit() }}>{t(failedRevision === null ? 'work.project.createAction' : 'editor.retry')}</Button>}
    </>}>
    <form ref={form} className={css.form} onSubmit={(event) => { event.preventDefault(); void submit() }}>
      <fieldset className={`${css.projectFormFields ?? ''} ${pageCss.taskForm ?? ''}`} disabled={pending || created !== null}>
        <label><span>{t('workbench.projectTitle')} <span aria-hidden="true" className={pageCss.required}>*</span></span>
          <Input data-modal-autofocus required value={title} maxLength={200}
            placeholder={t('work.project.titlePlaceholder')}
            aria-invalid={invalidTitle || undefined} aria-describedby={invalidTitle ? titleError : undefined}
            onBlur={() => { setTouched(true) }} onChange={(event) => { setTitle(event.target.value); change() }} />
          {!invalidTitle ? null : <span id={titleError} className={css.notice}>{t('workbench.titleRequired')}</span>}
        </label>
        <label>{t('workbench.projectGoal')}<textarea className={pageCss.descriptionInput} rows={3} value={goal} maxLength={8000}
          aria-label={t('workbench.projectGoal')}
          onChange={(event) => { setGoal(event.target.value); change() }} /><small>{t('work.project.goalHint')}</small></label>
        <label>{t('workbench.lead')}<select value={leadId} onChange={(event) => { setLead(event.target.value); change() }}>
          <option value="">{t('workbench.noLead')}</option>
          {humans.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
        </select></label>
        {people.length === 0 ? null : <div className={pageCss.projectMembers}>
          <span>{t('workbench.peopleAgents')}</span>
          <details><summary>{members.length === 0 ? t('work.project.addMembers')
            : people.filter(member => members.includes(member.id)).map(member => member.name).join(', ')}</summary>
          {people.filter(member => member.id !== leadId).map(member => <label className={css.checkbox} key={member.id}>
            <input type="checkbox" checked={members.includes(member.id) || selectedPlanner === member.id}
              disabled={selectedPlanner === member.id} onChange={(event) => {
                setMembers(event.target.checked ? [...members, member.id] : members.filter(id => id !== member.id))
                change()
              }} />{member.name}
          </label>)}
          </details>
          <small>{t('work.project.membersHint')}</small>
        </div>}
        <SpaceProjectLinks links={links} retry={retryLinks} teamId={teamId} objectiveIds={objectiveIds} disabled={false} t={t}
          onChange={(patch) => {
            if (patch.teamId !== undefined) setTeamId(patch.teamId)
            if (patch.objectiveIds !== undefined) setObjectiveIds(patch.objectiveIds)
            change()
          }} />
        <label>{t('work.project.folder')}<select aria-label={t('work.project.folder')} value={mountId}
          onChange={(event) => { setMountId(event.target.value) }}>
          <option value="">{t('work.project.noFolder')}</option>
          {snapshot.mounts.filter(mount => mount.status === 'active').map(mount => <option value={mount.id} key={mount.id}>
            {mount.label ?? mount.directoryWorkspaceId}
          </option>)}
        </select><small>{t('work.project.folderHint')}</small></label>
        {!planningAvailable || activePlanner === undefined ? null : <>
          <div className={pageCss.projectPlanSwitch}>
            <span>{t('work.project.autoPlan')}<small>{t('work.project.autoPlanHint')}</small></span>
            <Switch checked={autoPlan} label={t('work.project.autoPlan')} onChange={(value) => { setAutoPlan(value); change() }} />
          </div>
          {!autoPlan ? null : <label>{t('work.project.planner')}<select value={activePlanner.id}
            onChange={(event) => { setPlanner(event.target.value); change() }}>
            {agents.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
          </select></label>}
        </>}
      </fieldset>
      {conflict ? <ConflictNotice title={t('work.project.attachConflict')}
        body={t('work.project.attachConflictBody', { title: latestProject.title, revision: latestProject.revision })}
        reloadLabel={t('editor.retry')} keepLabel={t('work.project.attachLatest')}
        onReload={() => { if (!submitting.current) void actions.refresh() }}
        onKeepMine={() => { void submit(true) }} />
        : error === null && failedRevision === null ? null : <p className={css.notice} role="alert">
          {failedRevision === null ? error : t(targetUnavailable ? 'work.project.attachUnavailable' : 'work.project.attachFailed')}</p>}
      <button type="submit" hidden />
    </form>
  </Sheet>
}
