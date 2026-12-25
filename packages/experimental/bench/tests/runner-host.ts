import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import Loader from '@moonweaveai/cordis-plugin-loader'
import Group from '@moonweaveai/cordis-plugin-group'
import AgentLoop from '@moonweaveai/orsus-agent-loop'
import AgentPresets from '@moonweaveai/orsus-agent-preset-registry'
import { createFakeClock, MemoryStorageMedia, mountAgentLoopTestDependencies, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { Config as EnvironmentConfig, createEnvironmentPlugin, EnvironmentBindings, EnvironmentBindingConfig } from '@moonweaveai/orsus-experimental-environment'
import { LocalFileSystem } from '@moonweaveai/orsus-fs-local'
import * as FsPolicy from '@moonweaveai/orsus-fs-observation-policy'
import { LlmAdapter, type GenerateOptions, type StreamChunk } from '@moonweaveai/orsus-llm'
import { RemoteHelperService } from '@moonweaveai/orsus-remote-helper'
import { LocalBashExecutor } from '@moonweaveai/orsus-bash-local'
import * as BashEnvPlugin from '@moonweaveai/orsus-shell-env'
import LocalSubprocessRuntime from '@moonweaveai/orsus-subprocess-local'
import SandboxPolicy from '@moonweaveai/orsus-sandbox-policy'
import WorkingDirectory from '@moonweaveai/orsus-working-directory'
import SessionQueryEngine from '@moonweaveai/orsus-session-query'
import type { SessionEventSearchPage, SessionSearchHit, SessionSearchPage } from '@moonweaveai/orsus-session-query'
import { createFakeProvider, type FakeProviderHarness } from '../../environment/tests/support.ts'
import { BenchRunId, Config, createBenchPlugin, type BenchSuite, type ConfigInput } from '../src/index.ts'
import { fakeHelper, type Helper, type HelperScript } from './helper.ts'
import { IMAGE, twoTaskSuite } from './support.ts'

/** Concrete Session query whose search faces are outside these tests. */
class QueryEngine extends SessionQueryEngine {
  override searchSessions(): Promise<SessionSearchPage<SessionSearchHit>> {
    return Promise.resolve({ items: [] })
  }

  override async searchEvents(request: { sessionId: Parameters<SessionQueryEngine['readSurface']>[0] }): Promise<SessionEventSearchPage> {
    return { session: (await this.readSurface(request.sessionId)).session, items: [] }
  }
}

/** Model that answers `Print <word>.` with `<word>`, reports a fee, and fails or stalls on request. */
export class ScriptedModel extends LlmAdapter {
  readonly wrong = new Set<string>()
  failWith: Error | undefined
  stall = false
  /** `minimal` reports only input and output tokens; `none` reports no usage and no text. */
  usage: 'full' | 'minimal' | 'none' = 'full'
  requests = 0

  async *stream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
    this.requests += 1
    if (this.failWith !== undefined) throw this.failWith
    if (this.stall) await new Promise<never>((_resolve, reject) => {
      options.signal?.addEventListener('abort', () => { reject(new Error('stalled model aborted')) })
    })
    const text = JSON.stringify(options.messages.filter(message => message.role === 'user'))
    const word = /Print (\w+)\./u.exec(text)?.[1] ?? 'unknown'
    const answer = this.wrong.has(word) ? 'wrong' : word
    if (this.usage !== 'none') {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: answer }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: answer } }
      yield { type: 'usage', usage: this.usage === 'full' ? { inputTokens: 10, outputTokens: 2, cacheReadTokens: 5, costUsd: 0.05 } : { inputTokens: 10, outputTokens: 2 } }
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

/** The real bench, environment, binding, agent, and remote-helper plugins over a fake container provider. */
export interface RunnerHost {
  readonly ctx: Context
  readonly docker: FakeProviderHarness
  readonly helpers: Helper[]
  readonly model: ScriptedModel
  readonly artifactDirectory: string
  close(): Promise<void>
}

export interface RunnerHostOptions {
  readonly script?: HelperScript
  readonly files?: Readonly<Record<string, string>>
  readonly config?: Partial<ConfigInput>
  readonly suites?: readonly BenchSuite[]
  readonly withAgents?: boolean
}

export async function runnerHost(options: RunnerHostOptions = {}): Promise<RunnerHost> {
  const root = await mkdtemp(join(tmpdir(), 'bench-runner-'))
  const workspace = join(root, 'host-workspace')
  const artifactDirectory = join(root, 'artifacts')
  const ctx = new Context()
  ctx.baseUrl = import.meta.url
  const clock = createFakeClock(new Date('2026-12-04T08:00:00.000Z'))
  await ctx.plugin(Loader)
  // Vitest then imports the rows from source; Node's own loader reads built files.
  ctx.loader.internal = undefined
  ctx.loader.builtins.group = Group
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: '' } })
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  const model = new ScriptedModel()
  ctx.llm.registerAdapter(['orsus-official'], model)
  const helpers: Helper[] = []
  if (options.withAgents !== false) {
    await ctx.plugin(LocalFileSystem, { cwd: root })
    await ctx.plugin(SandboxPolicy, { mode: 'danger-full-access', workspaceRoot: root })
    await ctx.plugin(WorkingDirectory, { defaultDirectory: root })
    await ctx.plugin(FsPolicy)
    await ctx.plugin(LocalSubprocessRuntime)
    await ctx.plugin(BashEnvPlugin, {})
    await ctx.plugin(LocalBashExecutor, { timeoutMs: 10_000 })
    await ctx.plugin(RemoteHelperService)
    await ctx.plugin(AgentLoop, { agents: [] })
    await ctx.plugin(AgentPresets, { default: 'standard' })
    await ctx.agentPresets.register({ id: 'standard', plugins: [] })
    await ctx.plugin(QueryEngine)
  } else {
    await ctx.plugin(RemoteHelperService)
  }
  await ctx.plugin(createEnvironmentPlugin({ clock, hostWorkspacePath: () => workspace }), EnvironmentConfig({ defaultImage: IMAGE, providers: ['docker'] }))
  const docker = createFakeProvider({
    kind: 'docker',
    connect: () => {
      const next = fakeHelper(options.script ?? { exit: { exitCode: 0 } }, options.files)
      helpers.push(next)
      return Promise.resolve({ kind: 'remote-helper', transport: 'exec-stdio', connection: next, close: () => Promise.resolve() })
    },
  })
  ctx.environments.registerProvider(docker.provider)
  if (options.withAgents !== false) await ctx.plugin(EnvironmentBindings, EnvironmentBindingConfig({ mode: 'none' }))
  let counter = 0
  await ctx.plugin(
    createBenchPlugin({ clock, newRunId: () => BenchRunId(`bench-run-${++counter}`) }),
    Config({ costCapUsd: 10, providers: ['docker'], artifactDirectory, ...options.config }),
  )
  for (const suite of options.suites ?? [twoTaskSuite()]) ctx.bench.register(suite)
  const close = async (): Promise<void> => {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
  return { ctx, docker, helpers, model, artifactDirectory, close }
}
