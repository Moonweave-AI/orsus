/**
 * The whole plugin over real storage, the real local credential store, and the real tool runtime. Spaces, the server
 * of the app, and the approval answer are doubles.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import { z } from 'zod'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { AgentLoop } from '@moonweaveai/orsus-agent-loop'
import { MemoryStorageMedia, mountAgentLoopTestDependencies, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { LocalCredentialProvider } from '@moonweaveai/orsus-credentials-local'
import { SessionId } from '@moonweaveai/orsus-session'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import type { WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { defineApp, operation, tokenAuth } from '../src/define.ts'
import * as Integrations from '../src/index.ts'
import type { IntegrationsServiceImpl } from '../src/service.ts'
import type { AppDefinition, ConnectInput, ConnectionView } from '../src/types.ts'

export const TOKEN = 'secret-token-1234567890'
export const signal = (): AbortSignal => new AbortController().signal

const human = (id: string): WorkspaceActor => ({ kind: 'human', id, spaceId: 's1' })
export const ada = human('ada')
export const bob = human('bob')
export const eve = human('eve')
export const resident: WorkspaceActor = { kind: 'agent', id: 'r1', spaceId: 's1' }

/** Requests the app's server saw, and how it answers the next ones. */
export interface Server {
  readonly requests: { method: string; url: string; authorization: string }[]
  respond: (method: string, path: string) => Response | Promise<Response>
}

const rows = [
  { number: 1, title: 'mine', repository: 'ada/one' },
  { number: 2, title: 'other', repository: 'ada/two' },
]

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const anyRows = z.array(z.record(z.string(), z.union([z.string(), z.number()])))

/** A small forge with every kind of operation and a scope by repository. */
export function demoApp(extra: Partial<AppDefinition> = {}, id = 'demo'): AppDefinition {
  const text = (en: string) => ({ en, zh: en })
  return defineApp({
    id,
    name: 'Demo',
    summary: text('A demo forge.'),
    family: 'code',
    cost: 'free',
    server: { kind: 'self-hosted', placeholder: 'https://git.example' },
    auth: [tokenAuth({ help: text('Create a token.') })],
    examples: [],
    tested: '1',
    operations: [
      operation({
        id: 'issue.list', title: text('List issues'), description: 'List issues.', effect: 'read',
        input: z.object({ repository: z.string().optional() }),
        run: async ({ http }) => ({ data: await http.json(anyRows, { path: '/issues' }) }),
      }),
      operation({
        id: 'whoami', title: text('Read account'), description: 'Who is signed in.', effect: 'read',
        input: z.object({}),
        run: async ({ http }) => ({ data: await http.json(z.record(z.string(), z.string()), { path: '/user' }) }),
      }),
      operation({
        id: 'issue.create', title: text('Create an issue'), description: 'Create an issue.', effect: 'write',
        input: z.object({ repository: z.string(), title: z.string() }),
        preview: input => `New issue in ${input.repository}: ${input.title}`,
        run: async ({ http }, input) => ({ data: await http.json(z.record(z.string(), z.string()), { method: 'POST', path: '/issues', json: input }) }),
      }),
      operation({
        id: 'cache.purge', title: text('Purge the cache'), description: 'Purge everything.', effect: 'delete',
        input: z.object({}),
        preview: () => 'Purge the whole cache',
        run: async ({ http }) => {
          await http.send({ method: 'DELETE', path: '/cache' })
          return { data: null }
        },
      }),
    ],
    presentation: {
      accent: '#336699',
      views: [],
      results: { 'issue.list': { kind: 'items', title: 'title' } },
      scope: { title: text('Repositories'), operation: 'issue.list', input: {}, value: 'repository', parameter: 'repository' },
    },
    check: async ({ http }) => ({ account: (await http.json(z.object({ login: z.string() }), { path: '/user' })).login }),
    ...extra,
  })
}

/** A booted Host. */
export interface World {
  readonly ctx: Context
  readonly service: IntegrationsServiceImpl
  readonly server: Server
  readonly media: MemoryStorageMedia
  readonly directory: string
  readonly agent: Agent
  readonly prompts: string[]
  answer: 'allowed-once' | 'rejected'
  approver: string | undefined
  setInvocation(principal: string | undefined): void
  /** Connect the demo account as a member. */
  connect(actor?: WorkspaceActor, input?: Partial<ConnectInput>): Promise<ConnectionView>
  /** Run a tool as the world's agent. */
  tool(name: string, args: object): Promise<{ readonly isError: boolean; readonly text: string; readonly meta: unknown }>
  /** Stop the Host; `keep` leaves the stored state for a restart. */
  dispose(keep?: boolean): Promise<void>
}

