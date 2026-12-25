/**
 * Scoped MCP resource providers and the shared model-facing resource tools.
 *
 * @module @moonweaveai/orsus-mcp-resources
 */

import { Service, type Context } from '@moonweaveai/cordis'
import { createScope, NamedEntries, ScopedLayers, scopeOf, type ScopeKey, type ScopeLayer } from '@moonweaveai/orsus-scope'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { ToolExecution } from '@moonweaveai/orsus-tools'
import type {} from '@moonweaveai/orsus-system-prompt'
import { registerResourceTools } from './tools.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    mcpResources: McpResourceRuntime
  }
}

/** One supported resource operation, with server-owned cursors and URIs. */
export type McpResourceRequest =
  | { method: 'resources/list' | 'resources/templates/list'; cursor?: string }
  | { method: 'resources/read'; uri: string }

/** Where one configured server's connection stands. */
export interface McpServerState {
  /**
   * `connecting` before the first attempt settles; `connected` with a live generation; `reconnecting` while an
   * outage is inside its attempt budget; `failed` after the budget is spent or with reconnect disabled, until a
   * manual reconnect or plugin reload.
   */
  readonly status: 'connecting' | 'connected' | 'reconnecting' | 'failed'
  /** Tools the connection currently has registered. */
  readonly toolCount: number
  /** Consecutive failed attempts in the current outage; 0 while connected. */
  readonly failedAttempts: number
  /** Attempts one outage may spend before the state becomes `failed`. */
  readonly maxAttempts: number
  /** Message of the most recent failed attempt or lost connection; absent after a reconnect succeeds. */
  readonly lastError?: string
  /** Unix milliseconds when the live generation finished connecting; absent while down. */
  readonly connectedAt?: number
  /** MCP specification revision the live connection negotiated; absent while down. */
  readonly protocolVersion?: string
}

/** Sign-in of one OAuth-protected server, driven by a connector page. */
export interface McpServerOAuth {
  /**
   * Start a sign-in.
   * @returns `authorized` when stored tokens already work, else the authorization URL to send the person to.
   */
  begin(): Promise<{ status: 'authorized' } | { status: 'redirect'; authorizationUrl: string }>
  /**
   * Finish a sign-in from the callback query parameters.
   * @param callback - the returned `code` and `state`, and the `iss` parameter when present.
   */
  complete(callback: { code: string; state: string; iss?: string }): Promise<void>
  /**
   * Tell whether a callback `state` belongs to the sign-in this server has in flight.
   * @param state - the `state` query parameter of an authorization callback.
   * @returns true when the stored request carries that state.
   */
  pending(state: string): Promise<boolean>
  /** @returns whether tokens are held and what they cover; never a token. */
  status(): Promise<{ signedIn: boolean; scope?: string; expiresAt?: number; refreshable: boolean }>
  /**
   * Revoke the tokens at the authorization server where it supports revocation, then forget them locally.
   * @returns whether the server revoked them, with the reason when it did not.
   */
  revoke(): Promise<{ revoked: boolean; reason?: string }>
}

/** Connects once with a draft configuration; resolves with what it found and never registers tools. */
export type McpProber = (config: unknown) => Promise<JsonValue>

/** One listed server of a scope. */
export interface McpServerListing {
  readonly name: string
  /** The server signs in with OAuth. */
  readonly oauth: boolean
  /** Absent when the server's provider reports no state. */
  readonly state?: McpServerState
}

/** One configured server's resource access, owned by its MCP connection plugin. */
export interface McpResourceProvider {
  /**
   * Read the connection's state.
   * @returns the current state; absent on providers that do not supervise a connection.
   */
  status?(): McpServerState
  /**
   * Drop the live generation, if any, spend no more of the outage's budget, and connect again with a full budget.
   * @returns after the new attempt settles; a failed attempt is reported through `status`, not by rejection.
   */
  reconnect?(): Promise<void>
  /** Sign-in operations; present only for a server configured with OAuth. */
  readonly oauth?: McpServerOAuth
  /**
   * Run an operation against one live connection generation.
   * @param request - MCP resource method and parameters.
   * @param exec - caller identity and cancellation for this invocation.
   * @returns the protocol result as lossless JSON.
   */
  request(request: McpResourceRequest, exec: ToolExecution): Promise<JsonValue>
}

class ResourceLayer implements ScopeLayer {
  readonly servers = new NamedEntries<McpResourceProvider>(name =>
    new Error(`MCP resource server "${name}" is already registered in this scope`))
  disposeTools: (() => void | Promise<void>) | undefined

  isEmpty(): boolean {
    return this.servers.isEmpty()
  }
}

/** Scoped resource access plus three tools shared by configured MCP servers. */
export class McpResourceRuntime extends Service {
  /** Tool registry required by the resource consumer. */
  static inject = ['tools']

  private readonly probers = new Set<McpProber>()
  private readonly layers = new ScopedLayers(() => new ResourceLayer(), () => undefined)
  /** Shared tool registrations outlive any one server's registering context. */
  private readonly selfCtx: Context

  constructor(ctx: Context) {
    super(ctx, 'mcpResources')
    this.selfCtx = ctx

    ctx.inject(['systemPrompt'], (inner) => {
      inner.systemPrompt.section({
        name: 'mcp-resource-servers',
        order: inner.systemPrompt.getSectionOrder('MCP_SERVERS'),
        interpolate: false,
        text: ({ scope }) => {
          const names = [...this.layers.merge(scope, layer => layer.servers).keys()].sort()
          return names.length === 0 ? '' : '## MCP resource servers\n\n'
            + 'Use list_mcp_resources, list_mcp_resource_templates, or read_mcp_resource with one of these names '
            + `as the server argument: ${JSON.stringify(names)}.`
        },
      })
    })
  }

