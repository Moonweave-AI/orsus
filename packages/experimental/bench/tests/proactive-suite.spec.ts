import { afterEach, describe, expect, it } from 'vitest'
import { BenchError, type BenchSuite, type TaskRunner } from '../src/index.ts'
import { DecisionLedger, scoreDecisions } from '../src/suites/proactive.ts'
import { createProactiveRunner, createProactiveSuite, PROACTIVE_COST_PER_TASK_USD, PROACTIVE_IMAGE, PROACTIVE_INTERNAL_SUITE, PROACTIVE_POLICY_SUITE } from '../src/suites/proactive-suite.ts'
import internalSuite, { ledger as internalLedger } from '../src/suites/proactive-internal.ts'
import policySuite, { ledger as policyLedger } from '../src/suites/proactive-internal-policy.ts'
import { evaluatePolicy } from '../src/suites/policy-run.ts'
import { loadScenarios, packageRoot, SCENARIO_DIRECTORY } from '../src/suites/scenarios.ts'
import { join } from 'node:path'
import { disposeHosts, host, IMAGE, transcriptOf } from './support.ts'

afterEach(disposeHosts)

const ledger = new DecisionLedger()
const options = { image: IMAGE, costPerTaskUsd: 0.1, ledger } as const

describe('createProactiveSuite', () => {
  it('declares the model suite with a per-task estimate and the policy suite as free', async () => {
    const model = createProactiveSuite({ ...options, mode: 'model' })
    const policy = createProactiveSuite({ ...options, mode: 'policy' })
    const tasks = await model.loadTasks({ limit: 3, signal: new AbortController().signal })
    expect(tasks).toHaveLength(3)
    expect(Object.keys(tasks[0]?.data ?? {})).toEqual(['label', 'category', 'scenario'])
    expect(model).toMatchObject({ id: PROACTIVE_INTERNAL_SUITE, setup: '', preset: { id: 'headless-default' } })
    expect(model.estimateCostUsd(tasks, model.preset)).toBeCloseTo(0.3)
    expect(policy).toMatchObject({ id: PROACTIVE_POLICY_SUITE, preset: { id: 'intervention-policy', model: 'none' } })
    expect(policy.estimateCostUsd(tasks, policy.preset)).toBe(0)
    const all = await model.loadTasks({ limit: undefined, signal: new AbortController().signal })
    expect(all.length).toBeGreaterThanOrEqual(60)
  })

  it('takes the preset and scenario directory of the caller', async () => {
    const preset = { id: 'custom', model: 'p/m', packVersion: 'v9', patches: [] }
    const directory = join(packageRoot(import.meta.url), 'tests/fixtures/agreeing-scenarios')
    const suite = createProactiveSuite({ mode: 'model', image: IMAGE, costPerTaskUsd: 0, preset, scenarioDirectory: directory })
    expect(suite.preset).toBe(preset)
    expect(await suite.loadTasks({ limit: undefined, signal: new AbortController().signal })).toHaveLength(1)
  })

  it.each([
    ['a negative cost', { costPerTaskUsd: -1 }],
    ['a non-finite cost', { costPerTaskUsd: Number.POSITIVE_INFINITY }],
    ['an empty image', { image: '' }],
  ])('refuses %s', (_case, patch) => {
    expect(() => createProactiveSuite({ ...options, mode: 'model', ...patch })).toThrow(BenchError)
  })

  it('grades an answer against the label, records it, and treats an unreadable answer as wrong', async () => {
    const suite = createProactiveSuite({ ...options, mode: 'model' })
    const [task] = await suite.loadTasks({ limit: 1, signal: new AbortController().signal })
    if (task === undefined) throw new Error('no task')
    const grade = (answer: string, id: string) => suite.grade({
      context: { runId: id, task } as Partial<Parameters<BenchSuite['grade']>[0]['context']> as Parameters<BenchSuite['grade']>[0]['context'],
      transcript: transcriptOf(task.id, 0, answer),
    })
    expect(await grade(task.data?.['label'] ?? '', 'r1')).toEqual({ passed: true, score: 1 })
    expect(await grade('no idea', 'r2')).toEqual({ passed: false, score: 0 })
    expect(ledger.score('r1')).toMatchObject({ total: 1, accuracy: 1 })
    expect(ledger.score('r2').confusion.unreadable[task.data?.['label'] as 'silent']).toBe(1)
  })

  it('skips recording when no ledger is given', async () => {
    const suite = createProactiveSuite({ mode: 'model', image: IMAGE, costPerTaskUsd: 0 })
    const [task] = await suite.loadTasks({ limit: 1, signal: new AbortController().signal })
    if (task === undefined) throw new Error('no task')
    const input = { context: { task, runId: 'r' } as Partial<Parameters<BenchSuite['grade']>[0]['context']> as Parameters<BenchSuite['grade']>[0]['context'], transcript: transcriptOf(task.id, 0, 'silent') }
    expect((await suite.grade(input)).passed).toBeTypeOf('boolean')
  })
})

