import { afterEach, describe, expect, it } from 'vitest'
import { BenchError } from '../src/index.ts'
import { disposeHosts, host, TASKS, twoTaskSuite } from './support.ts'

afterEach(disposeHosts)

describe('cost cap', () => {
  it('refuses to start when the estimate exceeds the remaining cap and provisions nothing', async () => {
    const h = await host({ config: { costCapUsd: 1 } })
    const failure = await h.ctx.bench.run({ suite: 'two-task' }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(BenchError)
    expect(failure).toMatchObject({ code: 'BENCH_CAP_EXCEEDED', estimateUsd: 1.2, remainingUsd: 1 })
    expect(h.docker.calls.create).toBe(0)
    expect(h.runner.requests).toEqual([])
    expect(h.ctx.bench.listRuns()).toEqual([])
    expect(await h.ctx.bench.estimate({ suite: 'two-task' })).toEqual({
      suite: 'two-task', taskCount: 2, estimateUsd: 1.2, capUsd: 1, spentUsd: 0, remainingUsd: 1, withinCap: false,
    })
    expect((await h.ctx.bench.run({ suite: 'two-task', taskLimit: 1 })).status).toBe('complete')
  })

  it('subtracts spend inside the cap window and frees it when the window passes', async () => {
    const h = await host({ config: { costCapUsd: 2, capWindowHours: 1 } })
    const first = await h.ctx.bench.run({ suite: 'two-task' })
    expect(first.costUsd).toBe(1)
    expect(await h.ctx.bench.estimate({ suite: 'two-task' })).toMatchObject({ spentUsd: 1, remainingUsd: 1, withinCap: false })
    await expect(h.ctx.bench.run({ suite: 'two-task' })).rejects.toMatchObject({ code: 'BENCH_CAP_EXCEEDED' })
    await h.clock.advance(3_600_001)
    expect(await h.ctx.bench.estimate({ suite: 'two-task' })).toMatchObject({ spentUsd: 0, remainingUsd: 2, withinCap: true })
    expect((await h.ctx.bench.run({ suite: 'two-task' })).status).toBe('complete')
  })

  it('stops starting tasks once actual spend exceeds the cap', async () => {
    const h = await host({ config: { costCapUsd: 1.2 } })
    h.runner.scripts.set('task-a', { costUsd: 1.5 })
    const run = await h.ctx.bench.run({ suite: 'two-task' })
    expect(run).toMatchObject({ status: 'capped', taskCount: 2, executed: 1, costUsd: 1.5 })
    expect(h.ctx.bench.results(run.id)).toHaveLength(1)
    expect(h.docker.calls.create).toBe(1)
    expect(h.docker.calls.remove).toHaveLength(1)
  })

  it('runs a free suite under a zero cap', async () => {
    const h = await host({ config: { costCapUsd: 0 }, suites: [twoTaskSuite({ estimateCostUsd: () => 0 })] })
    h.runner.scripts.set('task-a', { costUsd: 0 })
    h.runner.scripts.set('task-b', { costUsd: 0 })
    expect((await h.ctx.bench.run({ suite: 'two-task' })).status).toBe('complete')
  })
})

describe('export', () => {
  it('exports runs and results as a JSON document filtered by suite, model, and pack version', async () => {
    const h = await host()
    await h.ctx.bench.run({ suite: 'two-task' })
    await h.ctx.bench.run({ suite: 'two-task', model: 'other-model', packVersion: 'pack-2' })
    const all = h.ctx.bench.export()
    expect(all).toMatchObject({ format: 'orsus-bench-export', version: 1, exportedAt: h.clock.now().getTime() })
    expect(all.runs.map(entry => entry.run.id)).toEqual(['bench-run-1', 'bench-run-2'])
    expect(all.runs[0]?.results.map(result => result.taskId)).toEqual(['task-a', 'task-b'])
    expect(JSON.parse(JSON.stringify(all))).toEqual(all)
    expect(h.ctx.bench.export({ model: 'other-model' }).runs.map(entry => entry.run.packVersion)).toEqual(['pack-2'])
    expect(h.ctx.bench.export({ suite: 'missing' }).runs).toEqual([])
  })

  it('orders results by task id whatever order the tasks ran in', async () => {
    const reversed = [...TASKS].reverse()
    const h = await host({ suites: [twoTaskSuite({ loadTasks: () => Promise.resolve(reversed) })] })
    const run = await h.ctx.bench.run({ suite: 'two-task' })
    expect(h.ctx.bench.results(run.id).map(result => result.taskId)).toEqual(['task-a', 'task-b'])
  })
})
