/**
 * Host half of MCP Apps: stores UI resources that MCP tool results carry and forwards
 * app-initiated tool calls through the Session's normal tool pipeline.
 * @module @moonweaveai/cantilune-experimental-mcp-apps-host
 */

import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { z as zod } from 'zod'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/cantilune-typert-protocol'
import type {} from '@moonweaveai/cantilune-agent'
import type {} from '@moonweaveai/cantilune-api-session-controller'
import type {} from '@moonweaveai/cantilune-attachment'
import type {} from '@moonweaveai/cantilune-session-projection'
import type {} from '@moonweaveai/cantilune-tools'
import type { Agent } from '@moonweaveai/cantilune-agent'
import type { FileAttachmentRef } from '@moonweaveai/cantilune-attachment'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import { ToolCallId } from '@moonweaveai/cantilune-llm/brand'
import type { ToolExecutionResult } from '@moonweaveai/cantilune-tools'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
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
  /** Longest accepted session id, call id, resource URI, and tool name in an app request, in characters. */
  maxIdentityChars: number
  /** Largest accepted tool arguments from an app, measured as their JSON text in bytes. */
  maxCallArgumentBytes: number
  /** Most tool calls one app may have running at once; further calls are refused. */
  maxConcurrentCalls: number
  /** Most tool calls one app may start within `callWindowMs`; further calls are refused. */
  maxCallsPerWindow: number
  /** Length of the call-rate window, in milliseconds; also the window in which repeated refusals share one Session record. */
  callWindowMs: number
  /**
   * Run app-requested tools although no approval service is mounted. When false, the host does not load without
   * `approval` and refuses app calls while it is absent.
   */
  allowUnapprovedCalls: boolean
  /** Smallest app frame height, in CSS pixels. */
  frameMinHeight: number
  /** App frame height before the app reports its own, in CSS pixels. */
  frameInitialHeight: number
  /** Largest app frame height, in CSS pixels. */
  frameMaxHeight: number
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

/** Package version, reported to apps as the host version. */
const { version: HOST_VERSION } = createRequire(import.meta.url)('../package.json') as { version: string }

/** Wire fields of a resource or call request that name one stored app, bounded by `maxIdentityChars`. */
function appIdentity(maxIdentityChars: number) {
  return {
    sessionId: zod.string().min(1).max(maxIdentityChars),
    callId: zod.string().min(1).max(maxIdentityChars),
    uri: zod.string().min(1).max(maxIdentityChars),
  }
}

/** Positive-integer settings of the host. */
const POSITIVE_INTEGER_KEYS = [
  'maxResourceBytes', 'maxResourcesPerCall', 'maxCallResultBytes', 'maxIdentityChars', 'maxCallArgumentBytes',
  'maxConcurrentCalls', 'maxCallsPerWindow', 'callWindowMs', 'frameMinHeight', 'frameInitialHeight', 'frameMaxHeight',
] as const

/** Stable key of one stored app. */
function appKey(sessionId: string, callId: string, uri: string): string {
  return `${sessionId}\u0000${callId}\u0000${uri}`
}

/** Per-app call accounting: calls running now and the start times inside the window. */
interface AppUsage {
  inFlight: number
  starts: number[]
}

/** Refusals of one app and code whose Session record is already written for the open window. */
interface RefusalWindow {
  readonly agent: Agent
  readonly entry: McpAppCallRecord
  readonly timer: ReturnType<typeof setTimeout>
  suppressed: number
}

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
 * The host refuses to load without the `approval` service unless `allowUnapprovedCalls` is set, and refuses app calls
 * while that service is absent. One app is bounded by `maxConcurrentCalls` and `maxCallsPerWindow`; refusals of the
 * same app and code within `callWindowMs` share one Session record plus a closing summary, so a hostile app cannot flood the log.
 */
