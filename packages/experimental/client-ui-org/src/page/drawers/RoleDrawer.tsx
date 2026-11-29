/** Role drawer: name, responsibility, team, and the optional holder. */

import { useState, type ReactNode } from 'react'
import { Button, Tag } from '@moonweaveai/dsh-client-ui-primitives'
import type { OrgAssignmentCandidate } from '../../chart/types.ts'
import type { OrgModel, OrgRole } from '../model.ts'
import {
  CandidateSelect, CommandFailure, selectedCandidate, useCandidates, useCommand, useDraft, type OrgDrawerProps,
} from './shared.tsx'
import css from '../Org.module.css'

interface RoleFields {
  readonly name: string
  readonly responsibility: string
}

function RoleInputs({ fields, change, disabled, t }: {
  readonly fields: RoleFields
  readonly change: (patch: Partial<RoleFields>) => void
  readonly disabled: boolean
  readonly t: OrgDrawerProps['t']
}): ReactNode {
  return <>
    <label className={css.field}><span>{t('role.name')}</span>
      <input value={fields.name} required disabled={disabled} onChange={(event) => { change({ name: event.target.value }) }} />
    </label>
    <label className={css.field}><span>{t('role.responsibility')}</span>
      <textarea value={fields.responsibility} required disabled={disabled}
        onChange={(event) => { change({ responsibility: event.target.value }) }} />
    </label>
  </>
}

const complete = (fields: RoleFields): boolean => fields.name.trim() !== '' && fields.responsibility.trim() !== ''

const memberOf = (candidate: OrgAssignmentCandidate) => ({ kind: candidate.kind, id: candidate.id })

/**
 * Create a role, optionally with a holder.
 * @param props - drawer services, the merged organization, and an optional preselected team.
 * @returns the creation form.
 */
