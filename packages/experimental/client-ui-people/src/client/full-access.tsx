/** Risk acknowledgement before an agent form selects Full access. */
import { useState, type ReactNode } from 'react'
import { RiskConfirmation } from '@moonweaveai/orsus-client-ui-primitives'
import type { PeopleT } from './locales.ts'

/**
 * Report whether a form change raises an agent to Full access. A `null` value follows the workspace default.
 * @param next - the requested autonomy.
 * @param current - the autonomy values the agent has now, such as the saved value and the form value.
 * @param inherited - the workspace default that `null` follows.
 * @returns `true` when the effective next mode is Full access and no current value already is.
 */
export function raisesToFullAccess(
  next: 'ask' | 'auto' | 'full' | null,
  current: readonly ('ask' | 'auto' | 'full' | null)[],
  inherited: 'ask' | 'auto' | 'full',
): boolean {
  return (next ?? inherited) === 'full' && current.every(value => (value ?? inherited) !== 'full')
}

/** Props of {@link FullAccessFormConfirmation}. */
export interface FullAccessFormConfirmationProps {
  readonly t: PeopleT
  /** Name of the existing agent being edited, or `undefined` for an agent the form creates. */
  readonly agentName: string | undefined
  /** Keep the previous form value. */
  readonly onCancel: () => void
  /** Put Full access into the form; the form's own Save or Create applies it. */
  readonly onConfirm: () => void
}

/**
 * Render the acknowledgement for one pending Full access choice. Mount it only while a choice is pending.
 * @param props - copy, the agent name, and the callbacks.
 * @returns the confirmation dialog.
 */
export function FullAccessFormConfirmation({ t, agentName, onCancel, onConfirm }: FullAccessFormConfirmationProps): ReactNode {
  const [acknowledged, setAcknowledged] = useState(false)
  return (
    <RiskConfirmation
      soft
      open
      title={agentName === undefined ? t('fullAccess.newTitle') : t('fullAccess.agentTitle', { name: agentName })}
      description={agentName === undefined ? t('fullAccess.createDesc') : t('fullAccess.saveDesc', { name: agentName })}
      acknowledgeLabel={t('fullAccess.acknowledge')}
      cancelLabel={t('cancel')}
      closeLabel={t('close')}
      confirmLabel={t('fullAccess.confirm')}
      acknowledged={acknowledged}
      onAcknowledgedChange={setAcknowledged}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  )
}
