/** The agent's active allowances, each revocable. */

import { useCallback, useId, useRef, useState, type ReactNode } from 'react'
import { Button, SettingRow } from '@moonweaveai/dsh-client-ui-primitives'
import type { AllowanceView } from '@moonweaveai/dsh-experimental-autonomy/types'
import type { AllowancePort } from '../client/port.ts'
import { useRead } from '../agent/use-read.ts'
import { Failure } from './Failure.tsx'
import { failureMessage, formatTime, TRANSPORT_FAILURE, type FailureMessage, type ProfileTranslate } from './model.ts'
import css from './ResidentProfile.module.css'

/** Inputs of the allowance list. */
export interface AllowancesProps {
  /** Agent whose allowances are listed. */
  readonly residentId: string
  /** The `autonomyAllowance` Remote namespace. */
  readonly port: AllowancePort
  /** Space access lifetime of the surface, when the owner has one. */
  readonly accessSignal?: AbortSignal | undefined
  /** Translate in the resident profile namespace. */
  readonly t: ProfileTranslate
}

/**
 * List the active allowances that let the agent repeat an approved action, and revoke them one at a time.
 * @param props - agent, Remote namespace, and translator.
 * @returns the section.
 */
export function Allowances({ residentId, port, accessSignal, t }: AllowancesProps): ReactNode {
  const id = useId()
  const read = useCallback((signal: AbortSignal) => port.list({ residentId }, signal), [port, residentId])
  const list = useRead(read, accessSignal)
  const [busy, setBusy] = useState<string>()
  const [failure, setFailure] = useState<FailureMessage>()
  const running = useRef(false)
  const revoke = async (allowance: AllowanceView): Promise<void> => {
    if (running.current) return
    running.current = true
    setBusy(allowance.id)
    setFailure(undefined)
    try {
      const result = await port.revoke({ id: allowance.id })
      if (!result.ok) setFailure(failureMessage(result.error))
    } catch (_error: unknown) {
      // The outcome is unknown; the reread below shows what the Host stored.
      setFailure(TRANSPORT_FAILURE)
    } finally {
      running.current = false
      setBusy(undefined)
      list.reload()
    }
  }
  const rows = list.value ?? []
  return (
    <section className={css.section} aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className={css.heading}>{t('allowances.title')}</h3>
      <p className={css.secondary}>{t('allowances.description')}</p>
      {list.value !== undefined && rows.length === 0 && <p className={css.empty}>{t('allowances.none')}</p>}
      {list.value === undefined && list.failure === undefined && <p className={css.secondary} role="status">{t('allowances.loading')}</p>}
      {rows.length > 0 && <ul className={css.rows}>
        {rows.map(allowance => (
          <li key={allowance.id} className={css.row}>
            <SettingRow
              label={allowance.toolName}
              desc={`${t(`allowances.scope.${allowance.scope}`)} · ${t('allowances.until', { time: formatTime(allowance.expiresAt) })}${allowance.uses > 0 ? ` · ${t('allowances.uses', { count: allowance.uses })}` : ''}`}
              control={(
                <Button size="sm" variant="ghost" disabled={busy !== undefined}
                  aria-label={t('allowances.revokeFor', { tool: allowance.toolName })}
                  onClick={() => { void revoke(allowance) }}>
                  {t(busy === allowance.id ? 'allowances.revoking' : 'allowances.revoke')}
                </Button>
              )}
            />
          </li>
        ))}
      </ul>}
      {list.failure !== undefined && <div className={css.failureRow}>
        <Failure t={t} message={list.failure} />
        <Button size="sm" variant="outline" onClick={list.reload}>{t('profile.retry')}</Button>
      </div>}
      {failure !== undefined && <Failure t={t} message={failure} />}
    </section>
  )
}
