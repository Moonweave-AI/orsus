/** One Agent's computer-use state on the environment desktop. @module */

import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { Clock } from '@moonweaveai/orsus-util-time'
import { CuaCoordinates, type CompressedUiNode, type UiBounds } from '@moonweaveai/orsus-cua'
import { Request, StateResult, WindowsResult } from '@moonweaveai/orsus-cua/protocol'
import type { CuaAppHandle, CuaOperation } from '@moonweaveai/orsus-cua/api'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { EnvironmentId, EnvironmentOwner } from '@moonweaveai/orsus-experimental-environment'
import type { ResolvedConfig } from './config.ts'
import type { DesktopPool, SupervisedBrowserAccess } from './desktop.ts'
import { ComputerEnvironmentError } from './errors.ts'
import { AgentOperations } from './operations.ts'

/** Where an Agent's desktop runs. */
export interface DesktopPlacement {
  /** Bound environment. */
  readonly environmentId: EnvironmentId
  /** Working directory inside it. */
  readonly workspace: string
  /** Owning principal (for example a resident) scoping shared supervised browser lookups. */
  readonly owner?: EnvironmentOwner | undefined
}

/**
 * Resolve where an Agent's desktop runs.
 * @param bindings - the environment binding service.
 * @param agent - the Agent whose binding is read.
 * @returns the bound environment and workspace.
 * @throws ComputerEnvironmentError `COMPUTER_ENV_NOT_BOUND` without a binding, `COMPUTER_ENV_UNSUPPORTED` for the Host's own world.
 */
export function placementOf(bindings: Context['environmentBindings'], agent: Agent): DesktopPlacement {
  const binding = bindings.current(agent)
  if (binding === undefined) {
    throw new ComputerEnvironmentError(
      `Agent ${agent.id} is not bound to an environment; bind it before it uses the desktop (the /environment command or a charter environment section).`,
      'COMPUTER_ENV_NOT_BOUND',
    )
  }
  if (binding.data.isolation === 'same-world') {
    throw new ComputerEnvironmentError(
      'No Host computer-use provider is registered for this Host-bound Agent. Enable or build a Host CUA driver (for example `@moonweaveai/orsus-experimental-cua-macos` via `pnpm --filter @moonweaveai/orsus-experimental-cua-macos run build:native` on macOS), or bind the Agent to an isolated desktop container environment.',
      'COMPUTER_ENV_UNSUPPORTED',
    )
  }
  return {
    environmentId: binding.data.environmentId,
    workspace: binding.data.workspacePath,
    owner: binding.data.owner,
  }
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
  /** Optional shared supervised browser lookup/ensure collaborator so desktop attaches to the supervised Chromium instance. */
  readonly supervisedBrowser?: SupervisedBrowserAccess | undefined
}

/** The selections, snapshots, and screenshot coordinate mapping of one live Agent. */
export class AgentDesktopSession {
  private readonly operations: AgentOperations
  private generation = -1
  /** Mapping from the latest screenshot's pixels to window points. */
  coordinates = new CuaCoordinates()

  /** @param deps - collaborators. */
  constructor(private readonly deps: SessionDeps) {
    this.operations = new AgentOperations(
      deps.config,
      deps.clock,
      deps.supervisedBrowser === undefined
        ? undefined
        : { placement: () => deps.place(), access: deps.supervisedBrowser },
    )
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
      // A handle from an earlier desktop run names the cause, not a missing screenshot of a window that no longer exists.
      const params: Readonly<Record<string, unknown>> = request.params
      if (typeof params.appHandle === 'string') this.operations.assertCurrentHandle(desktop, params.appHandle)
      const native = this.coordinates.parameters(request, { generation: desktop.generation })
      const result = await this.operations.dispatch(desktop, request, native, combined)
      if (request.method === 'getState') {
        const state = StateResult.parse(result)
        this.coordinates.observe(state.appHandle, state.windows, state.windowId ?? undefined, { generation: desktop.generation })
      }
      if (request.method === 'listWindows') {
        const windows = WindowsResult.parse(result)
        this.coordinates.observe(request.params.appHandle as CuaAppHandle, windows, undefined, { generation: desktop.generation })
      }
      return result
    })
  }

  /**
   * Read the most recently attached desktop generation counter (`-1` before first operation or after reset).
   * @returns desktop generation number.
   */
  currentGeneration(): number {
    return this.generation
  }

  /**
   * Read the display point of the Agent's latest pointer input on this desktop.
   * @returns the point in display pixels, or `undefined` before any pointer input.
   */
  lastPointer(): { readonly x: number; readonly y: number } | undefined {
    return this.operations.lastPointer()
  }

  /** Forget application selections, snapshots, and the screenshot mapping after the Agent's binding changed. */
  reset(): void {
    this.operations.reset()
    this.coordinates = new CuaCoordinates()
  }

  /**
   * Look up the observed compressed UI node and screen bounds for an element target.
   * @param appHandle - selected application handle.
   * @param params - raw operation parameters.
   * @returns matched compressed node and screen bounds when available.
   */
  lookupActivityTarget(
    appHandle: string,
    params: Readonly<Record<string, unknown>>,
  ): { readonly node?: CompressedUiNode | undefined; readonly bounds?: UiBounds | undefined } {
    return this.operations.lookupActivityTarget(appHandle, params)
  }

  /**
   * Read the latest compressed accessibility nodes observed for `appHandle`.
   * @param appHandle - selected application handle.
   * @returns cached compressed UI nodes.
   */
  latestCompressedNodes(appHandle: string): readonly CompressedUiNode[] {
    return this.operations.latestCompressedNodes(appHandle)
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
