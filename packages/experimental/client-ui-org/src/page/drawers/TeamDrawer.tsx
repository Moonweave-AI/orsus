/** Team drawer: name, responsibility, and parent, with the team's roles, sub-teams, and lifecycle. */

import { useId, useState, type ReactNode } from 'react'
import { Button } from '@moonweaveai/dsh-client-ui-primitives'
import { coordinatorOf, teamScope, type OrgModel, type OrgTeam } from '../model.ts'
import {
  CandidateSelect, CommandFailure, selectedCandidate, useCandidates, useCommand, useDraft, type OrgDrawerProps,
} from './shared.tsx'
import css from '../Org.module.css'

interface TeamFields {
  readonly name: string
  readonly responsibility: string
  readonly parentId: string
}

function TeamInputs({ fields, change, parents, disabled, t }: {
  readonly fields: TeamFields
  readonly change: (patch: Partial<TeamFields>) => void
  readonly parents: readonly OrgTeam[]
  readonly disabled: boolean
  readonly t: OrgDrawerProps['t']
}): ReactNode {
  return <>
    <label className={css.field}><span>{t('team.name')}</span>
      <input value={fields.name} required disabled={disabled} onChange={(event) => { change({ name: event.target.value }) }} />
    </label>
    <label className={css.field}><span>{t('team.responsibility')}</span>
      <textarea value={fields.responsibility} required disabled={disabled}
        onChange={(event) => { change({ responsibility: event.target.value }) }} />
    </label>
    <label className={css.field}><span>{t('team.parent')}</span>
      <select value={fields.parentId} disabled={disabled} onChange={(event) => { change({ parentId: event.target.value }) }}>
        <option value="">{t('team.noParent')}</option>
        {parents.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
      </select>
    </label>
  </>
}

const complete = (fields: TeamFields): boolean => fields.name.trim() !== '' && fields.responsibility.trim() !== ''

/**
 * Create a team.
 * @param props - drawer services, the merged organization, and an optional preselected parent.
 * @returns the creation form.
 */
export function NewTeamDrawer({ model, parentId, t, drafts, write, replace }: OrgDrawerProps & {
  readonly model: OrgModel
  readonly parentId?: string
}): ReactNode {
  const draftId = `new-team:${parentId ?? ''}`
  const [draft, setDraft] = useDraft(drafts, draftId)
  const command = useCommand()
  const fields: TeamFields = {
    name: draft?.['name'] ?? '', responsibility: draft?.['responsibility'] ?? '', parentId: draft?.['parentId'] ?? parentId ?? '',
  }
  const submit = (): void => {
    command.run(async () => {
      const outcome = await write((port, signal) => port.createCircle({
        name: fields.name, responsibility: fields.responsibility,
        ...(fields.parentId === '' ? {} : { parentId: fields.parentId }),
      }, signal))
      if (outcome.status === 'stale') return undefined
      if (outcome.status === 'failed') return { key: outcome.key }
      drafts.write(draftId, undefined)
      if (command.alive()) replace({ type: 'team', id: outcome.value.id })
      return undefined
    })
  }
  return <form className={css.form} onSubmit={(event) => { event.preventDefault(); submit() }}>
    <h2>{t('team.new')}</h2>
    <TeamInputs t={t} fields={fields} disabled={command.busy} parents={model.teams.filter(team => !team.archived)}
      change={(patch) => { setDraft({ ...fields, ...patch }) }} />
    <CommandFailure command={command} t={t} />
    <div><Button type="submit" variant="accent" size="sm" disabled={command.busy || !complete(fields)}>{t('form.create')}</Button></div>
  </form>
}

/**
 * Show and edit one team.
 * @param props - drawer services, the merged organization, and the team.
 * @returns the team drawer.
 */
export function TeamDrawer({ model, team, t, drafts, write, candidates, show }: OrgDrawerProps & {
  readonly model: OrgModel
  readonly team: OrgTeam
}): ReactNode {
  const formId = useId()
  const draftId = `team:${team.id}`
  const [draft, setDraft] = useDraft(drafts, draftId)
  const command = useCommand()
  const [confirming, setConfirming] = useState(false)
  const coordinatorCommand = useCommand()
  const [coordinatorChoice, setCoordinatorChoice] = useState('')
  const editable = model.canEdit
  const list = useCandidates(candidates, model, editable)
  const coordinator = coordinatorOf(model, team)
  const saved: TeamFields = { name: team.name, responsibility: team.responsibility, parentId: team.parentId ?? '' }
  const fields: TeamFields = { ...saved, ...draft }
  const baseRevision = draft === undefined ? team.revision : Number(draft['revision'])
  const changedElsewhere = baseRevision !== team.revision
  const dirty = fields.name !== saved.name || fields.responsibility !== saved.responsibility || fields.parentId !== saved.parentId
  const own = teamScope(model.teams, team.id)
  const parents = model.teams.filter(other => !other.archived && own?.has(other.id) !== true)
  const roles = model.roles.filter(role => role.teamId === team.id)
  const subteams = model.teams.filter(other => other.parentId === team.id && !other.archived)
  const save = (): void => {
    command.run(async () => {
      const outcome = await write((port, signal) => port.updateCircle({
        circleId: team.id, expectedRevision: baseRevision, name: fields.name, responsibility: fields.responsibility,
        parentId: fields.parentId === '' ? null : fields.parentId,
      }, signal))
      if (outcome.status === 'stale') return undefined
      if (outcome.status === 'failed') return { key: outcome.key }
      setDraft(undefined)
      return undefined
    })
  }
  const chosenCoordinator = selectedCandidate(list, coordinatorChoice)
  const setCoordinator = (member: { readonly kind: 'agent' | 'human'; readonly id: string } | undefined): void => {
    coordinatorCommand.run(async () => {
      const outcome = await write((port, signal) => port.setCoordinator(
        { circleId: team.id, ...(member === undefined ? {} : { member }) }, signal,
      ))
      if (outcome.status === 'stale') return undefined
      if (outcome.status === 'failed') return { key: outcome.key }
      setCoordinatorChoice('')
      return undefined
    })
  }
  const setArchived = (archived: boolean): void => {
    command.run(async () => {
      const request = { circleId: team.id, expectedRevision: team.revision }
      const outcome = await write((port, signal) => archived
        ? port.archiveCircle(request, signal) : port.restoreCircle(request, signal))
      if (outcome.status === 'stale') return undefined
      setConfirming(false)
      if (outcome.status === 'failed') return { key: outcome.key }
      setDraft(undefined)
      return undefined
    })
  }
  return <>
    <h2>{team.name}</h2>
    {team.archived && <p role="status">{t('team.archived')}</p>}
    <form id={formId} className={css.form} onSubmit={(event) => { event.preventDefault(); save() }}>
      <TeamInputs t={t} fields={fields} parents={parents} disabled={command.busy || team.archived || !editable}
        change={(patch) => { setDraft({ ...fields, ...patch, revision: String(baseRevision) }) }} />
      {changedElsewhere && <p className={css.notice} role="alert">
        <span>{t('team.changed')}</span>
        <Button size="sm" variant="outline" onClick={() => { setDraft(undefined) }}>{t('team.useCurrent')}</Button>
      </p>}
    </form>
    <CommandFailure command={command} t={t} />
    {!editable && <p className={css.muted} role="status">{t('drawer.readOnly')}</p>}
    {editable && !team.archived && <div>
      <Button form={formId} type="submit" size="sm" variant="accent"
        disabled={command.busy || !dirty || changedElsewhere || !complete(fields)}>{t('form.save')}</Button>
    </div>}
    <section className={css.section}>
      <h3>{t('team.coordinator')}</h3>
      <p className={css.muted}>{coordinator?.name ?? t('team.noCoordinator')}</p>
      {editable && !team.archived && <>
        <CandidateSelect t={t} list={list} value={coordinatorChoice} onChange={setCoordinatorChoice}
          label={t('team.coordinator')} empty={t('role.chooseAssignee')} disabled={coordinatorCommand.busy} />
        <div className={css.row}>
          <Button size="sm" variant="outline" disabled={coordinatorCommand.busy || chosenCoordinator === undefined}
            onClick={chosenCoordinator === undefined ? undefined
              : () => { setCoordinator({ kind: chosenCoordinator.kind, id: chosenCoordinator.id }) }}>
            {t('role.assign')}
          </Button>
          {coordinator !== undefined && <Button size="sm" variant="ghost" disabled={coordinatorCommand.busy}
            onClick={() => { setCoordinator(undefined) }}>{t('role.unassign')}</Button>}
        </div>
      </>}
      <CommandFailure command={coordinatorCommand} t={t} />
    </section>
    <section className={css.section}>
      <div className={css.row}><h3>{t('team.roles')}</h3>
        {editable && !team.archived && <Button size="sm" variant="outline" onClick={() => { show({ type: 'new-role', teamId: team.id }) }}>
          {t('team.newRole')}
        </Button>}
      </div>
      {roles.length === 0 ? <p className={css.muted}>{t('team.noRoles')}</p> : <ul>
        {roles.map(role => <li key={role.id} className={css.row}>
          <button type="button" className={css.link} onClick={() => { show({ type: 'role', id: role.id }) }}>{role.name}</button>
          <span className={css.muted}>{role.holder?.name ?? t(role.filled ? 'roles.filled' : 'roles.vacant')}</span>
        </li>)}
      </ul>}
    </section>
    {!team.archived && <section className={css.section}>
      <div className={css.row}><h3>{t('team.subteams')}</h3>
        {editable &&
        <Button size="sm" variant="outline" onClick={() => { show({ type: 'new-team', parentId: team.id }) }}>
          {t('team.newSubteam')}
        </Button>}
      </div>
      <ul>{subteams.map(child => <li key={child.id}>
        <button type="button" className={css.link} onClick={() => { show({ type: 'team', id: child.id }) }}>{child.name}</button>
      </li>)}</ul>
    </section>}
    {editable && <section className={css.section}>
      {team.archived
        ? <div><Button size="sm" variant="outline" disabled={command.busy} onClick={() => { setArchived(false) }}>
          {t('team.restore')}
        </Button></div>
        : confirming ? <>
          <p>{t('team.archiveConfirm', { name: team.name })}</p>
          <div className={css.row}>
            <Button size="sm" variant="ghost" disabled={command.busy} onClick={() => { setConfirming(false) }}>{t('form.cancel')}</Button>
            <Button size="sm" variant="outline" className={css.danger} disabled={command.busy}
              onClick={() => { setArchived(true) }}>{t('team.archive')}</Button>
          </div>
        </> : <div><Button size="sm" variant="ghost" className={css.danger} onClick={() => { setConfirming(true) }}>
          {t('team.archive')}
        </Button></div>}
    </section>}
  </>
}
