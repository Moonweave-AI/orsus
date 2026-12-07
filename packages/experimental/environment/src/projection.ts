/**
 * Session projection of the latest environment binding, folded from the Session log.
 * @module @moonweaveai/cantilune-experimental-environment/projection
 */

import type { ProjectionDefinition } from '@moonweaveai/cantilune-session-projection'
import { z } from 'zod'
import type { EnvironmentBindingState, EnvironmentBoundData } from './binding-types.ts'
import './session-events.ts'

declare module '@moonweaveai/cantilune-session-projection/types' {
  interface SessionProjectionStateMap {
    /** Latest environment binding facts of the Session. */
    environmentBinding: EnvironmentBindingState
  }
}

const isBound = (value: unknown): value is EnvironmentBoundData => typeof value === 'object' && value !== null && 'environmentId' in value

/** Newest binding of a Session; the model-visible environment facts and the Files tab derive from it. */
export const environmentBindingProjection = {
  key: 'environmentBinding',
  stateVersion: 1,
  stateSchema: z.object({ current: z.custom<EnvironmentBoundData>(isBound).nullable(), failed: z.boolean() }),
  init: (): EnvironmentBindingState => ({ current: null, failed: false }),
  apply: (state, event) => {
    if (event.type === 'environment/bound') return { current: event.data, failed: false }
    if (event.type === 'environment/changed') return { current: event.data.current ?? null, failed: event.data.reason === 'failed' }
    return state
  },
} satisfies ProjectionDefinition<'environmentBinding', EnvironmentBindingState>
