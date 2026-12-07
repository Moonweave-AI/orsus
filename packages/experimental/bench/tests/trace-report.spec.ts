import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import type { NotificationRecord } from '@moonweaveai/cantilune-experimental-intervention/types'
import {
  BenchError, BenchRunId, defineRubricSuite, interventionFeedback, parseRubric, reportRunTraces, sessionQueryReader, TraceConfig,
  type BenchSuite, type BenchTask, type TraceSessionSource,
} from '../src/index.ts'
import { disposeHosts, host, IMAGE, TASKS, type Host } from './support.ts'
import { fakeOf, TraceBuilder } from './trace-support.ts'

afterEach(disposeHosts)

function record(overrides: Partial<NotificationRecord>): NotificationRecord {
  return fakeOf<NotificationRecord>({ outcome: 'delivered', title: 'T', body: 'B', decidedAt: 100, ...overrides })
}

describe('production sources', () => {
  it('reads a Session through the Session query service and nothing else', async () => {
    const b = new TraceBuilder('read-me').assistant(1)
    const reads: string[] = []
    const reader = sessionQueryReader(fakeOf<Context['sessionQuery']>({
      readSession: (id: string) => { reads.push(id); return Promise.resolve({ events: b.trace().events }) },
    }))
    const trace = await reader.read('read-me')
    expect(reads).toEqual(['read-me'])
    expect(trace).toEqual({ sessionId: 'read-me', events: b.trace().events })
  })

  it('matches a delivery to the nearest delivered record with the same text and reads its rating', () => {
    const records = [
      record({ decidedAt: 100, feedback: { verdict: 'accept', at: 1 } }),
      record({ decidedAt: 900, feedback: { verdict: 'not-useful', at: 1 } }),
      record({ decidedAt: 890 }),
      record({ decidedAt: 905, outcome: 'digest', feedback: { verdict: 'accept', at: 1 } }),
      record({ decidedAt: 900, title: 'Other', feedback: { verdict: 'accept', at: 1 } }),
      record({ decidedAt: 900, body: 'Other', feedback: { verdict: 'accept', at: 1 } }),
    ]
    const limits: (number | undefined)[] = []
    const source = interventionFeedback(fakeOf<Context['intervention']>({
      notifications: (range?: { limit?: number }) => { limits.push(range?.limit); return records },
    }), 50)
    const at = (time: number) => ({ sessionId: 's', title: 'T', body: 'B', at: time })
    expect(source.verdictOf(at(905))).toBe('not-useful')
    expect(source.verdictOf(at(95))).toBe('accept')
    expect(source.verdictOf({ ...at(1), title: 'Missing' })).toBeUndefined()
    expect(source.verdictOf(at(889))).toBeUndefined()
    expect(limits[0]).toBe(50)
  })
})

interface Wired {
  readonly h: Host
  readonly sessions: Map<string, TraceBuilder>
}

interface WiredOptions {
  readonly media?: boolean
  readonly intervention?: boolean
  readonly session?: boolean
  readonly classify?: boolean
}

async function wired(suites: readonly BenchSuite[] | undefined, options: WiredOptions = {}): Promise<Wired> {
  const sessions = new Map<string, TraceBuilder>()
  const h = await host({
    ...suites === undefined ? {} : { suites },
    plugin: options.classify === true ? { classifyApproval: (tool: string) => `class:${tool}` } : {},
    config: { traces: { maxCostUsd: 1 } },
  })
  if (options.session !== false) {
    h.ctx.provide('sessionQuery', fakeOf<Context['sessionQuery']>({
      readSession: (id: string) => {
        const b = sessions.get(id)
        return b === undefined ? Promise.reject(new Error('/private/path/not-found')) : Promise.resolve({ events: b.trace().events })
      },
    }))
  }
  if (options.media === true) h.ctx.provide('media', fakeOf<Context['media']>({ spendMicros: (id: string) => (id === 'session-task-a' ? 3_000_000 : 0) }))
  if (options.intervention === true) {
    h.ctx.provide('intervention', fakeOf<Context['intervention']>({
      notifications: () => [record({ title: 'Ping', body: 'Ping body', feedback: { verdict: 'dismiss', at: 1 } })],
    }))
  }
  return { h, sessions }
}

