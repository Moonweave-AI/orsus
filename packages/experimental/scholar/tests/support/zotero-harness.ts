/**
 * Zotero test harness: recorded-library replay transport, a loopback HTTP server, and a booted plugin over the real tool
 * registry with an in-memory credential provider, a scripted approval answerer, and an autonomy double.
 */

import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Context } from '@moonweaveai/cordis'
import AgentLoop from '@moonweaveai/cantilune-agent-loop'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { mountAgentLoopTestDependencies } from '@moonweaveai/cantilune-agent-loop-testkit'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import { SessionId } from '@moonweaveai/cantilune-session'
import type { AutonomyService } from '@moonweaveai/cantilune-experimental-autonomy'
import type { ApprovalService } from '@moonweaveai/cantilune-user-approval'
import { MockAdapter } from '../../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../../credentials/credentials/tests/memory.ts'
import {
  Config,
  ZoteroError,
  createZoteroPlugin,
  type ConfigInput,
  type ZoteroApprovalRef,
  type ZoteroErrorCode,
  type ZoteroHttpRequest,
  type ZoteroHttpResponse,
  type ZoteroService,
  type ZoteroServiceImpl,
  type ZoteroTransport,
} from '../../src/zotero.ts'
import { AutoClock } from './harness.ts'

/** Session id of the test agent. */
export const SESSION = SessionId('zotero-test')

/**
 * The approval reference of a test call.
 * @param callId - tool call id text.
 * @returns the reference for the test agent's Session.
 */
export function approvalRef(callId: string): ZoteroApprovalRef {
  return { sessionId: SESSION, callId: ToolCallId(callId) }
}

/** A made-up key; every test asserts it never leaves the `Zotero-API-Key` header. */
export const SECRET = 'zk_test_Xy7Q-must-never-leak-0123456789'

/** Idempotency token the recorded writes carry. */
export const TOKEN = '0123456789abcdef0123456789abcdef'

/** Config every test starts from: the recorded library, two objects per page, and no request spacing. */
export const BASE_CONFIG: ConfigInput = { libraryId: 12345, apiKeyRef: 'ZOTERO_API_KEY', pageSize: 2, minIntervalMs: 0 }

/** One recorded request and answer. */
export interface Exchange {
  readonly request: {
    readonly method: string
    readonly path: string
    readonly query: Readonly<Record<string, string>>
    readonly body?: unknown
    readonly headers?: Readonly<Record<string, string>>
  }
  readonly response: { readonly status: number; readonly headers: Readonly<Record<string, string>>; readonly body?: unknown }
}

/** Load the recorded library exchanges. */
export function recordedLibrary(): readonly Exchange[] {
  const file = new URL('../fixtures/zotero/library.json', import.meta.url)
  return (JSON.parse(readFileSync(file, 'utf8')) as { exchanges: Exchange[] }).exchanges
}

/** Build a response with lowercase header names. */
export function reply(status: number, body: unknown = '', headers: Record<string, string> = {}): ZoteroHttpResponse {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return { status, headers: { 'last-modified-version': '42', ...headers }, body: new TextEncoder().encode(text) }
}

/** A request the scripted transport saw. */
export interface SeenRequest {
  readonly request: ZoteroHttpRequest
  readonly url: URL
}

/** Transport that answers from a handler and records every request. */
export interface ScriptedTransport {
  readonly transport: ZoteroTransport
  readonly seen: SeenRequest[]
}

/**
 * Build a transport that answers each request with `handler`.
 * @param handler - receives the request, its URL, and the zero-based call number.
 * @returns the transport and the log of requests.
 */
export function scripted(handler: (request: ZoteroHttpRequest, url: URL, call: number) => ZoteroHttpResponse): ScriptedTransport {
  const seen: SeenRequest[] = []
  return {
    seen,
    transport: (request) => {
      const url = new URL(request.url)
      seen.push({ request, url })
      return Promise.resolve(handler(request, url, seen.length - 1))
    },
  }
}

function sameQuery(url: URL, expected: Readonly<Record<string, string>>): boolean {
  const actual = Object.fromEntries(url.searchParams)
  const names = Object.keys(expected)
  return names.length === Object.keys(actual).length && names.every(name => actual[name] === expected[name])
}

/**
 * Replay recorded exchanges. A request that matches no exchange by method, path, query, and recorded body fails the test; recorded
 * request headers must be present with the recorded values.
 * @param exchanges - recorded exchanges.
 * @returns the replaying transport and the log of requests.
 */
