/** Status and daily spend of one person, shared by the role list and the roster. */

import type { ReactNode } from 'react'
import { Tag, type TagTone } from '@moonweaveai/dsh-client-ui-primitives'
import type { OrgKey, OrgTranslate } from './locales.ts'
import type { OrgPerson } from './model.ts'
import css from './Org.module.css'

const usd = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' })

function statusOf(person: OrgPerson): { readonly key: OrgKey; readonly tone: TagTone } {
  if (person.kind === 'human') {
    if (person.member?.pendingInvitation === true) return { key: 'roster.invitePending', tone: 'warning' }
    return person.member === undefined
      ? { key: 'agent.status.unknown', tone: 'quiet' } : { key: `space.role.${person.member.role}`, tone: 'quiet' }
  }
  const agent = person.agent
  if (agent === undefined) return { key: 'agent.status.unknown', tone: 'quiet' }
  if (agent.status !== 'active') return { key: `agent.status.${agent.status}`, tone: 'neutral' }
  if (agent.frozen) return { key: 'agent.status.frozen', tone: 'warning' }
  if (agent.paused === true) return { key: 'agent.status.paused', tone: 'warning' }
  return { key: 'agent.status.active', tone: 'success' }
}

/**
 * Show a person's current status.
 * @param props - person and translation.
 * @returns a status tag.
 */
export function PersonStatus({ person, t }: { readonly person: OrgPerson; readonly t: OrgTranslate }): ReactNode {
  const status = statusOf(person)
  return <Tag tone={status.tone}>{t(status.key)}</Tag>
}

/**
 * Show an agent's model spend today against its budget.
 * @param props - person and translation.
 * @returns the amount and budget bar; nothing for a human.
 */
export function PersonSpend({ person, t }: { readonly person: OrgPerson; readonly t: OrgTranslate }): ReactNode {
  if (person.kind !== 'agent') return null
  const spent = person.agent?.dailySpendUsd
  const budget = person.agent?.dailyBudgetUsd
  if (spent === undefined) return <span className={css.muted}>{t('spend.none')}</span>
  if (budget === undefined || budget <= 0) return <span>{usd.format(spent)}</span>
  return <span className={css.spend}>
    <span>{t('spend.of', { spent: usd.format(spent), budget: usd.format(budget) })}</span>
    <progress max={budget} value={Math.min(spent, budget)} aria-label={t('spend.bar')}
      data-over={spent >= budget || undefined} />
  </span>
}
