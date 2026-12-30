/**
 * Session projection of the latest environment binding and connection status, folded from the Session log.
 * @module @moonweaveai/orsus-experimental-environment/projection
 */

import type { SessionHeader } from '@moonweaveai/orsus-session'
import type { ProjectionDefinition } from '@moonweaveai/orsus-session-projection'
import type { WorkspaceLocation } from '@moonweaveai/orsus-working-directory'
import { z } from 'zod'
import type {
  EnvironmentBindingProjection,
  EnvironmentBindingState,
  EnvironmentBoundData,
  EnvironmentConnectionState,
} from './binding-types.ts'
import './session-events.ts'

declare module '@moonweaveai/orsus-session-projection/types' {
  interface SessionProjectionMap {
    /** Latest environment binding facts and connection status of the Session. */
    environmentBinding: EnvironmentBindingProjection
  }

  interface SessionProjectionStateMap {
    /** Latest environment binding facts of the Session, including `lastRemote` for legacy repair. */
    environmentBinding: EnvironmentBindingState
  }
}

const isBound = (value: unknown): value is EnvironmentBoundData =>
  typeof value === 'object' && value !== null && 'environmentId' in value

const connectionSchema: z.ZodType<EnvironmentConnectionState> = z.enum(['ready', 'connecting', 'failed'])

const wireSchema: z.ZodType<EnvironmentBindingProjection> = z.object({
  current: z.custom<EnvironmentBoundData>(isBound).nullable(),
  failed: z.boolean(),
  connection: connectionSchema,
  failure: z.string().optional(),
})

const stateSchema: z.ZodType<EnvironmentBindingState> = z.object({
  current: z.custom<EnvironmentBoundData>(isBound).nullable(),
  lastRemote: z.custom<EnvironmentBoundData>(isBound).nullable(),
  failed: z.boolean(),
  connection: connectionSchema,
  failure: z.string().optional(),
})

function sshAliasOfImage(image: string): string | undefined {
  const match = /^ssh\/([^@]+)/u.exec(image)
  return match?.[1]
}

function boundMatchesLocation(bound: EnvironmentBoundData, location: WorkspaceLocation): boolean {
  if (location.kind === 'host') return bound.isolation === 'same-world'
  if (location.kind === 'ssh') {
    if (bound.provider !== 'ssh') return false
    if (bound.owner.kind === 'ssh-profile' && bound.owner.id === location.profileId) return true
    const alias = sshAliasOfImage(bound.image)
    return alias !== undefined && (alias === location.profileId || alias === location.hostLabel)
  }
  return bound.environmentId === location.environmentId
}

/** Newest binding and connection readiness of a Session; model-visible environment facts and client status derive from it. */
export const environmentBindingProjection = {
  key: 'environmentBinding',
  stateVersion: 2,
  stateSchema,
  init: (_header?: SessionHeader): EnvironmentBindingState => ({
    current: null,
    lastRemote: null,
    failed: false,
    connection: 'ready',
  }),
  apply: (state, event): EnvironmentBindingState => {
    if (event.type === 'environment/bound') {
      const lastRemote = event.data.isolation !== 'same-world' ? event.data : state.lastRemote
      return {
        current: event.data,
        lastRemote,
        failed: false,
        connection: 'ready',
      }
    }
    if (event.type === 'environment/changed') {
      const current = event.data.current ?? null
      const lastRemote = current !== null && current.isolation !== 'same-world'
        ? current
        : event.data.previous !== undefined && event.data.previous.isolation !== 'same-world'
          ? event.data.previous
          : state.lastRemote
      const failed = event.data.reason === 'failed'
      return {
        current,
        lastRemote,
        failed,
        connection: failed ? 'failed' : 'ready',
        ...(failed && event.data.failure !== undefined ? { failure: event.data.failure } : {}),
      }
    }
    if (event.type === 'working-directory/change') {
      const location: WorkspaceLocation = event.data.location ?? { kind: 'host' }
      if (location.kind === 'host') {
        if (state.current !== null && state.current.isolation === 'same-world') {
          return {
            current: { ...state.current, workspacePath: event.data.cwd },
            lastRemote: state.lastRemote,
            failed: false,
            connection: 'ready',
          }
        }
        return {
          current: null,
          lastRemote: state.lastRemote,
          failed: false,
          connection: 'ready',
        }
      }
      if (state.current !== null && !state.failed && state.connection === 'ready' && boundMatchesLocation(state.current, location)) {
        const updated: EnvironmentBoundData = { ...state.current, workspacePath: event.data.cwd }
        return {
          current: updated,
          lastRemote: updated.isolation !== 'same-world' ? updated : state.lastRemote,
          failed: false,
          connection: 'ready',
        }
      }
      return {
        current: state.current !== null && boundMatchesLocation(state.current, location)
          ? { ...state.current, workspacePath: event.data.cwd }
          : null,
        lastRemote: state.lastRemote,
        failed: false,
        connection: 'connecting',
      }
    }
    return state
  },
  wire: {
    viewSchema: wireSchema,
    view: (state): EnvironmentBindingProjection => ({
      current: state.current,
      failed: state.failed,
      connection: state.connection,
      ...(state.failure === undefined ? {} : { failure: state.failure }),
    }),
  },
} satisfies ProjectionDefinition<'environmentBinding', EnvironmentBindingState>
