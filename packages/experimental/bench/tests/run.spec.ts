import { afterEach, describe, expect, it, vi } from 'vitest'
import { EnvironmentError } from '@moonweaveai/cantilune-experimental-environment'
import { BenchError, BenchRunId } from '../src/index.ts'
import { disposeHosts, host, ScriptedRunner, twoTaskSuite, untilAborted, malformedSuite, malformedTasks, type Host } from './support.ts'

afterEach(disposeHosts)

async function code(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise
  } catch (error: unknown) {
    return error instanceof BenchError ? error.code : `unexpected: ${String(error)}`
  }
  return undefined
}

function expectNoEnvironmentLeft({ ctx, docker }: Host): void {
  expect(docker.calls.remove).toHaveLength(docker.calls.create)
  expect(docker.calls.remove.every(call => !call.keepVolumes)).toBe(true)
  expect(ctx.environments.list().filter(record => record.state !== 'destroyed')).toEqual([])
}

describe('a run', () => {
  it('runs a two-task suite twice, each task in a fresh ephemeral environment, and stores both runs', async () => {
    const h = await host()
    const first = await h.ctx.bench.run({ suite: 'two-task' })
    const second = await h.ctx.bench.run({ suite: 'two-task' })
    expect(first).toMatchObject({
      id: 'bench-run-1', suite: 'two-task', suiteVersion: '1', preset: 'headless-default', model: 'cantilune-official/cantilune-v4-flash',
      packVersion: 'pack-1', status: 'complete', taskCount: 2, executed: 2, passed: 2, passRate: 1, costUsd: 1, estimateUsd: 1.2,
    })
    expect(first.durationMs).toBeGreaterThanOrEqual(2_000)
    expect(second.id).toBe('bench-run-2')
    expect(h.docker.calls.create).toBe(4)
    expectNoEnvironmentLeft(h)
    const environments = new Set(h.runner.requests.map(request => request.context.environment.id))
    expect(environments.size).toBe(4)
    expect(h.runner.requests[0]).toMatchObject({
      suite: { id: 'two-task', version: '1' },
      setup: 'echo prepared',
      context: { workspacePath: '/workspace', environment: { owner: { kind: 'session', id: 'bench-run-1:0' }, createdBy: { id: 'environment-ephemeral' } } },
    })
    expect(h.ctx.bench.listRuns().map(run => run.id)).toEqual(['bench-run-1', 'bench-run-2'])
    expect(h.ctx.bench.results(first.id)).toMatchObject([
      { taskId: 'task-a', status: 'passed', score: 1, costUsd: 0.5, inputTokens: 100, outputTokens: 20, sessionId: 'session-task-a', model: first.model, packVersion: 'pack-1', artifacts: [{ label: 'session', locator: 'sessions/task-a.jsonl' }] },
      { taskId: 'task-b', status: 'passed' },
    ])
  })

  it('mints a UUID run id by default, runs with the providers of the environment service, and orders runs that start together by id', async () => {
    const h = await host({ config: { providers: undefined }, plugin: { newRunId: undefined } })
    h.runner.run = request => Promise.resolve({ sessionId: 's', answer: request.context.task.data?.['expected'] ?? '', usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 }, artifacts: [] })
    const run = await h.ctx.bench.run({ suite: 'two-task', taskLimit: 1 })
    expect(run.id).toMatch(/^bench-[0-9a-f-]{36}$/)
    expect(run.status).toBe('complete')

    const ids = ['run-b', 'run-a']
    const tied = await host({ plugin: { newRunId: () => BenchRunId(ids.shift() ?? 'run-c') } })
    tied.runner.run = request => Promise.resolve({ sessionId: 's', answer: request.context.task.data?.['expected'] ?? '', usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 }, artifacts: [] })
    await tied.ctx.bench.run({ suite: 'two-task', taskLimit: 1 })
    await tied.ctx.bench.run({ suite: 'two-task', taskLimit: 1 })
    expect(tied.ctx.bench.listRuns().map(entry => entry.id)).toEqual(['run-a', 'run-b'])
  })

  it('measures another model and pack version and limits the tasks', async () => {
    const h = await host()
    const run = await h.ctx.bench.run({ suite: 'two-task', model: 'other-model', packVersion: 'pack-2', taskLimit: 1 })
    expect(run).toMatchObject({ model: 'other-model', packVersion: 'pack-2', taskCount: 1, executed: 1 })
    expect(h.runner.requests[0]?.context.preset).toMatchObject({ model: 'other-model', packVersion: 'pack-2' })
    expect(h.ctx.bench.listRuns({ model: 'other-model' })).toHaveLength(1)
    expect(h.ctx.bench.listRuns({ packVersion: 'pack-1' })).toEqual([])
    expect(h.ctx.bench.listRuns({ suite: 'nope' })).toEqual([])
  })

  it('stores a failed grade, a runner failure, and a grader failure as results and continues', async () => {
    const h = await host()
    h.runner.scripts.set('task-a', { fail: new EnvironmentError('provider unavailable', 'ENVIRONMENT_PROVIDER_UNAVAILABLE'), costUsd: 0 })
    const failing = await h.ctx.bench.run({ suite: 'two-task' })
    expect(h.ctx.bench.results(failing.id)).toMatchObject([
      { taskId: 'task-a', status: 'error', errorCode: 'ENVIRONMENT_PROVIDER_UNAVAILABLE', score: 0, costUsd: 0, artifacts: [] },
      { taskId: 'task-b', status: 'passed' },
    ])
    expect(failing).toMatchObject({ status: 'complete', executed: 2, passed: 1, passRate: 0.5 })
    expect(h.ctx.bench.results(failing.id)[0]?.sessionId).toBeUndefined()

    h.runner.scripts.clear()
    h.runner.scripts.set('task-a', { fail: new Error('boom') })
    h.runner.scripts.set('task-b', { gradeFail: new Error('grader boom') })
    const second = await h.ctx.bench.run({ suite: 'two-task' })
    expect(h.ctx.bench.results(second.id)).toMatchObject([
      { taskId: 'task-a', status: 'error', errorCode: 'BENCH_TASK_FAILED' },
      { taskId: 'task-b', status: 'error', errorCode: 'BENCH_TASK_FAILED', sessionId: 'session-task-b', costUsd: 0.5, artifacts: [{ label: 'session' }] },
    ])

    h.runner.scripts.clear()
    h.runner.scripts.set('task-a', { answer: 'wrong' })
    const third = await h.ctx.bench.run({ suite: 'two-task' })
    expect(h.ctx.bench.results(third.id)[0]).toMatchObject({ status: 'failed', score: 0 })
    expectNoEnvironmentLeft(h)
  })

  it('records a task that exceeds taskTimeoutSeconds as an error and destroys its environment', async () => {
    const h = await host({ config: { taskTimeoutSeconds: 1 } })
    h.runner.run = request => untilAborted(request.context.signal)
    const run = await h.ctx.bench.run({ suite: 'two-task', taskLimit: 1 })
    expect(h.ctx.bench.results(run.id)).toMatchObject([{ taskId: 'task-a', status: 'error', errorCode: 'BENCH_TASK_TIMEOUT' }])
    expectNoEnvironmentLeft(h)
  })

  it('records a timeout while the environment is being provisioned', async () => {
    const h = await host({
      config: { taskTimeoutSeconds: 1 },
      provider: { create: (_spec, _id, signal) => untilAborted(signal as AbortSignal) },
    })
    const run = await h.ctx.bench.run({ suite: 'two-task', taskLimit: 1 })
    expect(h.ctx.bench.results(run.id)).toMatchObject([{ status: 'error', errorCode: 'BENCH_TASK_TIMEOUT' }])
  })

  it('fails the run and reports a provider failure instead of recording every task as an error', async () => {
    const h = await host({ provider: { probe: () => Promise.resolve({ available: false, isolation: 'container', reason: 'daemon stopped' }) } })
    await expect(h.ctx.bench.run({ suite: 'two-task' })).rejects.toBeInstanceOf(EnvironmentError)
    expect(h.ctx.bench.listRuns()).toMatchObject([{ status: 'failed', executed: 0 }])
    expect(h.ctx.bench.results(BenchRunId('bench-run-1'))).toEqual([])
  })

  it('stops the run when an environment cannot be destroyed', async () => {
    const h = await host({ provider: { remove: () => Promise.reject(new Error('socket closed')) } })
    const failure = await h.ctx.bench.run({ suite: 'two-task' }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(BenchError)
    expect(failure).toMatchObject({ code: 'BENCH_ENVIRONMENT_NOT_DESTROYED', runId: 'bench-run-1' })
    expect((failure as Error).message).not.toContain('socket closed')
    expect(h.runner.requests).toHaveLength(1)
    expect(h.ctx.bench.listRuns()).toMatchObject([{ status: 'failed', executed: 0 }])
  })

  it('cancels a running task, destroys its environment, and marks the run cancelled', async () => {
    const h = await host()
    const controller = new AbortController()
    h.runner.run = (request) => {
      controller.abort(new Error('stop now'))
      return untilAborted(request.context.signal)
    }
    expect(await code(h.ctx.bench.run({ suite: 'two-task', signal: controller.signal }))).toBe('BENCH_ABORTED')
    expect(h.ctx.bench.listRuns()).toMatchObject([{ status: 'cancelled', executed: 0 }])
    expectNoEnvironmentLeft(h)
  })

  it('cancels between tasks and before provisioning', async () => {
    const h = await host()
    const controller = new AbortController()
    const original = h.runner.run.bind(h.runner)
    h.runner.run = async (request) => {
      const transcript = await original(request)
      controller.abort(new Error('after first'))
      return transcript
    }
    expect(await code(h.ctx.bench.run({ suite: 'two-task', signal: controller.signal }))).toBe('BENCH_ABORTED')
    expect(h.ctx.bench.listRuns()).toMatchObject([{ status: 'cancelled', executed: 1 }])

    const pre = await host()
    const early = new AbortController()
    early.abort(new Error('early'))
    expect(await code(pre.ctx.bench.run({ suite: 'two-task', signal: early.signal }))).toBe('BENCH_ABORTED')
    expect(pre.docker.calls.create).toBe(0)
  })

  it('aborts a run during provisioning when the caller cancels', async () => {
    const h = await host({ provider: { create: (_spec, _id, signal) => untilAborted(signal as AbortSignal) } })
    const controller = new AbortController()
    const running = h.ctx.bench.run({ suite: 'two-task', signal: controller.signal })
    await vi.waitFor(() => { expect(h.docker.calls.create).toBe(1) })
    controller.abort(new Error('give up'))
    expect(await code(running)).toBe('BENCH_ABORTED')
  })

  it('aborts running runs when the plugin unloads and refuses later calls', async () => {
    const h = await host()
    let started!: () => void
    const begun = new Promise<void>((resolve) => { started = resolve })
    h.runner.run = (request) => {
      started()
      return untilAborted(request.context.signal)
    }
    const running = h.ctx.bench.run({ suite: 'two-task' })
    await begun
    const { bench } = h.ctx
    await h.plugin.dispose()
    expect(await code(running)).toBe('BENCH_ABORTED')
    expect(await code(bench.run({ suite: 'two-task' }))).toBe('BENCH_CLOSED')
    expect(await code(bench.estimate({ suite: 'two-task' }))).toBe('BENCH_CLOSED')
    expect(await code(bench.setBaseline(BenchRunId('bench-run-1')))).toBe('BENCH_CLOSED')
    expectNoEnvironmentLeft(h)
  })

  it('refuses invalid options and unregistered suites before anything starts', async () => {
    const h = await host()
    expect(await code(h.ctx.bench.run({ suite: 'missing' }))).toBe('BENCH_SUITE_UNKNOWN')
    expect(await code(h.ctx.bench.run({ suite: 'two-task', taskLimit: 0 }))).toBe('BENCH_OPTIONS_INVALID')
    expect(await code(h.ctx.bench.run({ suite: 'two-task', taskLimit: 1.5 }))).toBe('BENCH_OPTIONS_INVALID')
    expect(await code(h.ctx.bench.run({ suite: 'two-task', model: ' ' }))).toBe('BENCH_OPTIONS_INVALID')
    expect(await code(h.ctx.bench.run({ suite: 'two-task', packVersion: '' }))).toBe('BENCH_OPTIONS_INVALID')
    expect(h.docker.calls.create).toBe(0)
    expect(h.ctx.bench.listRuns()).toEqual([])
  })

  it('refuses a run with no registered runner and one registered twice', async () => {
    const h = await host({ withRunner: false })
    expect(await code(h.ctx.bench.run({ suite: 'two-task' }))).toBe('BENCH_RUNNER_MISSING')
    const dispose = h.ctx.bench.registerRunner(h.runner)
    expect(() => h.ctx.bench.registerRunner(h.runner)).toThrow(expect.objectContaining({ code: 'BENCH_RUNNER_MISSING' }))
    dispose()
    expect(await code(h.ctx.bench.run({ suite: 'two-task' }))).toBe('BENCH_RUNNER_MISSING')
    const replaced = h.ctx.bench.registerRunner(new ScriptedRunner(h.clock))
    replaced()
    h.ctx.bench.registerRunner(h.runner)
    replaced()
    expect((await h.ctx.bench.run({ suite: 'two-task' })).status).toBe('complete')
  })

  it('routes task exec through the configured port and refuses a Host-world lease on the default port', async () => {
    const calls: string[] = []
    const h = await host({
      plugin: { exec: { exec: (lease, request) => { calls.push(`${lease.environmentId}:${request.argv.join(' ')}`); return Promise.resolve({ exitCode: 0, stdout: 'x', stderr: '', timedOut: false, truncated: false }) } } },
    })
    h.runner.run = async (request) => {
      expect((await request.context.exec({ argv: ['echo', 'hi'], timeoutMs: 1000 })).stdout).toBe('x')
      return { sessionId: 's', answer: 'alpha', usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, artifacts: [] }
    }
    await h.ctx.bench.run({ suite: 'two-task', taskLimit: 1 })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatch(/:echo hi$/)

    const bare = await host()
    bare.runner.run = request => request.context.exec({ argv: ['echo'], timeoutMs: 1 }).then(() => { throw new Error('unreachable') })
    const run = await bare.ctx.bench.run({ suite: 'two-task', taskLimit: 1 })
    expect(bare.ctx.bench.results(run.id)[0]).toMatchObject({ status: 'error', errorCode: 'BENCH_EXEC_UNAVAILABLE' })
  })
})

