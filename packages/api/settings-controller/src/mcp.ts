/**
 * Host owner of the `mcp` Remote namespace: the connector status, test connection, reconnect, OAuth sign-in and
 * local-server profile edits that the Customize connectors section drives. Owner session only.
 *
 * @module @moonweaveai/orsus-api-settings-controller/src/mcp.ts
 */

import { Context } from '@moonweaveai/cordis'
import type { ConfigEditor } from '@moonweaveai/orsus-config-editor'
import type { McpServerListing } from '@moonweaveai/orsus-mcp-resources'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/orsus-typert-protocol'
import { hideTextSecrets, type JsonValue } from '@moonweaveai/orsus-util-values'
import { z } from 'zod'
import { requireOwner } from './owner.ts'
import type { McpOAuthBeginView, McpOAuthRevokeView, McpOAuthStatusView, McpServerView, McpTestView } from './types.ts'

/** Plugin the "add local server" action composes into the profile. */
const MCP_CLIENT_PLUGIN = '@moonweaveai/orsus-mcp-client'

const serverNameSchema = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/u)
const draftSchema = z.object({
  serverName: serverNameSchema,
  transport: z.enum(['stdio', 'streamable-http']),
}).loose()
const testResultSchema = z.union([
  z.object({
    ok: z.literal(true),
    tools: z.array(z.object({ name: z.string(), description: z.string().optional() })),
    protocolEra: z.string(),
    protocolVersion: z.string().optional(),
    durationMs: z.number(),
  }),
  z.object({ ok: z.literal(false), error: z.string(), durationMs: z.number() }),
])

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Host owner of the `mcp` Remote namespace. */
    mcpController: McpController
  }
}

function messageOf(error: unknown): string {
  return hideTextSecrets(error instanceof Error ? error.message : String(error))
}

/** Profile entry id the page gives a server it adds. */
function entryIdOf(serverName: string): string {
  return `mcp-${serverName}`
}

/**
 * Host service backing the generated `ctx.remote.mcp` namespace. Every method needs the owner session: a stdio
 * server starts a command and OAuth tokens belong to the Host's credential store. No method returns a token, a
 * header value or an environment value, and a connection's last error is sent with its credentials hidden. A draft
 * configuration is parsed here and handed to the MCP client plugin, which validates it against its own schema.
 */
export class McpController extends TypertRemoteService {
  /** @param ctx - Host context where the MCP resource runtime and the configuration editor may be mounted. */
  constructor(ctx: Context) {
    super(ctx, 'mcpController', { namespace: 'mcp' })
  }

  /**
   * List the configured servers with their connection state.
   * @returns servers in name order; each says which profile entry configures it and whether this page may remove it.
   * @throws RemoteError when the caller is not the owner or no MCP client is loaded.
   */
  @Remote
  list(): McpServerView[] {
    this.owner()
    return this.runtime().list().map(listing => this.view(listing))
  }

  /**
   * Try a draft server configuration without saving it or registering tools.
   * @param config - the MCP client plugin configuration to try; a stdio draft starts its command.
   * @returns the tools found and the protocol era, or the connection failure as a result.
   * @throws RemoteError `mcp/rejected` when the draft is malformed or no MCP client is loaded to test it.
   */
  @Remote
  async test(config: Record<string, JsonValue>): Promise<McpTestView> {
    this.owner()
    const draft = draftSchema.safeParse(config)
    if (!draft.success) throw new RemoteError('mcp/rejected', 'The draft needs a transport and a serverName of 1-32 letters, digits, "_" or "-".', { server: '' })
    let found: JsonValue
    try {
      found = await this.runtime().test(config)
    } catch (error: unknown) {
      throw new RemoteError('mcp/rejected', messageOf(error), { server: '' }, { cause: error })
    }
    const parsed = testResultSchema.safeParse(found)
    if (!parsed.success) throw new RemoteError('gateway/internal', 'the MCP client answered a test in an unknown format', {})
    return parsed.data.ok ? parsed.data : { ...parsed.data, error: hideTextSecrets(parsed.data.error) }
  }

  /**
   * Drop the live connection of one server and connect again with a full retry budget.
   * @param server - configured server name.
   * @throws RemoteError `mcp/rejected` when the server is unknown or cannot be reconnected.
   */
  @Remote
  async reconnect(server: string): Promise<void> {
    this.owner()
    await this.guard(server, () => this.runtime().reconnect(server))
  }

  /**
   * Start an OAuth sign-in.
   * @param server - configured server name.
   * @returns `authorized` when stored tokens already work, else the URL to open for consent.
   * @throws RemoteError `mcp/rejected` when the server does not use OAuth or discovery fails.
   */
  @Remote
  async oauthBegin(server: string): Promise<McpOAuthBeginView> {
    this.owner()
    return await this.guard(server, () => this.runtime().oauth(server).begin())
  }

  /**
   * Finish a sign-in from the authorization callback.
   * @param server - configured server name.
   * @param code - authorization code the callback carried.
   * @param state - state value the callback carried.
   * @param iss - issuer parameter, when the callback carried one.
   * @throws RemoteError `mcp/rejected` when the exchange fails or the state does not match a started sign-in.
   */
  @Remote
  async oauthComplete(server: string, code: string, state: string, iss: string | undefined): Promise<void> {
    this.owner()
    await this.guard(server, () => this.runtime().oauth(server).complete({ code, state, ...iss === undefined ? {} : { iss } }))
  }

