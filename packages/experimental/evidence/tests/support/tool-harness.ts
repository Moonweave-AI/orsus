/** Test fixture: the evidence tools in a real agent loop over a temporary workspace, a scripted web provider, and a resident link. */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import AgentLoop from '@moonweaveai/cantilune-agent-loop'
import {
  MemoryStorageMedia,
  createFakeClock,
  mountAgentLoopTestDependencies,
  mountMemoryStorageDomain,
  provideWorkingDirectoryFixture,
  type FakeClock,
} from '@moonweaveai/cantilune-agent-loop-testkit'
import { ResidentMemoryLink, type ForgetReceipt, type ForgetRequest } from '@moonweaveai/cantilune-experimental-resident'
import { ResidentId } from '@moonweaveai/cantilune-experimental-memory'
import LocalFileSystem from '@moonweaveai/cantilune-fs-local'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import { SessionId } from '@moonweaveai/cantilune-session'
import WebRuntime, { type WebFetchResult } from '@moonweaveai/cantilune-web'
import { MockAdapter } from '../../../../core/agent-loop/tests/mock-adapter.ts'
import { Config, RunId, createEvidencePlugin, type ConfigInput } from '../../src/index.ts'

/** Link double: every Session in `owners` belongs to its resident. */
export class ResidentLink extends ResidentMemoryLink {
  readonly owners = new Map<SessionId, ResidentId>()

  async residentOf(session: SessionId): Promise<ResidentId | undefined> {
    return this.owners.get(session)
  }

  requestForget(_request: ForgetRequest): Promise<ForgetReceipt> {
    return Promise.reject(new Error('forget requests are not used by the evidence tools'))
  }
}

/** Pages the scripted web provider serves; a missing URL fails the fetch. */
export type Pages = Map<string, WebFetchResult>

/** Booted tool fixture. */
export interface ToolFixture {
  readonly ctx: Context
  readonly agent: Agent
  readonly clock: FakeClock
  readonly root: string
  readonly pages: Pages
  readonly resident: ResidentLink | undefined
  readonly fetched: string[]
}

/** Options of {@link setup}. */
export interface SetupOptions {
  /** Plugin configuration overrides. */
  readonly config?: ConfigInput
  /** Whether to mount the web seam with the scripted provider; default true. */
  readonly web?: boolean
  /** Whether to mount the file system; default true. */
  readonly fs?: boolean
  /** Whether to mount the working directory service; default true. */
  readonly workingDirectory?: boolean
  /** Whether to mount the resident link double; default true. */
  readonly residentLink?: boolean
}

const contexts = new Set<Context>()
const roots = new Set<string>()
let callNumber = 0

/**
 * Mount the services, the evidence plugin, and one Agent.
 * @param options - which services to mount and the plugin configuration.
 * @returns the fixture.
 */
export async function setup(options: SetupOptions = {}): Promise<ToolFixture> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-evidence-tools-'))
  roots.add(root)
  const ctx = new Context()
  contexts.add(ctx)
  const clock = createFakeClock(new Date(1_700_000_000_000))
  const pages: Pages = new Map()
  const fetched: string[] = []
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  if (options.fs !== false) await ctx.plugin(LocalFileSystem, { cwd: root })
  await mountAgentLoopTestDependencies(ctx)
  if (options.workingDirectory !== false) provideWorkingDirectoryFixture(ctx, root)
  await ctx.plugin(AgentLoop, { agents: [] })
  if (options.web !== false) {
    await ctx.plugin(WebRuntime, {})
    ctx.web.registerFetchProvider({
      id: 'scripted',
      available: () => true,
      fetch: (request) => {
        fetched.push(request.url)
        const page = pages.get(request.url)
        return page === undefined ? Promise.reject(new Error('unreachable page')) : Promise.resolve(page)
      },
    })
  }
  if (options.residentLink !== false) await ctx.plugin(ResidentLink)
  const resident = ctx.get('residentMemory')
  let runs = 0
  await ctx.plugin(createEvidencePlugin({ clock, newRunId: () => RunId(`run-${++runs}`) }), Config(options.config ?? {}))
  ctx.llm.registerAdapter(['mock'], new MockAdapter([]))
  const agent = await ctx.agentLoop.create(SessionId('evidence-session'), { provider: 'mock', model: 'mock' }, { cwd: root })
  return { ctx, agent, clock, root, pages, resident: resident instanceof ResidentLink ? resident : undefined, fetched }
}

/** Dispose every context and workspace the tests mounted. */
export async function teardown(): Promise<void> {
  for (const ctx of contexts) await ctx.fiber.dispose()
  contexts.clear()
  for (const root of roots) await rm(root, { recursive: true, force: true })
  roots.clear()
}

/**
 * Run one tool call through the registry as the given Agent, after logging its `tool/call` event as the agent loop does.
 * @param fixture - the booted fixture.
 * @param name - tool name.
 * @param args - arguments.
 * @param options - whether to log the `tool/call` event, and the Agent to call as.
 * @returns the tool result.
 */
export function call(
  fixture: ToolFixture,
  name: string,
  args: unknown,
  options: { readonly logCall?: boolean; readonly agent?: Agent | null; readonly signal?: AbortSignal } = {},
) {
  const callId = ToolCallId(`evidence-call-${++callNumber}`)
  const agent = options.agent === undefined ? fixture.agent : options.agent ?? undefined
  if (agent !== undefined && options.logCall !== false) {
    agent.session.append('tool/call', { turn: 0, step: 0, callId, name, arguments: JSON.stringify(args) })
  }
  return fixture.ctx.tools.execute({
    callId,
    name,
    arguments: args,
    signal: options.signal ?? new AbortController().signal,
    ...agent === undefined ? {} : { agent },
  })
}

type TextResult = { readonly isError: boolean; readonly content: readonly { readonly type: string; readonly text?: string }[] }

/**
 * Join the text blocks of a result.
 * @param result - tool result.
 * @returns the text.
 */
export function textOf(result: TextResult): string {
  return result.content.map(block => block.text ?? '').join('')
}

/**
 * Parse a successful tool result as its canonical JSON value.
 * @param result - tool result.
 * @returns the parsed value.
 */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- Callers name the parsed JSON type.
export function valueOf<T>(result: TextResult): T {
  if (result.isError) throw new Error(`tool failed: ${textOf(result)}`)
  return JSON.parse(textOf(result)) as T
}

/** A fetched page. */
export function pageOf(content: string, overrides: Partial<WebFetchResult> = {}): WebFetchResult {
  return { url: 'https://example.org/paper', statusCode: 200, body: { kind: 'text', content }, truncated: false, ...overrides }
}
