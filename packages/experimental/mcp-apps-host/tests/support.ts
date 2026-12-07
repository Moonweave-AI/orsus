/** Shared host fixtures: real tool registry, Agent registry, and projections over an in-memory attachment store. */
import { createHash } from 'node:crypto'
import { provideWorkingDirectoryFixture, unsupportedInbox } from '@moonweaveai/cantilune-agent-loop-testkit'
import { Context } from '@moonweaveai/cordis'
import AgentRegistry, { type Agent } from '@moonweaveai/cantilune-agent'
import { turnBoundaryProjectionDefinition } from '@moonweaveai/cantilune-agent-loop'
import type SessionController from '@moonweaveai/cantilune-api-session-controller'
import { RemoteError } from '@moonweaveai/cantilune-typert-protocol'
import { AttachmentError, AttachmentId, AttachmentStore } from '@moonweaveai/cantilune-attachment'
import type {
  FileAttachmentRef, ImageAttachmentLimits, ImageAttachmentRef, SaveFileAttachment, SaveImageAttachment, StoredImageAttachment,
} from '@moonweaveai/cantilune-attachment'
import { ToolCallId } from '@moonweaveai/cantilune-llm/brand'
import { createMcpToolDefinition } from '@moonweaveai/cantilune-mcp-client'
import { createScope, type Scope } from '@moonweaveai/cantilune-scope'
import { SESSION_FORMAT_VERSION, Session, SessionId } from '@moonweaveai/cantilune-session'
import SessionProjectionRegistry from '@moonweaveai/cantilune-session-projection'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import ToolRuntime, { defineTool, type ToolDefinition } from '@moonweaveai/cantilune-tools'
import McpAppsHost, { type Config } from '../src/index.ts'

/** Attachment store that keeps files in memory and can be told to fail. */
export class MemoryAttachments extends AttachmentStore {
  readonly imageLimits: ImageAttachmentLimits = {
    maxImageBytes: 1, maxImagesPerMessage: 1, maxMessageImageBytes: 1, maxImagePixels: 1, maxImageDimension: 1, mediaTypes: [],
  }
  readonly files = new Map<string, Uint8Array>()
  failSave = false

  validateImage(_input: SaveImageAttachment): Promise<void> { return Promise.reject(new Error('images are not stored')) }
  saveImage(_input: SaveImageAttachment): Promise<ImageAttachmentRef> { return Promise.reject(new Error('images are not stored')) }
  readImage(): Promise<StoredImageAttachment> { return Promise.reject(new Error('images are not stored')) }

  override saveFile(input: SaveFileAttachment): Promise<FileAttachmentRef> {
    if (this.failSave) return Promise.reject(new AttachmentError('disk full', 'ATTACHMENT_FILES_UNSUPPORTED'))
    const id = `sha256:${createHash('sha256').update(input.data).digest('hex')}`
    this.files.set(id, input.data)
    return Promise.resolve({ attachmentId: AttachmentId(id), name: input.name ?? 'file', bytes: input.data.byteLength })
  }

  override async *readFileStream(ref: FileAttachmentRef): AsyncIterable<Uint8Array> {
    const data = this.files.get(ref.attachmentId)
    if (data === undefined) throw new Error('missing attachment')
    // Two chunks exercise reassembly and the running byte bound.
    const half = Math.ceil(data.byteLength / 2)
    yield data.subarray(0, half)
    await Promise.resolve()
    yield data.subarray(half)
  }
}

let counter = 0

/** One MCP tool backed by the production adapter; `call` returns the raw MCP result. */
export function mcpTool(ctx: Context, server: string, rawName: string, call: () => unknown): ToolDefinition {
  return createMcpToolDefinition(ctx, {
    name: `mcp__${server}__${rawName}`, rawName, serverName: server, description: rawName, inputSchema: { type: 'object' },
    call: () => Promise.resolve(call()),
  })
}

/** A tool that is not an MCP tool. */
export function nativeTool(name: string): ToolDefinition {
  return defineTool({
    name, description: name, parameters: {},
    output: { schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } }, render: () => [] },
    execute: () => Promise.resolve({ ok: true }),
  })
}

/** A tool of an MCP server whose result is not an MCP result and carries an image beside its text. */
export function mixedTool(server: string, name: string): ToolDefinition {
  const image: ImageAttachmentRef = { attachmentId: AttachmentId(`sha256:${'a'.repeat(64)}`), mediaType: 'image/png', bytes: 1, width: 1, height: 1 }
  return {
    ...defineTool({
      name, description: name, parameters: {},
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
        render: () => [{ type: 'text', text: 'rendered text' }, { type: 'image', attachment: image }],
      },
      execute: () => Promise.resolve({ ok: true }),
    }),
    mcpServer: server,
  }
}

/** A raw MCP result carrying one embedded app. */
export function appResult(html: string, uri = 'ui://demo/app', mimeType = 'text/html;profile=mcp-app') {
  return { content: [{ type: 'text', text: 'rendered' }, { type: 'resource', resource: { uri, mimeType, text: html } }] }
}

/** Real registries and an in-memory attachment store, without the host. */
export async function setupContext(options: { turnBoundary?: boolean } = {}) {
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SessionProjectionRegistry)
  if (options.turnBoundary !== false) ctx.sessionProjections.register(turnBoundaryProjectionDefinition)
  await ctx.plugin(MemoryAttachments)
  const attachments = ctx.get('attachments') as MemoryAttachments
  const agents = new Map<string, Agent>()
  const resolveAgent = (sessionId: SessionId): ReturnType<SessionController['resolveAgent']> => {
    const agent = agents.get(sessionId)
    return Promise.resolve(agent === undefined ? { error: new RemoteError('session/not-found', 'no such session', { sessionId }) } : { agent })
  }
  const controller: Pick<SessionController, 'resolveAgent'> = { resolveAgent: id => resolveAgent(id) }
  ctx.provide('sessionController', controller as SessionController)
  // Tests that do not mount the approval service opt out of the load check; approval tests pass `allowUnapprovedCalls: false`.
  const build = (config: Partial<Config>): McpAppsHost => (
    new McpAppsHost(ctx, McpAppsHost.Config({ allowUnapprovedCalls: true, ...config }))
  )
  const open = async (): Promise<Agent> => {
    const id = SessionId(`apps-${++counter}`)
    let scope: Scope
    const session = Session.create(id, [], {
      version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false,
    })
    const value: Agent = {
      id, options: {}, session, inbox: unsupportedInbox(), status: 'idle',
      get ctx() { return scope.ctx },
      send: () => {}, followup: () => {},
      steer: () => ({ outcome: Promise.resolve({ status: 'rejected' as const }) }),
      inject: () => {}, cancel() {},
      runMaintenance: task => task(new AbortController().signal),
      whenIdle: () => Promise.resolve(),
    }
    await ctx.plugin(Object.assign((inner: Context) => { scope = createScope(inner, value) }, { inject: ['tools'] }))
    await ctx.agents.register(value)
    agents.set(id, value)
    if (options.turnBoundary !== false) value.session.append('turn/start', { turn: 1 })
    return value
  }
  const run = (agent: Agent, name: string, args: unknown = {}) => ctx.tools.execute({
    signal: new AbortController().signal, callId: ToolCallId(`call-${++counter}`), name, arguments: args, agent,
  })
  return { ctx, build, attachments, open, run }
}

/** Build the host under test around real registries. */
export async function setup(config: Partial<Config> = {}) {
  const base = await setupContext()
  return { ...base, host: base.build(config) }
}