export function NewRoleDrawer({ model, teamId, t, drafts, write, candidates, replace }: OrgDrawerProps & {
  readonly model: OrgModel
  readonly teamId?: string
}): ReactNode {
  const draftId = `new-role:${teamId ?? ''}`
  const [draft, setDraft] = useDraft(drafts, draftId)
  const command = useCommand()
  /** A role already created whose holder assignment failed; resubmitting must not create another. */
  const [unassignedRole, setUnassignedRole] = useState<string>()
  const list = useCandidates(candidates, model)
  const teams = model.teams.filter(team => !team.archived)
  const team = draft?.['teamId'] ?? teamId ?? ''
  const holder = draft?.['holder'] ?? ''
  const fields: RoleFields = { name: draft?.['name'] ?? '', responsibility: draft?.['responsibility'] ?? '' }
  const change = (patch: Record<string, string>): void => { setDraft({ ...fields, teamId: team, holder, ...patch }) }
  const submit = (): void => {
    const candidate = selectedCandidate(list, holder)
    command.run(async () => {
      const created = await write((port, signal) => port.createRole({ circleId: team, ...fields }, signal))
      if (created.status === 'stale') return undefined
      if (created.status === 'failed') return { key: created.key }
      drafts.write(draftId, undefined)
      const roleId = created.value.id
      if (holder !== '') {
        const assigned = candidate === undefined ? undefined
          : await write((port, signal) => port.assign({ roleId, member: memberOf(candidate) }, signal))
        if (assigned?.status === 'stale') return undefined
        if (assigned?.status !== 'done') {
          if (command.alive()) setUnassignedRole(roleId)
          return { key: 'role.createdUnassigned' }
        }
      }
      if (command.alive()) replace({ type: 'role', id: roleId })
      return undefined
    })
  }
  if (teams.length === 0) return <><h2>{t('role.new')}</h2><p role="status">{t('role.noTeams')}</p></>
  return <form className={css.form} onSubmit={(event) => { event.preventDefault(); submit() }}>
    <h2>{t('role.new')}</h2>
    <label className={css.field}><span>{t('role.team')}</span>
      <select value={team} required disabled={command.busy} onChange={(event) => { change({ teamId: event.target.value }) }}>
        <option value="">{t('role.chooseTeam')}</option>
        {teams.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
      </select>
    </label>
    <RoleInputs t={t} fields={fields} disabled={command.busy} change={change} />
    <CandidateSelect t={t} list={list} value={holder} label={t('role.optionalHolder')} empty={t('role.noHolder')}
      disabled={command.busy} onChange={(value) => { change({ holder: value }) }} />
    <CommandFailure command={command} t={t} />
    <div>{unassignedRole === undefined
      ? <Button type="submit" variant="accent" size="sm"
        disabled={command.busy || !teams.some(row => row.id === team) || !complete(fields)}>{t('form.create')}</Button>
      : <Button variant="accent" size="sm" onClick={() => { replace({ type: 'role', id: unassignedRole }) }}>
        {t('roles.manage')}
      </Button>}
    </div>
  </form>
}

/**
 * Show and edit one role and its holder.
 * @param props - drawer services, the merged organization, and the role.
 * @returns the role drawer.
 */
export function RoleDrawer({ model, role, t, drafts, write, candidates, show, openPerson, createAgent, useOrgAgents }:
OrgDrawerProps & { readonly model: OrgModel; readonly role: OrgRole }): ReactNode {
  const [draft, setDraft] = useDraft(drafts, `role:${role.id}`)
  const save = useCommand()
  const assignment = useCommand()
  const [choice, setChoice] = useState('')
  const editable = model.canEdit
  const list = useCandidates(candidates, model, editable)
  const agentsAvailable = useOrgAgents(value => value !== null)
  const saved: RoleFields = { name: role.name, responsibility: role.responsibility }
  const fields: RoleFields = {
    name: draft?.['name'] ?? saved.name, responsibility: draft?.['responsibility'] ?? saved.responsibility,
  }
  const dirty = fields.name !== saved.name || fields.responsibility !== saved.responsibility
  const holder = role.holder
  const offered = list?.status === 'done' ? {
    status: 'done' as const,
    value: list.value.filter(candidate => candidate.kind !== holder?.kind || candidate.id !== holder.id),
  } : list
  const submitFields = (): void => {
    save.run(async () => {
      const outcome = await write((port, signal) => port.updateRole({ roleId: role.id, ...fields }, signal))
      if (outcome.status === 'stale') return undefined
      if (outcome.status === 'failed') return { key: outcome.key }
      setDraft(undefined)
      return undefined
    })
  }
  const chosen = selectedCandidate(offered, choice)
  const assign = (candidate: OrgAssignmentCandidate): void => {
    assignment.run(async () => {
      const outcome = await write((port, signal) => role.filled
        ? port.handoffAssignment({ roleId: role.id, to: memberOf(candidate) }, signal)
        : port.assign({ roleId: role.id, member: memberOf(candidate) }, signal))
      if (outcome.status === 'stale') return undefined
      if (outcome.status === 'failed') return { key: outcome.key }
      setChoice('')
      return undefined
    })
  }
  const unassign = (): void => {
    assignment.run(async () => {
      const outcome = await write((port, signal) => port.endAssignment({ roleId: role.id }, signal))
      return outcome.status === 'failed' ? { key: outcome.key } : undefined
    })
  }
  return <>
    <h2>{role.name} {role.coordinator && <Tag tone="quiet">{t('role.coordinatorTag')}</Tag>}</h2>
    <div>
      <span className={css.muted}>{t('role.team')}</span>{' '}
      <button type="button" className={css.link} onClick={() => { show({ type: 'team', id: role.teamId }) }}>{role.teamName}</button>
    </div>
    {role.archived && <p role="status">{t('team.refused.archived')}</p>}
    <form className={css.form} onSubmit={(event) => { event.preventDefault(); submitFields() }}>
      <RoleInputs t={t} fields={fields} disabled={save.busy || role.archived || !editable}
        change={(patch) => { setDraft({ ...fields, ...patch }) }} />
      <CommandFailure command={save} t={t} />
      {editable && !role.archived && <div><Button type="submit" size="sm" variant="accent"
        disabled={save.busy || !dirty || !complete(fields)}>{t('form.save')}</Button></div>}
    </form>
    {!editable && <p className={css.muted} role="status">{t('drawer.readOnly')}</p>}
    <section className={css.section}>
      <h3>{t('role.holder')}</h3>
      {role.filled ? <div className={css.row}>
        {holder === undefined ? <span className={css.muted}>{t('roles.hidden')}</span>
          : <button type="button" className={css.link} aria-label={t('role.openHolder', { name: holder.name })}
            onClick={() => { openPerson(holder) }}>{holder.name}</button>}
        {editable && <Button size="sm" variant="outline" disabled={assignment.busy} onClick={unassign}>{t('role.unassign')}</Button>}
      </div> : <p className={css.muted}>{t('role.vacant')}</p>}
      {editable && !role.archived && <>
        <CandidateSelect t={t} list={offered} value={choice} onChange={setChoice} label={t('role.assignee')}
          empty={t('role.chooseAssignee')} disabled={assignment.busy} />
        <div className={css.row}>
          <Button size="sm" variant="outline" disabled={assignment.busy || chosen === undefined}
            onClick={chosen === undefined ? undefined : () => { assign(chosen) }}>{t(role.filled ? 'role.handoff' : 'role.assign')}</Button>
          {!role.filled && <Button size="sm" variant="ghost" disabled={!agentsAvailable}
            onClick={() => { createAgent(role.id) }}>{t('role.createAgent')}</Button>}
        </div>
      </>}
      <CommandFailure command={assignment} t={t} />
    </section>
  </>
}
