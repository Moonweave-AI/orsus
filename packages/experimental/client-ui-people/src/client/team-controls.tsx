/** Controls the organization page, its dialogs, and the side peek share. */
import type { ReactNode } from 'react'
import { ConfirmDialog, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { PeopleT } from './locales.ts'
import { teamDisplayName } from './team-name.ts'
import type { PersonEntity, TeamEntity } from './types.ts'
import css from './Org.module.css'

const { SelectMenu, SettingRow } = kit

/**
 * Rows of a person picker.
 * @param people - people to offer.
 * @returns one item each, without claiming unverified online presence.
 */
export function toPickerItems(people: readonly PersonEntity[]): readonly kit.PersonPickerItem[] {
  return people.map(person => ({
    id: person.id,
    name: person.name,
    kind: person.kind,
    ...(person.avatar === undefined ? {} : { avatar: person.avatar }),
    ...(person.title === undefined ? {} : { subtitle: person.title }),
  }))
}

/**
 * The delete-team confirmation: what happens, where the team's roles move, and why deleting can be refused. A team
 * with roles cannot be deleted while no other team exists.
 * @param props - translator, shown team name, number of roles in the team, the other teams, the chosen destination,
 *   and the close and delete handlers; `onDelete` receives the destination only when roles move.
 * @returns the confirmation dialog.
 */
export function TeamDeleteDialog({ t, name, roleCount, otherTeams, mergeInto, onMergeChange, onClose, onDelete }: {
  readonly t: PeopleT
  readonly name: string
  readonly roleCount: number
  readonly otherTeams: readonly TeamEntity[]
  readonly mergeInto: string
  readonly onMergeChange: (team: string) => void
  readonly onClose: () => void
  readonly onDelete: (targetMerge: string | undefined) => void
}): ReactNode {
  const blocked = roleCount > 0 && otherTeams.length === 0
  return (
    <ConfirmDialog
      soft
      danger
      title={t('teams.delete.title', { name })}
      confirmLabel={t('teams.delete')}
      cancelLabel={t('cancel')}
      closeLabel={t('close')}
      onClose={onClose}
      onConfirm={() => { if (!blocked) onDelete(roleCount > 0 && mergeInto !== '' ? mergeInto : undefined) }}
    >
      <p>{t('teams.delete.body')}</p>
      {roleCount > 0 && otherTeams.length > 0 && (
        <SettingRow
          layout="stacked"
          label={t('teams.delete.merge', { count: roleCount })}
          control={(
            <SelectMenu<string>
              value={mergeInto}
              ariaLabel={t('teams.delete.merge', { count: roleCount })}
              options={otherTeams.map(item => ({ id: item.id, label: teamDisplayName(item, t) }))}
              onChange={onMergeChange}
            />
          )}
        />
      )}
      {blocked && (
        <p className={css.err} role="alert">{t('teams.delete.hasRolesBlocked', { count: roleCount })}</p>
      )}
    </ConfirmDialog>
  )
}
