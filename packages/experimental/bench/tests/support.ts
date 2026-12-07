import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import { Config as EnvironmentConfig, createEnvironmentPlugin } from '@moonweaveai/cantilune-experimental-environment'
import { createFakeProvider, type FakeProviderHarness, type FakeProviderOptions } from '../../environment/tests/support.ts'
import {
  BenchRunId,
  Config,
  createBenchPlugin,
  defineSuite,
  type BenchPluginOptions,
  type BenchSuite,
  type BenchTask,
  type ConfigInput,
  type Grade,
  type TaskRunRequest,
  type TaskRunner,
  type TaskTranscript,
} from '../src/index.ts'

/**
 * Parse suite fields that deliberately violate the suite types, to feed registration a malformed suite.
 * @param json - JSON text of the fields.
 * @returns the parsed fields typed as a suite override.
 */
export function malformedSuite(json: string): Partial<BenchSuite> {
  return JSON.parse(json) as Partial<BenchSuite>
}

/**
 * Parse a task list that deliberately violates the task types, to feed the loader check a malformed result.
 * @param json - JSON text of the list.
 * @returns the parsed value typed as a task list.
 */
export function malformedTasks(json: string): readonly BenchTask[] {
  return JSON.parse(json) as readonly BenchTask[]
}

export const IMAGE = `cantilune/bench-tiny@sha256:${'b'.repeat(64)}`

/** What a scripted task does: its answer, whether it passes, its cost, and how long it takes on the fake clock. */
export interface Script {
  readonly answer?: string
  readonly passed?: boolean
  readonly costUsd?: number
  readonly durationMs?: number
  readonly fail?: Error
  readonly gradeFail?: Error
}

export function transcriptOf(taskId: string, costUsd: number, answer: string): TaskTranscript {
  return {
    sessionId: `session-${taskId}`,
    answer,
    usage: { inputTokens: 100, outputTokens: 20, costUsd },
    artifacts: [{ label: 'session', locator: `sessions/${taskId}.jsonl` }],
  }
}

/** A runner that plays one script per task id, advancing the shared fake clock by the scripted duration. */
export class ScriptedRunner implements TaskRunner {
  readonly requests: TaskRunRequest[] = []
  readonly scripts = new Map<string, Script>()

  constructor(private readonly clock: FakeClock) {}

  async run(request: TaskRunRequest): Promise<TaskTranscript> {
    this.requests.push(request)
    const script = this.scripts.get(request.context.task.id) ?? {}
    await this.clock.advance(script.durationMs ?? 1_000)
    if (script.fail !== undefined) throw script.fail
    return transcriptOf(request.context.task.id, script.costUsd ?? 0.5, script.answer ?? request.context.task.data?.['expected'] ?? 'ok')
  }
}

export const TASKS: readonly BenchTask[] = [
  { id: 'task-a', prompt: 'Print alpha.', data: { expected: 'alpha' } },
  { id: 'task-b', prompt: 'Print beta.', data: { expected: 'beta' } },
]

/** A two-task suite whose grader passes a task when the answer equals its expected value. */
export function twoTaskSuite(overrides: Partial<BenchSuite> = {}, scripts?: ScriptedRunner): BenchSuite {
  return defineSuite({
    id: 'two-task',
    version: '1',
    image: IMAGE,
    setup: 'echo prepared',
    preset: { id: 'headless-default', model: 'cantilune-official/cantilune-v4-flash', packVersion: 'pack-1', patches: [] },
    loadTasks: ({ limit }) => Promise.resolve(limit === undefined ? TASKS : TASKS.slice(0, limit)),
    grade: ({ context, transcript }): Promise<Grade> => {
      const script = scripts?.scripts.get(context.task.id)
      if (script?.gradeFail !== undefined) return Promise.reject(script.gradeFail)
      const passed = script?.passed ?? transcript.answer === context.task.data?.['expected']
      return Promise.resolve({ passed, score: passed ? 1 : 0 })
    },
    estimateCostUsd: tasks => tasks.length * 0.6,
    ...overrides,
  })
}

/**
 * Reject with the signal's reason once it aborts, also when it already aborted.
 * @param signal - signal to wait on.
 * @returns a promise that never resolves.
 */
export function untilAborted(signal: AbortSignal): Promise<never> {
  const reason = (): Error => (signal.reason instanceof Error ? signal.reason : new Error('aborted'))
  return new Promise((_resolve, reject) => {
    if (signal.aborted) reject(reason())
    signal.addEventListener('abort', () => { reject(reason()) })
  })
}

export interface Host {
  readonly ctx: Context
  readonly plugin: Awaited<ReturnType<Context['plugin']>>
  readonly clock: FakeClock
  readonly docker: FakeProviderHarness
  readonly runner: ScriptedRunner
}

const contexts: Context[] = []

export async function disposeHosts(): Promise<void> {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
}

export interface HostOptions {
  readonly config?: Partial<ConfigInput>
  readonly provider?: Partial<FakeProviderOptions>
  readonly plugin?: BenchPluginOptions
  readonly media?: MemoryStorageMedia
  readonly withRunner?: boolean
  readonly idPrefix?: string
  readonly suites?: readonly BenchSuite[]
}

/** The real environment and bench plugins over a fake container provider and a memory storage medium. */
export async function host(options: HostOptions = {}): Promise<Host> {
  const ctx = new Context()
  contexts.push(ctx)
  const clock = createFakeClock(new Date('2026-12-04T02:00:00.000Z'))
  await mountMemoryStorageDomain(ctx, { media: options.media ?? new MemoryStorageMedia() })
  await ctx.plugin(createEnvironmentPlugin({ clock }), EnvironmentConfig({ defaultImage: IMAGE, providers: ['docker'] }))
  const docker = createFakeProvider({ kind: 'docker', ...options.provider })
  ctx.environments.registerProvider(docker.provider)
  const runner = new ScriptedRunner(clock)
  let counter = 0
  const plugin = await ctx.plugin(
    createBenchPlugin({
      clock,
      newRunId: () => BenchRunId(`${options.idPrefix ?? 'bench-run'}-${++counter}`),
      ...(options.withRunner === false ? {} : { runner }),
      ...options.plugin,
    }),
    Config({ costCapUsd: 10, providers: ['docker'], runner: 'external', ...options.config }),
  )
  for (const suite of options.suites ?? [twoTaskSuite({}, runner)]) ctx.bench.register(suite)
  return { ctx, plugin, clock, docker, runner }
}
