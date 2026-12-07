/** Open-turn and open-approval projection behind presence dots and the Needs approval status. */

import type { Context } from '@moonweaveai/cordis'
import type { SessionEvent } from '@moonweaveai/cantilune-session'
import type { ProjectionDefinition } from '@moonweaveai/cantilune-session-projection'
// Type-only: the `approval/asked` and `approval/decided` SessionEventMap merges.
import type {} from '@moonweaveai/cantilune-user-approval'
import { z } from 'zod'
import type { SessionActivityProjection, SessionActivityState } from './types.ts'

const stateSchema = z.object({
  turnOpen: z.boolean(),
  approvals: z.array(z.string()),
}) as z.ZodType<SessionActivityState>

const viewSchema = z.object({
  state: z.union([z.literal('idle'), z.literal('working'), z.literal('needs-approval')]),
  openApprovals: z.number().int().nonnegative(),
}) as z.ZodType<SessionActivityProjection>

/**
 * Advance the activity fold by one Session event. A turn boundary clears the approvals: an ask is always
 * answered or cancelled before its turn ends, so one that survives the boundary belongs to a crashed run.
 * @param state - activity before the event.
 * @param event - next committed Session event.
 * @returns the original state, or the advanced one.
 */
function applySessionActivity(state: SessionActivityState, event: SessionEvent): SessionActivityState {
  switch (event.type) {
    case 'turn/start':
      return { turnOpen: true, approvals: [] }
    case 'turn/end':
      return { turnOpen: false, approvals: [] }
    case 'approval/asked':
      return state.approvals.includes(event.data.id) ? state : { ...state, approvals: [...state.approvals, event.data.id] }
    case 'approval/decided':
      return state.approvals.includes(event.data.id)
        ? { ...state, approvals: state.approvals.filter(id => id !== event.data.id) }
        : state
    default:
      // Merge-extensible event union: every other event leaves the activity unchanged.
      return state
  }
}

/** Projection definition registered by {@link installSessionActivityProjection}. */
export const sessionActivityProjectionDefinition = {
  key: 'sessionActivity',
  stateSchema,
  init: (): SessionActivityState => ({ turnOpen: false, approvals: [] }),
  apply: applySessionActivity,
  wire: {
    viewSchema,
    view: (state): SessionActivityProjection => ({
      state: state.approvals.length > 0 ? 'needs-approval' : state.turnOpen ? 'working' : 'idle',
      openApprovals: state.approvals.length,
    }),
  },
  stateVersion: 1,
} satisfies ProjectionDefinition<'sessionActivity', SessionActivityState>

/**
 * Register the Session activity projection.
 * @param ctx - Session Controller context.
 */
export function installSessionActivityProjection(ctx: Context): void {
  ctx.sessionProjections.register(sessionActivityProjectionDefinition)
}
