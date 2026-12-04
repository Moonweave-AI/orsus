import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { BenchError, checkThresholds, evaluatePack, exactAnswerGrade, loadPackSuite, type BenchRunRecord, type PackSuite } from '../src/index.ts'
import { disposeHosts, host, IMAGE, transcriptOf, type Host } from './support.ts'

const dirs: string[] = []
afterEach(async () => {
  await disposeHosts()
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

const manifest = {
  suite: 'pack-smoke',
  version: '1',
  image: IMAGE,
  setup: '',
  preset: { id: 'headless-default', model: 'cantilune-official/cantilune-v4-flash', packVersion: 'pack-1', patches: [] },
  tasks: 'tasks.json',
  thresholds: { minPassRate: 1, maxCostUsd: 1 },
  costPerTaskUsd: 0.1,
}
const tasks = [
  { id: 'smoke', prompt: 'Reply ok.', data: { expected: 'ok' } },
  { id: 'second', prompt: 'Reply yes.', data: { expected: 'yes' } },
]

async function write(files: Record<string, string>): Promise<URL> {
  const dir = await mkdtemp(join(tmpdir(), 'bench-pack-'))
  dirs.push(dir)
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text)
  return pathToFileURL(join(dir, 'manifest.json'))
}

async function code(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise
  } catch (error: unknown) {
    return error instanceof BenchError ? `${error.code}: ${error.message}` : `unexpected: ${String(error)}`
  }
  return undefined
}

const grade = exactAnswerGrade

describe('loadPackSuite', () => {
  it('builds a suite with thresholds, limited tasks, and a per-task cost estimate', async () => {
    const url = await write({ 'manifest.json': JSON.stringify(manifest), 'tasks.json': JSON.stringify(tasks) })
    const suite = await loadPackSuite({ manifest: url, grade })
    expect(suite).toMatchObject({ id: 'pack-smoke', version: '1', thresholds: { minPassRate: 1, maxCostUsd: 1 } })
    expect(await suite.loadTasks({ limit: undefined, signal: new AbortController().signal })).toHaveLength(2)
    expect(await suite.loadTasks({ limit: 1, signal: new AbortController().signal })).toHaveLength(1)
    expect(suite.estimateCostUsd(tasks, suite.preset)).toBeCloseTo(0.2)
  })

  it('rejects a missing, malformed, misshaped, or escaping manifest and a bad tasks file', async () => {
    const missing = pathToFileURL(join(tmpdir(), 'bench-pack-absent', 'manifest.json'))
    expect(await code(loadPackSuite({ manifest: missing, grade }))).toMatch(/BENCH_SUITE_INVALID.*manifest cannot be read/)
    expect(await code(loadPackSuite({ manifest: await write({ 'manifest.json': '{' }), grade }))).toMatch(/not valid JSON/)
    const extra = JSON.stringify({ ...manifest, surprise: 1 })
    expect(await code(loadPackSuite({ manifest: await write({ 'manifest.json': extra }), grade }))).toMatch(/BENCH_SUITE_INVALID/)
    const nested = JSON.stringify({ ...manifest, thresholds: { minPassRate: 2, maxCostUsd: 1 } })
    expect(await code(loadPackSuite({ manifest: await write({ 'manifest.json': nested }), grade }))).toMatch(/thresholds\.minPassRate/)
    const escaping = JSON.stringify({ ...manifest, tasks: '../tasks.json' })
    expect(await code(loadPackSuite({ manifest: await write({ 'manifest.json': escaping }), grade }))).toMatch(/inside the manifest directory/)
    const notArray = await loadPackSuite({ manifest: await write({ 'manifest.json': JSON.stringify(manifest), 'tasks.json': '{}' }), grade })
    expect(await code(notArray.loadTasks({ limit: undefined, signal: new AbortController().signal }))).toMatch(/JSON array/)
  })
})

describe('exactAnswerGrade and checkThresholds', () => {
  const run = (patch: Partial<BenchRunRecord>): BenchRunRecord => ({
    id: 'r' as BenchRunRecord['id'], suite: 's', suiteVersion: '1', preset: 'p', model: 'm', packVersion: 'v', status: 'complete',
    startedAt: 0, taskCount: 1, executed: 1, passed: 1, passRate: 1, costUsd: 0.5, estimateUsd: 0.5, durationMs: 1, ...patch,
  })

  it('compares the trimmed answer with the expected value', async () => {
    const context = { task: tasks[0] } as Parameters<typeof exactAnswerGrade>[0]['context']
    const input = (answer: string) => ({ context, transcript: transcriptOf('smoke', 0, answer) })
    expect(await exactAnswerGrade(input(' ok\n'))).toEqual({ passed: true, score: 1 })
    expect(await exactAnswerGrade(input('no'))).toEqual({ passed: false, score: 0 })
  })

  it('reports each violated threshold', () => {
    const limits = { minPassRate: 1, maxCostUsd: 1 }
    expect(checkThresholds(run({}), limits)).toEqual({ passed: true, failures: [] })
    const bad = checkThresholds(run({ status: 'capped', passRate: 0.5, costUsd: 2 }), limits)
    expect(bad.passed).toBe(false)
    expect(bad.failures).toHaveLength(3)
  })
})

describe('evaluatePack', () => {
  async function evaluate(h: Host, suite: PackSuite) {
    h.runner.run = request => Promise.resolve(transcriptOf(request.context.task.id, 0, request.context.task.data?.['expected'] ?? ''))
    h.ctx.bench.register(suite)
    return evaluatePack(h.ctx.bench, suite)
  }

  it('runs a pack suite through bench with a fake runner and checks its thresholds', async () => {
    const url = await write({ 'manifest.json': JSON.stringify(manifest), 'tasks.json': JSON.stringify(tasks.slice(0, 1)) })
    const suite = await loadPackSuite({ manifest: url, grade })
    const h = await host({ suites: [] })
    const result = await evaluate(h, suite)
    expect(result.run).toMatchObject({ status: 'complete', taskCount: 1, passed: 1 })
    expect(result.verdict).toEqual({ passed: true, failures: [] })
  })
})
