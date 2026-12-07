import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'
import { ArtifactStore, BenchError, BenchRunId, createBoundSessionRunner } from '../src/index.ts'
import { runnerHost, type RunnerHost } from './runner-host.ts'
import { twoTaskSuite } from './support.ts'

const hosts: RunnerHost[] = []
afterEach(async () => { await Promise.all(hosts.splice(0).map(host => host.close())) })

async function open(options: Parameters<typeof runnerHost>[0] = {}): Promise<RunnerHost> {
  const host = await runnerHost(options)
  hosts.push(host)
  return host
}

function expectNoEnvironmentLeft({ ctx, docker }: RunnerHost): void {
  expect(docker.calls.remove).toHaveLength(docker.calls.create)
  expect(ctx.environments.list().filter(record => record.state !== 'destroyed')).toEqual([])
  expect(ctx.environments.listLeases().filter(lease => lease.state === 'active')).toEqual([])
  expect(ctx.remoteHelper.listConnections()).toEqual([])
}

async function failure(promise: Promise<unknown>): Promise<BenchError> {
  const error: unknown = await promise.then(() => undefined, (caught: unknown) => caught)
  if (!(error instanceof BenchError)) throw new Error(`expected a BenchError, got ${String(error)}`)
  return error
}

describe('the production task runner', () => {
  it('runs a two-task suite twice end to end, binding each Agent to its task environment', async () => {
    const host = await open()
    const first = await host.ctx.bench.run({ suite: 'two-task' })
    const second = await host.ctx.bench.run({ suite: 'two-task' })
    expect(first).toMatchObject({ status: 'complete', executed: 2, passed: 2, passRate: 1 })
    expect(first.costUsd).toBeCloseTo(0.1)
    expect(second).toMatchObject({ status: 'complete', passRate: 1 })
    expect(host.docker.calls.create).toBe(4)
    const executing = host.helpers.filter(helper => helper.calls.includes('process.start'))
    expect(executing).toHaveLength(4)
    expectNoEnvironmentLeft(host)
    const [a] = host.ctx.bench.results(first.id)
    expect(a).toMatchObject({ taskId: 'task-a', status: 'passed', inputTokens: 15, outputTokens: 2 })
    expect(a?.sessionId).toMatch(/^bench-/u)
    expect(a?.artifacts).toHaveLength(1)
    expect(a?.artifacts[0]?.label).toBe('session')
    expect(a?.artifacts[0]?.locator).toMatch(/^bench-run-1\/task-a\/session\.v\d+\.jsonl$/u)
    const log = await readFile(join(host.artifactDirectory, ...(a?.artifacts[0]?.locator ?? '').split('/')), 'utf8')
    expect(log).toContain('"type":"environment/bound"')
    expect(log).toContain('Print alpha.')
    expect(log.endsWith('\n')).toBe(true)
  })

  it('fails the gate when a seeded regression changes an answer', async () => {
    const host = await open()
    const baseline = await host.ctx.bench.run({ suite: 'two-task' })
    await host.ctx.bench.setBaseline(baseline.id)
    host.model.wrong.add('beta')
    const regressed = await host.ctx.bench.run({ suite: 'two-task' })
    expect(host.ctx.bench.gate(regressed.id)).toMatchObject({ passed: false, regressedTasks: ['task-b'] })
  })

  it('refuses an over-budget run before any environment exists', async () => {
    const host = await open({ config: { costCapUsd: 0.5 } })
    expect((await failure(host.ctx.bench.run({ suite: 'two-task' }))).code).toBe('BENCH_CAP_EXCEEDED')
    expect(host.docker.calls.create).toBe(0)
    expect(host.model.requests).toBe(0)
  })

  it('stores an agent failure as an error result and still destroys the environment', async () => {
    const host = await open()
    host.model.failWith = new Error('provider down')
    const run = await host.ctx.bench.run({ suite: 'two-task' })
    expect(host.ctx.bench.results(run.id).map(result => result.status)).toEqual(['error', 'error'])
    expectNoEnvironmentLeft(host)
  })

  it('stops the Agent and destroys the environment when the run is cancelled', async () => {
    const host = await open()
    host.model.stall = true
    const controller = new AbortController()
    const running = host.ctx.bench.run({ suite: 'two-task', signal: controller.signal })
    await expect.poll(() => host.model.requests).toBe(1)
    controller.abort(new Error('stop'))
    expect((await failure(running)).code).toBe('BENCH_ABORTED')
    expectNoEnvironmentLeft(host)
  })

  it('records a failed setup script as BENCH_SETUP_FAILED', async () => {
    const host = await open({ script: { exit: { exitCode: 2 } } })
    const run = await host.ctx.bench.run({ suite: 'two-task' })
    expect(host.ctx.bench.results(run.id).map(result => result.errorCode)).toEqual(['BENCH_SETUP_FAILED', 'BENCH_SETUP_FAILED'])
    expect(host.model.requests).toBe(0)
    expectNoEnvironmentLeft(host)
  })

  it('skips the setup step when the suite has none and records an agent that does not complete', async () => {
    const host = await open({ suites: [twoTaskSuite({ setup: '' })] })
    host.model.failWith = new Error('x')
    const run = await host.ctx.bench.run({ suite: 'two-task', taskLimit: 1 })
    expect(host.ctx.bench.results(run.id)[0]?.errorCode).toMatch(/^BENCH_AGENT_FAILED|^[A-Z_]+$/u)
    expect(host.helpers.every(helper => !helper.calls.includes('process.prepare'))).toBe(true)
  })

  it('copies declared files out of the environment and skips a missing one', async () => {
    const host = await open({
      files: { '/workspace/out.txt': 'hello' },
      suites: [twoTaskSuite({ artifacts: ['out.txt', '/workspace/missing.txt'] })],
    })
    const run = await host.ctx.bench.run({ suite: 'two-task', taskLimit: 1 })
    const [result] = host.ctx.bench.results(run.id)
    expect(result?.artifacts.map(artifact => artifact.label)).toEqual(['session', 'file:out.txt'])
    const kept = result?.artifacts[1]?.locator ?? ''
    expect(await readFile(join(host.artifactDirectory, ...kept.split('/')), 'utf8')).toBe('hello')
  })

  it('records a declared file above the size limit as BENCH_ARTIFACT_FAILED', async () => {
    const host = await open({
      files: { '/workspace/out.txt': 'hello' },
      config: { artifactMaxBytes: 2 },
      suites: [twoTaskSuite({ artifacts: ['out.txt'] })],
    })
    const run = await host.ctx.bench.run({ suite: 'two-task', taskLimit: 1 })
    expect(host.ctx.bench.results(run.id)[0]).toMatchObject({ status: 'error', errorCode: 'BENCH_ARTIFACT_FAILED' })
    expectNoEnvironmentLeft(host)
  })

  it('never overwrites a kept artifact', async () => {
    const host = await open()
    const store = new ArtifactStore(host.artifactDirectory)
    const id = BenchRunId('run-x')
    expect(await store.keep(id, '../evil', 'session', 'a.jsonl', 'one')).toEqual({ label: 'session', locator: 'run-x/%2E.%2Fevil/a.jsonl' })
    expect((await failure(store.keep(id, '../evil', 'session', 'a.jsonl', 'two'))).code).toBe('BENCH_ARTIFACT_FAILED')
  })

  it('refuses a suite with overlay patches or a model without a provider before starting', async () => {
    const patched = await open({ suites: [twoTaskSuite({ preset: { id: 'p', model: 'cantilune-official/cantilune-v4-flash', packVersion: '1', patches: ['x.yml'] } })] })
    expect((await failure(patched.ctx.bench.run({ suite: 'two-task' }))).code).toBe('BENCH_RUNNER_UNAVAILABLE')
    const bare = await open({ suites: [twoTaskSuite({ preset: { id: 'p', model: 'no-provider', packVersion: '1', patches: [] } })] })
    expect((await failure(bare.ctx.bench.run({ suite: 'two-task' }))).code).toBe('BENCH_MODEL_INVALID')
    expect((await failure(bare.ctx.bench.run({ suite: 'two-task', model: 'a/' }))).code).toBe('BENCH_MODEL_INVALID')
    expect(patched.docker.calls.create + bare.docker.calls.create).toBe(0)
  })

  it('refuses to run when the Host mounts no Agent registry', async () => {
    const host = await open({ withAgents: false })
    const error = await failure(host.ctx.bench.run({ suite: 'two-task' }))
    expect(error.code).toBe('BENCH_RUNNER_UNAVAILABLE')
    expect(host.docker.calls.create).toBe(0)
  })

  it('refuses at load a missing, relative, or unusable artifact directory', async () => {
    await expect(open({ config: { artifactDirectory: undefined } })).rejects.toThrow('needs artifactDirectory')
    await expect(open({ config: { artifactDirectory: 'relative' } })).rejects.toThrow('absolute path')
    const good = await open()
    await writeFile(join(good.artifactDirectory, 'file'), '')
    await expect(open({ config: { artifactDirectory: join(good.artifactDirectory, 'file') } })).rejects.toThrow('cannot be used as a directory')
  })

  it('counts only the tokens and fees the provider reported', async () => {
    const host = await open()
    host.model.usage = 'minimal'
    const run = await host.ctx.bench.run({ suite: 'two-task', taskLimit: 1 })
    expect(host.ctx.bench.results(run.id)[0]).toMatchObject({ status: 'passed', inputTokens: 10, outputTokens: 2, costUsd: 0 })
    host.model.usage = 'none'
    const silent = await host.ctx.bench.run({ suite: 'two-task', taskLimit: 1 })
    expect(host.ctx.bench.results(silent.id)[0]).toMatchObject({ status: 'failed', inputTokens: 0, outputTokens: 0, costUsd: 0 })
    expectNoEnvironmentLeft(host)
  })

  it('waits for subagents before ending the task', async () => {
    const host = await open()
    let waits = 0
    host.ctx.provide('subagents', { waitForChildren: () => Promise.resolve(++waits === 1) } as Partial<Context['subagents']> as Context['subagents'])
    const run = await host.ctx.bench.run({ suite: 'two-task', taskLimit: 1 })
    expect(host.ctx.bench.results(run.id)[0]?.status).toBe('passed')
    expect(waits).toBe(2)
  })

  it('fails the task when the Agent did not bind to the task environment', async () => {
    const host = await open({ config: { runner: 'external' } })
    const inner = createBoundSessionRunner(host.ctx, {
      artifacts: new ArtifactStore(host.artifactDirectory), agentPreset: undefined, stepTimeoutMs: 5000, artifactMaxBytes: 1000,
    })
    host.ctx.bench.registerRunner({
      ...inner,
      run: request => inner.run({ ...request, context: { ...request.context, environment: { ...request.context.environment, id: EnvironmentId('env_other') } } }),
    })
    const run = await host.ctx.bench.run({ suite: 'two-task', taskLimit: 1 })
    expect(host.ctx.bench.results(run.id)[0]).toMatchObject({ status: 'error', errorCode: 'BENCH_AGENT_FAILED' })
    expectNoEnvironmentLeft(host)
  })

  it('records a setup script killed by a signal as BENCH_SETUP_FAILED', async () => {
    const host = await open({ script: { exit: { exitCode: null } } })
    const run = await host.ctx.bench.run({ suite: 'two-task', taskLimit: 1 })
    expect(host.ctx.bench.results(run.id)[0]).toMatchObject({ status: 'error', errorCode: 'BENCH_SETUP_FAILED' })
  })

  it('reports a release or disposal failure of the task Agent as the task failure', async () => {
    const host = await open()
    const rebind = host.ctx.environmentBindings.rebind.bind(host.ctx.environmentBindings)
    vi.spyOn(host.ctx.environmentBindings, 'rebind').mockImplementation(async (agent, section, options, reason) => {
      const result = await rebind(agent, section, options, reason)
      if (reason === 'released') throw new Error('release failed')
      return result
    })
    const first = await host.ctx.bench.run({ suite: 'two-task', taskLimit: 1 })
    expect(host.ctx.bench.results(first.id)[0]).toMatchObject({ status: 'error', errorCode: 'BENCH_TASK_FAILED' })
    vi.restoreAllMocks()
    const create = host.ctx.agents.create.bind(host.ctx.agents)
    vi.spyOn(host.ctx.agents, 'create').mockImplementation(async (options) => {
      const handle = await create(options)
      return { ...handle, dispose: async () => { await handle.dispose(); throw new Error('dispose failed') } }
    })
    const second = await host.ctx.bench.run({ suite: 'two-task', taskLimit: 1 })
    expect(host.ctx.bench.results(second.id)[0]).toMatchObject({ status: 'error', errorCode: 'BENCH_TASK_FAILED' })
    expectNoEnvironmentLeft(host)
  })
})
