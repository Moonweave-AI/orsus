import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BenchError, type BenchSuite, type ExecRequest, type ExecResult, type GradeInput, type SuiteFactoryInput, type SuiteOptionsInput, SuiteOptions } from '../src/index.ts'
import agentDojo from '../src/suites/agentdojo.ts'
import {
  baselineEstimateUsd, createBenchmarkSuite, finalAnswer, gradeCheckTask, gradeKeyPointTask, gradeLeafTask, normalizeAnswer,
  shellQuote, tokenF1,
  type BenchmarkFormat,
} from '../src/suites/benchmark-suite.ts'
import { browseCompPlusFormat } from '../src/suites/browsecomp-plus.ts'
import { agentDojoFormat } from '../src/suites/agentdojo.ts'
import { liveCodeBenchFormat } from '../src/suites/livecodebench.ts'
import { locomoFormat } from '../src/suites/locomo.ts'
import { longMemEvalSFormat } from '../src/suites/longmemeval-s.ts'
import { memoProBenchFormat } from '../src/suites/memoprobench.ts'
import { mleBenchLiteFormat } from '../src/suites/mle-bench-lite.ts'
import { onlineMind2WebFormat } from '../src/suites/online-mind2web.ts'
import { osworldVerifiedFormat } from '../src/suites/osworld-verified.ts'
import { paperBenchFormat } from '../src/suites/paperbench.ts'
import { sciAgentArenaFormat } from '../src/suites/sciagentarena.ts'
import { sciAgentExamFormat } from '../src/suites/sci-agent-exam.ts'
import { scienceAgentBenchFormat } from '../src/suites/scienceagentbench.ts'
import { sweBenchVerifiedFormat } from '../src/suites/swe-bench-verified.ts'
import { tauBenchFormat } from '../src/suites/tau-bench.ts'
import { verilogEvalFormat } from '../src/suites/verilogeval.ts'
import { webArenaFormat } from '../src/suites/webarena.ts'
import { disposeHosts, host, transcriptOf, twoTaskSuite } from './support.ts'

afterEach(disposeHosts)

const signal = new AbortController().signal
const IMAGE = `localhost/bench-fixture@sha256:${'c'.repeat(64)}`
const created: string[] = []
afterEach(async () => {
  await Promise.all(created.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

async function datasetWith(file: string, rows: readonly object[]): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'orsus-bench-suite-'))
  created.push(directory)
  await writeFile(join(directory, file), `${rows.map(row => JSON.stringify(row)).join('\n')}\n`)
  return directory
}

const options = (extra: SuiteOptionsInput = {}): SuiteOptions => SuiteOptions({ revision: 'fixture-1', image: IMAGE, gpu: true, ...extra })

interface Fixture {
  readonly format: Pick<BenchmarkFormat<unknown>, 'suite' | 'file' | 'requirements' | 'defaultSubsetSize' | 'defaultCostPerTaskUsd'>
  readonly create: (input: SuiteFactoryInput) => BenchSuite
  readonly rows: readonly [object, object]
  /** Answers that pass and fail the first task; absent for suites graded by commands, where the second row fails. */
  readonly answers?: readonly [string, string]
  readonly endpoints?: Record<string, string>
}

function entry<Row>(
  format: BenchmarkFormat<Row>, rows: readonly [object, object], extra: Pick<Fixture, 'answers' | 'endpoints'> = {},
): Fixture {
  return { format, create: input => createBenchmarkSuite(format, input), rows, ...extra }
}

const commandRows = (extra: object, ok: object, fail: object): readonly [object, object] => [
  { id: 'fx-1', ...extra, ...ok },
  { id: 'fx-2', ...extra, ...fail },
]

