/**
 * Shared test harness: in-memory credentials and storage, a recording duty service, a scripted approval
 * answerer, loopback HTTP servers owned by the test, and Cordis boot helpers with quiescent cleanup.
 */

import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import AgentLoop from '@moonweaveai/cantilune-agent-loop'
import type { Agent } from '@moonweaveai/cantilune-agent'
import {
  createFakeClock, MemoryStorageMedia, mountAgentLoopTestDependencies, mountMemoryStorageDomain, type FakeClock,
} from '@moonweaveai/cantilune-agent-loop-testkit'
import CredentialProvider, {
  type CredentialInfo, type CredentialKey, type CredentialRecord, type CredentialRecordEntry, type CredentialRecordInfo,
  type CredentialRef, type ResolvedCredential,
} from '@moonweaveai/cantilune-credentials'
import type { AutonomyService } from '@moonweaveai/cantilune-experimental-autonomy'
import type { AdmissionDecision, DutyService, TriggerEvent } from '@moonweaveai/cantilune-experimental-duty'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import { SessionId } from '@moonweaveai/cantilune-session'
import type { ApprovalService } from '@moonweaveai/cantilune-user-approval'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'
import * as Connectors from '../src/index.ts'
import {
  createFetchHttpClient, type ConfigInput, type ConnectorAccount, type ConnectorService, type HttpClient, type PushRequest,
} from '../src/index.ts'

/** Fixed start of every test clock. */
export const START = new Date('2026-12-03T10:00:00.000Z')

/** In-memory `CredentialProvider` with no process-environment reads. */
export class MemoryCredentials extends CredentialProvider {
  readonly values = new Map<string, string>()
  private readonly records = new Map<string, CredentialRecord>()

  constructor(ctx: Context, seed: Record<string, string> = {}) {
    super(ctx)
    for (const [key, value] of Object.entries(seed)) this.values.set(key, value)
  }

  protected override async resolveCredential(ref: CredentialRef): Promise<ResolvedCredential | undefined> {
    const value = this.values.get(ref)
    return value === undefined || value === '' ? undefined : { value, source: 'memory' }
  }

  override async describe(ref: CredentialRef): Promise<CredentialInfo> {
    return this.values.has(ref) ? { configured: true, source: 'memory', writable: true } : { configured: false, writable: true }
  }

  override async set(ref: CredentialRef, value: string): Promise<void> {
    this.values.set(ref, value)
    this.notifyUpdated(ref)
  }

  override async unset(ref: CredentialRef): Promise<void> {
    this.values.delete(ref)
    this.notifyUpdated(ref)
  }

  protected override async readCredentialRecord(key: CredentialKey): Promise<CredentialRecord | undefined> {
    return this.records.get(key)
  }

  override async describeRecord(key: CredentialKey): Promise<CredentialRecordInfo> {
    const record = this.records.get(key)
    return record === undefined ? { configured: false, writable: true } : { configured: true, kind: record.kind, writable: true }
  }

  override async listRecords(): Promise<readonly CredentialRecordEntry[]> {
    return [...this.records.entries()].map(([key, record]) => ({ key: key as CredentialKey, kind: record.kind }))
  }

  protected override async modifyCredentialRecord(
    key: CredentialKey,
    mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined> {
    const next = await mutate(this.records.get(key))
    if (next !== undefined) this.records.set(key, next)
    return next
  }

  override async deleteRecord(key: CredentialKey): Promise<void> {
    this.records.delete(key)
  }
}

/** Duty service double that records every delivered trigger. */
export class RecordingDuties {
  readonly delivered: TriggerEvent[] = []
  /** When set, every delivery rejects with this error. */
  failure: Error | undefined

  deliver = async (event: TriggerEvent): Promise<AdmissionDecision> => {
    if (this.failure !== undefined) throw this.failure
    this.delivered.push(event)
    return { decision: 'dropped', eventId: event.id, reason: 'no-route' }
  }

  /** CloudEvents types of the delivered triggers, parsed from their payloads. */
  types(): string[] {
    return this.delivered.map(event => envelopeOf(event).type)
  }
}

/**
 * Parse the CloudEvents envelope a trigger carries.
 * @param event - delivered trigger.
 * @returns the envelope fields tests assert on.
 */
export function envelopeOf(event: TriggerEvent): { type: string; subject: string; id: string; source: string; data: JsonValue } {
  const block = event.payload[0]
  if (block?.type !== 'text') throw new Error('trigger payload is not text')
  return JSON.parse(block.text) as { type: string; subject: string; id: string; source: string; data: JsonValue }
}

/** One request a loopback server received. */
export interface Recorded {
  readonly method: string
  readonly path: string
  readonly query: Readonly<Record<string, string>>
  readonly headers: Readonly<Record<string, string | undefined>>
  readonly body: string
  json(): JsonValue
}

/** One reply of a loopback server. */
export interface Reply {
  readonly status?: number
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: JsonValue | string
}

/** A loopback HTTP server owned by one test. */
export class LoopbackServer {
  readonly requests: Recorded[] = []
  private constructor(private readonly server: Server, readonly url: string) {}

