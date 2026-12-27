/** Session projections of a stand-in conversation, folded with the shipped definition. */
import type { SessionEvent } from '@moonweaveai/orsus-session'
import { cliWorkerResultsProjectionDefinition } from '../src/projection.ts'

export const loggedWorkerResults = {
  stateOf: (session: { loggedEvents: () => readonly SessionEvent[] }): string[] => {
    const { apply, init } = cliWorkerResultsProjectionDefinition
    return session.loggedEvents().reduce((state, event) => apply(state, event), init())
  },
}
