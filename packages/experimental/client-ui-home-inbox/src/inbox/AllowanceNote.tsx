/** The standing allowance an approval created: its reach, its state, and revoking it. */
import type { ReactNode } from 'react'
import { Button, IconShieldCheckOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { InboxTranslate } from './model.ts'
import css from './Inbox.module.css'

/** One allowance as the Inbox shows it. */
export interface InboxAllowance {
  readonly id: string
  /** Inbox item that approved it. */
  readonly item: string
  readonly label: string
  readonly scope: 'session' | 'hour' | 'once' | 'always'
  readonly status: 'active' | 'revoked' | 'expired' | 'ended'
  readonly expiresAt?: number | undefined
}

/**
 * Read the allowances approved from the Inbox out of the workspace store's `allowance` cache.
 * @param cache - the kind cache; its entries are checked before use.
 * @returns allowances keyed by the item that approved each.
 */
export function allowancesByItem(cache: unknown): ReadonlyMap<string, InboxAllowance> {
  const found = new Map<string, InboxAllowance>()
  if (typeof cache !== 'object' || cache === null || !('byId' in cache) || !(cache.byId instanceof Map)) return found
  for (const entity of cache.byId.values() as Iterable<Partial<Record<string, unknown>>>) {
    const { id, item, scope, status, capability, label, expiresAt } = entity
    if (typeof id !== 'string' || typeof item !== 'string' || typeof capability !== 'string') continue
    if (scope !== 'session' && scope !== 'hour' && scope !== 'once' && scope !== 'always') continue
    if (status !== 'active' && status !== 'revoked' && status !== 'expired' && status !== 'ended') continue
    found.set(item, {
      id, item, scope, status, label: typeof label === 'string' ? label : capability,
      ...typeof expiresAt === 'number' ? { expiresAt } : {},
    })
  }
  return found
}

/**
 * Show one allowance under its decided approval.
 * @param props - the allowance, the current time, and the actions.
 * @returns the note.
 */
export function AllowanceNote({ allowance, jobScoped, now, t, onRevoke, onManage }: {
  readonly allowance: InboxAllowance
  /** Machines start the jobs of this Session, so its allowance ends with the job. */
  readonly jobScoped: boolean
  readonly now: number
  readonly t: InboxTranslate
  readonly onRevoke: (id: string) => void
  readonly onManage?: (() => void) | undefined
}): ReactNode {
  const active = allowance.status === 'active'
  const jobOnly = jobScoped && allowance.scope === 'session'
  const state = !active
    ? t(allowance.status === 'revoked' ? 'allowance.revoked' : 'allowance.ended')
    : allowance.expiresAt === undefined
      ? t(allowance.scope === 'always' ? 'allowance.always' : jobOnly ? 'allowance.thisJob' : 'allowance.thisSession')
      : t('allowance.minutesLeft', { n: Math.max(1, Math.ceil((allowance.expiresAt - now) / 60_000)) })
  return (
    <div className={css.grantNote}>
      <IconShieldCheckOutlineRegular size={14} />
      <span>{t('allowance.label', { label: allowance.label })} · {t(jobOnly ? 'allowance.scope.job' : `allowance.scope.${allowance.scope}`)} · {state}</span>
      {active && <Button size="xs" variant="ghost" onClick={() => { onRevoke(allowance.id) }}>{t('allowance.revoke')}</Button>}
      {onManage !== undefined && <Button size="xs" variant="ghost" onClick={onManage}>{t('allowance.manage')}</Button>}
    </div>
  )
}
