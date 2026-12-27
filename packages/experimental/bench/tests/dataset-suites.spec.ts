import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { BenchError, type BenchSuite } from '../src/index.ts'
import { createDatasetSuite, loadDatasetTasks } from '../src/suites/dataset-suite.ts'
import piBench, { piBenchFormat } from '../src/suites/pi-bench.ts'
import proAgentBench, { proAgentBenchFormat } from '../src/suites/proagentbench.ts'
import { createProactiveRunner } from '../src/suites/proactive-suite.ts'
import { DecisionLedger } from '../src/suites/proactive.ts'
import { disposeHosts, host, transcriptOf } from './support.ts'

afterEach(disposeHosts)

const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url))
const signal = new AbortController().signal
const created: string[] = []
afterEach(async () => {
  await Promise.all(created.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

async function datasetWith(file: string, text: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'orsus-bench-dataset-'))
  created.push(directory)
  await writeFile(join(directory, file), text)
  return directory
}

describe('ProAgentBench loader', () => {
  it('maps the timing label to notify-now and silent, skips blank lines, and honors the limit', async () => {
    const tasks = await proAgentBench.loadTasks({ limit: undefined, dataset: join(fixtures, 'proagentbench'), signal })
    expect(tasks.map(task => [task.id, task.data?.['label']])).toEqual([
      ['synthetic-u1-e1', 'notify-now'], ['synthetic-u1-e2', 'silent'], ['synthetic-u2-e1', 'notify-now'],
    ])
    expect(tasks[0]?.prompt).toContain('Current application: Editor. Window title: notes.md.')
    expect(tasks[1]?.prompt).toContain('Window title: (none).')
    expect(tasks[0]?.prompt).toContain('notify-now (offer help now) or silent')
    expect(await proAgentBench.loadTasks({ limit: 2, dataset: join(fixtures, 'proagentbench'), signal })).toHaveLength(2)
  })

  it('declares an estimate from the task count', async () => {
    const tasks = await proAgentBench.loadTasks({ limit: undefined, dataset: join(fixtures, 'proagentbench'), signal })
    expect(proAgentBench.estimateCostUsd(tasks, proAgentBench.preset)).toBeCloseTo(0.15)
    expect(proAgentBench.id).toBe('proagentbench')
  })
})

describe('Pi-Bench loader', () => {
  it('maps act, defer, and wait to notify-now, digest, and silent', async () => {
    const tasks = await piBench.loadTasks({ limit: undefined, dataset: join(fixtures, 'pi-bench'), signal })
    expect(tasks.map(task => task.data?.['label'])).toEqual(['notify-now', 'digest', 'silent'])
    expect(tasks[0]?.prompt).toContain('A freelance designer who travels often.')
    expect(piBench.id).toBe('pi-bench')
  })
})

describe('loadDatasetTasks failures', () => {
  const code = (directory: string | undefined): Promise<BenchError> =>
    loadDatasetTasks(directory, proAgentBenchFormat, undefined).then(() => new BenchError('loaded', 'BENCH_SUITE_INVALID'), (error: unknown) => error as BenchError)

  it('refuses a suite without a configured dataset', async () => {
    expect(await code(undefined)).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    expect((await code(undefined)).message).toContain('datasets.proagentbench')
  })

  it('refuses a missing file, a line that is not JSON, and a row that does not match, without naming the directory', async () => {
    const empty = await datasetWith('other.jsonl', '')
    const missing = await code(empty)
    expect(missing).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    expect(missing.message).not.toContain(empty)
    const broken = await code(await datasetWith('proagentbench.jsonl', '{"id":"a","app":"x","window":"","summary":"s","assist":true}\nnot json\n'))
    expect(broken).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    const wrong = await code(await datasetWith('proagentbench.jsonl', '{"id":"a b","app":"x","window":"","summary":"s","assist":true}\n'))
    expect(wrong.message).toContain('Line 1')
    expect(wrong.message).toContain('"id"')
  })

  it('refuses unknown fields in a Pi-Bench row', async () => {
    const directory = await datasetWith('pi-bench.jsonl', '{"id":"a","persona":"p","context":"c","expected":"maybe"}\n')
    await expect(loadDatasetTasks(directory, piBenchFormat, undefined)).rejects.toMatchObject({ code: 'BENCH_DATASET_INVALID' })
  })
})

describe('createDatasetSuite', () => {
  it('refuses a cost bound that is not finite and non-negative', () => {
    expect(() => createDatasetSuite({ format: piBenchFormat, image: 'x', costPerTaskUsd: -0.1 })).toThrow(BenchError)
  })

  it('grades against the label with and without a ledger and takes a custom preset', async () => {
    const ledger = new DecisionLedger()
    const preset = { id: 'c', model: 'p/m', packVersion: 'v', patches: [] }
    const graded = createDatasetSuite({ format: piBenchFormat, image: 'x', costPerTaskUsd: 0, ledger, preset })
    const plain = createDatasetSuite({ format: piBenchFormat, image: 'x', costPerTaskUsd: 0 })
    expect(graded.preset).toBe(preset)
    const [task] = await graded.loadTasks({ limit: 1, dataset: join(fixtures, 'pi-bench'), signal })
    if (task === undefined) throw new Error('no task')
    const input = (answer: string): Parameters<BenchSuite['grade']>[0] => ({
      context: { task, runId: 'r' } as Partial<Parameters<BenchSuite['grade']>[0]['context']> as Parameters<BenchSuite['grade']>[0]['context'],
      transcript: transcriptOf(task.id, 0, answer),
    })
    expect((await graded.grade(input('notify-now'))).passed).toBe(true)
    expect((await plain.grade(input('silent'))).passed).toBe(false)
    expect(ledger.score('r').total).toBe(1)
  })
})

describe('bench plugin datasets', () => {
  it('passes the configured directory to the suite loader and runs it end to end', async () => {
    const seen: (string | undefined)[] = []
    const suite = createDatasetSuite({ format: proAgentBenchFormat, image: 'localhost/x@sha256:' + 'b'.repeat(64), costPerTaskUsd: 0 })
    const spy: BenchSuite = { ...suite, loadTasks: (request) => { seen.push(request.dataset); return suite.loadTasks(request) } }
    const dataset = join(fixtures, 'proagentbench')
    const h = await host({
      suites: [], withRunner: false,
      config: { suites: ['m'], datasets: { proagentbench: dataset } },
      plugin: { importModule: () => Promise.resolve({ default: spy }) },
    })
    h.ctx.bench.registerRunner(createProactiveRunner({ run: request => Promise.resolve(transcriptOf(request.context.task.id, 0, request.context.task.data?.['label'] ?? '')) }))
    const run = await h.ctx.bench.run({ suite: 'proagentbench' })
    expect(seen).toEqual([dataset])
    expect(run).toMatchObject({ status: 'complete', taskCount: 3, passed: 3 })
  })

  it('fails the load when a dataset names no loaded suite or no directory, without printing the path', async () => {
    const suite = createDatasetSuite({ format: proAgentBenchFormat, image: 'localhost/x@sha256:' + 'b'.repeat(64), costPerTaskUsd: 0 })
    const importModule = (): Promise<unknown> => Promise.resolve({ default: suite })
    await expect(host({ suites: [], config: { suites: ['m'], datasets: { other: fixtures } }, plugin: { importModule } })).rejects.toThrow('names suite "other"')
    const failure = await host({ suites: [], config: { suites: ['m'], datasets: { proagentbench: '/does/not/exist-bench' } }, plugin: { importModule } })
      .then(() => new Error('loaded'), (error: unknown) => error as Error)
    expect(failure.message).toContain('dataset directory of suite "proagentbench"')
    expect(failure.message).not.toContain('/does/not/exist-bench')
    await expect(host({ suites: [], config: { suites: ['m'], datasets: { proagentbench: join(fixtures, 'proagentbench', 'proagentbench.jsonl') } }, plugin: { importModule } })).rejects.toThrow('not a directory')
  })
})