  /**
   * Start a server on an ephemeral loopback port.
   * @param handler - answers each request; later `handler` swaps are allowed through {@link LoopbackServer.handler}.
   */
  static async start(handler: (request: Recorded) => Reply | Promise<Reply>): Promise<LoopbackServer> {
    const holder: { self?: LoopbackServer } = {}
    const server = createServer((req, res) => {
      void read(req).then(async (body) => {
        const url = new URL(req.url ?? '/', 'http://loopback.invalid')
        const recorded: Recorded = {
          method: req.method ?? 'GET',
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
          headers: Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : v])),
          body,
          json: () => JSON.parse(body) as JsonValue,
        }
        holder.self?.requests.push(recorded)
        const reply = await (holder.self?.handler ?? handler)(recorded)
        res.writeHead(reply.status ?? 200, { 'content-type': typeof reply.body === 'string' ? 'text/plain' : 'application/json', ...reply.headers })
        res.end(reply.body === undefined ? undefined : typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body))
      })
    })
    await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done) })
    holder.self = new LoopbackServer(server, `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
    return holder.self
  }

  /** The active handler; tests reassign it to script a sequence. */
  handler: ((request: Recorded) => Reply | Promise<Reply>) | undefined

  /** Requests whose method and path match. */
  to(method: string, path: string): Recorded[] {
    return this.requests.filter(request => request.method === method && request.path === path)
  }

  /** Stop listening and drop open connections. */
  async close(): Promise<void> {
    this.server.closeAllConnections()
    await new Promise<void>((done) => { this.server.close(() => { done() }) })
  }
}

function read(req: IncomingMessage): Promise<string> {
  return new Promise((done, fail) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => { done(Buffer.concat(chunks).toString('utf8')) })
    req.on('error', fail)
  })
}

/**
 * Load a recorded fixture.
 * @param path - path below `tests/fixtures`.
 * @returns the parsed JSON.
 */
export function fixture(path: string): JsonValue {
  return JSON.parse(readFileSync(resolve(import.meta.dirname, 'fixtures', path), 'utf8')) as JsonValue
}

/** Scripted answer of the approval service double. */
export type ApprovalAnswer = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

/** Options of {@link bootConnectors}. */
export interface BootOptions {
  /** Service settings. */
  readonly config?: ConfigInput
  /** Credential seed. */
  readonly secrets?: Record<string, string>
  /** HTTP client override; defaults to a real `fetch` client for loopback servers. */
  readonly http?: HttpClient
  /** Mount the real tool approval path with this scripted answer. Omit to mount no approval service. */
  readonly approval?: ApprovalAnswer | ((reason: string | undefined) => ApprovalAnswer)
  /** Mount an autonomy service double that records each `declare` into this map. */
  readonly autonomy?: Map<string, string>
  /** Id source; defaults to a counter. */
  readonly newId?: () => string
}

/** A booted test world. */
export interface World {
  readonly ctx: Context
  readonly clock: FakeClock
  readonly duties: RecordingDuties
  readonly credentials: MemoryCredentials
  readonly connectors: ConnectorService
  readonly agent: Agent
  /** Approval prompts the double saw, in order. */
  readonly prompts: string[]
  /** Register an account and wait for its start attempt. */
  add(account: ConnectorAccount): Promise<void>
  /** Dispose the context. */
  dispose(): Promise<void>
}

/**
 * Boot the root plugin with real storage and tool runtime, and recording doubles for duties and approval.
 * @param options - overrides.
 * @returns the world.
 */
export async function bootConnectors(options: BootOptions = {}): Promise<World> {
  const ctx = new Context()
  const clock = createFakeClock(START)
  const duties = new RecordingDuties()
  const prompts: string[] = []
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(MemoryCredentials, options.secrets ?? {})
  ctx.provide('duties', duties as Pick<DutyService, 'deliver'> as DutyService)
  if (options.approval !== undefined) {
    const answer = options.approval
    const approval: Pick<ApprovalService, 'request'> = {
      request: async (request) => {
        prompts.push(request.reason ?? '')
        return typeof answer === 'function' ? answer(request.reason) : answer
      },
    }
    ctx.provide('approval', approval as ApprovalService)
  }
  if (options.autonomy !== undefined) {
    const declared = options.autonomy
    const autonomy: Pick<AutonomyService, 'declare'> = {
      declare: (tool, actionClass) => {
        declared.set(tool, actionClass)
        return () => { declared.delete(tool) }
      },
    }
    ctx.provide('autonomy', autonomy as AutonomyService)
  }
  let counter = 0
  const plugin = Connectors.createConnectorsPlugin({
    clock,
    http: options.http ?? createFetchHttpClient({ timeoutMs: 5000, maxResponseBytes: 2_000_000 }),
    newId: options.newId ?? (() => `id-${++counter}`),
  })
  await ctx.plugin(plugin, Connectors.Config(options.config ?? {}))
  ctx.llm.registerAdapter(['mock'], new MockAdapter([]))
  const agent = await ctx.agentLoop.create(SessionId('connectors-test'), { provider: 'mock', model: 'mock' })
  return {
    ctx,
    clock,
    duties,
    credentials: ctx.credentials as MemoryCredentials,
    connectors: ctx.connectors,
    agent,
    prompts,
    async add(account) {
      ctx.effect(() => ctx.connectors.register(account), `test-account(${account.instance})`)
      await ctx.connectors.settled()
    },
    dispose: async () => { await ctx.fiber.dispose() },
  }
}

let callNumber = 0

/** Run one tool call through the registry as the world's agent. */
export function call(world: World, name: string, args: object, signal: AbortSignal = new AbortController().signal) {
  return world.ctx.tools.execute({ callId: ToolCallId(`connector-call-${++callNumber}`), name, arguments: args, signal, agent: world.agent })
}

/** Join the text blocks of a tool result. */
export function textOf(result: { readonly content: readonly { readonly type: string; readonly text?: string }[] }): string {
  return result.content.map(block => block.text ?? '').join('')
}

/** A push request with lower-case header names. */
export function push(
  init: { headers?: Record<string, string>; query?: Record<string, string>; body?: JsonValue | string } = {},
): PushRequest {
  return {
    method: 'POST',
    query: init.query ?? {},
    headers: init.headers ?? {},
    body: init.body === undefined ? '' : typeof init.body === 'string' ? init.body : JSON.stringify(init.body),
  }
}