/** Members of the only Space: ada owns it, bob is a member, eve is a guest. */
const MEMBERS = [['ada', 'owner'], ['bob', 'member'], ['eve', 'guest']] as const

/**
 * Boot the plugin.
 * @param previous - storage and credential file of an earlier world, to act as a restart.
 */
export async function boot(previous?: Pick<World, 'media' | 'directory'>): Promise<World> {
  const ctx = new Context()
  const media = previous?.media ?? new MemoryStorageMedia()
  const directory = previous?.directory ?? mkdtempSync(join(tmpdir(), 'orsus-integrations-'))
  const server: Server = {
    requests: [],
    respond: (method, path) => {
      if (path === '/user') return json({ login: 'ada-bot' })
      if (method === 'GET') return json(rows)
      if (method === 'DELETE') return new Response(null, { status: 204 })
      return json({ number: '3' })
    },
  }
  vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    const headers = new Headers(init?.headers)
    server.requests.push({ method, url: String(url), authorization: headers.get('authorization') ?? '' })
    return server.respond(method, new URL(url).pathname)
  })
  let invocation: { peer: object } | undefined
  let principal: string | undefined
  ctx.root.accessor('invocation', { get: () => invocation })
  await mountMemoryStorageDomain(ctx, { media })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(LocalCredentialProvider, { path: join(directory, '.credentials.yaml'), watch: false })
  ctx.provide('spaceRegistry', {
    listMembers: () => MEMBERS.map(([principalId, role]) => ({ principalId, role, status: 'active' })),
    getPrincipal: () => ({ kind: 'local-user' }),
    getSessionWorkSet: () => undefined,
  } as never)
  ctx.provide('spaceRoot', {
    starterOfSession: () => 'ada',
    spaceOfSession: () => 's1',
  } as never)
  ctx.provide('residents', {
    get: (id: string) => (id === 'r1' ? { state: 'active', charter: { personaPage: { spaceId: 's1' } } } : undefined),
  } as never)
  ctx.provide('verifiedSpaceMember', (() => (principal === undefined ? undefined : { spaceId: 's1', principalId: principal })) as never)
  const prompts: string[] = []
  let approvalSeq = 0
  const state: { answer: World['answer']; approver: string | undefined } = { answer: 'allowed-once', approver: 'ada' }
  ctx.provide('approval', {
    request: async (request: { agent: Agent; toolName: string; callId?: ToolCallId; reason?: string }) => {
      prompts.push(request.reason ?? '')
      const id = `approval-${++approvalSeq}` as never
      request.agent.session.append('approval/asked', {
        id,
        toolName: request.toolName,
        ...(request.callId === undefined ? {} : { callId: request.callId }),
        ...(request.reason === undefined ? {} : { reason: request.reason }),
      })
      request.agent.session.append('approval/decided', {
        id,
        outcome: state.answer,
        ...(state.approver === undefined ? {} : { by: state.approver, source: 'inline' as const }),
      })
      return state.answer
    },
    requireFreshApproval: () => () => {},
  } as never)
  await ctx.plugin(Integrations, {})
  const service = ctx.integrations as IntegrationsServiceImpl
  const unregister = service.registerApp(demoApp())
  ctx.llm.registerAdapter(['mock'], new MockAdapter([]))
  const agent = await ctx.agentLoop.create(SessionId(`session-${String(Math.random()).slice(2)}`), { provider: 'mock', model: 'mock' })
  let calls = 0
  return {
    ctx,
    service,
    server,
    media,
    directory,
    agent,
    prompts,
    get answer() { return state.answer },
    set answer(value) { state.answer = value },
    get approver() { return state.approver },
    set approver(value) { state.approver = value },
    setInvocation(value) {
      principal = value
      invocation = value === undefined ? undefined : { peer: {} }
    },
    connect: (actor = ada, input = {}) => service.connect(actor, {
      app: 'demo', method: 'token', baseUrl: 'https://git.example', values: { token: TOKEN }, access: 'member', ...input,
    }, signal()),
    async tool(name, args) {
      const result = await ctx.tools.execute({ callId: ToolCallId(`call-${++calls}`), name, arguments: args, signal: signal(), agent })
      return {
        isError:  result.isError,
        text: result.content.map(block => ('text' in block ? block.text : '')).join(''),
        meta: (result as { meta?: unknown }).meta,
      }
    },
    async dispose(keep = false) {
      unregister()
      await ctx.fiber.dispose()
      vi.unstubAllGlobals()
      if (!keep) rmSync(directory, { recursive: true, force: true })
    },
  }
}