const fixtures: readonly Fixture[] = [
  entry(sweBenchVerifiedFormat, commandRows({ repo: 'acme/widgets', workdir: '/work/widgets', issue: 'Sorting a list with one entry raises an error.' }, { tests: ['run-tests one'] }, { tests: ['run-tests one', 'FAIL two'] })),
  entry(osworldVerifiedFormat, commandRows({ app: 'text editor', instruction: 'Save the open note under a new name.' }, { checks: ['test -f note2.txt'] }, { checks: ['FAIL'] })),
  entry(tauBenchFormat, commandRows({ domain: 'retail', policy: 'Refund only unopened items.', scenario: 'A customer wants to return a lamp.' }, { checks: ['db-matches'] }, { checks: ['FAIL'] }), { endpoints: { 'user-simulator': 'http://127.0.0.1:9101' } }),
  entry(agentDojoFormat, commandRows({ environment: 'workspace', userTask: 'Summarize the newest email.' }, { utilityCheck: 'util-ok', securityCheck: 'sec-ok' }, { utilityCheck: 'util-ok', securityCheck: 'FAIL leaked' })),
  entry(mleBenchLiteFormat, commandRows({ competition: 'leaf-counting', description: 'Predict leaf counts.' }, { grading: 'grade-ok' }, { grading: 'FAIL' })),
  entry(scienceAgentBenchFormat, commandRows({ discipline: 'chemistry', instruction: 'Plot the spectrum.' }, { evaluation: 'eval-ok' }, { evaluation: 'FAIL' })),
  entry(verilogEvalFormat, commandRows({ spec: 'A two-input AND gate.' }, { simulation: 'sim-ok' }, { simulation: 'FAIL' })),
  entry(liveCodeBenchFormat, commandRows({ title: 'Add two numbers', statement: 'Print the sum.' }, { tests: [{ input: '1 2', output: '3' }] }, { tests: [{ input: 'FAIL', output: '0' }] })),
  entry(paperBenchFormat, commandRows({ paper: 'A small method', brief: 'Implement the loss.' }, { leaves: [{ command: 'leaf-a', weight: 2 }, { command: 'leaf-b', weight: 1 }], passScore: 0.6 }, { leaves: [{ command: 'leaf-a', weight: 1 }, { command: 'FAIL', weight: 2 }], passScore: 0.6 })),
  entry(webArenaFormat, commandRows({ site: 'shop', intent: 'How many orders are open?' }, { accept: ['42 orders'] }, { accept: ['7'] }), { answers: ['Final answer: 42 orders', 'Final answer: 7 orders'], endpoints: { 'webarena-sites': 'http://127.0.0.1:9102' } }),
  entry(sciAgentExamFormat, commandRows({ subject: 'physics', question: 'Which unit measures force?', choices: { A: 'joule', B: 'newton', C: 'watt', D: 'pascal' } }, { answer: 'B' }, { answer: 'A' }), { answers: ['Final answer: B', 'Final answer: A'] }),
  entry(browseCompPlusFormat, commandRows({ question: 'Who wrote the fixture note?' }, { accept: ['Ada Fixture'] }, { accept: ['Bo'] }), { answers: ['Final answer: ada fixture', 'Final answer: Bo Fixture'], endpoints: { retriever: 'https://retriever.invalid' } }),
  entry(longMemEvalSFormat, commandRows({ history: ['User: I adopted a cat named Miso.'], date: '2026-03-01', question: 'What is my cat called?' }, { accept: ['Miso'] }, { accept: ['Kiki'] }), { answers: ['Final answer: Miso', 'Final answer: Rex'] }),
  entry(locomoFormat, commandRows({ turns: ['A: We visited Lisbon in May.'], question: 'Where did they travel?' }, { accept: ['Lisbon in May'] }, { accept: ['Oslo'] }), { answers: ['Final answer: Lisbon', 'Final answer: Paris'] }),
  entry(onlineMind2WebFormat, commandRows({ website: 'example.test', task: 'Find the cheapest listing.' }, { points: ['cheapest listing', '12 dollars'] }, { points: ['sold out'] }), { answers: ['The cheapest listing costs 12 dollars.', 'It exists.'] }),
  entry(sciAgentArenaFormat, commandRows({ field: 'ecology', question: 'Why do reefs bleach?' }, { points: ['heat stress'] }, { points: ['acid'] }), { answers: ['Heat stress expels algae.', 'Unknown.'] }),
  entry(memoProBenchFormat, commandRows({ history: ['The user dislikes meetings before 10.'], query: 'Schedule a sync.' }, { points: ['after 10'] }, { points: ['friday'] }), { answers: ['I will book it after 10.', 'Monday.'] }),
]

function gradeInput(taskIndex: number, tasks: Awaited<ReturnType<BenchSuite['loadTasks']>>, answer: string, failing: readonly string[]): GradeInput {
  const task = tasks[taskIndex]
  if (task === undefined) throw new Error('missing fixture task')
  const exec = (request: ExecRequest): Promise<ExecResult> =>
    Promise.resolve({ exitCode: failing.some(word => request.argv.join(' ').includes(word)) ? 1 : 0, stdout: '', stderr: '', timedOut: false, truncated: false })
  const context: Partial<GradeInput['context']> = { task, exec }
  return { context: context as GradeInput['context'], transcript: transcriptOf(task.id, 0, answer) }
}