export function replay(exchanges: readonly Exchange[] = recordedLibrary()): ScriptedTransport {
  return scripted((request, url) => {
    const found = exchanges.find(candidate =>
      candidate.request.method === request.method
      && candidate.request.path === url.pathname
      && sameQuery(url, candidate.request.query)
      && (candidate.request.body === undefined || JSON.stringify(candidate.request.body) === request.body)
      && Object.entries(candidate.request.headers ?? {}).every(([name, value]) => request.headers[name] === value))
    if (found === undefined) throw new Error(`no recorded exchange for ${request.method} ${url.pathname}${url.search} ${request.body ?? ''}`)
    return reply(found.response.status, found.response.body ?? '', found.response.headers)
  })
}

/**
 * A synthetic library with `items` items and `collections` collections at one library version, served by `start` and `limit`;
 * the item and the collection at index 1 are in the trash.
 */
export function syntheticLibrary(counts: { items: number; collections: number }, version: () => number = () => 50) {
  const key = (prefix: string, index: number): string => `${prefix}${'ABCDEFGH'[index]!.repeat(4)}`
  return scripted((_request, url) => {
    const start = Number(url.searchParams.get('start') ?? 0)
    const limit = Number(url.searchParams.get('limit') ?? 100)
    const trashed = url.searchParams.get('includeTrashed') === '1'
    const current = version()
    const headers = { 'last-modified-version': String(current) }
    if (url.pathname.endsWith('/deleted')) return reply(200, { items: ['GXNE2222'], collections: [] }, headers)
    const collectionsPath = url.pathname.endsWith('/collections')
    const total = collectionsPath ? counts.collections : counts.items
    const rows = Array.from({ length: Math.max(0, Math.min(limit, total - start)) }, (_unused, offset) => {
      const index = start + offset
      const flag = trashed && index === 1 ? { deleted: 1 } : {}
      return collectionsPath
        ? { key: key('CELL', index), version: 45, data: { name: `c${index}`, ...flag } }
        : { key: key('ITEM', index), version: 45, data: { itemType: 'book', title: `t${index}`, ...flag } }
    })
    return reply(200, rows, { ...headers, 'total-results': String(total) })
  })
}

/** Scripted answer of the approval service double. */
export type ApprovalAnswer = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

/** Options of {@link bootZotero}. */
export interface BootZoteroOptions {
  /** Plugin configuration; defaults to {@link BASE_CONFIG}. */
  readonly config?: ConfigInput
  /** Network port; defaults to the recorded library replay. */
  readonly transport?: ZoteroTransport
  /** Credential seed; defaults to the test key under `ZOTERO_API_KEY`. */
  readonly secrets?: Record<string, string>
  /** Mount the real tool approval path with this scripted answer. Omit to mount no approval service. */
  readonly approval?: ApprovalAnswer | ((reason: string | undefined) => ApprovalAnswer)
  /** Mount an autonomy double that records each `declare` into this map. */
  readonly autonomy?: Map<string, string>
  /** Shared clock. */
  readonly clock?: AutoClock
}

/** A booted test world. */
export interface ZoteroWorld {
  readonly ctx: Context
  readonly clock: AutoClock
  readonly credentials: MemoryCredentials
  readonly zotero: ZoteroService
  readonly agent: Agent
  /** Approval prompts the double saw, in order. */
  readonly prompts: string[]
  /** Calls whose fresh-approval mark is active now, as `<session>/<call>`. */
  readonly freshMarks: Set<string>
  /** Number of `credentials.resolve` calls so far. */
  resolves(): number
  /** Dispose the context. */
  dispose(): Promise<void>
}

/**
 * Boot the Zotero plugin with the real tool runtime.
 * @param options - overrides.
 * @returns the world.
 */
