/** In-place stop notice shown above the composer when computer input verification fails. */

import {
  IconCloseOutlineRegular, IconRefreshOutlineRegular, IconUserOutlineRegular,
  IconWarningTriangleOutlineRegular,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type {
  UnverifiedInputStopNoticeState, UnverifiedInputStopReason,
} from './computer-control-state.ts'
import css from './UnverifiedInputStopNotice.module.css'

/** Injected state and recovery actions for {@link UnverifiedInputStopNotice}. */
export interface UnverifiedInputStopNoticeInjected {
  /** Hand screen control to the user manually so they can resolve the blocked step. */
  readonly takeOver: () => void
  /** Dismiss the notice and invite the agent to re-check the screen and retry the step. */
  readonly retry: () => void
  /** Dismiss the notice without taking another action. */
  readonly dismiss: () => void
  readonly hooks: {
    readonly unverifiedNotice: {
      getSnapshot(): UnverifiedInputStopNoticeState | null
      subscribe(listener: () => void): () => void
    }
  }
}

/** Props passed to {@link UnverifiedInputStopNotice} through `conversation.input.dock`. */
export type UnverifiedInputStopNoticeProps =
  PropsRuntime<'conversation.input.dock'>
  & PropsLocale<'chat'>
  & InjectFace<UnverifiedInputStopNoticeInjected>

function copyKeysForReason(reason: UnverifiedInputStopReason): {
  title:
    | 'unverifiedStop.title.secureField'
    | 'unverifiedStop.title.targetDrifted'
    | 'unverifiedStop.title.elevationBlocked'
    | 'unverifiedStop.title.generic'
  body:
    | 'unverifiedStop.body.secureField'
    | 'unverifiedStop.body.targetDrifted'
    | 'unverifiedStop.body.elevationBlocked'
    | 'unverifiedStop.body.generic'
} {
  switch (reason) {
    case 'secureField':
      return { title: 'unverifiedStop.title.secureField', body: 'unverifiedStop.body.secureField' }
    case 'targetDrifted':
      return { title: 'unverifiedStop.title.targetDrifted', body: 'unverifiedStop.body.targetDrifted' }
    case 'elevationBlocked':
      return { title: 'unverifiedStop.title.elevationBlocked', body: 'unverifiedStop.body.elevationBlocked' }
    case 'generic':
      return { title: 'unverifiedStop.title.generic', body: 'unverifiedStop.body.generic' }
  }
}

/**
 * Clear in-place notice rendered above the composer when a screen or computer run stops because
 * input verification failed (secure field refused, target drifted, OS elevation blocked, or generic).
 * Offers immediate manual takeover and retry actions.
 * @param props - Reactive notice hook, takeover/retry/dismiss callbacks, and chat translator.
 * @returns The warning notice element, or `null` when no unverified stop notice is active.
 */
export function UnverifiedInputStopNotice({
  takeOver, retry, dismiss, useUnverifiedNotice, t,
}: UnverifiedInputStopNoticeProps) {
  const notice = useUnverifiedNotice(state => state)
  if (notice === null) return null

  const keys = copyKeysForReason(notice.reason)
  const title = t(keys.title)
  const body = t(keys.body)

  return (
    <div
      className={css.notice}
      role="alert"
      aria-label={t('unverifiedStop.aria')}
      data-unverified-stop-notice={notice.reason}
    >
      <div className={css.lead}>
        <span className={css.icon} aria-hidden="true">
          <IconWarningTriangleOutlineRegular size={16} />
        </span>
        <div className={css.copy}>
          <span className={css.title}>{title}</span>
          <span className={css.body}>{body}</span>
          {notice.detail !== undefined && notice.detail !== body && (
            <span className={css.detail} data-unverified-detail>{notice.detail}</span>
          )}
        </div>
      </div>

      <div className={css.actions}>
        <button
          type="button"
          className={css.actionButton}
          data-unverified-take-over
          onClick={takeOver}
        >
          <IconUserOutlineRegular size={12} aria-hidden="true" />
          <span>{t('unverifiedStop.action.takeOver')}</span>
        </button>
        <button
          type="button"
          className={css.secondaryButton}
          data-unverified-retry
          onClick={retry}
        >
          <IconRefreshOutlineRegular size={12} aria-hidden="true" />
          <span>{t('unverifiedStop.action.retry')}</span>
        </button>
        <button
          type="button"
          className={css.dismissButton}
          aria-label={t('unverifiedStop.action.dismiss')}
          data-unverified-dismiss
          onClick={dismiss}
        >
          <IconCloseOutlineRegular size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}