  /**
   * Register one server and expose resource tools while that scope has providers.
   * @param server - configured server name, unique in this scope.
   * @param provider - connection-owned resource operations.
   * @returns the effect disposer for this exact registration.
   */
  register(server: string, provider: McpResourceProvider): () => void {
    const ctx = this.ctx
    const scope = scopeOf(ctx)
    const dispose = ctx.effect(function* (this: McpResourceRuntime) {
      let disposal: void | Promise<void>
      // Tools disappear synchronously; Cordis owns any pending scoped-fiber teardown.
      yield () => disposal
      yield this.layers.effect(ctx, (layer) => {
        const first = layer.servers.isEmpty()
        const remove = layer.servers.insert(server, provider)
        try {
          if (first) layer.disposeTools = this.registerTools(scope)
        } catch (error) {
          remove()
          throw error
        }
        return () => {
          remove()
          // oxlint-disable-next-line typescript/no-non-null-assertion -- successful provider registration owns the shared tools
          if (layer.servers.isEmpty()) disposal = layer.disposeTools!()
        }
      }, { label: `mcpResources.provider(${server})` })
    }.bind(this), `mcpResources.register(${server})`)
    // oxlint-disable-next-line typescript/no-misused-promises -- visibility cleanup is synchronous; Cordis retains pending fiber disposal
    return dispose
  }

  /** Own one scope's tools independently of its configured server plugins. */
  private registerTools(scope: ScopeKey | undefined): () => void | Promise<void> {
    const ctx = this.selfCtx
    return ctx.effect(function* (this: McpResourceRuntime) {
      let toolCtx = ctx
      if (scope !== undefined) {
        const owned = createScope(ctx, scope)
        yield owned.rawDispose
        toolCtx = owned.ctx
      }
      yield registerResourceTools(toolCtx, (server, request, exec) => this.request(server, request, exec))
    }.bind(this), 'mcpResources.tools')
  }

  /**
   * List the servers a scope can see, with each connection's state.
   * @param scope - the viewing scope (the agent); omitted lists the global view.
   * @returns servers in name order.
   */
  list(scope?: ScopeKey): McpServerListing[] {
    return [...this.layers.merge(scope, layer => layer.servers)].sort(([a], [b]) => a < b ? -1 : 1)
      .map(([name, provider]) => ({
        name, oauth: provider.oauth !== undefined, ...provider.status === undefined ? {} : { state: provider.status() },
      }))
  }

  /**
   * Read the sign-in operations of one server as the viewing scope sees it.
   * @param server - configured server name.
   * @param scope - the viewing scope (the agent); omitted uses the global view.
   * @returns the server's OAuth operations.
   * @throws {Error} when the server is unavailable in the scope or is not configured with OAuth.
   */
  oauth(server: string, scope?: ScopeKey): McpServerOAuth {
    const oauth = this.layers.merge(scope, layer => layer.servers).get(server)?.oauth
    if (oauth === undefined) throw new Error(`MCP server "${server}" does not use OAuth in this scope`)
    return oauth
  }

  /**
   * Register the single connection prober used by connector pages before a server is added.
   * @param prober - connects with a draft configuration and reports what it found.
   * @returns the disposer that withdraws the offer.
   * @throws {Error} when another prober is already registered.
   */
  registerProber(prober: McpProber): () => void {
    const dispose = this.ctx.effect(function* (this: McpResourceRuntime) {
      if (this.probers.size > 0) {
        throw new Error('An MCP connection prober is already registered')
      }
      this.probers.add(prober)
      yield () => { this.probers.delete(prober) }
    }.bind(this), 'mcpResources.registerProber()')
    return () => void dispose()
  }

  /**
   * Test a draft server configuration with the registered prober.
   * @param config - the MCP client plugin configuration to try; the prober validates it.
   * @returns the prober's result.
   * @throws {Error} when no MCP client plugin is loaded to answer.
   */
  async test(config: unknown): Promise<JsonValue> {
    const [prober] = this.probers
    if (prober === undefined) throw new Error('No MCP client is loaded to test a connection')
    return await prober(config)
  }

  /**
   * Reconnect one server as the viewing scope sees it.
   * @param server - configured server name.
   * @param scope - the viewing scope (the agent); omitted uses the global view.
   * @throws {Error} when the server is unavailable in the scope or its provider cannot reconnect.
   */
  async reconnect(server: string, scope?: ScopeKey): Promise<void> {
    const provider = this.layers.merge(scope, layer => layer.servers).get(server)
    if (provider?.reconnect === undefined) throw new Error(`MCP server "${server}" cannot be reconnected in this scope`)
    await provider.reconnect()
  }

  /** Resolve the caller-visible server before starting any network operation. */
  private request(server: string, request: McpResourceRequest, exec: ToolExecution): Promise<JsonValue> {
    const provider = this.layers.merge(exec.agent, layer => layer.servers).get(server)
    if (!provider) throw new Error(`MCP resource server "${server}" is unavailable in this agent's scope`)
    return provider.request(request, exec)
  }
}

export default McpResourceRuntime
