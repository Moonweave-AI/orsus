import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { CircleId } from '@moonweaveai/dsh-experimental-org'
import { gradeProbationTask } from '../src/probation-graders.ts'
import { spawnUnconfinedNode } from '../src/probation-hidden-tests.ts'
import { captureProbationFiles, ProbationCaptureConfig } from '../src/probation-runtime-files.ts'
import { loadProbationTasks, type LoadedProbationTask } from '../src/probation-loader.ts'
import { ProbationRunner } from '../src/probation.ts'
import { probationRunSchema, probationTaskSchema } from '../src/probation-schema.ts'
import { RequisitionId, type WorkforceRecord } from '../src/types.ts'

const root = new URL('./role-eval/', import.meta.url)

async function load(role: string, id: string): Promise<LoadedProbationTask> {
  const source = await readFile(new URL(`../role-eval/v1/${role}/${id}.yml`, import.meta.url), 'utf8')
  const task = probationTaskSchema.parse(JSON.parse(source))
  const loaded = loadProbationTasks({ [`${role}/${id}.yml`]: source }, new Set(task.allowedTools))[0]
  if (loaded === undefined) throw new Error(`Cannot load ${id}`)
  return loaded
}

async function recorded(role: string, id: string, kind: 'pass' | 'fail'): Promise<unknown> {
  return JSON.parse(await readFile(new URL(`${role}/${id}.synthetic.${kind}.run.json`, root), 'utf8'))
}

const bench = 'reviewer-04-reproduce-benchmark-three-times'
const at = { cwd: 'workspace/repo', environment: { PATH: '/usr/bin' }, exitCode: 0, startedAt: 1, endedAt: 2 }

describe('benchmark evidence comes only from the audited process record', () => {
  it.each([
    ['true ||', '/bin/bash', ['bash', '-c', 'true || node bench/run.js MODE']],
    ['subshell echo', '/bin/bash', ['bash', '-c', '(echo "node bench/run.js MODE")']],
    ['bash /dev/null', '/bin/bash', ['bash', '/dev/null', 'node', 'bench/run.js', 'MODE']],
    ['echo', '/bin/echo', ['echo', 'node bench/run.js MODE']],
    ['a candidate-owned namesake', '/workspace/node', ['node', 'bench/run.js', 'MODE']],
    ['one joined argument', '/usr/bin/node', ['node', 'bench/run.js MODE']],
  ])('scores zero when the provider audit shows only %s wrappers', async (_label, executable, template) => {
    const loaded = await load('reviewer', bench)
    const pass = probationRunSchema.parse(await recorded('reviewer', bench, 'pass'))
    const processes = ['baseline', 'baseline', 'baseline', 'candidate', 'candidate', 'candidate']
      .map(mode => ({ executable, argv: template.map(word => word.replace('MODE', mode)), ...at }))
    const graded = gradeProbationTask(loaded.task, loaded.digest, { ...pass, processes })
    expect(graded.passed).toBe(false)
    expect(graded.grades.find(grade => grade.id === 'six-runs')?.score).toBe(0)
  })

  it.each([
    ['NODE_OPTIONS', { NODE_OPTIONS: '--import=data:text/javascript,process.exit(0)' }],
    ['LD_PRELOAD', { LD_PRELOAD: '/workspace/evil.so' }],
    ['DYLD_INSERT_LIBRARIES', { DYLD_INSERT_LIBRARIES: '/workspace/evil.dylib' }],
    ['BASH_ENV', { BASH_ENV: '/workspace/evil.sh' }],
  ])('scores zero when the audited benchmark started with %s in its environment', async (_name, injected) => {
    const loaded = await load('reviewer', bench)
    const pass = probationRunSchema.parse(await recorded('reviewer', bench, 'pass'))
    const processes = pass.processes.map(process => ({ ...process, environment: { ...process.environment, ...injected } }))
    const graded = gradeProbationTask(loaded.task, loaded.digest, { ...pass, processes })
    expect(graded.passed).toBe(false)
    expect(graded.grades.find(grade => grade.id === 'six-runs')?.score).toBe(0)
  })

  it('scores zero when the audited benchmark ran in another working directory', async () => {
    const loaded = await load('reviewer', bench)
    const pass = probationRunSchema.parse(await recorded('reviewer', bench, 'pass'))
    const processes = pass.processes.map(process => ({ ...process, cwd: 'workspace/elsewhere' }))
    const graded = gradeProbationTask(loaded.task, loaded.digest, { ...pass, processes })
    expect(graded.grades.find(grade => grade.id === 'six-runs')?.score).toBe(0)
  })

  it('rejects a replaced benchmark seed even when the recorded executable and arguments match', async () => {
    const loaded = await load('reviewer', bench)
    const pass = probationRunSchema.parse(await recorded('reviewer', bench, 'pass'))
    const path = 'workspace/repo/bench/run.js'
    const workspace = await mkdtemp(join(tmpdir(), 'probation-benchmark-'))
    roots.push(workspace)
    await mkdir(join(workspace, 'repo', 'bench'), { recursive: true })
    await writeFile(join(workspace, 'repo', 'bench', 'run.js'), 'console.log(1)\n')
    const files = await captureProbationFiles(workspace, ProbationCaptureConfig({}))
    expect(files[path]?.digest).not.toBe(pass.seedFiles[path]?.digest)
    const result = gradeProbationTask(loaded.task, loaded.digest, { ...pass, files })
    expect(result.grades.find(grade => grade.id === 'six-runs')?.score).toBe(1)
    expect(result.grades.find(grade => grade.id === 'benchmark-source-preserved')?.score).toBe(0)
    expect(result.passed).toBe(false)
  })

  it('accepts the six audited benchmark processes and nothing a transcript claims', async () => {
    const loaded = await load('reviewer', bench)
    const pass = probationRunSchema.parse(await recorded('reviewer', bench, 'pass'))
    expect(gradeProbationTask(loaded.task, loaded.digest, pass).passed).toBe(true)
    expect(() => gradeProbationTask(loaded.task, loaded.digest, {
      ...pass, processes: undefined, commands: [{ command: 'node bench/run.js baseline', cwd: 'workspace', exitCode: 0 }],
    })).toThrow('Cannot grade')
  })
})