export default class McpAppsHost extends TypertRemoteService {
  static inject = ['tools', 'attachments', 'typert', 'sessionController', 'sessionProjections', 'agents']
  static Config: z<ConfigInput, Config> = z.object({
    servers: z.union([z.const('*'), z.array(z.string())]).default('*'),
    maxResourceBytes: z.number().default(1_048_576),
    maxResourcesPerCall: z.number().default(4),
    maxCallResultBytes: z.number().default(1_048_576),
    maxIdentityChars: z.number().default(256),
    maxCallArgumentBytes: z.number().default(65_536),
    maxConcurrentCalls: z.number().default(4),
    maxCallsPerWindow: z.number().default(30),
    callWindowMs: z.number().default(60_000),
    allowUnapprovedCalls: z.boolean().default(false),
    frameMinHeight: z.number().default(80),
    frameInitialHeight: z.number().default(320),
    frameMaxHeight: z.number().default(1000),
  })

  private readonly resourceRequestSchema: zod.ZodType<{ sessionId: string; callId: string; uri: string }>
  private readonly callRequestSchema: zod.ZodType<{
    sessionId: string
    callId: string
    uri: string
    name: string
    arguments: Record<string, JsonValue>
  }>
  private readonly usage = new Map<string, AppUsage>()
  private readonly refusals = new Map<string, RefusalWindow>()

  /**
   * @param ctx - plugin context supplying tools, attachments, Session access, and projections.
   * @param config - validated limits and optional server allow list.
   * @throws when a limit is not a positive safe integer, the frame heights are not ordered, the server list repeats a name,
   * or no `approval` service is mounted while `allowUnapprovedCalls` is false.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'mcpApps', { namespace: 'mcpApps' })
    for (const key of POSITIVE_INTEGER_KEYS) {
      if (!Number.isSafeInteger(config[key]) || config[key] < 1) throw new Error(`mcp-apps-host: ${key} must be a positive integer`)
    }
    if (config.frameMinHeight > config.frameInitialHeight || config.frameInitialHeight > config.frameMaxHeight) {
      throw new Error('mcp-apps-host: frameMinHeight <= frameInitialHeight <= frameMaxHeight must hold')
    }
    if (!config.allowUnapprovedCalls && ctx.get('approval') === undefined) {
      throw new Error('mcp-apps-host: app tool calls need the approval service; mount user-approval before this plugin or set allowUnapprovedCalls')
    }
    const identity = appIdentity(config.maxIdentityChars)
    this.resourceRequestSchema = zod.object(identity).strict()
    this.callRequestSchema = zod.object({
      ...identity,
      name: zod.string().min(1).max(config.maxIdentityChars),
      arguments: zod.record(zod.string(), zod.json()),
    }).strict()
    ctx.effect(() => () => { this.closeRefusalWindows() }, 'mcp-apps-host: refusal windows')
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
   * @returns the supplying server, the complete document, and the frame settings of this host.
   */
  @Remote
  async resource(request: McpAppResourceRequest, signal: AbortSignal): Promise<McpAppResourceView> {
    signal.throwIfAborted()
    try {
      const parsed = this.resourceRequestSchema.parse(request)
      const agent = await this.agentOf(parsed.sessionId)
      const record = this.recordOf(agent, parsed.callId, parsed.uri)
      if (agent === undefined || record === undefined) throw new Error('unknown app')
      return {
        server: record.server,
        html: await this.readDocument(record.attachment, signal),
        frame: {
          minHeight: this.config.frameMinHeight,
          initialHeight: this.config.frameInitialHeight,
          maxHeight: this.config.frameMaxHeight,
        },
        hostVersion: HOST_VERSION,
      }
    } catch (_error) {
      signal.throwIfAborted()
      throw new RemoteError('mcpApps/unavailable', 'The app is unavailable', {})
    }
  }

