/** What the transcript shows when a conversation cannot be opened: what happened, and the part that can still be read. */

import type {} from '@moonweaveai/orsus-api-session-controller/types'
import type { SessionSnapshot } from '@moonweaveai/orsus-api-session-controller/client'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import { EmptyState } from '@moonweaveai/orsus-client-ui-primitives'
import type { NS } from '../locale.ts'
import css from './ChatView.module.css'

/**
 * Explain a failed open without ids or file paths.
 * @param props.error - the refusal the history stream ended with.
 * @param props.empty - whether no transcript is on screen.
 * @param props.t - Chat locale seat.
 * @returns the explanation, followed by the readable messages of a damaged or newer conversation.
 */
export function OpenFailure({ error, empty, t }: {
  readonly error: NonNullable<SessionSnapshot['openError']>
  readonly empty: boolean
} & PropsLocale<typeof NS>) {
  const readable = error.code === 'session/unreadable' ? error.details : undefined
  const body = readable === undefined ? t('chat.loadError')
    : readable.reason === 'unsupported' ? t('chat.unreadableNewer')
      : t(readable.messages.length === 0 ? 'chat.unreadableEmpty' : 'chat.unreadableDamaged')
  if (!empty) return <div className={css.openError} role="alert">{body}</div>
  return (
    <div role="alert">
      {readable === undefined || readable.messages.length === 0
        ? <EmptyState illustration="error" title={t('chat.loadErrorTitle')} body={body} />
        // With something to read, the explanation stays one line so the recovered text is on the first screen.
        : <div className={css.openError}>{body}</div>}
      {readable !== undefined && readable.messages.map((message, index) => (
        <div key={index} className={css.readable} data-role={message.role}>
          <span>{t(message.role === 'user' ? 'chat.readableYou' : 'chat.readableAgent')}</span>
          <p>{message.text}</p>
        </div>
      ))}
    </div>
  )
}
