/** One Agent's computer-use state on the environment desktop. @module */

import type { JsonValue } from '@moonweaveai/dsh-util-values'
import type { Clock } from '@moonweaveai/dsh-util-time'
import { CuaCoordinates } from '@moonweaveai/dsh-cua/src/coordinates.ts'
import { Request, StateResult, WindowsResult } from '@moonweaveai/dsh-cua/protocol'
import type { CuaAppHandle, CuaOperation } from '@moonweaveai/dsh-cua/api'
import type { EnvironmentId } from '@moonweaveai/dsh-experimental-environment'
import type { ResolvedConfig } from './config.ts'
import type { DesktopPool } from './desktop.ts'
import { AgentOperations } from './operations.ts'

/** Where an Agent's desktop runs. */
export interface DesktopPlacement {
  /** Bound environment. */
  readonly environmentId: EnvironmentId
  /** Working directory inside it. */
  readonly workspace: string
}

/** Collaborators of one {@link AgentDesktopSession}. */
export interface SessionDeps {
  /** Resolves the Agent's current placement; throws when the Agent has no usable environment. */
  readonly place: () => DesktopPlacement
  /** Shared environment display stacks. */
  readonly pool: DesktopPool
  /** Resolved settings. */
  readonly config: ResolvedConfig
  /** Clock owning command and launch timers. */
  readonly clock: Clock
}

/** The selections, snapshots, and screenshot coordinate mapping of one live Agent. */
export class AgentDesktopSession {
  private readonly operations: AgentOperations
  private generation = -1
  /** Mapping from the latest screenshot's pixels to window points. */
  coordinates = new CuaCoordinates()

  /** @param deps - collaborators. */
  constructor(private readonly deps: SessionDeps) {
    this.operations = new AgentOperations(deps.config, deps.clock)
  }

  /**
   * Run one operation on the Agent's desktop, starting the display stack when it is not running.
   * @param request - validated model request.
   * @param signal - cancels the operation.
   * @returns the JSON result of the operation.
   * @throws ComputerEnvironmentError when the Agent is unbound, bound to the Host, or the desktop cannot start.
   * @throws NativeError for operation refusals.
   */
  operate(request: CuaOperation, signal: AbortSignal): Promise<JsonValue> {
    const { environmentId, workspace } = this.deps.place()
    return this.deps.pool.use(environmentId, workspace, signal, async (desktop, combined) => {
      if (desktop.generation !== this.generation) {
        this.generation = desktop.generation
        this.reset()
      }
      const native = this.coordinates.parameters(request)
      const result = await this.operations.dispatch(desktop, request, native, combined)
      if (request.method === 'getState') {
        const state = StateResult.parse(result)
        this.coordinates.observe(state.appHandle, state.windows, state.windowId ?? undefined)
      }
      if (request.method === 'listWindows') this.coordinates.observe(request.params.appHandle as CuaAppHandle, WindowsResult.parse(result))
      return result
    })
  }

  /** Forget application selections, snapshots, and the screenshot mapping after the Agent's binding changed. */
  reset(): void {
    this.operations.reset()
    this.coordinates = new CuaCoordinates()
  }
}

/**
 * Validate model arguments.
 * @param args - tool arguments.
 * @returns the typed request.
 * @throws ZodError when the arguments are not a `cua` request.
 */
export function parseRequest(args: unknown): CuaOperation {
  return Request.parse(args)
}
