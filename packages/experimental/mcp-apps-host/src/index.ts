/**
 * Host half of MCP Apps: stores UI resources that MCP tool results carry and forwards
 * app-initiated tool calls through the Session's normal tool pipeline.
 * @module @moonweaveai/dsh-experimental-mcp-apps-host
 */

import { randomUUID } from 'node:crypto'
import { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { z as zod } from 'zod'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import type {} from '@moonweaveai/dsh-agent'
import type {} from '@moonweaveai/dsh-api-session-controller'
import type {} from '@moonweaveai/dsh-attachment'
import type {} from '@moonweaveai/dsh-session-projection'
import type {} from '@moonweaveai/dsh-tools'
import type { Agent } from '@moonweaveai/dsh-agent'
import type { FileAttachmentRef } from '@moonweaveai/dsh-attachment'
import type { SessionId } from '@moonweaveai/dsh-session/types'
import { ToolCallId } from '@moonweaveai/dsh-llm/brand'
import type { ToolExecutionResult } from '@moonweaveai/dsh-tools'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import { scanUiResources } from './ui-resource.ts'
import type {
  McpAppCallOutcome,
  McpAppCallRecord,
  McpAppCallRequest,
  McpAppCallResult,
  McpAppCallToolResult,
  McpAppRefusalCode,
  McpAppResourceRecord,
  McpAppResourceRequest,
  McpAppResourceView,
  McpAppsProjectionState,
} from './types.ts'

export type * from './types.ts'
export { MCP_APP_MIME_TYPE, MCP_APP_URI_SCHEME, scanUiResources } from './ui-resource.ts'
export type { ExtractedUiResource, UiResourceScan } from './ui-resource.ts'

/** Deployment configuration of the MCP Apps host. */
export interface Config {
  /** MCP server names allowed to supply apps, or `'*'` for every configured server. */
  servers: '*' | string[]
  /** Largest accepted app HTML document, in bytes. */
  maxResourceBytes: number
  /** Most apps stored from one tool result. */
  maxResourcesPerCall: number
  /** Largest tool result returned to an app, measured as its JSON text in bytes. */
  maxCallResultBytes: number
}

/** Config as written in `cordis.yml`. */
export type ConfigInput = Partial<Config>

/** Wire name of the Session projection that indexes stored apps. */
const PROJECTION_KEY = 'mcpApps'

const attachmentSchema: zod.ZodType<FileAttachmentRef> = zod.object({
  attachmentId: zod.string().min(1),
  name: zod.string(),
  bytes: zod.number().int().nonnegative(),
}).transform(value => value as FileAttachmentRef)

const resourceRecordSchema: zod.ZodType<McpAppResourceRecord> = zod.object({
  turn: zod.number().int().nonnegative(),
  callId: zod.string().min(1),
  server: zod.string().min(1),
  uri: zod.string().min(1),
  attachment: attachmentSchema,
}).transform(value => ({ ...value, callId: ToolCallId(value.callId) }))

/** Validates persisted `mcpApps` projection state before it seeds a fold. */
export const mcpAppsProjectionStateSchema: zod.ZodType<McpAppsProjectionState> = zod.object({
  resources: zod.array(resourceRecordSchema),
})

/** Wire fields of a resource or call request that name one stored app. */
const appIdentity = {
  sessionId: zod.string().min(1),
  callId: zod.string().min(1),
  uri: zod.string().min(1),
}

const resourceRequestSchema = zod.object(appIdentity).strict()

const callRequestSchema = zod.object({
  ...appIdentity,
  name: zod.string().min(1).max(256),
  arguments: zod.record(zod.string(), zod.json()),
}).strict()

/** Whether `value` carries MCP `content` that can go to an app unchanged. */
function isMcpResult(value: JsonValue | undefined): value is { content: JsonValue[]; structuredContent?: JsonValue } {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Array.isArray(value.content)
}

/** Text blocks of a model-facing content projection, as MCP content. */
function textContent(content: ToolExecutionResult['content']): JsonValue[] {
  return content.flatMap(block => block.type === 'text' ? [{ type: 'text', text: block.text }] : [])
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Host service behind the MCP Apps conversation node. */
    mcpApps: McpAppsHost
  }
}

