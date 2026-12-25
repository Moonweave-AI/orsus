/** Project links and prerequisite relations of Work tasks. */
import { useState } from 'react'
import { Select, Button, StateDot } from '@moonweaveai/orsus-client-ui-primitives'
import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import { teamTasks } from '@moonweaveai/orsus-space/types'
import type { TeamTask } from '@moonweaveai/orsus-space/types'
import type { SpaceInjected } from './index.ts'
import type { SpaceScreen } from './store.ts'
import css from './SpaceTeamWorkbench.module.css'
import pageCss from './SpaceWorkPages.module.css'

type Snapshot = NonNullable<SpaceScreen['snapshot']>

/**
 * Edit a task's projects, primary project and prerequisite tasks in place.
 * @param props - the authorized snapshot, task and relation command.
 * @returns the association section.
 */
export function TaskAssociations({ task, snapshot, actions, t }: Pick<SpaceInjected, 't' | 'actions'> & { task: TeamTask; snapshot: Snapshot }) {
  const relations = snapshot.taskRelations.find(item => item.taskPageId === task.id)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const projectIds = relations?.projectIds ?? []
  const dependencyTaskIds = relations?.dependencyTaskIds ?? []
  const [editing, setEditing] = useState(false)
  const editable = snapshot.creatableParentPageIds.includes(task.id)
  const save = (patch: { projectIds?: readonly string[]
    primaryProjectId?: string | null
    dependencyTaskIds?: readonly string[] }): void => {
    setPending(true); setError(null)
    void actions.relateTeamTask({ taskPageId: task.id, requestId: randomUUID(), expectedRevision: relations?.revision ?? 0, ...patch })
      .then((success) => { if (!success) setError(t('teams.saveFailed')) }).finally(() => { setPending(false) })
  }
  return <section className={pageCss.peekAssociations} aria-label={t('workbench.relatedTasks')}>
    <div className={css.sectionHeading}>
      <h2>{t('workbench.relatedTasks')}</h2>
      <Button size="sm" variant="ghost" onClick={() => { setEditing(value => !value) }}>{t('workbench.projectSettings')}</Button></div>
    <p className={css.secondary}>{projectIds.map(id => snapshot.projects.find(project => project.projectId === id)?.title).filter(Boolean).join(' · ') || t('workbench.noPrimary')}</p>
    <WorkDependencyGroups snapshot={snapshot} taskIds={[task.id]} t={t} />
    {!editing ? null : <div className={css.form}><p className={css.secondary}>{t('workbench.associationsHint')}</p>
      <fieldset disabled={!editable || pending}>
        <legend>{t('workbench.taskProjects')}</legend>{snapshot.projects.filter(project => project.status === 'active').map(project => <label className={css.checkbox} key={project.projectId}>
          <input type="checkbox" checked={projectIds.includes(project.projectId)} onChange={(event) => { const ids = event.target.checked ? [...projectIds, project.projectId]
            : projectIds.filter(id => id !== project.projectId)
          save({ projectIds: ids, ...(relations?.primaryProjectId === project.projectId && !event.target.checked
            ? { primaryProjectId: null } : {}) }) }} />{project.title}</label>)}</fieldset>
      <label>{t('workbench.primaryProject')}<Select ariaLabel={t('workbench.primaryProject')} placeholder={t('workbench.primaryProject')} value={relations?.primaryProjectId ?? ''} disabled={!editable || pending}
        options={[{ id: '', label: t('workbench.noPrimary') },
          ...snapshot.projects.filter(project => projectIds.includes(project.projectId))
            .map(project => ({ id: project.projectId, label: project.title }))]}
        onChange={(primaryProjectId) => { save({ primaryProjectId: primaryProjectId || null }) }} />
      </label>
      <fieldset disabled={!editable || pending}>
        <legend>{t('workbench.dependencies')}</legend>{snapshot.pages.filter(page => page.kind === 'task' && page.lifecycle === 'active' && page.id !== task.id).map(page =>
          <label className={css.checkbox} key={page.id}>
            <input type="checkbox" checked={dependencyTaskIds.includes(page.id)} onChange={(event) => {
              save({ dependencyTaskIds: event.target.checked ? [...dependencyTaskIds, page.id]
                : dependencyTaskIds.filter(id => id !== page.id) })
            }} />{page.title}</label>)}</fieldset></div>}
    {error === null ? null : <p className={css.notice} role="alert">{error}</p>}
  </section>
}

/**
 * Group the prerequisites of the given tasks by their current status.
 * @param props - the authorized snapshot, dependent task identities and optional task opener.
 * @returns the grouped prerequisites, or nothing without prerequisites.
 */
export function WorkDependencyGroups({ snapshot, taskIds, t, onTask }: Pick<SpaceInjected, 't'> & {
  snapshot: Snapshot
  taskIds: readonly string[]
  onTask?: (id: string) => void
}) {
  const targets = new Set(taskIds)
  const dependencies = new Set(snapshot.taskRelations.filter(relation => targets.has(relation.taskPageId))
    .flatMap(relation => relation.dependencies.map(dependency => dependency.taskId)))
  if (dependencies.size === 0) return null
  const visible = teamTasks(snapshot, new Date().toISOString(), true).filter(task => dependencies.has(task.id))
  const groups = new Map<TeamTask['status'], TeamTask[]>()
  for (const task of visible) {
    const group = groups.get(task.status)
    if (group === undefined) groups.set(task.status, [task])
    else group.push(task)
  }
  return <section className={pageCss.dependencyGroups} aria-label={t('workbench.dependencies')}>
    <h2>{t('workbench.dependencies')}</h2>
    {Array.from(groups, ([status, items]) => {
      const state = status === 'done' ? 'done' : status === 'failed' ? 'error' : status === 'running' ? 'ongoing'
        : status === 'review' || status === 'waiting' || status === 'paused' ? 'warning' : 'idle'
      return <div key={status}>
        <h3><StateDot state={state} />{t(`status.${status}`)}<small>{items.length}</small></h3>
        <ul>{items.map(item => <li key={item.id}>{onTask === undefined ? item.title
          : <Button size="sm" variant="ghost" onClick={() => { onTask(item.id) }}>{item.title}</Button>}</li>)}</ul>
      </div>
    })}
    {visible.length === dependencies.size ? null
      : <p>{t(dependencies.size - visible.length === 1 ? 'workbench.projectMap.unavailable.one' : 'workbench.projectMap.unavailable',
        { count: dependencies.size - visible.length })}</p>}
  </section>
}
