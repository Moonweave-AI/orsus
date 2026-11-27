/** Owning team and linked objectives of a project, offered from the installed organization features. */
import { useEffect, useState, type ReactNode } from 'react'
import { Button } from '@moonweaveai/dsh-client-ui-primitives'
import type { ProjectObjectiveId, ProjectTeamId } from '@moonweaveai/dsh-space/types'
import type { SpaceInjected } from './index.ts'
import type { ProjectLinkList, ProjectLinkReader, ProjectLinks } from './project-links.ts'
import css from './SpaceTeamWorkbench.module.css'

const ABSENT: ProjectLinks = { teams: { state: 'absent' }, objectives: { state: 'absent' } }

/**
 * Read the choices for one identity and withdraw them when that identity changes.
 * @param load - the choice reader; absent without organization features.
 * @param identity - Space, viewer and access version that authorize the choices.
 * @returns the current identity's choices, or undefined while reading, and a retry command.
 */
export function useProjectLinks(load: ProjectLinkReader | undefined, identity: string): {
  readonly links: ProjectLinks | undefined
  readonly retry: () => void
} {
  const [attempt, setAttempt] = useState(0)
  const key = JSON.stringify([identity, attempt])
  const [result, setResult] = useState<{ readonly key: string; readonly links: ProjectLinks } | null>(null)
  useEffect(() => {
    if (load === undefined) return
    const controller = new AbortController()
    void load(controller.signal).then((links) => { if (!controller.signal.aborted) setResult({ key, links }) })
    return () => { controller.abort() }
  }, [load, key])
  return {
    links: load === undefined ? ABSENT : result?.key === key ? result.links : undefined,
    retry: () => { setAttempt(value => value + 1) },
  }
}

/**
 * Name a stored identity from its provider, or say that it cannot be read.
 * @param list - the provider's choices.
 * @param id - the stored identity.
 * @param t - Space copy.
 * @returns the display name.
 */
export function projectLinkLabel<Id extends string>(list: ProjectLinkList<Id> | undefined, id: Id, t: SpaceInjected['t']): string {
  return (list?.state === 'ready' ? list.items.find(item => item.id === id)?.label : undefined)
    ?? t('work.links.unavailable', { id })
}

/**
 * Choose the owning team and objectives. Without an installed provider, only
 * stored links appear so that they can still be removed.
 * @param props - provider choices, stored links and the change command.
 * @returns the link fields, or nothing when there is nothing to show.
 */
export function SpaceProjectLinks({ links, retry, teamId, objectiveIds, disabled, onChange, t }: {
  readonly links: ProjectLinks | undefined
  readonly retry: () => void
  readonly teamId: ProjectTeamId | null
  readonly objectiveIds: readonly ProjectObjectiveId[]
  readonly disabled: boolean
  readonly onChange: (patch: { teamId?: ProjectTeamId | null; objectiveIds?: readonly ProjectObjectiveId[] }) => void
  readonly t: SpaceInjected['t']
}): ReactNode {
  if (links === undefined) return <p className={css.secondary} role="status">{t('work.links.loading')}</p>
  const { teams, objectives } = links
  const teamItems = teams.state === 'ready' ? teams.items : []
  const objectiveItems = objectives.state === 'ready' ? objectives.items : []
  const options = [...objectiveItems, ...objectiveIds.filter(id => !objectiveItems.some(item => item.id === id))
    .map(id => ({ id, label: projectLinkLabel(objectives, id, t) }))]
  const failures = [teams, objectives].flatMap(list => list.state === 'failed' ? [list.message] : [])
  return <>
    {teams.state === 'absent' && teamId === null ? null : <label>{t('work.links.team')}<select disabled={disabled} value={teamId ?? ''}
      onChange={(event) => {
        const next = teamItems.find(item => item.id === event.target.value)
        onChange({ teamId: next?.id ?? null })
      }}>
      <option value="">{t('work.links.noTeam')}</option>
      {teamItems.map(team => <option key={team.id} value={team.id}>{team.label}</option>)}
      {teamId === null || teamItems.some(team => team.id === teamId) ? null
        : <option value={teamId}>{projectLinkLabel(teams, teamId, t)}</option>}
    </select></label>}
    {objectives.state === 'absent' && objectiveIds.length === 0 ? null : <fieldset disabled={disabled}>
      <legend>{t('work.links.objectives')}</legend>
      {options.length === 0 ? <p className={css.secondary}>{t('work.links.noObjectives')}</p>
        : options.map(objective => <label className={css.checkbox} key={objective.id}>
          <input type="checkbox" checked={objectiveIds.includes(objective.id)} onChange={(event) => {
            onChange({ objectiveIds: event.target.checked ? [...objectiveIds, objective.id]
              : objectiveIds.filter(id => id !== objective.id) })
          }} />{objective.label}</label>)}
    </fieldset>}
    {failures.length === 0 ? null : <p className={css.notice} role="alert">{failures.join(' ')}
      <Button size="sm" variant="ghost" onClick={retry}>{t('editor.retry')}</Button></p>}
  </>
}
