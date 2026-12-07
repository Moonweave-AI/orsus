/**
 * Placement provider (`ctx.mcpPlacement`): grants an MCP server the execution world of the environment bound to its
 * owning Agent. The server's stdio process and port-forward relays then run inside that environment, so they are
 * visible only there.
 *
 * @module @moonweaveai/cantilune-experimental-mcp-environment
 */

import { Service, type Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { brandString } from '@moonweaveai/cantilune-brand'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import type { McpPlacementProvider, McpPlacementRequest, McpPlacementTarget } from '@moonweaveai/cantilune-mcp-client'
import type { EnvironmentLease } from '@moonweaveai/cantilune-experimental-environment'
import RemoteHelperSubprocessRuntime from '@moonweaveai/cantilune-subprocess-remote-helper'
import type { SubprocessRuntime } from '@moonweaveai/cantilune-subprocess'
import { McpPlacementError } from './errors.ts'
import type {} from '@moonweaveai/cantilune-remote-helper'

export { McpPlacementError } from './errors.ts'
export type { McpPlacementErrorCode } from './errors.ts'

/** Live targets of one Session, ended together when its binding changes. */
interface OpenTarget {
  readonly end: () => void
}

function agentOf(ctx: Context, owner: object): Agent {
  if (!('id' in owner) || typeof owner.id !== 'string') {
    throw new McpPlacementError('The server is not owned by an Agent, so it has no environment to run in.', 'MCP_PLACEMENT_OWNER')
  }
  const agent = ctx.agents.get(brandString<SessionId>(owner.id))
  if (agent !== owner) {
    throw new McpPlacementError('The server owner is not a live Agent, so it has no environment to run in.', 'MCP_PLACEMENT_OWNER')
  }
  return agent
}

/** Provides `ctx.mcpPlacement` from the Agent bindings of `ctx.environmentBindings`. */
export class McpEnvironmentPlacement extends Service implements McpPlacementProvider {
  static inject = ['agents', 'environments', 'environmentBindings', 'remoteHelper']

  private readonly open_ = new Map<SessionId, Set<OpenTarget>>()
  private sequence = 0

  /**
   * @param ctx - plugin context supplying the Agent registry, environments, bindings, and remote-helper registry.
   */
  constructor(ctx: Context) {
    super(ctx, 'mcpPlacement')
    // A rebinding or release ends the old environment, so servers started in it must reconnect in the new one.
    ctx.on('environment/changed', (sessionId) => { this.endSession(sessionId) })
    ctx.on('agent/disposed', ({ agent }) => { this.endSession(agent.id) })
    ctx.effect(() => () => { for (const id of [...this.open_.keys()]) this.endSession(id) }, 'mcp-environment.targets')
  }

  /**
   * Lease the owner's bound environment and expose its subprocess runtime.
   * @param request - owner Agent, server name, and cancellation.
   * @returns the target; closing it ends processes started through it and releases the lease.
   * @throws McpPlacementError when the owner is not a live Agent, has no environment binding, or the environment has no subprocess runtime.
   */
  async open(request: McpPlacementRequest): Promise<McpPlacementTarget> {
    const agent = agentOf(this.ctx, request.owner)
    const binding = this.ctx.environmentBindings.current(agent)
    if (binding === undefined) {
      throw new McpPlacementError(
        `Agent ${agent.id} is not bound to an environment; bind it before its MCP servers connect (the /environment command or a charter environment section).`,
        'MCP_PLACEMENT_NOT_BOUND',
      )
    }
    const lease = await this.ctx.environments.lease(
      binding.data.environmentId, { id: `mcp:${request.serverName}:${agent.id}`, kind: 'session', priority: 'work' }, request.signal,
    )
    try {
      return await this.grant(agent.id, lease, binding.data.workspacePath, request.serverName)
    } catch (error) {
      await lease.release()
      throw error
    }
  }

  private async grant(session: SessionId, lease: EnvironmentLease, workspace: string, serverName: string): Promise<McpPlacementTarget> {
    const { connection } = lease
    const closed = Promise.withResolvers<void>()
    let stopRuntime: () => Promise<void> = () => Promise.resolve()
    let runtime: SubprocessRuntime
    if (connection.kind === 'host') {
      const local = connection.providers.subprocess
      if (local === undefined) {
        throw new McpPlacementError('The Host environment has no subprocess runtime mounted.', 'MCP_PLACEMENT_UNSUPPORTED')
      }
      runtime = local
    } else {
      const name = `mcp-environment:${serverName}:${++this.sequence}`
      const unregister = this.ctx.remoteHelper.registerConnection(name, connection.connection)
      const realm = this.ctx.isolate('subprocess')
      const fiber = realm.plugin(RemoteHelperSubprocessRuntime, { connection: name })
      stopRuntime = async () => {
        try {
          await fiber.dispose()
        } finally {
          await unregister()
        }
      }
      try {
        await fiber
      } catch (error) {
        await stopRuntime()
        throw error
      }
      runtime = realm.subprocess
    }
    let closing: Promise<void> | undefined
    const target: McpPlacementTarget = {
      world: connection.kind === 'host' ? 'host' : 'environment',
      subprocess: runtime,
      workspace,
      closed: closed.promise,
      close: () => closing ??= (async () => {
        this.forget(session, entry)
        try {
          await stopRuntime()
        } finally {
          await lease.release()
        }
      })(),
    }
    const targets = this.targetsOf(session)
    const entry: OpenTarget = { end: () => { closed.resolve() } }
    targets.add(entry)
    return target
  }

  private targetsOf(session: SessionId): Set<OpenTarget> {
    const existing = this.open_.get(session)
    if (existing !== undefined) return existing
    const created = new Set<OpenTarget>()
    this.open_.set(session, created)
    return created
  }

  private forget(session: SessionId, entry: OpenTarget): void {
    const targets = this.targetsOf(session)
    targets.delete(entry)
    if (targets.size === 0) this.open_.delete(session)
  }

  private endSession(session: SessionId): void {
    for (const entry of [...this.open_.get(session) ?? []]) entry.end()
  }
}

export default McpEnvironmentPlacement