  /**
   * Run one tool an app asked for, through the Session's normal tool pipeline and approvals.
   * @param request - app identity and the tool name and JSON arguments the app supplied.
   * @param signal - browser cancellation or Remote contribution withdrawal.
   * @returns the tool result, or a typed refusal; every outcome is recorded in the Session log, and repeated refusals
   * of one app and code within `callWindowMs` are summarized by one closing record.
   */
  @Remote
  async callTool(request: McpAppCallRequest, signal: AbortSignal): Promise<McpAppCallResult> {
    signal.throwIfAborted()
    const parsed = this.callRequestSchema.safeParse(request)
    if (!parsed.success) return { ok: false, code: 'malformed-request', message: 'The tool request is malformed' }
    const { sessionId, callId, uri, name } = parsed.data
    const agent = await this.agentOf(sessionId)
    if (agent === undefined) return { ok: false, code: 'session-unavailable', message: 'The Session is unavailable' }
    const record = this.recordOf(agent, callId, uri)
    const turn = this.turnOf(agent)
    const forwarded = ToolCallId(`mcp-app:${randomUUID()}`)
    const entryOf = (outcome: McpAppCallOutcome, code?: McpAppRefusalCode): McpAppCallRecord => ({
      turn, resourceCallId: ToolCallId(callId), callId: forwarded, tool: name, outcome, ...code === undefined ? {} : { code },
    })
    const audit = (outcome: McpAppCallOutcome, code?: McpAppRefusalCode): void => {
      agent.session.append('mcp-apps/call', entryOf(outcome, code), { ignorable: true })
    }
    const refuse = (code: McpAppRefusalCode, message: string): McpAppCallResult => {
      this.auditRefusal(agent, `${record === undefined ? sessionId : appKey(sessionId, callId, uri)}|${code}`, entryOf('refused', code))
      return { ok: false, code, message }
    }
    if (record === undefined) return refuse('unknown-app', 'No app is recorded for this tool call')
    const usage = this.admit(appKey(sessionId, callId, uri))
    if (typeof usage === 'string') return refuse(usage, usage === 'rate-limited' ? 'The app made too many tool calls; try again later' : 'The app has too many tool calls running')
    try {
      if (Buffer.byteLength(JSON.stringify(parsed.data.arguments)) > this.config.maxCallArgumentBytes) {
        return refuse('arguments-too-large', 'The tool arguments are too large')
      }
      if (!this.config.allowUnapprovedCalls && this.ctx.get('approval') === undefined) {
        return refuse('approval-unavailable', 'App tool calls need the approval service, which is not mounted')
      }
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
    } finally {
      usage.inFlight -= 1
    }
  }

  /**
   * Count one call of an app against its limits.
   * @returns the refusal code when the app is over a limit, or the app's usage after the call is counted as running;
   * the caller ends the count with `usage.inFlight -= 1`.
   */
  private admit(key: string): McpAppRefusalCode | AppUsage {
    const now = Date.now()
    for (const [other, usage] of this.usage) {
      usage.starts = usage.starts.filter(start => now - start < this.config.callWindowMs)
      if (usage.inFlight === 0 && usage.starts.length === 0) this.usage.delete(other)
    }
    const usage = this.usage.get(key) ?? { inFlight: 0, starts: [] }
    this.usage.set(key, usage)
    if (usage.inFlight >= this.config.maxConcurrentCalls) return 'too-many-calls'
    if (usage.starts.length >= this.config.maxCallsPerWindow) return 'rate-limited'
    usage.inFlight += 1
    usage.starts.push(now)
    return usage
  }

  /**
   * Record one refusal, or count it when the same app and code already have a record in the open window.
   * @param key - app and refusal code the window is shared by.
   */
  private auditRefusal(agent: Agent, key: string, entry: McpAppCallRecord): void {
    const open = this.refusals.get(key)
    if (open !== undefined) {
      open.suppressed += 1
      return
    }
    agent.session.append('mcp-apps/call', entry, { ignorable: true })
    const timer = setTimeout(() => { this.closeRefusalWindow(key, created) }, this.config.callWindowMs)
    const created: RefusalWindow = { agent, entry, timer, suppressed: 0 }
    created.timer.unref()
    this.refusals.set(key, created)
  }

  /** Close one window, appending the summary record when refusals were counted in it. */
  private closeRefusalWindow(key: string, open: RefusalWindow): void {
    this.refusals.delete(key)
    clearTimeout(open.timer)
    if (open.suppressed === 0) return
    try {
      open.agent.session.append('mcp-apps/call', { ...open.entry, suppressed: open.suppressed }, { ignorable: true })
    } catch (error) {
      // The Session may be disposed before its window closes; the first refusal is already recorded.
      this.ctx.logger.warn(`mcp-apps-host: could not record ${String(open.suppressed)} coalesced refusals`, error)
    }
  }

  /** Close every open window; runs when the plugin stops. */
  private closeRefusalWindows(): void {
    for (const [key, open] of [...this.refusals]) this.closeRefusalWindow(key, open)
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