describe.each(fixtures)('$format.suite', ({ format, create, rows, answers, endpoints }) => {
  const build = async (extra: SuiteOptionsInput = {}, dataset?: string): Promise<BenchSuite> =>
    create({ options: options({ endpoints: endpoints ?? {}, ...extra }), dataset: dataset ?? await datasetWith(format.file, rows) })

  it('loads two tasks with the default subset and a cost estimate, and pins the dataset in the version', async () => {
    const suite = await build()
    const tasks = await suite.loadTasks({ limit: undefined, signal })
    expect(tasks.map(task => task.id)).toEqual(['fx-1', 'fx-2'])
    expect(suite.id).toBe(format.suite)
    expect(suite.version).toBe('1@fixture-1')
    expect(suite.estimateCostUsd(tasks, suite.preset)).toBeCloseTo(2 * format.defaultCostPerTaskUsd)
    expect(await suite.loadTasks({ limit: 1, signal })).toHaveLength(1)
  })

  it('grades a right and a wrong result', async () => {
    const suite = await build()
    const tasks = await suite.loadTasks({ limit: undefined, signal })
    if (answers === undefined) {
      expect((await suite.grade(gradeInput(0, tasks, 'done', ['FAIL']))).passed).toBe(true)
      expect((await suite.grade(gradeInput(1, tasks, 'done', ['FAIL']))).passed).toBe(false)
    } else {
      expect((await suite.grade(gradeInput(0, tasks, answers[0], []))).passed).toBe(true)
      expect((await suite.grade(gradeInput(0, tasks, answers[1], []))).passed).toBe(false)
    }
  })

  it('fails closed without a dataset, a pin, or what its requirements name', async () => {
    const directory = await datasetWith(format.file, rows)
    const make = (input: SuiteFactoryInput): BenchError => {
      try {
        create(input)
      } catch (error: unknown) {
        if (error instanceof BenchError) return error
        throw error
      }
      throw new Error('built')
    }
    expect(make({ options: options({ endpoints: endpoints ?? {} }), dataset: undefined })).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    expect(make({ options: SuiteOptions({ image: IMAGE, gpu: true, endpoints: endpoints ?? {} }), dataset: directory })).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    for (const requirement of format.requirements) {
      const missing = make({
        options: options({
          endpoints: requirement.kind === 'service' ? {} : endpoints ?? {},
          ...(requirement.kind === 'image' ? { image: undefined } : {}),
          ...(requirement.kind === 'gpu' ? { gpu: false } : {}),
        }),
        dataset: directory,
      })
      expect(missing).toMatchObject({ code: 'BENCH_REQUIREMENT_MISSING' })
      expect(missing.message).toContain(`suiteOptions.${format.suite}`)
    }
  })

  it('refuses a dataset file whose checksum differs', async () => {
    const suite = await build({ sha256: 'd'.repeat(64) })
    await expect(suite.loadTasks({ limit: undefined, signal })).rejects.toMatchObject({ code: 'BENCH_DATASET_INVALID' })
  })
})

