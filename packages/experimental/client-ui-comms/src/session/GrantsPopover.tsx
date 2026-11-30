/** Allowance popover of the Session chrome: the agent's active allowances with revoke, and the capability request cards. */
import type { ReactNode } from 'react'
import { IconShieldOutlineRegular, lab } from '@moonweaveai/dsh-client-ui-primitives'
import type { AllowanceEntity } from '../kinds.ts'
import { CapabilityRequests, capabilityLabel, type GrantChoice } from './CapabilityRequests.tsx'
import type { SessionTranslate } from './translate.ts'
import css from './SessionPanel.module.css'

const MINUTE = 60_000

/** Props of {@link GrantsPopover}. */
export interface GrantsPopoverProps {
  /** Name of the Session agent, used in sentences. */
  readonly agentName: string
  /** Allowances of the Session agent; entries that are not active are not listed. */
  readonly allowances: readonly AllowanceEntity[]
  /** Epoch milliseconds the remaining time of an hour allowance is measured from. */
  readonly now: number
  /** The viewer may not grant or revoke. */
  readonly viewer: boolean
  /** Translator of the Session chrome namespace. */
  readonly t: SessionTranslate
  /** Revoke the allowance with this id. */
  readonly onRevoke: (id: string) => void
  /** Grant a capability for a session or an hour. */
  readonly onGrant: (choice: GrantChoice) => void
  /** Close the popover. */
  readonly onClose: () => void
}

/**
 * Render the allowance popover. Escape closes it; an allowance never carries over to a branch, and an agent never grants.
 * @param props - allowances, request callbacks, and copy.
 * @returns the dialog.
 */
export function GrantsPopover({ agentName, allowances, now, viewer, t, onRevoke, onGrant, onClose }: GrantsPopoverProps): ReactNode {
  const active = allowances.filter(allowance => allowance.status === 'active')
  const granted = new Set(active.map(allowance => allowance.capability))
  return (
    <div className={css.grants} role="dialog" aria-label={t('grantsAndAccess')}
      onKeyDown={(event) => { if (event.key === 'Escape') onClose() }}>
      <div className={css.menuLabel}>{t('activeAllowances')}<span className={css.count}> {active.length}</span></div>
      {active.length === 0 && <div className={css.note}>{t('noActiveAllowancesAsksEach', { agentName })}</div>}
      {active.map((allowance) => {
        const name = capabilityLabel(t, allowance.capability)
        const minutes = Math.max(1, Math.round(((allowance.expiresAt ?? now) - now) / MINUTE))
        const uses = allowance.uses
        return (
          <div className={css.row} key={allowance.id} data-allowance={allowance.id}>
            <IconShieldOutlineRegular size={14} />
            <span className={css.grow}>
              <span className={css.rowTitle}>{name}</span>
              <span className={css.caption}>
                {allowance.scope === 'hour' ? t('validForHour') : allowance.scope === 'once' ? t('validOnce') : t('validForThisSession')}
                {allowance.expiresAt === undefined ? '' : ` · ${t('minLeft', { minutes })}`}
                {` · ${t('usedX', { uses })}`}
              </span>
            </span>
            <lab.Button size="xs" v="ghost" disabled={viewer} aria-label={t('revoke', { name })}
              onClick={() => { onRevoke(allowance.id) }}>{t('revoke2')}</lab.Button>
          </div>
        )
      })}
      <div className={css.sep} />
      <div className={css.menuLabel}>{t('requestsFrom', { agentName })}</div>
      <CapabilityRequests agentName={agentName} granted={granted} viewer={viewer} t={t} onGrant={onGrant} />
      <div className={css.note}>{t('agentsCannotRaiseTheirOwn')}</div>
    </div>
  )
}