describe('exec port release', () => {
  it('still destroys the environment when the exec port cannot release its connection', async () => {
    const released: string[] = []
    const h = await host({
      plugin: {
        exec: {
          exec: () => Promise.resolve({ exitCode: 0, stdout: '', stderr: '', timedOut: false, truncated: false }),
          release: (lease) => { released.push(lease.environmentId); return Promise.reject(new Error('release failed')) },
        },
      },
    })
    const run = await h.ctx.bench.run({ suite: 'two-task', taskLimit: 1 })
    expect(run.status).toBe('complete')
    expect(released).toHaveLength(1)
    expectNoEnvironmentLeft(h)
  })
})

describe('suite validation', () => {
  it.each([
    ['an id that is not kebab-case', { id: 'Two Task' }],
    ['no version', { version: ' ' }],
    ['an unpinned image', { image: 'cantilune/bench-tiny:latest' }],
    ['a non-string setup', malformedSuite('{"setup":null}')],
    ['an empty preset model', { preset: { id: 'p', model: '', packVersion: 'v', patches: [] } }],
    ['an empty patch', { preset: { id: 'p', model: 'm', packVersion: 'v', patches: [''] } }],
    ['no grader', malformedSuite('{"grade":null}')],
    ['an empty declared artifact', { artifacts: [''] }],
    ['declared artifacts that are not a list', malformedSuite('{"artifacts":"out"}')],
  ])('refuses %s', async (_case, overrides) => {
    const h = await host({ suites: [] })
    expect(() => h.ctx.bench.register(twoTaskSuite(overrides))).toThrow(expect.objectContaining({ code: 'BENCH_SUITE_INVALID' }))
  })

  it('refuses a suite without an id and a repeated suite, and unregisters through the disposer', async () => {
    const h = await host({ suites: [] })
    expect(() => h.ctx.bench.register(twoTaskSuite(malformedSuite('{"id":null}')))).toThrow(/\(unnamed\)/)
    const dispose = h.ctx.bench.register(twoTaskSuite())
    expect(h.ctx.bench.suites()).toEqual(['two-task'])
    expect(() => h.ctx.bench.register(twoTaskSuite())).toThrow(expect.objectContaining({ code: 'BENCH_SUITE_REGISTERED' }))
    dispose()
    dispose()
    expect(h.ctx.bench.suites()).toEqual([])
    const first = h.ctx.bench.register(twoTaskSuite())
    first()
    h.ctx.bench.register(twoTaskSuite())
    first()
    expect(h.ctx.bench.suites()).toEqual(['two-task'])
  })

  it.each([
    ['not an array', () => Promise.resolve(malformedTasks('"x"'))],
    ['no tasks', () => Promise.resolve([])],
    ['a task id with a bar', () => Promise.resolve([{ id: 'a|b', prompt: 'p' }])],
    ['a repeated task id', () => Promise.resolve([{ id: 'a', prompt: 'p' }, { id: 'a', prompt: 'p' }])],
    ['a task without a prompt', () => Promise.resolve([{ id: 'a', prompt: ' ' }])],
  ])('refuses a loader that returns %s', async (_case, loadTasks) => {
    const h = await host({ suites: [twoTaskSuite({ loadTasks })] })
    expect(await code(h.ctx.bench.run({ suite: 'two-task' }))).toBe('BENCH_SUITE_INVALID')
    expect(h.docker.calls.create).toBe(0)
  })

  it.each([[Number.NaN], [-1], [Number.POSITIVE_INFINITY]])('refuses an estimate of %s', async (estimate) => {
    const h = await host({ suites: [twoTaskSuite({ estimateCostUsd: () => estimate })] })
    expect(await code(h.ctx.bench.estimate({ suite: 'two-task' }))).toBe('BENCH_SUITE_INVALID')
  })
})