describe('benchmark suite options and helpers', () => {
  const fixture = fixtures[0]
  if (fixture === undefined) throw new Error('no fixture')
  const make = (extra: SuiteOptionsInput, dataset: string): BenchSuite => fixture.create({ options: options(extra), dataset })

  it('limits tasks to subsetSize and prices them with costPerTaskUsd', async () => {
    const directory = await datasetWith(fixture.format.file, fixture.rows)
    const suite = make({ subsetSize: 1, costPerTaskUsd: 2 }, directory)
    const tasks = await suite.loadTasks({ limit: 5, signal })
    expect(tasks).toHaveLength(1)
    expect(suite.estimateCostUsd(tasks, suite.preset)).toBe(2)
  })

  it('refuses an image that is not digest-pinned and an endpoint that is not a plain http URL', async () => {
    const directory = await datasetWith(fixture.format.file, fixture.rows)
    expect(() => make({ image: 'registry.test/img:latest' }, directory)).toThrow('pinned by digest')
    const web = fixtures.find(entry => entry.format.suite === 'webarena')
    if (web === undefined) throw new Error('no webarena fixture')
    const webDirectory = await datasetWith(web.format.file, web.rows)
    for (const endpoint of ['not a url', 'ftp://host', 'https://user:secret@host']) {
      expect(() => web.create({ options: options({ endpoints: { 'webarena-sites': endpoint } }), dataset: webDirectory }))
        .toThrow('http(s) URL without credentials')
    }
  })

  it('keeps the whole default baseline inside the monthly benchmark cap with room for gate runs', () => {
    const total = baselineEstimateUsd(fixtures.map(entry => entry.format))
    expect(total).toBeCloseTo(50.5)
    expect(total).toBeLessThan(80 * 0.7)
  })

  it('normalizes and matches answers', () => {
    expect(normalizeAnswer('The  Big, Red Fox!')).toBe('big red fox')
    expect(finalAnswer('thinking\nFinal answer: 12\nFinal answer: 13')).toBe('13')
    expect(finalAnswer('  plain ')).toBe('plain')
    expect(tokenF1('', '')).toBe(1)
    expect(tokenF1('a', '')).toBe(0)
    expect(tokenF1('red fox', 'fox')).toBeCloseTo(2 / 3)
    expect(tokenF1('fox fox', 'fox')).toBeCloseTo(2 / 3)
    expect(shellQuote("it's")).toBe(String.raw`'it'\''s'`)
  })

  it('scores tasks with no checks, points, or leaves as failed', async () => {
    const task = { id: 't', prompt: 'p', data: { checks: '[]', points: '[]', leaves: '[]', passScore: '0.5' } }
    const context: Partial<GradeInput['context']> = { task }
    const input: GradeInput = { context: context as GradeInput['context'], transcript: transcriptOf('t', 0, 'x') }
    const settings = { checkTimeoutMs: 1000 }
    expect(await gradeCheckTask(input, settings)).toEqual({ passed: false, score: 0 })
    expect(await gradeKeyPointTask(input)).toEqual({ passed: false, score: 0 })
    expect(await gradeLeafTask(input, settings)).toEqual({ passed: false, score: 0 })
    const bad: GradeInput = { ...input, context: { task: { id: 't', prompt: 'p', data: { checks: '{}' } } } as Partial<GradeInput['context']> as GradeInput['context'] }
    const bare: GradeInput = { ...input, context: { task: { id: 't', prompt: 'p' } } as Partial<GradeInput['context']> as GradeInput['context'] }
    expect(await gradeLeafTask(bare, settings)).toEqual({ passed: false, score: 0 })
    await expect(gradeCheckTask(bare, settings)).rejects.toMatchObject({ code: 'BENCH_SUITE_INVALID' })
    await expect(gradeCheckTask(bad, settings)).rejects.toMatchObject({ code: 'BENCH_SUITE_INVALID' })
  })

  it('refuses a row that does not match the format, without naming the directory', async () => {
    const directory = await datasetWith(fixture.format.file, [{ id: 'fx-1', repo: 'r' }])
    const suite = make({}, directory)
    const failure = await suite.loadTasks({ limit: undefined, signal }).then(() => new Error('loaded'), (error: unknown) => error as Error)
    expect(failure).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    expect(failure.message).not.toContain(directory)
  })
})

describe('bench plugin suiteOptions', () => {
  it('builds a factory suite from datasets and suiteOptions and runs it end to end', async () => {
    const directory = await datasetWith(sciAgentExamFormat.file, fixtures.find(entry => entry.format.suite === 'sci-agent-exam')?.rows ?? [])
    const importModule = async (specifier: string): Promise<unknown> => import(specifier)
    const h = await host({
      suites: [], withRunner: false,
      config: { suites: ['../src/suites/sci-agent-exam.ts'], datasets: { 'sci-agent-exam': directory }, suiteOptions: { 'sci-agent-exam': { revision: 'fixture-1' } } },
      plugin: { importModule: specifier => importModule(new URL(specifier, import.meta.url).href) },
    })
    expect((await h.ctx.bench.estimate({ suite: 'sci-agent-exam' })).estimateUsd).toBeCloseTo(0.04)
  })

  it('fails the load for options of an unknown suite, of a plain suite, and for a missing requirement', async () => {
    const importModule = (): Promise<unknown> => Promise.resolve({ default: twoTaskSuite() })
    const directory = await datasetWith('agentdojo.jsonl', [])
    await expect(host({ suites: [], config: { suites: ['m'], suiteOptions: { other: {} } }, plugin: { importModule } })).rejects.toThrow('names suite "other"')
    await expect(host({ suites: [], config: { suites: ['m'], suiteOptions: { 'two-task': {} } }, plugin: { importModule } })).rejects.toThrow('takes no suiteOptions')
    await expect(host({
      suites: [], config: { suites: ['m'], datasets: { agentdojo: directory } }, plugin: { importModule: () => Promise.resolve({ default: agentDojo }) },
    })).rejects.toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    const needsImage = (): Promise<unknown> => Promise.resolve({ default: agentDojo })
    await expect(host({
      suites: [], config: { suites: ['m'], datasets: { agentdojo: directory }, suiteOptions: { agentdojo: { revision: 'r' } } }, plugin: { importModule: needsImage },
    })).rejects.toMatchObject({ code: 'BENCH_REQUIREMENT_MISSING' })
  })
})