  /**
   * Finish the sign-in whose in-flight `state` matches a browser callback. The Host callback route calls this; it
   * is not a Remote, and Connection admits only the owner session to that route.
   * @param code - authorization code the callback carried.
   * @param state - state value the callback carried.
   * @param iss - issuer parameter, when the callback carried one.
   * @returns the name of the server that is now signed in.
   * @throws Error when no OAuth server has a sign-in in flight with that state, or the exchange fails.
   */
  async completeCallback(code: string, state: string, iss: string | undefined): Promise<string> {
    const runtime = this.runtime()
    for (const listing of runtime.list()) {
      if (!listing.oauth) continue
      const oauth = runtime.oauth(listing.name)
      if (!await oauth.pending(state)) continue
      await oauth.complete({ code, state, ...iss === undefined ? {} : { iss } })
      return listing.name
    }
    throw new Error('The sign-in callback does not match a request any server started')
  }

  /**
   * Read whether tokens are held for one server and what they cover.
   * @param server - configured server name.
   * @returns sign-in state, granted scope and expiry; never a token.
   * @throws RemoteError `mcp/rejected` when the server does not use OAuth.
   */
  @Remote
  async oauthStatus(server: string): Promise<McpOAuthStatusView> {
    this.owner()
    const status = await this.guard(server, () => this.runtime().oauth(server).status())
    return {
      signedIn: status.signedIn, refreshable: status.refreshable,
      ...status.scope === undefined ? {} : { scope: status.scope },
      ...status.expiresAt === undefined ? {} : { expiresAt: status.expiresAt },
    }
  }

  /**
   * Revoke the tokens at the authorization server where supported, then forget them locally.
   * @param server - configured server name.
   * @returns whether the server revoked them, with the reason when it did not.
   * @throws RemoteError `mcp/rejected` when the server does not use OAuth.
   */
  @Remote
  async oauthRevoke(server: string): Promise<McpOAuthRevokeView> {
    this.owner()
    const outcome = await this.guard(server, () => this.runtime().oauth(server).revoke())
    return { revoked: outcome.revoked, ...outcome.reason === undefined ? {} : { reason: outcome.reason } }
  }

  /**
   * Add a local server to the profile and start it. The entry is `mcp-<serverName>`; a failed start leaves the
   * profile as it was.
   * @param config - MCP client plugin configuration with a unique `serverName`.
   * @returns the new server as the list shows it.
   * @throws RemoteError `mcp/rejected` when the name is taken, the draft is malformed or the entry fails to start.
   */
  @Remote
  async addServer(config: Record<string, JsonValue>): Promise<McpServerView> {
    this.owner()
    const draft = draftSchema.safeParse(config)
    if (!draft.success) throw new RemoteError('mcp/rejected', 'The server needs a transport and a serverName of 1-32 letters, digits, "_" or "-".', { server: '' })
    const server = draft.data.serverName
    if (this.runtime().list().some(listing => listing.name === server)) {
      throw new RemoteError('mcp/rejected', `A server named "${server}" is already configured.`, { server })
    }
    await this.guard(server, () => this.editor().addEntry({ id: entryIdOf(server), name: MCP_CLIENT_PLUGIN, config }))
    return this.view(this.runtime().list().find(listing => listing.name === server) ?? { name: server, oauth: false })
  }

  /**
   * Remove a server the profile patch added, and stop it. Servers from bundles are turned off through plugin management.
   * @param server - configured server name.
   * @throws RemoteError `mcp/rejected` when the profile patch inserted no entry for that server.
   */
  @Remote
  async removeServer(server: string): Promise<void> {
    this.owner()
    const entry = this.entryOf(server)
    await this.guard(server, () => this.editor().removeEntry(entry?.options.id ?? entryIdOf(server)))
  }

  private owner(): void {
    requireOwner(this.ctx, 'mcp/forbidden', 'Connectors are managed from the owner session.')
  }

  private runtime(): NonNullable<Context['mcpResources']> {
    const runtime = this.ctx.get('mcpResources')
    if (runtime === undefined) {
      throw new RemoteError('gateway/internal', 'MCP resource service is absent: mount @moonweaveai/orsus-mcp-resources and @moonweaveai/orsus-mcp-client in the profile composition', {})
    }
    return runtime
  }

  private editor(): NonNullable<Context['configEditor']> {
    const editor = this.ctx.get('configEditor')
    if (editor === undefined) {
      throw new RemoteError('gateway/internal', 'configuration editor is absent: mount @moonweaveai/orsus-config-editor in the profile composition', {})
    }
    return editor
  }

  /** The active profile entry whose MCP configuration names `server`. */
  private entryOf(server: string): ReturnType<ConfigEditor['entries']>[number] | undefined {
    return this.ctx.get('configEditor')?.entries().find(entry => (entry.options.config as { serverName?: unknown } | undefined)?.serverName === server)
  }

  private view(listing: McpServerListing): McpServerView {
    const entry = this.entryOf(listing.name)
    const editor = this.ctx.get('configEditor')
    return {
      name: listing.name,
      oauth: listing.oauth,
      ...listing.state === undefined ? {} : {
        connection: {
          ...listing.state,
          ...listing.state.lastError === undefined ? {} : { lastError: hideTextSecrets(listing.state.lastError) },
        },
      },
      ...entry === undefined ? {} : { entryId: entry.options.id },
      removable: entry !== undefined && editor?.describe(entry).profileOwned === true,
    }
  }

  /** Run one operation on a server and report every refusal as `mcp/rejected` with the operation's own message. */
  private async guard<T>(server: string, operation: () => Promise<T>): Promise<T> {
    try {
      return await operation()
    } catch (error: unknown) {
      if (error instanceof RemoteError) throw error
      throw new RemoteError('mcp/rejected', messageOf(error), { server }, { cause: error })
    }
  }
}

export default McpController
