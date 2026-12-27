/**
 * Notice shown in place of the Conversation while a requested Session is being opened, after it could not be opened, and
 * when the active Space does not offer it.
 */

import { Button, EmptyState, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { UnavailableSessionProps } from '../contract/slots.ts'
import css from './UnavailableSession.module.css'

/**
 * Show how far a requested Session is: opening, failed with a retry, or missing from the Space.
 * @param props - locale seat, the notice to show and the new-Session action.
 * @returns the loading or empty state.
 */
export function UnavailableSession({ t, startSession, unavailable, opening }: UnavailableSessionProps) {
  if (unavailable !== true && opening !== undefined) {
    const { failure } = opening
    if (failure === undefined) {
      return (
        <div className={css.opening} role="status">
          <kit.Spin />
          <span>{t('opening.title')}</span>
        </div>
      )
    }
    return (
      <div role="alert">
        <EmptyState
          illustration="messages"
          title={t('opening.failed.title')}
          body={failure.detail === undefined ? t('opening.failed.body') : t('opening.failed.detail', { detail: failure.detail })}
          action={<Button variant="primary" size="md" onClick={failure.retry}>{t('opening.failed.action')}</Button>}
        />
      </div>
    )
  }
  return (
    <EmptyState
      illustration="messages"
      title={t('route.unavailable.title')}
      body={t('route.unavailable.body')}
      action={<Button variant="primary" size="md" onClick={() => { startSession() }}>{t('route.unavailable.action')}</Button>}
    />
  )
}
