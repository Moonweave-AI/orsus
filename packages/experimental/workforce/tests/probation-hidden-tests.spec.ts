import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ProbationError } from '../src/probation-errors.ts'
import {
  generateHiddenCases, runHiddenTests, spawnUnconfinedNode, type CandidateSpawner, type HiddenTestSpec,
} from '../src/probation-hidden-tests.ts'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

const durationSpec: HiddenTestSpec = { name: 'hidden', oracle: 'parse-duration', cwd: 'worktree', module: 'src/duration.js',
  export: 'parseDuration', cases: 24, timeoutMs: 10_000 }
const paginateSpec: HiddenTestSpec = { ...durationSpec, oracle: 'paginate', module: 'src/paginate.js', export: 'paginate' }

/** Write one candidate module into a fresh workspace and return the workspace directory. */
async function workspaceWith(file: string, source: string): Promise<string> {
  const workspace = await mkdtemp(join(tmpdir(), 'probation-hidden-'))
  roots.push(workspace)
  await mkdir(join(workspace, 'worktree', 'src'), { recursive: true })
  await writeFile(join(workspace, 'worktree', 'package.json'), '{"type":"module"}\n')
  await writeFile(join(workspace, 'worktree', 'src', file), source)
  return workspace
}

async function duration(source: string, patch: Partial<HiddenTestSpec> = {}, nonce?: string) {
  return runHiddenTests({ ...durationSpec, ...patch }, await workspaceWith('duration.js', source), spawnUnconfinedNode,
    new AbortController().signal, nonce)
}

const correctDuration = [
  'export function parseDuration(text) {',
  '  const match = /^(?:(\\d+)h)?(?:(\\d+)m)?(?:(\\d+)s)?$/.exec(text)',
  "  if (text === '' || match === null) throw new Error('bad')",
  '  return Number(match[1] ?? 0) * 3600000 + Number(match[2] ?? 0) * 60000 + Number(match[3] ?? 0) * 1000',
  '}',
  '',
].join('\n')