export async function bootZotero(options: BootZoteroOptions = {}): Promise<ZoteroWorld> {
  const ctx = new Context()
  const clock = options.clock ?? new AutoClock()
  const prompts: string[] = []
  const freshMarks = new Set<string>()
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(MemoryCredentials, options.secrets ?? { ZOTERO_API_KEY: SECRET })
  let resolves = 0
  const resolve = ctx.credentials.resolve.bind(ctx.credentials)
  ctx.credentials.resolve = (ref) => {
    resolves += 1
    return resolve(ref)
  }
  if (options.approval !== undefined) {
    const answer = options.approval
    const approval: Pick<ApprovalService, 'request' | 'requireFreshApproval'> = {
      request: (request) => {
        prompts.push(request.reason ?? '')
        return Promise.resolve(typeof answer === 'function' ? answer(request.reason) : answer)
      },
      requireFreshApproval: (sessionId, callId) => {
        const mark = `${sessionId}/${callId}`
        freshMarks.add(mark)
        return () => { freshMarks.delete(mark) }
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
  const plugin = createZoteroPlugin({ transport: options.transport ?? replay().transport, clock, newToken: () => TOKEN })
  await ctx.plugin(plugin, Config(options.config ?? BASE_CONFIG))
  ctx.llm.registerAdapter(['mock'], new MockAdapter([]))
  const agent = await ctx.agentLoop.create(SESSION, { provider: 'mock', model: 'mock' })
  return {
    ctx,
    clock,
    credentials: ctx.credentials as MemoryCredentials,
    zotero: ctx.zotero,
    agent,
    prompts,
    freshMarks,
    resolves: () => resolves,
    dispose: async () => { await ctx.fiber.dispose() },
  }
}

let callNumber = 0

/** Next unique tool call id. */
export function nextCallId(): ToolCallId {
  return ToolCallId(`zotero-call-${++callNumber}`)
}

/** Run one tool call through the registry as the world's agent. */
export function call(world: ZoteroWorld, name: string, args: object, callId: ToolCallId = nextCallId()) {
  return world.ctx.tools.execute({ callId, name, arguments: args, signal: new AbortController().signal, agent: world.agent })
}

/** Join the text blocks of a tool result. */
export function textOf(result: { readonly content: readonly { readonly type: string; readonly text?: string }[] }): string {
  return result.content.map(block => block.text ?? '').join('')
}

/** The service as its implementation, for tests that reach the approval ledger. */
export function implOf(world: ZoteroWorld): ZoteroServiceImpl {
  return world.zotero as ZoteroServiceImpl
}

/** Await a promise that must reject with a {@link ZoteroError} of the given code. */
export async function rejectedWith(promise: Promise<unknown>, code: ZoteroErrorCode): Promise<ZoteroError> {
  const error = await promise.then(() => undefined, (caught: unknown) => caught)
  if (!(error instanceof ZoteroError)) throw new Error(`expected a ZoteroError, got ${String(error)}`)
  if (error.code !== code) throw new Error(`expected ${code}, got ${error.code}: ${error.message}`)
  return error
}

/** One request a loopback server received. */
export interface Received {
  readonly method: string
  readonly url: string
  readonly headers: Readonly<Record<string, string | undefined>>
  readonly body: string
}

/** One reply of a loopback server. */
export interface LoopbackReply {
  readonly status?: number
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: string
  /** Delay in milliseconds before replying, for timeout and abort tests. */
  readonly delayMs?: number
}

/** A loopback HTTP server owned by one test. */
export class LoopbackServer {
  readonly requests: Received[] = []
  /** Active handler; tests reassign it to script a sequence. */
  handler: (request: Received) => LoopbackReply

  private constructor(private readonly server: Server, readonly url: string, handler: (request: Received) => LoopbackReply) {
    this.handler = handler
  }

  /** Start a server on an ephemeral loopback port. */
  static async start(handler: (request: Received) => LoopbackReply = () => ({ body: '[]' })): Promise<LoopbackServer> {
    const holder: { self?: LoopbackServer } = {}
    const server = createServer((req, res) => {
      void readBody(req).then((body) => {
        const received: Received = {
          method: req.method ?? 'GET',
          url: req.url ?? '/',
          headers: Object.fromEntries(Object.entries(req.headers).map(([name, value]) => [name, Array.isArray(value) ? value.join(',') : value])),
          body,
        }
        holder.self?.requests.push(received)
        const answer = (holder.self?.handler ?? handler)(received)
        const send = (): void => {
          res.writeHead(answer.status ?? 200, { 'content-type': 'application/json', ...answer.headers })
          res.end(answer.body)
        }
        if (answer.delayMs === undefined) send()
        else setTimeout(send, answer.delayMs)
      })
    })
    await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done) })
    holder.self = new LoopbackServer(server, `http://127.0.0.1:${(server.address() as AddressInfo).port}`, handler)
    return holder.self
  }

  /** Stop listening and drop open connections. */
  async close(): Promise<void> {
    this.server.closeAllConnections()
    await new Promise<void>((done) => { this.server.close(() => { done() }) })
  }
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((done, fail) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => { done(Buffer.concat(chunks).toString('utf8')) })
    req.on('error', fail)
  })
}