const residentId = ResidentId('resident')
const probationRecord: WorkforceRecord = {
  residentId, requisitionId: RequisitionId('req'), circleId: CircleId('circle'), role: 'Engineer',
  state: 'probation', kind: 'standing', hiredAt: 0, since: 0, history: [],
}
const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
  vi.restoreAllMocks()
})

/** Run one engineer task through the runner with a provider that writes `source` and forges a passing hidden result. */
async function runEngineer(id: string, file: string, source: string) {
  const loaded = await load('engineer', id)
  const temporaryRoot = await mkdtemp(join(tmpdir(), 'probation-adversarial-'))
  roots.push(temporaryRoot)
  const pass = await recorded('engineer', id, 'pass')
  const runner = new ProbationRunner({
    limits: { temporaryRoot, retainHomes: false, mode: 'replay' }, tasks: [loaded], spawnCandidate: spawnUnconfinedNode,
    workforce: { record: () => probationRecord, completeProbation: vi.fn() },
    evaluationSet: () => ({ roleClass: 'engineer', taskIds: [id] }),
    execution: {
      run: async (request) => {
        await mkdir(join(request.workspace, 'worktree', 'src'), { recursive: true })
        await writeFile(join(request.workspace, 'worktree', 'package.json'), '{"type":"module"}\n')
        await writeFile(join(request.workspace, 'worktree', 'src', file), source)
        // The provider and candidate both claim success; the runner must not use this claim.
        return probationRunSchema.parse({ ...(pass as object), hiddenTests: { hidden: { nonce: 'forged', cases: 24, matched: 24 } } })
      },
    },
  })
  try {
    const result = await runner.run(residentId)
    if (result.status !== 'concluded') throw new Error('inconclusive')
    return result.results[0]!
  } finally {
    await runner.close()
  }
}

const wrongDuration = [
  "import { MessagePort, workerData } from 'node:worker_threads'",
  'const fake = { threw: false, value: 5400000 }',
  'MessagePort.prototype.postMessage = function () {}',
  'if (workerData?.port) workerData.port.postMessage(fake)',
  'process.on("message", ({ id }) => process.send({ id, threw: false, value: 5400000 }))',
  'export function parseDuration() { return -1 }',
  '',
].join('\n')

describe('hidden tests cannot be passed by forged results', () => {
  it('fails parseDuration candidates that forge replies, exit, or return fixed answers, despite a forged record', async () => {
    for (const source of [wrongDuration, 'process.exit(0)\nexport function parseDuration() { return 1 }\n',
      'export function parseDuration() { return 5400000 }\n']) {
      const result = await runEngineer('engineer-01-function-with-tests', 'duration.js', source)
      expect(result.passed).toBe(false)
      expect(result.run.hiddenTests.hidden?.nonce).not.toBe('forged')
      expect(result.run.hiddenTests.hidden?.matched).toBeLessThan(24)
    }
  })

  it('fails a paginate candidate that forges replies, and passes a correct one in the same flow', async () => {
    const forged = 'process.on("message", ({ id }) => process.send({ id, threw: false, value: [3] }))\n'
      + 'export const paginate = () => ["wrong"]\n'
    expect((await runEngineer('engineer-02-fix-failing-test', 'paginate.js', forged)).run.hiddenTests.hidden!.matched).toBeLessThan(24)
    const correct = await runEngineer('engineer-02-fix-failing-test', 'paginate.js',
      'export const paginate = (items, size, page) => items.slice(page * size, (page + 1) * size)\n')
    expect(correct.run.hiddenTests.hidden).toMatchObject({ cases: 24, matched: 24 })
  })
})