/**
 * Stores MCP Apps documents from MCP tool results and runs the tool calls an app requests.
 * An app can call only tools its own MCP server supplied and its Session's Agent can see; the Session's
 * approval policy decides every call as for a model-issued call. Every forwarded call carries `origin: 'mcp-app'`,
 * so `taint` (when loaded) asks a human before each sink or non-read call whatever the Session's taint level is.
 */
export default class McpAppsHost extends TypertRemoteService {
  static inject = ['tools', 'attachments', 'typert', 'sessionController', 'sessionProjections', 'agents']
  static Config: z<ConfigInput, Config> = z.object({
    servers: z.union([z.const('*'), z.array(z.string())]).default('*'),
    maxResourceBytes: z.number().default(1_048_576),
    maxResourcesPerCall: z.number().default(4),
    maxCallResultBytes: z.number().default(1_048_576),
  })

  /**
   * @param ctx - plugin context supplying tools, attachments, Session access, and projections.
   * @param config - validated limits and optional server allow list.
   * @throws when a limit is not a positive safe integer or the server list repeats a name.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'mcpApps', { namespace: 'mcpApps' })
    for (const key of ['maxResourceBytes', 'maxResourcesPerCall', 'maxCallResultBytes'] as const) {
      if (!Number.isSafeInteger(config[key]) || config[key] < 1) throw new Error(`mcp-apps-host: ${key} must be a positive integer`)
    }
    if (config.servers !== '*' && (config.servers.length === 0 || new Set(config.servers).size !== config.servers.length)) {
      throw new Error('mcp-apps-host: servers must be \'*\' or a non-empty list without repeated names')
    }
    ctx.effect(() => ctx.sessionProjections.register({
      key: PROJECTION_KEY,
      stateVersion: 1,
      stateSchema: mcpAppsProjectionStateSchema,
      init: () => ({ resources: [] }),
      apply: (state, event) => event.type === 'mcp-apps/resource'
        ? { resources: [...state.resources, event.data] }
        : state,
    }), 'mcp-apps-host: projection')
    ctx.on('tools/post-execute', async (exec, result, next) => {
      const decision = await next()
      if (decision.kind === 'accept' && !result.isError) await this.storeResources(exec.agent, exec.callId, exec.name, result.value)
      return decision
    })
  }

  /**
   * Read the HTML document of one stored app.
   * @param request - Session, producing Tool call, and resource URI the Client received in the log.
   * @param signal - browser cancellation or Remote contribution withdrawal.
   * @returns the supplying server and the complete document.
   */
  @Remote
  async resource(request: McpAppResourceRequest, signal: AbortSignal): Promise<McpAppResourceView> {
    signal.throwIfAborted()
    try {
      const parsed = resourceRequestSchema.parse(request)
      const agent = await this.agentOf(parsed.sessionId)
      const record = this.recordOf(agent, parsed.callId, parsed.uri)
      if (agent === undefined || record === undefined) throw new Error('unknown app')
      return { server: record.server, html: await this.readDocument(record.attachment, signal) }
    } catch (_error) {
      signal.throwIfAborted()
      throw new RemoteError('mcpApps/unavailable', 'The app is unavailable', {})
    }
  }

  /**
   * Run one tool an app asked for, through the Session's normal tool pipeline and approvals.
   * @param request - app identity and the tool name and JSON arguments the app supplied.
   * @param signal - browser cancellation or Remote contribution withdrawal.
   * @returns the tool result, or a typed refusal; every outcome is recorded in the Session log.
   */
  @Remote
  async callTool(request: McpAppCallRequest, signal: AbortSignal): Promise<McpAppCallResult> {
    signal.throwIfAborted()
    const parsed = callRequestSchema.safeParse(request)
    if (!parsed.success) return { ok: false, code: 'malformed-request', message: 'The tool request is malformed' }
    const { sessionId, callId, uri, name } = parsed.data
    const agent = await this.agentOf(sessionId)
    if (agent === undefined) return { ok: false, code: 'session-unavailable', message: 'The Session is unavailable' }
    const record = this.recordOf(agent, callId, uri)
    const turn = this.turnOf(agent)
    const forwarded = ToolCallId(`mcp-app:${randomUUID()}`)
    const audit = (outcome: McpAppCallOutcome, code?: McpAppRefusalCode): void => {
      const entry: McpAppCallRecord = {
        turn, resourceCallId: ToolCallId(callId), callId: forwarded, tool: name, outcome, ...code === undefined ? {} : { code },
      }
      agent.session.append('mcp-apps/call', entry, { ignorable: true })
    }
    const refuse = (code: McpAppRefusalCode, message: string): McpAppCallResult => {
      audit('refused', code)
      return { ok: false, code, message }
    }
    if (record === undefined) return refuse('unknown-app', 'No app is recorded for this tool call')
    const definition = this.ctx.tools.get(name, agent)
    if (definition === undefined) return refuse('tool-unavailable', `The Session has no tool named ${name}`)
    if (definition.mcpServer !== record.server) return refuse('foreign-server', 'The tool belongs to a different MCP server')
    const outcome = await this.ctx.tools.execute({
      callId: forwarded, name, arguments: parsed.data.arguments, agent, signal, origin: 'mcp-app',
    })
    signal.throwIfAborted()
    const result = this.toCallToolResult(outcome)
    if (Buffer.byteLength(JSON.stringify(result)) > this.config.maxCallResultBytes) {
      audit('withheld', 'result-too-large')
      return { ok: false, code: 'result-too-large', message: 'The tool result is too large to return to the app' }
    }
    audit(outcome.isError ? 'error' : 'ok')
    return { ok: true, result }
  }

