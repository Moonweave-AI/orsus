/** Roster of agents and human members, with or without roles. */

import type { ReactNode } from 'react'
import type { OrgTranslate } from './locales.ts'
import { filterPeople, personKey, type OrgFilter, type OrgModel, type OrgPerson } from './model.ts'
import { PersonSpend, PersonStatus } from './people.tsx'
import css from './Org.module.css'

/**
 * List the matching people.
 * @param props - merged organization, shared filter, and navigation.
 * @returns the roster table.
 */
export function Roster({ model, filter, openPerson, t }: {
  readonly model: OrgModel
  readonly filter: OrgFilter
  readonly openPerson: (person: Pick<OrgPerson, 'kind' | 'id'>) => void
  readonly t: OrgTranslate
}): ReactNode {
  const people = filterPeople(model, filter)
  if (people.length === 0) return <p className={css.muted}>{t('roster.empty')}</p>
  return <table className={css.table}>
    <thead><tr>
      <th scope="col">{t('roster.name')}</th><th scope="col">{t('roster.type')}</th><th scope="col">{t('roster.roles')}</th>
      <th scope="col">{t('roster.status')}</th><th scope="col">{t('roster.spend')}</th>
    </tr></thead>
    <tbody>{people.map(person => <tr key={personKey(person.kind, person.id)}>
      <td>
        <button type="button" className={css.link} onClick={() => { openPerson(person) }}>{person.name}</button>
        {person.member?.self === true && <span className={css.muted}> {t('roster.you')}</span>}
        {person.member?.email !== undefined && <span className={css.subline}>{person.member.email}</span>}
      </td>
      <td data-label={t('roster.type')}>{t(person.kind === 'agent' ? 'roster.agent' : 'roster.member')}</td>
      <td data-label={t('roster.roles')}>{person.roles.length === 0 ? <span className={css.muted}>{t('roster.noRole')}</span>
        : person.roles.map(role => <span key={role.roleId} className={css.subline}>{role.role} · {role.team}</span>)}</td>
      <td data-label={t('roster.status')}><PersonStatus person={person} t={t} /></td>
      <td data-label={t('roster.spend')}><PersonSpend person={person} t={t} /></td>
    </tr>)}</tbody>
  </table>
}
