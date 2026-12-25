/**
 * One observable that follows whichever Session is active.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench/client/follow-session
 */

import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { SessionId } from '@moonweaveai/orsus-session/types'

/**
 * Observe a per-Session value of the active Session.
 * @param active - id of the active Session.
 * @param select - source of the value for one Session; undefined when the Session has none.
 * @param absent - value without an active Session or without a source.
 * @param bindings - changes when a Session may have gained or replaced its source.
 * @returns the value, notifying when it changes and when the active Session or its source changes.
 */
export function followSession<T>(
  active: ObservableSnapshot<SessionId | undefined>,
  select: (sessionId: SessionId) => ObservableSnapshot<T> | undefined,
  absent: T,
  bindings?: Pick<ObservableSnapshot<unknown>, 'subscribe'>,
): ObservableSnapshot<T> {
  const current = (): ObservableSnapshot<T> | undefined => {
    const sessionId = active.getSnapshot()
    return sessionId === undefined ? undefined : select(sessionId)
  }
  return {
    getSnapshot: () => {
      const source = current()
      return source === undefined ? absent : source.getSnapshot()
    },
    subscribe: (listener) => {
      let stop = current()?.subscribe(listener)
      const resubscribe = (): void => {
        stop?.()
        stop = current()?.subscribe(listener)
        listener()
      }
      const stopActive = active.subscribe(resubscribe)
      const stopBindings = bindings?.subscribe(resubscribe)
      return () => {
        stopBindings?.()
        stopActive()
        stop?.()
      }
    },
  }
}