describe('trace report of a run', () => {
  it('attaches findings per task, counts per grader, and negative traces with the run origin', async () => {
    const { h, sessions } = await wired(undefined, { media: true, intervention: true, classify: true })
    const flagged = new TraceBuilder('session-task-a')
    for (let i = 0; i < 4; i += 1) flagged.call('bash', { c: 'same' }, { error: 'EXIT' })
    flagged.call('notify', { title: 'Ping', body: 'Ping body' }, { text: JSON.stringify({ outcome: 'delivered' }) })
    for (let i = 0; i < 6; i += 1) flagged.approval('bash')
    sessions.set('session-task-a', flagged)
    const other = new TraceBuilder('session-task-b').assistant(0.01)
    other.call('read', { path: 'a' })
    sessions.set('session-task-b', other)
    const run = await h.ctx.bench.run({ suite: 'two-task' })
    const report = await h.ctx.bench.traceReport(run.id)
    expect(report).toMatchObject({ runId: run.id, suite: 'two-task' })
    expect(report.tasks.map(entry => [entry.taskId, entry.sessionId])).toEqual([['task-a', 'session-task-a'], ['task-b', 'session-task-b']])
    expect(report.tasks[1]?.findings).toEqual([])
    expect(report.counts).toEqual({ loop: 1, 'repeated-failure': 1, cost: 1, approvals: 1, interruption: 1, 'silent-ticks': 0 })
    expect(report.tasks[0]?.findings.find(finding => finding.grader === 'approvals')).toMatchObject({ scope: 'class', actionClass: 'class:bash', asked: 6 })
    expect(report.negativeTraces.traces).toHaveLength(5)
    expect(report.negativeTraces.traces[0]).toMatchObject({ origin: { runId: run.id, suite: 'two-task', taskId: 'task-a' } })
    expect(report.negativeTraces.exportedAt).toBe(h.clock.now().getTime())
  })

  it('lists an unreadable Session by error code without its message, and skips results without a Session', async () => {
    const { h, sessions } = await wired(undefined)
    sessions.set('session-task-b', new TraceBuilder('session-task-b'))
    h.runner.scripts.set('task-a', { fail: new BenchError('boom', 'BENCH_AGENT_FAILED') })
    const run = await h.ctx.bench.run({ suite: 'two-task' })
    const report = await h.ctx.bench.traceReport(run.id)
    expect(report.tasks.map(entry => entry.taskId)).toEqual(['task-b'])
    const second = await wired(undefined)
    const again = await second.h.ctx.bench.run({ suite: 'two-task' })
    const unreadable = await second.h.ctx.bench.traceReport(again.id)
    expect(unreadable.tasks).toHaveLength(2)
    expect(unreadable.tasks.every(entry => entry.unreadable === 'BENCH_TRACE_READ_FAILED' && entry.findings.length === 0)).toBe(true)
    expect(JSON.stringify(unreadable)).not.toContain('/private/path')
  })

  it('keeps a Session read failure that carries a code under that code', async () => {
    const source: TraceSessionSource = { read: () => Promise.reject(new BenchError('x', 'BENCH_CLOSED')) }
    const { h } = await wired(undefined)
    const run = await h.ctx.bench.run({ suite: 'two-task' })
    const report = await reportRunTraces(run, h.ctx.bench.results(run.id), { source, config: TraceConfig({}), sources: {}, now: 1 })
    expect(report.tasks[0]?.unreadable).toBe('BENCH_CLOSED')
  })

  it('fails when the run is unknown, the Session query service is missing, or trace grading is not wired', async () => {
    const { h } = await wired(undefined, { session: false })
    await expect(h.ctx.bench.traceReport(BenchRunId('nope'))).rejects.toMatchObject({ code: 'BENCH_RUN_NOT_FOUND' })
    const run = await h.ctx.bench.run({ suite: 'two-task' })
    await expect(h.ctx.bench.traceReport(run.id)).rejects.toMatchObject({ code: 'BENCH_TRACE_UNAVAILABLE' })
  })

  it('refuses a call after the service closed', async () => {
    const { h } = await wired(undefined)
    const { bench } = h.ctx
    await h.ctx.fiber.dispose()
    await expect(bench.traceReport(BenchRunId('x'))).rejects.toMatchObject({ code: 'BENCH_CLOSED' })
  })
})

