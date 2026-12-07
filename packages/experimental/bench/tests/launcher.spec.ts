import { readFile, mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BenchError,
  createBenchLauncherPlugin,
  DEFAULT_D1_BENCHMARK_CAP_USD,
  resolveCampaignSpec,
  runBenchCampaign,
  type BenchCampaignResult,
  type BenchExport,
  type BenchSuite,
} from '../src/index.ts'
import { disposeHosts, host, twoTaskSuite } from './support.ts'

afterEach(disposeHosts)

const created: string[] = []
afterEach(async () => {
  await Promise.all(created.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

async function tempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-bench-launcher-'))
  created.push(directory)
  return directory
}

describe('cordis.bench.yml overlay', () => {
  it('declares environment, environment-binding, environment-docker, and bench rows with the D1 default cap', async () => {
    const yaml = await readFile(new URL('../cordis.bench.yml', import.meta.url), 'utf8')
    expect(yaml).toContain("name: '@moonweaveai/cantilune-experimental-environment'")
    expect(yaml).toContain("name: '@moonweaveai/cantilune-experimental-environment/binding'")
    expect(yaml).toContain("name: '@moonweaveai/cantilune-experimental-environment-docker'")
    expect(yaml).toContain("name: '@moonweaveai/cantilune-experimental-bench'")
    expect(yaml).toContain('DSH_BENCH_COST_CAP_USD ?? 80')
    expect(yaml).toContain('DSH_BENCH_CAP_WINDOW_HOURS ?? 720')
    expect(yaml).toContain('DSH_BENCH_REGRESSION_TOLERANCE ?? 0.03')
    expect(DEFAULT_D1_BENCHMARK_CAP_USD).toBe(80)
  })
})

describe('resolveCampaignSpec', () => {
  it('resolves explicit defaults and trims string fields', () => {
    const spec = resolveCampaignSpec({ suites: ['two-task'], model: '  provider/model  ', packVersion: ' v2 ' })
    expect(spec).toMatchObject({
      suites: ['two-task'],
      mode: 'report',
      model: 'provider/model',
      packVersion: 'v2',
      taskLimit: undefined,
      maxBudgetUsd: undefined,
      exportPath: undefined,
    })
  })

  it.each([
    ['empty suites', { suites: [] }],
    ['blank suite id', { suites: ['  '] }],
    ['repeated suite id', { suites: ['two-task', 'two-task'] }],
    ['non-integer taskLimit', { suites: ['two-task'], taskLimit: 1.5 }],
    ['zero taskLimit', { suites: ['two-task'], taskLimit: 0 }],
    ['negative maxBudgetUsd', { suites: ['two-task'], maxBudgetUsd: -1 }],
    ['non-finite maxBudgetUsd', { suites: ['two-task'], maxBudgetUsd: Number.POSITIVE_INFINITY }],
    ['NUL byte in exportPath', { suites: ['two-task'], exportPath: '/tmp/out\0.json' }],
  ])('refuses %s with BENCH_OPTIONS_INVALID', (_label, request) => {
    expect(() => resolveCampaignSpec(request)).toThrow(BenchError)
    try {
      resolveCampaignSpec(request)
    } catch (error: unknown) {
      expect(error).toMatchObject({ code: 'BENCH_OPTIONS_INVALID' })
    }
  })

  it('refuses an unknown campaign mode', () => {
    const invalid = JSON.parse('{"suites":["two-task"],"mode":"unknown"}') as Parameters<typeof resolveCampaignSpec>[0]
    expect(() => resolveCampaignSpec(invalid)).toThrow(BenchError)
  })
})

describe('runBenchCampaign', () => {
  it('runs estimate -> run -> setBaseline one suite at a time and writes the JSON dashboard export', async () => {
    const h = await host({ suites: [] })
    const order: string[] = []
    const suiteA = twoTaskSuite({
      id: 'suite-a',
      loadTasks: (req) => {
        order.push(`load:suite-a:${req.limit ?? 'all'}`)
        return twoTaskSuite().loadTasks(req)
      },
    }, h.runner)
    const suiteB = twoTaskSuite({
      id: 'suite-b',
      loadTasks: (req) => {
        order.push(`load:suite-b:${req.limit ?? 'all'}`)
        return twoTaskSuite().loadTasks(req)
      },
    }, h.runner)
    h.ctx.bench.register(suiteA)
    h.ctx.bench.register(suiteB)

    const dir = await tempDir()
    const exportPath = join(dir, 'nested', 'dashboard.json')
    const result = await runBenchCampaign(h.ctx.bench, {
      suites: ['suite-a', 'suite-b'],
      mode: 'baseline',
      maxBudgetUsd: DEFAULT_D1_BENCHMARK_CAP_USD,
      exportPath,
    })

    expect(result.passed).toBe(true)
    expect(result.mode).toBe('baseline')
    expect(result.regressedSuites).toEqual([])
    expect(result.outcomes).toHaveLength(2)
    expect(result.outcomes.map(o => o.suite)).toEqual(['suite-a', 'suite-b'])
    expect(result.outcomes[0]?.baseline?.runId).toBe(result.outcomes[0]?.run.id)
    expect(result.outcomes[1]?.baseline?.runId).toBe(result.outcomes[1]?.run.id)
    expect(result.totalEstimateUsd).toBeCloseTo(2.4)
    expect(result.totalCostUsd).toBeCloseTo(2.0)
    expect(result.exportPath).toBe(exportPath)
    // Pre-flight estimated both suites before running suite-a, then re-estimated suite-b before running suite-b.
    expect(order).toEqual([
      'load:suite-a:all',
      'load:suite-b:all',
      'load:suite-a:all',
      'load:suite-b:all',
      'load:suite-b:all',
    ])
    expect(h.ctx.bench.baseline('suite-a', suiteA.preset.model)?.runId).toBe(result.outcomes[0]?.run.id)
    expect(h.ctx.bench.baseline('suite-b', suiteB.preset.model)?.runId).toBe(result.outcomes[1]?.run.id)

    const written = JSON.parse(await readFile(exportPath, 'utf8')) as BenchExport
    expect(written).toEqual(result.dashboard)
    expect(written.format).toBe('dsh-bench-export')
    expect(written.runs).toHaveLength(2)
  })

  it('runs estimate -> run -> gate and detects a seeded regression while still writing dashboard export', async () => {
    const h = await host({ config: { regressionTolerance: 0.03 } })
    const baselineResult = await runBenchCampaign(h.ctx.bench, {
      suites: ['two-task'],
      mode: 'baseline',
    })
    expect(baselineResult.passed).toBe(true)

    // Seed a passing gate run first.
    const passingGate = await runBenchCampaign(h.ctx.bench, {
      suites: ['two-task'],
      mode: 'gate',
      packVersion: 'pack-2',
    })
    expect(passingGate.passed).toBe(true)
    expect(passingGate.regressedSuites).toEqual([])
    expect(passingGate.outcomes[0]?.gate?.passed).toBe(true)

    // Seed a regression on task-b (pass rate drops from 1.0 to 0.5 > 0.03 tolerance).
    h.runner.scripts.set('task-b', { answer: 'wrong' })
    const dir = await tempDir()
    const exportPath = join(dir, 'regressed.json')
    const regressed = await runBenchCampaign(h.ctx.bench, {
      suites: ['two-task'],
      mode: 'gate',
      packVersion: 'pack-3',
      exportPath,
    })

    expect(regressed.passed).toBe(false)
    expect(regressed.regressedSuites).toEqual(['two-task'])
    expect(regressed.outcomes[0]?.gate).toMatchObject({
      passed: false,
      passRate: 0.5,
      baselinePassRate: 1,
      drop: 0.5,
      tolerance: 0.03,
      regressedTasks: ['task-b'],
    })
    const exported = JSON.parse(await readFile(exportPath, 'utf8')) as BenchExport
    expect(exported.runs.some(entry => entry.run.packVersion === 'pack-3')).toBe(true)
  })

  it('runs in report mode without setting or gating a baseline', async () => {
    const h = await host()
    const result = await runBenchCampaign(h.ctx.bench, { suites: ['two-task'] })
    expect(result.mode).toBe('report')
    expect(result.passed).toBe(true)
    expect(result.outcomes[0]?.baseline).toBeUndefined()
    expect(result.outcomes[0]?.gate).toBeUndefined()
    expect(h.ctx.bench.baseline('two-task', 'cantilune-official/cantilune-v4-flash')).toBeUndefined()
  })

  it('refuses over-budget campaigns before launching any environment', async () => {
    // Ledger cap is 1.0 USD; two-task estimate is 1.2 USD.
    const h = await host({ config: { costCapUsd: 1.0 } })
    await expect(runBenchCampaign(h.ctx.bench, { suites: ['two-task'], mode: 'baseline' }))
      .rejects.toMatchObject({ code: 'BENCH_CAP_EXCEEDED', estimateUsd: 1.2, remainingUsd: 1.0 })
    expect(h.runner.requests).toHaveLength(0)
    expect(h.docker.calls.create).toBe(0)

    // Aggregate multi-suite estimate (2.4 USD) exceeds campaign maxBudgetUsd (2.0 USD) even though ledger cap is 10 USD.
    const h2 = await host({ suites: [], config: { costCapUsd: 10 } })
    h2.ctx.bench.register(twoTaskSuite({ id: 'suite-a' }, h2.runner))
    h2.ctx.bench.register(twoTaskSuite({ id: 'suite-b' }, h2.runner))
    await expect(runBenchCampaign(h2.ctx.bench, { suites: ['suite-a', 'suite-b'], maxBudgetUsd: 2.0 }))
      .rejects.toMatchObject({ code: 'BENCH_CAP_EXCEEDED', estimateUsd: 2.4, remainingUsd: 2.0 })
    expect(h2.runner.requests).toHaveLength(0)
    expect(h2.docker.calls.create).toBe(0)
  })

  it('stops before the second suite when the first suite actual spend exhausts the remaining budget', async () => {
    const h = await host({ suites: [], config: { costCapUsd: 10 } })
    const suiteA: BenchSuite = twoTaskSuite({ id: 'suite-a', estimateCostUsd: () => 1.0 }, h.runner)
    const suiteB: BenchSuite = twoTaskSuite({ id: 'suite-b', estimateCostUsd: () => 1.0 }, h.runner)
    h.ctx.bench.register(suiteA)
    h.ctx.bench.register(suiteB)
    // Suite A actually spends 1.8 USD (0.9 per task), leaving only 0.2 USD of maxBudgetUsd = 2.0 USD for Suite B.
    h.runner.scripts.set('task-a', { costUsd: 0.9 })
    h.runner.scripts.set('task-b', { costUsd: 0.9 })

    await expect(runBenchCampaign(h.ctx.bench, {
      suites: ['suite-a', 'suite-b'],
      maxBudgetUsd: 2.0,
    })).rejects.toMatchObject({ code: 'BENCH_CAP_EXCEEDED' })
    expect(h.ctx.bench.listRuns({ suite: 'suite-a' })).toHaveLength(1)
    expect(h.ctx.bench.listRuns({ suite: 'suite-b' })).toHaveLength(0)
  })

  it('throws BENCH_ARTIFACT_FAILED when the dashboard export path cannot be written', async () => {
    const h = await host()
    const dir = await tempDir()
    const blockingDirectory = join(dir, 'occupied')
    await mkdir(blockingDirectory)
    await expect(runBenchCampaign(h.ctx.bench, {
      suites: ['two-task'],
      exportPath: blockingDirectory,
    })).rejects.toMatchObject({ code: 'BENCH_ARTIFACT_FAILED' })
  })
})

describe('createBenchLauncherPlugin', () => {
  it('mounts on a Host context with ctx.bench and delivers the campaign result', async () => {
    const h = await host()
    let delivered: BenchCampaignResult | undefined
    const plugin = createBenchLauncherPlugin({
      campaign: { suites: ['two-task'], mode: 'baseline' },
      onResult: (result) => { delivered = result },
    })
    expect(plugin.name).toBe('bench-launcher')
    expect(plugin.inject).toEqual(['bench'])
    await h.ctx.plugin(plugin)
    expect(delivered?.passed).toBe(true)
    expect(delivered?.outcomes[0]?.baseline).toBeDefined()

    // Also works without an onResult callback.
    await h.ctx.plugin(createBenchLauncherPlugin({ campaign: { suites: ['two-task'], mode: 'gate' } }))
  })
})
