import { afterEach, describe, expect, it } from 'vitest'
import { MemoryStorageMedia } from '@moonweaveai/cantilune-agent-loop-testkit'
import { BenchError, BenchRunId, type BenchRunRecord } from '../src/index.ts'
import { disposeHosts, host, twoTaskSuite, type Host } from './support.ts'

afterEach(disposeHosts)

function codeOf(action: () => unknown): string | undefined {
  try {
    action()
  } catch (error: unknown) {
    return error instanceof BenchError ? error.code : `unexpected: ${String(error)}`
  }
  return undefined
}

async function asyncCodeOf(action: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await action()
  } catch (error: unknown) {
    return error instanceof BenchError ? error.code : `unexpected: ${String(error)}`
  }
  return undefined
}

async function baselineAndRegression(h: Host): Promise<{ baseline: BenchRunRecord; regressed: BenchRunRecord }> {
  const baseline = await h.ctx.bench.run({ suite: 'two-task' })
  await h.ctx.bench.setBaseline(baseline.id)
  h.runner.scripts.set('task-b', { answer: 'wrong' })
  const regressed = await h.ctx.bench.run({ suite: 'two-task', packVersion: 'pack-2' })
  return { baseline, regressed }
}

describe('baseline and regression gate', () => {
  it('passes a run that matches its baseline', async () => {
    const h = await host()
    const baseline = await h.ctx.bench.run({ suite: 'two-task' })
    expect(await h.ctx.bench.setBaseline(baseline.id)).toMatchObject({ suite: 'two-task', model: baseline.model, runId: baseline.id })
    expect(h.ctx.bench.baseline('two-task', baseline.model)?.runId).toBe(baseline.id)
    const next = await h.ctx.bench.run({ suite: 'two-task', packVersion: 'pack-2' })
    expect(h.ctx.bench.gate(next.id)).toEqual({
      runId: next.id, baselineRunId: baseline.id, suite: 'two-task', model: baseline.model, passRate: 1, baselinePassRate: 1,
      drop: 0, tolerance: 0.03, passed: true, regressedTasks: [],
    })
  })

  it('fails a seeded regression that drops the pass rate beyond regressionTolerance', async () => {
    const h = await host()
    const { baseline, regressed } = await baselineAndRegression(h)
    expect(h.ctx.bench.gate(regressed.id)).toMatchObject({
      runId: regressed.id, baselineRunId: baseline.id, passRate: 0.5, baselinePassRate: 1, drop: 0.5, tolerance: 0.03, passed: false, regressedTasks: ['task-b'],
    })
  })

  it('accepts a drop equal to the tolerance and rejects one just above it', async () => {
    const tasks = Array.from({ length: 5 }, (_unused, index) => ({ id: `t${index}`, prompt: 'p', data: { expected: 'ok' } }))
    const suite = twoTaskSuite({ loadTasks: () => Promise.resolve(tasks) })
    const equal = await host({ suites: [suite], config: { regressionTolerance: 0.2 } })
    const base = await equal.ctx.bench.run({ suite: 'two-task' })
    await equal.ctx.bench.setBaseline(base.id)
    equal.runner.scripts.set('t4', { answer: 'wrong' })
    const dropped = await equal.ctx.bench.run({ suite: 'two-task' })
    expect(equal.ctx.bench.gate(dropped.id)).toMatchObject({ passRate: 0.8, drop: 0.2, tolerance: 0.2, passed: true, regressedTasks: ['t4'] })
    equal.runner.scripts.set('t3', { answer: 'wrong' })
    const worse = await equal.ctx.bench.run({ suite: 'two-task' })
    expect(equal.ctx.bench.gate(worse.id)).toMatchObject({ passed: false, regressedTasks: ['t3', 't4'] })
  })

  it('counts an improvement as a negative drop and an errored task as not passed', async () => {
    const h = await host()
    h.runner.scripts.set('task-a', { fail: new Error('flaky') })
    const base = await h.ctx.bench.run({ suite: 'two-task' })
    await h.ctx.bench.setBaseline(base.id)
    h.runner.scripts.clear()
    const better = await h.ctx.bench.run({ suite: 'two-task' })
    expect(h.ctx.bench.gate(better.id)).toMatchObject({ drop: -0.5, passed: true, regressedTasks: [] })
  })

  it('compares only tasks both runs executed', async () => {
    const h = await host()
    const base = await h.ctx.bench.run({ suite: 'two-task' })
    await h.ctx.bench.setBaseline(base.id)
    const limited = await h.ctx.bench.run({ suite: 'two-task', taskLimit: 1 })
    expect(h.ctx.bench.gate(limited.id)).toMatchObject({ passRate: 1, regressedTasks: [], passed: true })
  })

  it('refuses to gate without a baseline, with a stale baseline, or on a run that did not complete', async () => {
    const h = await host()
    const first = await h.ctx.bench.run({ suite: 'two-task' })
    expect(codeOf(() => h.ctx.bench.gate(first.id))).toBe('BENCH_BASELINE_MISSING')
    expect(codeOf(() => h.ctx.bench.gate(BenchRunId('missing')))).toBe('BENCH_RUN_NOT_FOUND')
    expect(await asyncCodeOf(() => h.ctx.bench.setBaseline(BenchRunId('missing')))).toBe('BENCH_RUN_NOT_FOUND')
  })

  it('reports a baseline from another suite version as stale and refuses incomplete runs', async () => {
    const media = new MemoryStorageMedia()
    const h = await host({ media })
    const baseline = await h.ctx.bench.run({ suite: 'two-task' })
    await h.ctx.bench.setBaseline(baseline.id)
    await h.ctx.fiber.dispose()

    const v2 = await host({ media, idPrefix: 'v2', config: { costCapUsd: 5 }, suites: [twoTaskSuite({ version: '2' })] })
    const run = await v2.ctx.bench.run({ suite: 'two-task' })
    expect(codeOf(() => v2.ctx.bench.gate(run.id))).toBe('BENCH_BASELINE_STALE')

    v2.runner.scripts.set('task-a', { costUsd: 6 })
    const capped = await v2.ctx.bench.run({ suite: 'two-task' })
    expect(capped.status).toBe('capped')
    expect(codeOf(() => v2.ctx.bench.gate(capped.id))).toBe('BENCH_RUN_INCOMPLETE')
    expect(await asyncCodeOf(() => v2.ctx.bench.setBaseline(capped.id))).toBe('BENCH_RUN_INCOMPLETE')
  })

  it('keeps the baseline across a restart and lets a later run replace it', async () => {
    const media = new MemoryStorageMedia()
    const first = await host({ media })
    const run = await first.ctx.bench.run({ suite: 'two-task' })
    await first.ctx.bench.setBaseline(run.id)
    await first.ctx.fiber.dispose()
    const second = await host({ media, idPrefix: 'second' })
    expect(second.ctx.bench.baseline('two-task', run.model)?.runId).toBe(run.id)
    expect(second.ctx.bench.baseline('two-task', 'other-model')).toBeUndefined()
  })
})
