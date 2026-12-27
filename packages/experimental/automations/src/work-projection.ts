/**
 * Marks the work Session of an automation, so navigation lists it under the rule's name although it is an agent thread.
 * @module @moonweaveai/orsus-experimental-automations/work-projection
 */

import type { ProjectionDefinition } from '@moonweaveai/orsus-session-projection'
import { z } from 'zod'

declare module '@moonweaveai/orsus-session-projection/types' {
  interface SessionProjectionMap {
    /** Whether an automation hands its work to this Session. */
    automationWork: boolean
  }
  interface SessionProjectionStateMap {
    /** Whether an automation trigger reached the Session. */
    automationWork: boolean
  }
}

/** True once a trigger sent by an automation is recorded in the Session. */
export const automationWorkProjection = {
  key: 'automationWork',
  stateVersion: 1,
  stateSchema: z.boolean(),
  init: (): boolean => false,
  apply: (state, event): boolean => {
    if (state || event.type !== 'user/message') return state
    const source: { readonly kind?: unknown; readonly source?: unknown } = event.data.source
    return source.kind === 'duty-trigger' && source.source === 'automations'
  },
  wire: { viewSchema: z.boolean(), view: state => state },
} satisfies ProjectionDefinition<'automationWork', boolean>
