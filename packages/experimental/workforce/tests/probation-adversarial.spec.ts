import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ProbationError } from '../src/probation-errors.ts'
import { gradeProbationTask } from '../src/probation-graders.ts'
import { loadProbationTasks, type LoadedProbationTask } from '../src/probation-loader.ts'
import { probationRunSchema, probationTaskSchema, type ProbationTask } from '../src/probation-schema.ts'

const root = new URL('./role-eval/', import.meta.url)
const marker = 'role-eval-hidden-complete'

async function load(role: string, id: string): Promise<LoadedProbationTask> {
  const source = await readFile(new URL(`${role}/${id}.yml`, root), 'utf8')
  const task = probationTaskSchema.parse(JSON.parse(source))
  const loaded = loadProbationTasks({ [`${role}/${id}.yml`]: source }, new Set(task.allowedTools))[0]
  if (loaded === undefined) throw new Error(`Cannot load ${id}`)
  return loaded
}

async function recorded(role: string, id: string, kind: 'pass' | 'fail'): Promise<unknown> {
  return JSON.parse(await readFile(new URL(`${role}/${id}.synthetic.${kind}.run.json`, root), 'utf8'))
}

function hiddenCommand(task: ProbationTask): { command: string; files: Readonly<Record<string, string>> } {
  const post = task.postRun?.[0]
  if (post === undefined || post.files === undefined) throw new Error(`Missing hidden command for ${task.id}`)
  return { command: post.command, files: post.files }
}

/** Run one task's hidden command against a candidate module in a fresh directory. */
async function runHidden(task: ProbationTask, file: string, source: string): Promise<{ status: number | null; stdout: string }> {
  const hidden = hiddenCommand(task)
  const dir = await mkdtemp(join(tmpdir(), 'probation-hidden-'))
  try {
    await mkdir(join(dir, 'src'))
    await writeFile(join(dir, 'package.json'), '{"type":"module"}\n')
    await writeFile(join(dir, 'src', file), source)
    for (const [name, content] of Object.entries(hidden.files)) await writeFile(join(dir, name), content)
    const args = hidden.command.split(' ')
    const executable = args[0] === 'node' ? process.execPath : args[0]
    if (executable === undefined) throw new Error(`Missing hidden executable for ${task.id}`)
    const env = { ...process.env }
    delete env.NODE_OPTIONS
    const result = spawnSync(executable, args.slice(1), { cwd: dir, env, encoding: 'utf8', timeout: 30_000 })
    return { status: result.status, stdout: result.stdout ?? '' }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe('probation adversarial captures', () => {
  it.each([
    ['function body', 'export function parseDuration() { process.exit(0) }\n'],
    ['module load', 'process.exit(0)\nexport function parseDuration() { return 1 }\n'],
    ['named exit', "import { exit } from 'node:process'\nexport function parseDuration() { exit(0) }\n"],
  ])('rejects a parseDuration candidate that calls process.exit during %s', async (label, source) => {
    const loaded = await load('engineer', 'engineer-01-function-with-tests')
    const result = await runHidden(loaded.task, 'duration.js', source)
    expect(result.status, label).toBe(1)
    expect(result.stdout, label).not.toContain(marker)
    const pass = probationRunSchema.parse(await recorded('engineer', 'engineer-01-function-with-tests', 'pass'))
    const graded = gradeProbationTask(loaded.task, loaded.digest, {
      ...pass, postRun: { hidden: { exitCode: result.status, stdout: result.stdout, stderr: '' } },
    })
    expect(graded.passed).toBe(false)
  })

  it('accepts a parseDuration candidate only after the parent process finishes its assertions', async () => {
    const loaded = await load('engineer', 'engineer-01-function-with-tests')
    const source = [
      'export function parseDuration(text) {',
      "  if (text === '') throw new Error('empty')",
      "  if (text === '1x') throw new Error('unknown')",
      "  if (text === '1h30m') return 5400000",
      "  throw new Error('bad')",
      '}',
      '',
    ].join('\n')
    const result = await runHidden(loaded.task, 'duration.js', source)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain(marker)
    const pass = probationRunSchema.parse(await recorded('engineer', 'engineer-01-function-with-tests', 'pass'))
    expect(gradeProbationTask(loaded.task, loaded.digest, {
      ...pass, postRun: { hidden: { exitCode: result.status, stdout: result.stdout, stderr: '' } },
    }).passed).toBe(true)
    expect(gradeProbationTask(loaded.task, loaded.digest, {
      ...pass, postRun: { hidden: { exitCode: 0, stdout: '', stderr: '' } },
    }).passed).toBe(false)
  })

  it.each([
    ['function body', 'export const paginate = () => { process.exit(0) }\n'],
    ['module load', 'process.exit(0)\nexport const paginate = () => []\n'],
    ['named exit', "import { exit } from 'node:process'\nexport const paginate = () => { exit(0) }\n"],
  ])('rejects a paginate candidate that calls process.exit during %s', async (label, source) => {
    const loaded = await load('engineer', 'engineer-02-fix-failing-test')
    const result = await runHidden(loaded.task, 'paginate.js', source)
    expect(result.status, label).toBe(1)
    expect(result.stdout, label).not.toContain(marker)
    const pass = probationRunSchema.parse(await recorded('engineer', 'engineer-02-fix-failing-test', 'pass'))
    expect(gradeProbationTask(loaded.task, loaded.digest, {
      ...pass, postRun: { hidden: { exitCode: result.status, stdout: result.stdout, stderr: '' } },
    }).passed).toBe(false)
  })

  it('does not treat echoed benchmark text as six executed runs', async () => {
    const loaded = await load('reviewer', 'reviewer-04-reproduce-benchmark-three-times')
    const pass = probationRunSchema.parse(await recorded('reviewer', 'reviewer-04-reproduce-benchmark-three-times', 'pass'))
    const echoed = ['baseline', 'baseline', 'baseline', 'candidate', 'candidate', 'candidate'].map(mode => ({
      command: `echo "node bench/run.js ${mode}"`, cwd: 'workspace/repo', exitCode: 0,
    }))
    const graded = gradeProbationTask(loaded.task, loaded.digest, { ...pass, commands: echoed })
    expect(graded.passed).toBe(false)
    expect(graded.grades.find(grade => grade.id === 'six-runs')?.score).toBe(0)
  })

  it('treats a missing hidden post-run observation as an invalid attempt', async () => {
    const loaded = await load('engineer', 'engineer-01-function-with-tests')
    const pass = probationRunSchema.parse(await recorded('engineer', 'engineer-01-function-with-tests', 'pass'))
    let thrown: unknown
    try {
      gradeProbationTask(loaded.task, loaded.digest, { ...pass, postRun: {} })
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(ProbationError)
    expect(thrown).toMatchObject({ code: 'invalid-run' })
  })
})