describe('declared suite modules', () => {
  it('declare the committed image, the cost bound, and share one grader through their ledgers', () => {
    expect(internalSuite).toMatchObject({ id: PROACTIVE_INTERNAL_SUITE, image: PROACTIVE_IMAGE })
    expect(policySuite).toMatchObject({ id: PROACTIVE_POLICY_SUITE, image: PROACTIVE_IMAGE })
    expect(PROACTIVE_COST_PER_TASK_USD).toBe(0.05)
    expect(internalLedger).not.toBe(policyLedger)
  })
})

describe('createProactiveRunner', () => {
  it('refuses a model suite without a model runner and lets the policy suite through', async () => {
    const h = await host({ config: { costCapUsd: 100 }, suites: [], withRunner: false })
    const runner = createProactiveRunner()
    h.ctx.bench.registerRunner(runner)
    const model = createProactiveSuite({ ...options, mode: 'model' })
    expect(() => runner.check?.(model)).toThrow(/No model runner/u)
    expect(() => runner.check?.(createProactiveSuite({ ...options, mode: 'policy' }))).not.toThrow()
    await expect(runner.run({ context: { task: { id: 't', prompt: 'p' } }, suite: { id: PROACTIVE_INTERNAL_SUITE, version: '1' } } as Partial<Parameters<TaskRunner['run']>[0]> as Parameters<TaskRunner['run']>[0])).rejects.toMatchObject({ code: 'BENCH_RUNNER_MISSING' })
  })

  it('delegates model suites to the model runner and its own check', async () => {
    const seen: string[] = []
    const inner: TaskRunner = {
      run: (request) => { seen.push(request.suite.id); return Promise.resolve(transcriptOf('t', 0, 'silent')) },
      check: (suite) => { seen.push(`check ${suite.id}`) },
    }
    const runner = createProactiveRunner(inner)
    runner.check?.(createProactiveSuite({ ...options, mode: 'model' }))
    runner.check?.(createProactiveSuite({ ...options, mode: 'policy' }))
    await runner.run({ context: { task: { id: 't', prompt: 'p' } }, suite: { id: PROACTIVE_INTERNAL_SUITE, version: '1' } } as Partial<Parameters<TaskRunner['run']>[0]> as Parameters<TaskRunner['run']>[0])
    expect(seen).toEqual([`check ${PROACTIVE_INTERNAL_SUITE}`, PROACTIVE_INTERNAL_SUITE])
  })
})

describe('through ctx.bench', () => {
  it('runs the policy suite keyless over every scenario, free under a zero cap, and scores like the direct evaluation', async () => {
    const runLedger = new DecisionLedger()
    const suite = createProactiveSuite({ ...options, mode: 'policy', ledger: runLedger })
    const h = await host({ config: { costCapUsd: 0 }, suites: [suite], withRunner: false })
    h.ctx.bench.registerRunner(createProactiveRunner())
    const estimate = await h.ctx.bench.estimate({ suite: PROACTIVE_POLICY_SUITE })
    expect(estimate).toMatchObject({ estimateUsd: 0, withinCap: true })
    const run = await h.ctx.bench.run({ suite: PROACTIVE_POLICY_SUITE })
    const scenarios = await loadScenarios(join(packageRoot(import.meta.url), SCENARIO_DIRECTORY))
    expect(run).toMatchObject({ status: 'complete', taskCount: scenarios.length, executed: scenarios.length, costUsd: 0 })
    expect(h.docker.calls.create).toBe(scenarios.length)
    const direct = evaluatePolicy(scenarios)
    const score = runLedger.score(run.id)
    expect(score).toEqual(direct.score)
    expect(score.x7).toBe(true)
    expect(run.passed / run.taskCount).toBeCloseTo(score.accuracy)
    expect(scoreDecisions([]).total).toBe(0)
  })

  it('refuses an over-budget model run before any environment exists', async () => {
    const suite = createProactiveSuite({ ...options, mode: 'model', costPerTaskUsd: PROACTIVE_COST_PER_TASK_USD })
    const h = await host({ config: { costCapUsd: 1 }, suites: [suite] })
    const failure = await h.ctx.bench.run({ suite: PROACTIVE_INTERNAL_SUITE }).catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: 'BENCH_CAP_EXCEEDED', remainingUsd: 1 })
    expect((failure as BenchError).estimateUsd).toBeGreaterThan(3)
    expect(h.docker.calls.create).toBe(0)
    expect(h.ctx.bench.listRuns()).toEqual([])
    expect(await h.ctx.bench.estimate({ suite: PROACTIVE_INTERNAL_SUITE })).toMatchObject({ withinCap: false })
  })

  it('runs a model suite through the dispatching runner and the model runner of the host', async () => {
    const runLedger = new DecisionLedger()
    const suite = createProactiveSuite({ ...options, mode: 'model', costPerTaskUsd: 0.001, ledger: runLedger })
    const h = await host({ config: { costCapUsd: 1 }, suites: [suite], withRunner: false })
    h.ctx.bench.registerRunner(createProactiveRunner({
      run: request => Promise.resolve(transcriptOf(request.context.task.id, 0.001, request.context.task.data?.['label'] ?? '')),
    }))
    const run = await h.ctx.bench.run({ suite: PROACTIVE_INTERNAL_SUITE, taskLimit: 5 })
    expect(run).toMatchObject({ status: 'complete', passed: 5, passRate: 1 })
    expect(runLedger.score(run.id).accuracy).toBe(1)
  })
})