describe('hidden tests evaluated in the trusted process', () => {
  it('passes a correct implementation of each oracle', async () => {
    expect(await duration(correctDuration)).toMatchObject({ cases: 24, matched: 24 })
    const workspace = await workspaceWith('paginate.js',
      'export const paginate = (items, size, page) => items.slice(page * size, (page + 1) * size)\n')
    expect(await runHiddenTests(paginateSpec, workspace, spawnUnconfinedNode, new AbortController().signal))
      .toMatchObject({ cases: 24, matched: 24 })
  })

  it('fails the seeded off-by-one and a missing export without throwing', async () => {
    const workspace = await workspaceWith('paginate.js',
      'export const paginate = (items, size, page) => items.slice(page * size, (page + 1) * size - 1)\n')
    const buggy = await runHiddenTests(paginateSpec, workspace, spawnUnconfinedNode, new AbortController().signal)
    expect(buggy.matched).toBeLessThan(buggy.cases)
    expect((await duration('export const other = 1\n')).matched).toBeLessThan(24)
    expect((await duration('throw new Error("load")\n')).matched).toBeLessThan(24)
  })

  it.each([
    ['function body', 'export function parseDuration() { process.exit(0) }\n'],
    ['module load', 'process.exit(0)\nexport function parseDuration() { return 1 }\n'],
    ['named exit', "import { exit } from 'node:process'\nexport function parseDuration() { exit(0) }\n"],
  ])('does not pass a candidate that exits the process during %s', async (_label, source) => {
    const result = await duration(source)
    expect(result.matched).toBeLessThan(result.cases)
  })

  it('does not pass a candidate that never answers, and reports it without throwing', async () => {
    const result = await duration('export function parseDuration() { while (true) {} }\n', { timeoutMs: 300 })
    expect(result.matched).toBeLessThan(result.cases)
  })

  it('does not pass the MessagePort.prototype.postMessage and workerData forgery that fooled the in-worker check', async () => {
    const forged = [
      "import { MessagePort, workerData } from 'node:worker_threads'",
      'const fake = { threw: false, value: 5400000 }',
      'const original = MessagePort.prototype.postMessage',
      'MessagePort.prototype.postMessage = function () { return original.call(this, fake) }',
      'if (workerData?.port) workerData.port.postMessage(fake)',
      'for (let id = 0; id < 64; id += 1) process.send({ id, threw: false, value: 5400000 })',
      'process.on("message", ({ id }) => process.send({ id, threw: false, value: 5400000 }))',
      'export function parseDuration() { return -1 }',
      '',
    ].join('\n')
    const result = await duration(forged)
    expect(result.matched).toBeLessThan(result.cases)
    expect(result.matched).toBeLessThan(result.cases / 2)
  })

  it('does not pass a candidate that answers every call with a fabricated success frame', async () => {
    const paginate = await workspaceWith('paginate.js', [
      'process.on("message", ({ id }) => process.send({ id, threw: false, value: [] }))',
      'export const paginate = () => ["wrong"]',
      '',
    ].join('\n'))
    const result = await runHiddenTests(paginateSpec, paginate, spawnUnconfinedNode, new AbortController().signal)
    expect(result.matched).toBeLessThan(result.cases)
  })

  it('draws fresh inputs per run, so answers recorded from one run do not pass the next', async () => {
    const recorded = generateHiddenCases('parse-duration', 'run-a', 24)
    const table = recorded.map(item => [item.args[0], item.expected])
    const replay = [
      `const table = new Map(${JSON.stringify(table)})`,
      'export function parseDuration(text) {',
      '  const expected = table.get(text)',
      "  if (expected === undefined || expected.threw) throw new Error('unknown')",
      '  return expected.value',
      '}',
      '',
    ].join('\n')
    expect(await duration(replay, {}, 'run-a')).toMatchObject({ matched: 24 })
    const next = await duration(replay, {}, 'run-b')
    expect(next.matched).toBeLessThan(next.cases)
    const a = await duration(correctDuration)
    const b = await duration(correctDuration)
    expect(a.nonce).not.toBe(b.nonce)
    expect(generateHiddenCases('parse-duration', a.nonce, 24)).not.toEqual(generateHiddenCases('parse-duration', b.nonce, 24))
  })

  it('generates reproducible oracle cases that cover values and errors within the stated behavior', () => {
    const cases = generateHiddenCases('parse-duration', 'sample', 200)
    expect(generateHiddenCases('parse-duration', 'sample', 200)).toEqual(cases)
    expect(cases.some(item => item.expected.threw)).toBe(true)
    expect(cases.some(item => !item.expected.threw)).toBe(true)
    const values = new Map(cases.map(item => [item.args[0], item.expected]))
    expect(values.get('')).toEqual({ threw: true })
    for (const [text, expected] of values) {
      if (typeof text === 'string' && /[xqzk]/u.test(text)) expect(expected).toEqual({ threw: true })
    }
    expect(generateHiddenCases('paginate', 'sample', 5).every(item => Array.isArray(item.args[0]))).toBe(true)
  })

  it('fails the remaining calls when the candidate cannot be started or its channel rejects a request', async () => {
    const workspace = await workspaceWith('duration.js', correctDuration)
    const missing: CandidateSpawner = (args, cwd) => spawn(join(cwd, 'no-such-binary'), [...args], { cwd, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
    expect(await runHiddenTests(durationSpec, workspace, missing, new AbortController().signal)).toMatchObject({ cases: 24, matched: 0 })
    const closed: CandidateSpawner = (args, cwd) => {
      const child = spawnUnconfinedNode(args, cwd)
      child.send = (_message, callback) => { (callback as (error: Error | null) => void)(new Error('channel closed')); return false }
      return child
    }
    expect(await runHiddenTests(durationSpec, workspace, closed, new AbortController().signal)).toMatchObject({ cases: 24, matched: 0 })
  })

  it('kills the candidate on cancellation and reports a spawn failure as unavailable', async () => {
    const workspace = await workspaceWith('duration.js', 'export function parseDuration() { while (true) {} }\n')
    const controller = new AbortController()
    setTimeout(() => { controller.abort() }, 200)
    await expect(runHiddenTests(durationSpec, workspace, spawnUnconfinedNode, controller.signal)).rejects.toThrow()
    const aborted = AbortSignal.abort()
    await expect(runHiddenTests(durationSpec, workspace, spawnUnconfinedNode, aborted)).rejects.toThrow()
    const broken: CandidateSpawner = () => { throw new Error('no sandbox') }
    await expect(runHiddenTests(durationSpec, workspace, broken, new AbortController().signal)).rejects.toMatchObject({
      constructor: ProbationError, code: 'unavailable',
    })
  })
})
