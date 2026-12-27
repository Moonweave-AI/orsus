/** Edit the action and actor filters stored with an Activity view. */

import { useState } from 'react'
import { ErrorBar, Select, Button } from '@moonweaveai/orsus-client-ui-primitives'
import type { ActivityViewConfig, TeamMember } from '@moonweaveai/orsus-space/types'
import type { SpaceTranslate } from './SpacePage.tsx'
import { teamActivityActionGroups } from './team-presentation.ts'
import css from './SpaceTeamActivity.module.css'

type ActorSelection = ActivityViewConfig['actors']
const actionGroups = teamActivityActionGroups()

function memberKey(member: TeamMember): string {
  return `${member.kind === 'human' ? 'human' : 'agent'}:${member.id}`
}

/**
 * Edit saved filters without changing the visible results until the Host accepts the save.
 * @param props - current filters, authorized member choices, translator, and save callback.
 * @returns an expandable filter form.
 */
export function SpaceActivityFilters({ filters, members, t, save }: {
  readonly filters: ActivityViewConfig
  readonly members: readonly TeamMember[]
  readonly t: SpaceTranslate
  readonly save: (filters: ActivityViewConfig) => Promise<boolean>
}) {
  const [draft, setDraft] = useState<ActivityViewConfig | null>(null)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const { actions, actors } = draft ?? filters
  const setActors = (next: ActorSelection) => { setDraft({ actions, actors: next }) }
  const setAction = (codes: readonly string[], checked: boolean) => {
    setDraft({ actors, actions: checked
      ? [...new Set([...actions, ...codes])]
      : actions.filter(code => !codes.includes(code)) })
  }

  return <details className={css.filters}>
    <summary>{t('activity.filters.label')}</summary>
    <form onSubmit={(event) => {
      event.preventDefault()
      if (draft === null || pending) return
      setPending(true)
      setFailed(false)
      void save(draft).then((saved) => {
        if (saved) setDraft(null)
        else setFailed(true)
      }, () => { setFailed(true) }).finally(() => { setPending(false) })
    }}>
      <fieldset disabled={pending} className={css.filterFields}>
        <label className={css.filterActor}>
          <span>{t('activity.filters.actors')}</span>
          <Select ariaLabel={t('activity.filters.actors')} placeholder={t('activity.filters.actors')} value={actors.kind} disabled={pending}
            options={(['all', 'humans', 'agents', 'selected'] as const).map(id => ({ id, label: t(`activity.filters.${id}`) }))}
            onChange={(kind) => {
              switch (kind) {
                case 'all':
                case 'humans':
                case 'agents':
                  setActors({ kind })
                  break
                case 'selected':
                  setActors({ kind: 'selected', memberIds: [] })
                  break
              }
            }} />
        </label>
        {actors.kind !== 'selected' ? null : <fieldset className={css.filterOptions}>
          <legend>{t('activity.filters.selected')}</legend>
          {members.map((member) => {
            const key = memberKey(member)
            const matches = (id: string) => id === member.id || id === key
            return <label key={key} className={css.filterOption}>
              <input type="checkbox" checked={actors.memberIds.some(matches)} onChange={(event) => {
                setActors({ kind: 'selected', memberIds: event.target.checked
                  ? [...actors.memberIds, key]
                  : actors.memberIds.filter(id => !matches(id)) })
              }} />
              <span>{member.name}</span>
            </label>
          })}
        </fieldset>}
        <fieldset className={css.filterOptions}>
          <legend>{t('activity.filters.actions')}</legend>
          <div className={css.filterHint}>
            <p>{t('activity.filters.allActions')}</p>
            <Button type="button" size="sm" variant="ghost" disabled={actions.length === 0}
              onClick={() => { setDraft({ actors, actions: [] }) }}>{t('activity.filters.clearActions')}</Button>
          </div>
          {actionGroups.toSorted((left, right) => t(left.key).localeCompare(t(right.key))).map(group => (
            <label key={group.key} className={css.filterOption}>
              <input type="checkbox" checked={group.actions.some(action => actions.includes(action))}
                onChange={(event) => { setAction(group.actions, event.target.checked) }} />
              <span>{t(group.key)}</span>
            </label>
          ))}
        </fieldset>
      </fieldset>
      {failed ? <ErrorBar>{t('activity.filters.saveFailed')}</ErrorBar> : null}
      <div className={css.filterButtons}>
        <Button variant="secondary" type="submit" size="sm" disabled={draft === null || pending}>{pending ? t('editor.saving') : t('teams.save')}</Button>
        <Button type="button" size="sm" variant="ghost" disabled={draft === null || pending}
          onClick={() => { setDraft(null); setFailed(false) }}>{t('activity.filters.discard')}</Button>
      </div>
    </form>
  </details>
}