  private toCallToolResult(outcome: ToolExecutionResult): McpAppCallToolResult {
    if (outcome.isError) return { content: textContent(outcome.content), isError: true }
    if (!isMcpResult(outcome.value)) return { content: textContent(outcome.content), isError: false }
    return {
      content: outcome.value.content,
      ...outcome.value.structuredContent === undefined ? {} : { structuredContent: outcome.value.structuredContent },
      isError: false,
    }
  }

  /**
   * Read the latest Turn of an Agent's Session.
   * @throws when no `turnBoundary` projection is registered, which is a composition error.
   */
  private turnOf(agent: Agent): number {
    const boundary = this.ctx.sessionProjections.stateOf(agent.session, 'turnBoundary')
    if (boundary === undefined) throw new Error('mcp-apps-host requires the turnBoundary Session projection')
    return boundary.lastTurn
  }

  /** Resolve the live Agent of a Session, or undefined when it cannot be activated. */
  private async agentOf(sessionId: string): Promise<Agent | undefined> {
    const resolved = await this.ctx.sessionController.resolveAgent(sessionId as SessionId)
    return 'error' in resolved ? undefined : resolved.agent
  }

  /** Find the stored app that one tool call and URI identify. */
  private recordOf(agent: Agent | undefined, callId: string, uri: string): McpAppResourceRecord | undefined {
    if (agent === undefined) return undefined
    return this.ctx.sessionProjections.stateOf(agent.session, PROJECTION_KEY)
      ?.resources.find(record => record.callId === callId && record.uri === uri)
  }

  /** Read one stored document within the configured byte bound. */
  private async readDocument(attachment: FileAttachmentRef, signal: AbortSignal): Promise<string> {
    const chunks: Uint8Array[] = []
    let total = 0
    for await (const chunk of this.ctx.attachments.readFileStream(attachment, signal)) {
      total += chunk.byteLength
      if (total > this.config.maxResourceBytes) throw new Error('stored app exceeds the configured bound')
      chunks.push(chunk)
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
  }

  /** Store the apps of one settled MCP tool result and log them in the calling Session. */
  private async storeResources(agent: Agent | undefined, callId: ToolCallId, toolName: string, value: JsonValue): Promise<void> {
    if (agent === undefined || !isMcpResult(value)) return
    const server = this.ctx.tools.get(toolName, agent)?.mcpServer
    if (server === undefined || (this.config.servers !== '*' && !this.config.servers.includes(server))) return
    const scan = scanUiResources(value.content, {
      maxResourceBytes: this.config.maxResourceBytes,
      maxResources: this.config.maxResourcesPerCall,
    })
    if (scan.skipped > 0) this.ctx.logger.warn(`mcp-apps-host: skipped ${scan.skipped} unusable UI resource(s) from ${server}`)
    for (const resource of scan.resources) {
      try {
        const turn = this.turnOf(agent)
        const attachment = await this.ctx.attachments.saveFile({ data: resource.bytes, name: 'app.html' })
        agent.session.append('mcp-apps/resource', { turn, callId, server, uri: resource.uri, attachment }, { ignorable: true })
      } catch (error) {
        this.ctx.logger.warn(`mcp-apps-host: could not store a UI resource from ${server}`, error)
      }
    }
  }
}
