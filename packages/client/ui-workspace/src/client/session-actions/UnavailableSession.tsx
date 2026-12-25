/** Notice shown in place of the Conversation when its address names a Session the active Space does not offer. */

import { Button, EmptyState } from '@moonweaveai/orsus-client-ui-primitives'
import type { UnavailableSessionProps } from '../contract/slots.ts'

/**
 * Explain the missing Session and offer a new one.
 * @param props - locale seat and the new-Session action.
 * @returns the empty state.
 */
export function UnavailableSession({ t, startSession }: UnavailableSessionProps) {
  return (
    <EmptyState
      illustration="messages"
      title={t('route.unavailable.title')}
      body={t('route.unavailable.body')}
      action={<Button variant="primary" size="md" onClick={() => { startSession() }}>{t('route.unavailable.action')}</Button>}
    />
  )
}
