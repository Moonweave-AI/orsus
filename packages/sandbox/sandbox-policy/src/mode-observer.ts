/**
 * Reader of a Session's `sandbox/mode` for a command tool that must refuse a confined Session on a route with no
 * sandbox policy service mounted. It reads the projection, then live events, then the persisted log.
 * @module @moonweaveai/orsus-sandbox-policy/mode-observer
 */

import type { Context } from '@moonweaveai/cordis'
import type { SandboxMode } from '@moonweaveai/orsus-sandbox'
import type { Session } from '@moonweaveai/orsus-session'
import { SANDBOX_MODES } from './session-mode.ts'

interface SandboxModeProjectionHost {
  register(definition: {
    key: 'sandboxMode'
    stateVersion: number
    stateSchema: { parse(value: unknown): SandboxMode | null }
    init(): SandboxMode | null
    apply(state: SandboxMode | null, event: { readonly type: string; readonly data?: unknown }): SandboxMode | null
  }): () => void
  stateOf(session: Session, key: 'sandboxMode'): SandboxMode | null | undefined
}

interface PersistedSessionEvent {
  readonly type: string
  readonly data?: unknown
}

interface SandboxPersistenceHandle {
  read(
    offset?: number,
    length?: number,
    options?: { readonly signal?: AbortSignal },
  ): Promise<{ readonly events: readonly PersistedSessionEvent[] }>
  close(): Promise<void>
}

interface SandboxPersistenceHost {
  open(id: Session['id'], access: 'read', options?: { readonly signal?: AbortSignal }): Promise<SandboxPersistenceHandle>
}

const VALID_MODES: ReadonlySet<string> = new Set(SANDBOX_MODES)

function sandboxModeFromEvent(event: { readonly type: string; readonly data?: unknown }): SandboxMode | undefined {
  if (event.type !== 'sandbox/mode' || typeof event.data !== 'object' || event.data === null || !('mode' in event.data)) return undefined
  const value = event.data.mode
  return typeof value === 'string' && VALID_MODES.has(value) ? value as SandboxMode : undefined
}

/** How one consumer observes modes. */
export interface SandboxModeObserverOptions {
  /** Effect label of the `sandboxMode` projection registration. */
  readonly label: string
  /** Register that projection; false where the mounted policy service already registers it. */
  readonly registerProjection: boolean
}

/** A live observation of Session sandbox modes. */
export interface SandboxModeObserver {
  /**
   * Read the mode a Session last set.
   * @param session - the calling Session.
   * @param signal - cancels the persisted read.
   * @returns the mode, or undefined when the Session never set one or has no readable log.
   * @throws when the persisted log cannot be opened or read for any reason but a missing Session.
   */
  read(session: Session, signal?: AbortSignal): Promise<SandboxMode | undefined>
  /** Stop observing before the owning context is disposed. */
  dispose(): void
}

/**
 * Observe persisted and live `sandbox/mode` state on a plugin context.
 * @param ctx - plugin context owning the projection and event subscriptions.
 * @param options - the consumer's effect label and whether it registers the projection.
 * @returns the reader of Session modes.
 */
export function observeSandboxModes(ctx: Context, options: SandboxModeObserverOptions): SandboxModeObserver {
  const live = new WeakMap<Session, SandboxMode>()
  const stopEvents = ctx.on('session/event', (session, event) => {
    const mode = sandboxModeFromEvent(event)
    if (mode !== undefined) live.set(session, mode)
  })
  const projectionHost = (): SandboxModeProjectionHost | undefined =>
    (ctx as Context & { get(key: 'sessionProjections'): SandboxModeProjectionHost | undefined }).get('sessionProjections')
  const persistenceHost = (): SandboxPersistenceHost | undefined =>
    (ctx as Context & { get(key: 'sessionPersistence'): SandboxPersistenceHost | undefined }).get('sessionPersistence')
  const projectionHandle = !options.registerProjection ? undefined : (ctx as Context & {
    inject(
      deps: ['sessionProjections'],
      callback: (scope: Context & { get(key: 'sessionProjections'): SandboxModeProjectionHost }) => void,
    ): { dispose(): unknown }
  }).inject(['sessionProjections'], (scope) => {
    const host = scope.get('sessionProjections')
    scope.effect(() => host.register({
      key: 'sandboxMode',
      stateVersion: 1,
      stateSchema: {
        parse(value: unknown): SandboxMode | null {
          if (value === null) return null
          if (typeof value === 'string' && VALID_MODES.has(value)) return value as SandboxMode
          throw new TypeError('invalid sandboxMode projection state')
        },
      },
      init: () => null,
      apply: (state, event) => sandboxModeFromEvent(event) ?? state,
    }), options.label)
  })
  return {
    async read(session, signal) {
      const projected = projectionHost()?.stateOf(session, 'sandboxMode')
      if (projected !== undefined && projected !== null) return projected
      const seen = live.get(session)
      if (seen !== undefined) return seen
      const persistence = persistenceHost()
      if (persistence === undefined || !session.id) return undefined
      let handle: SandboxPersistenceHandle
      try {
        handle = await persistence.open(session.id, 'read', signal === undefined ? undefined : { signal })
      } catch (error: unknown) {
        if (error instanceof Error && error.name === 'SessionNotFoundError') return undefined
        throw error
      }
      try {
        const { events } = await handle.read(undefined, undefined, signal === undefined ? undefined : { signal })
        for (const event of events.toReversed()) {
          const mode = sandboxModeFromEvent(event)
          if (mode !== undefined) return mode
        }
        return undefined
      } finally {
        await handle.close()
      }
    },
    dispose() {
      stopEvents()
      void projectionHandle?.dispose()
    },
  }
}