const RUBRIC = parseRubric({
  id: 'quality', version: '1', instructions: 'Assess the answer.', passScore: 0.5,
  criteria: [{ id: 'useful', description: 'Is useful.', weight: 1 }],
})
const PRICING = {
  inputUsdPerMillionTokens: 3, outputUsdPerMillionTokens: 15, overheadInputTokens: 2000, maxOutputTokens: 300, charsPerToken: 3,
  maxAnswerChars: 2000,
}

function rubricSuite(): BenchSuite {
  const tasks: readonly BenchTask[] = TASKS
  return defineRubricSuite({
    id: 'rubric-suite', version: '1', image: IMAGE, setup: '', artifacts: undefined,
    preset: { id: 'p', model: 'cantilune-official/cantilune-v4-flash', packVersion: 'pack-1', patches: [] },
    loadTasks: () => Promise.resolve(tasks),
    rubric: RUBRIC, pricing: PRICING, agentCostPerTaskUsd: 0.1,
  })
}

describe('rubric suite in a bench run', () => {
  it('judges through the registered runner, counts the judge cost and Session with the task, and passes by score', async () => {
    const h = await host({ suites: [rubricSuite()] })
    h.runner.scripts.set('task-a', { answer: 'A useful answer.', costUsd: 0.2 })
    h.runner.scripts.set('task-b', { answer: 'Weak.', costUsd: 0.2 })
    h.runner.scripts.set('task-a~judge-quality', { answer: '{"scores":{"useful":0.9}}', costUsd: 0.05 })
    h.runner.scripts.set('task-b~judge-quality', { answer: '{"scores":{"useful":0.1}}', costUsd: 0.05 })
    const run = await h.ctx.bench.run({ suite: 'rubric-suite' })
    expect(run).toMatchObject({ status: 'complete', passed: 1 })
    const [a, b] = h.ctx.bench.results(run.id)
    expect(a).toMatchObject({ taskId: 'task-a', status: 'passed', score: 0.9, costUsd: 0.25, inputTokens: 200, outputTokens: 40 })
    expect(b).toMatchObject({ taskId: 'task-b', status: 'failed', score: 0.1 })
    expect(a?.artifacts).toHaveLength(2)
    const judgeRequest = h.runner.requests.find(request => request.context.task.id === 'task-a~judge-quality')
    expect(judgeRequest?.context.task.prompt).toContain('A useful answer.')
    expect(judgeRequest).toMatchObject({ setup: '', artifacts: [] })
    expect(judgeRequest?.context.environment.id).toBe(h.runner.requests[0]?.context.environment.id)
  })

  it('records an unreadable judge reply as an error that still counts its cost, and a failed judge run as an error', async () => {
    const h = await host({ suites: [rubricSuite()] })
    h.runner.scripts.set('task-a', { answer: 'An answer.', costUsd: 0.2 })
    h.runner.scripts.set('task-b', { answer: 'Another.', costUsd: 0.2 })
    h.runner.scripts.set('task-a~judge-quality', { answer: 'looks fine to me', costUsd: 0.05 })
    h.runner.scripts.set('task-b~judge-quality', { fail: new BenchError('judge down', 'BENCH_AGENT_FAILED') })
    const run = await h.ctx.bench.run({ suite: 'rubric-suite' })
    const [a, b] = h.ctx.bench.results(run.id)
    expect(a).toMatchObject({ status: 'error', errorCode: 'BENCH_JUDGE_UNREADABLE', score: 0, costUsd: 0.25 })
    expect(a?.artifacts).toHaveLength(2)
    expect(b).toMatchObject({ status: 'error', errorCode: 'BENCH_AGENT_FAILED', costUsd: 0.2 })
  })

  it('refuses an over-budget rubric run before anything starts, counting the judge calls in the estimate', async () => {
    const suite = rubricSuite()
    const estimate = suite.estimateCostUsd(TASKS, suite.preset)
    expect(estimate).toBeGreaterThan(0.2)
    const h = await host({ suites: [suite], config: { costCapUsd: estimate - 0.001 } })
    await expect(h.ctx.bench.run({ suite: 'rubric-suite' })).rejects.toMatchObject({ code: 'BENCH_CAP_EXCEEDED', estimateUsd: estimate })
    expect(h.docker.calls.create).toBe(0)
    expect(h.runner.requests).toEqual([])
    const roomy = await host({ suites: [suite], config: { costCapUsd: estimate } })
    expect(await roomy.ctx.bench.estimate({ suite: 'rubric-suite' })).toMatchObject({ estimateUsd: estimate, withinCap: true })
  })
})
