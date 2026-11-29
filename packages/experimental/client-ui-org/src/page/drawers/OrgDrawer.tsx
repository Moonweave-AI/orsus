/** Resolve one drawer identity against the current organization and member directory. */

import { useEffect, useMemo, type ReactNode } from 'react'
import { Button } from '@moonweaveai/dsh-client-ui-primitives'
import type { PeekId } from '@moonweaveai/dsh-client-ui-layout/client'
import { assertNever } from '@moonweaveai/dsh-util-values'
import { readEntityId, type OrgEntity } from '../entity.ts'
import { buildOrgModel, type OrgModel } from '../model.ts'
import type { OrgData } from '../org-data.ts'
import { InviteDrawer, MemberDrawer } from './MemberDrawers.tsx'
import { NewRoleDrawer, RoleDrawer } from './RoleDrawer.tsx'
import { NewTeamDrawer, TeamDrawer } from './TeamDrawer.tsx'
import type { OrgDrawerProps } from './shared.tsx'
import css from '../Org.module.css'

function Missing({ data, loading, t, reload }: OrgDrawerProps & {
  readonly data: OrgData['chart']
  readonly loading: boolean
}): ReactNode {
  if (data.failure !== undefined && data.value === undefined) {
    return <p className={css.notice} role="status">
      <span>{t(data.failure.key)}</span>
      {data.failure.kind === 'failed' && <Button size="sm" variant="outline" onClick={() => { void reload() }}>
        {t('error.retry')}
      </Button>}
    </p>
  }
  return <p role="status">{t(loading ? 'page.loading' : 'drawer.missing')}</p>
}

function Body({ entity, model, data, ...props }: OrgDrawerProps & {
  readonly entity: OrgEntity
  readonly model: OrgModel
  readonly data: OrgData
}): ReactNode {
  const chartReady = data.chart.value !== undefined
  const missing = <Missing {...props} data={data.chart} loading={data.chart.loading || !chartReady} />
  const readOnly = <p role="status">{props.t('drawer.readOnly')}</p>
  switch (entity.type) {
    case 'team': {
      const team = model.teams.find(item => item.id === entity.id)
      return !chartReady || team === undefined ? missing : <TeamDrawer {...props} model={model} team={team} />
    }
    case 'role': {
      const role = model.roles.find(item => item.id === entity.id)
      return !chartReady || role === undefined ? missing : <RoleDrawer {...props} model={model} role={role} />
    }
    case 'new-team':
      return chartReady && !model.canEdit ? readOnly : chartReady ? <NewTeamDrawer {...props} model={model}
        {...(entity.parentId === undefined ? {} : { parentId: entity.parentId })} /> : missing
    case 'new-role':
      return chartReady && !model.canEdit ? readOnly : chartReady ? <NewRoleDrawer {...props} model={model}
        {...(entity.teamId === undefined ? {} : { teamId: entity.teamId })} /> : missing
    case 'member': {
      const person = model.people.find(item => item.kind === 'human' && item.id === entity.id)
      return person === undefined ? <p role="status">{props.t('member.missing')}</p>
        : <MemberDrawer {...props} model={model} person={person} chartReady={chartReady} />
    }
    case 'invite': return <InviteDrawer {...props} model={model} chartReady={chartReady} />
    /* v8 ignore next -- closed-union backstop. */
    default: return assertNever(entity)
  }
}

/**
 * Show the drawer named by a peek id. Its state resets when the Space or the signed-in member changes.
 * @param props - drawer services and identity.
 * @returns the drawer body.
 */
export function OrgDrawer({ id, ...props }: OrgDrawerProps & { readonly id: PeekId }): ReactNode {
  const { watch, useOrgData, useOrgDirectory } = props
  const data = useOrgData(value => value)
  const directory = useOrgDirectory(value => value)
  useEffect(() => watch(), [watch])
  const model = useMemo(() => buildOrgModel(data.chart.value, data.roster.value, directory.members),
    [data.chart.value, data.roster.value, directory.members])
  const entity = readEntityId(id)
  return <div className={css.drawer} key={`${directory.identity}:${id}`}>
    {entity === undefined ? <p role="status">{props.t('drawer.missing')}</p>
      : <Body {...props} entity={entity} model={model} data={data} />}
  </div>
}
