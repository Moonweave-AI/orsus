/** Role list: every role with its team, holder, status, spend, and the next assignment action. */

import type { ReactNode } from 'react'
import { Button, Tag } from '@moonweaveai/dsh-client-ui-primitives'
import type { OrgEntity } from './entity.ts'
import type { OrgTranslate } from './locales.ts'
import { filterRoles, matchesSearch, personKey, teamScope, type OrgFilter, type OrgModel, type OrgPerson } from './model.ts'
import { PersonSpend, PersonStatus } from './people.tsx'
import css from './Org.module.css'

/**
 * List the matching roles, teams that have no role, and archived teams.
 * @param props - merged organization, shared filter, and navigation.
 * @returns the role table.
 */
export function RoleList({ model, filter, show, openPerson, t }: {
  readonly model: OrgModel
  readonly filter: OrgFilter
  readonly show: (entity: OrgEntity) => void
  readonly openPerson: (person: Pick<OrgPerson, 'kind' | 'id'>) => void
  readonly t: OrgTranslate
}): ReactNode {
  const roles = filterRoles(model, filter)
  const people = new Map(model.people.map(person => [personKey(person.kind, person.id), person]))
  const scope = teamScope(model.teams, filter.teamId)
  const empty = filter.kind !== 'all' ? [] : model.teams.filter(team => !team.archived && (scope?.has(team.id) !== false)
    && !model.roles.some(role => role.teamId === team.id) && matchesSearch(filter.search, team.name))
  const archived = model.teams.filter(team => team.archived && matchesSearch(filter.search, team.name))
  return <>
    {roles.length === 0 && empty.length === 0 ? <p className={css.muted}>{t('roles.empty')}</p>
      : <table className={css.table}>
        <thead><tr>
          <th scope="col">{t('roles.role')}</th><th scope="col">{t('roles.holder')}</th><th scope="col">{t('roles.status')}</th>
          <th scope="col">{t('roles.spend')}</th><th scope="col" aria-label={t('roles.actions')} />
        </tr></thead>
        <tbody>
          {roles.map((role) => {
            const holder = role.holder === undefined ? undefined : people.get(personKey(role.holder.kind, role.holder.id))
            return <tr key={role.id}>
              <td>
                <button type="button" className={css.link} onClick={() => { show({ type: 'role', id: role.id }) }}>{role.name}</button>
                <button type="button" className={css.sublink} onClick={() => { show({ type: 'team', id: role.teamId }) }}>
                  {role.teamName}
                </button>
              </td>
              <td data-label={t('roles.holder')}>{holder !== undefined
                ? <button type="button" className={css.link} onClick={() => { openPerson(holder) }}>{holder.name}</button>
                : role.filled ? <span className={css.muted}>{t('roles.hidden')}</span>
                  : <Tag tone="warning">{t('roles.vacant')}</Tag>}</td>
              <td data-label={t('roles.status')}>{holder !== undefined ? <PersonStatus person={holder} t={t} />
                : <span className={css.muted}>{t(role.filled ? 'roles.filled' : 'roles.vacant')}</span>}</td>
              <td data-label={t('roles.spend')}>{holder === undefined ? null : <PersonSpend person={holder} t={t} />}</td>
              <td><Button size="sm" variant="outline" onClick={() => { show({ type: 'role', id: role.id }) }}>
                {t(!model.canEdit ? 'roles.view' : role.filled ? 'roles.manage' : 'roles.assign')}
              </Button></td>
            </tr>
          })}
          {empty.map(team => <tr key={team.id}>
            <td><button type="button" className={css.link} onClick={() => { show({ type: 'team', id: team.id }) }}>{team.name}</button></td>
            <td colSpan={3}><span className={css.muted}>{t('team.noRoles')}</span></td>
            <td>{model.canEdit && <Button size="sm" variant="outline" onClick={() => { show({ type: 'new-role', teamId: team.id }) }}>
              {t('team.newRole')}
            </Button>}</td>
          </tr>)}
        </tbody>
      </table>}
    {archived.length > 0 && <details className={css.archived}>
      <summary>{t('roles.archivedTeams', { count: archived.length })}</summary>
      <ul>{archived.map(team => <li key={team.id}>
        <button type="button" className={css.link} onClick={() => { show({ type: 'team', id: team.id }) }}>{team.name}</button>
      </li>)}</ul>
    </details>}
  </>
}
