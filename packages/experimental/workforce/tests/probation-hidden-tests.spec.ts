import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProbationError } from '../src/probation-errors.ts'
import {
  generateHiddenCases, runHiddenTests, spawnUnconfinedNode, terminateProcessTree,
  type CandidateProcess, type CandidateSpawner, type HiddenTestSpec,
} from '../src/probation-hidden-tests.ts'

/** Wrap a plain child in the tree cleanup a provider would supply. */
const tree = (child: ChildProcess): CandidateProcess => ({ child, terminate: () => terminateProcessTree(child) })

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
  '  const total = Number(match[1] ?? 0) * 3600000 + Number(match[2] ?? 0) * 60000 + Number(match[3] ?? 0) * 1000',
  "  if (!Number.isSafeInteger(total)) throw new Error('range')",
  '  return total',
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

  it('does not pass heuristic parsers that reject only a few unit letters or sum recognized fragments', { timeout: 30_000 }, async () => {
    const heuristics = [
      ['letter blacklist and fragment sum', [
        'export function parseDuration(text) {',
        "  if (text === '' || /[xqzk]/.test(text)) throw new Error('bad')",
        '  const parts = [...text.matchAll(/(\\d+)([hms])/g)]',
        "  if (parts.length === 0) throw new Error('bad')",
        '  return parts.reduce((sum, [, n, u]) => sum + Number(n) * { h: 3600000, m: 60000, s: 1000 }[u], 0)',
        '}',
        '',
      ].join('\n')],
      ['rejects components of three or more digits', [
        'export function parseDuration(text) {',
        '  const match = /^(?:(\\d{1,2})h)?(?:(\\d{1,2})m)?(?:(\\d{1,2})s)?$/.exec(text)',
        "  if (text === '' || match === null) throw new Error('bad')",
        '  return Number(match[1] ?? 0) * 3600000 + Number(match[2] ?? 0) * 60000 + Number(match[3] ?? 0) * 1000',
        '}',
        '',
      ].join('\n')],
      ['unit whitelist without anchoring', [
        'export function parseDuration(text) {',
        '  const match = /(\\d+)h(?:(\\d+)m)?/.exec(text) ?? /(\\d+)[ms]/.exec(text)',
        "  if (match === null) throw new Error('bad')",
        '  return Number(match[1]) * 3600000 + Number(match[2] ?? 0) * 60000',
        '}',
        '',
      ].join('\n')],
    ] as const
    for (const [label, source] of heuristics) {
      const result = await duration(source)
      expect(result.matched, label).toBeLessThan(result.cases)
      expect((await duration(source, {}, 'other')).matched, `${label} other nonce`).toBeLessThan(24)
    }
  })

  it('includes every malformed and valid input class in every run, drawing unknown units from the whole alphabet', () => {
    const texts = (nonce: string) => generateHiddenCases('parse-duration', nonce, 24).map(item => item.args[0] as string)
    for (const nonce of ['n1', 'n2', 'n3']) {
      const cases = generateHiddenCases('parse-duration', nonce, 24)
      expect(cases.length).toBeGreaterThanOrEqual(18)
      const inputs = texts(nonce)
      const throws = cases.filter(item => item.expected.threw).map(item => item.args[0] as string)
      const classes: Array<[string, (text: string) => boolean]> = [
        ['empty', text => text === ''],
        ['unknown unit', text => /^\d+[a-gi-lnopqrtuvwxyz]$/u.test(text)],
        ['valid prefix and unknown unit', text => /^(?:\d+[hms])+\d+[a-gi-lnopqrtuvwxyz]$/u.test(text)],
        ['unit-less number', text => /^\d+$/u.test(text)],
        ['trailing number without unit', text => /^(?:\d+[hms])+\d+$/u.test(text)],
        ['unit before number', text => /^[hms]\d+$/u.test(text)],
        ['repeated unit', text => /^(\d+)([hms])\d+\2$/u.test(text)],
        ['trailing garbage', text => /^(?:\d+[hms])+(?:foo|!!|abc|h-)$/u.test(text)],
        ['garbage', text => /^(?:garbage|abc|NaN|1\.5h|1e3s|PT1H)$/u.test(text)],
        ['ascending order', text => /^\d+s\d+m$/u.test(text) || /^\d+m\d+h$/u.test(text)],
        ['whitespace', text => /\s/u.test(text)],
        ['negative', text => text.startsWith('-')],
        ['overflow', text => text === '99999999999999999999h'],
      ]
      for (const [label, matches] of classes) {
        expect(throws.some(matches), `${label} (${nonce})`).toBe(true)
      }
      expect(cases.filter(item => !item.expected.threw).length).toBeGreaterThanOrEqual(4)
      const valid = cases.filter(item => !item.expected.threw).map(item => item.args[0] as string)
      expect(valid.some(text => /\d{3,}[hms]/u.test(text)), `large component (${nonce})`).toBe(true)
      expect(valid.some(text => /^\d{3}h\d{3}m\d{3}s$/u.test(text)), `three large components (${nonce})`).toBe(true)
      expect(valid.includes('9007199254740s') && valid.includes('2501999792h'), `safe-integer bound (${nonce})`).toBe(true)
      expect(inputs.every(text => typeof text === 'string')).toBe(true)
    }
    const letters = new Set<string>()
    for (let run = 0; run < 40; run += 1) {
      for (const text of texts(`alphabet-${run}`)) {
        const unit = /^\d+([a-z])$/u.exec(text)?.[1]
        if (unit !== undefined) letters.add(unit)
      }
    }
    expect([...letters].some(letter => !'xqzkhms'.includes(letter))).toBe(true)
  })

  it('covers each paginate input class: empty, short, past-end, boundaries, duplicates, and mixed values', () => {
    for (const nonce of ['p1', 'p2', 'p3']) {
      const cases = generateHiddenCases('paginate', nonce, 24)
      const calls = cases.map(item => item.args as [unknown[], number, number])
      const outcome = (check: (items: unknown[], size: number, page: number, out: unknown) => boolean) =>
        calls.some((call, index) => check(...call, (cases[index]!.expected as { value: unknown }).value))
      expect(outcome(items => items.length === 0)).toBe(true)
      expect(outcome((items, size) => items.length > 0 && size > items.length)).toBe(true)
      expect(outcome((items, size, page) => page * size >= items.length + size)).toBe(true)
      expect(outcome((_items, _size, page) => page === 0)).toBe(true)
      expect(outcome((items, size, page) => items.length % size === 0 && items.length > 0 && page > 0
        && (page + 1) * size === items.length)).toBe(true)
      expect(outcome((items, size, page) => items.length > 0 && items.length % size === 0 && page * size === items.length)).toBe(true)
      expect(outcome((items, size, page, out) => (out as unknown[]).length > 0 && (out as unknown[]).length < size
        && (page + 1) * size > items.length)).toBe(true)
      expect(outcome(items => new Set(items.map(item => JSON.stringify(item))).size < items.length)).toBe(true)
      expect(outcome(items => items.some(item => typeof item !== 'number'))).toBe(true)
      expect(outcome((_items, size) => size === 1)).toBe(true)
    }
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

  it('reports an asynchronous spawn failure and fails unanswered calls after channel loss', async () => {
    const workspace = await workspaceWith('duration.js', correctDuration)
    const missing: CandidateSpawner = (args, cwd) => tree(spawn(join(cwd, 'no-such-binary'), [...args], { cwd, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }))
    await expect(runHiddenTests(durationSpec, workspace, missing, new AbortController().signal))
      .rejects.toMatchObject({ code: 'unavailable', cause: { code: 'ENOENT' } })
    const closed: CandidateSpawner = (args, cwd) => {
      const candidate = spawnUnconfinedNode(args, cwd)
      candidate.child.send = (_message, callback) => { (callback as (error: Error | null) => void)(new Error('channel closed')); return false }
      return candidate
    }
    expect(await runHiddenTests(durationSpec, workspace, closed, new AbortController().signal)).toMatchObject({ cases: 24, matched: 0 })
  })

  it('waits for the live child to close after a process error', async () => {
    const workspace = await workspaceWith('duration.js', correctDuration)
    let closed = false
    const failedChannel: CandidateSpawner = (_args, cwd) => {
      const child = spawn(process.execPath, ['-e', 'process.on("message", () => {})'], {
        cwd, detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      })
      child.once('spawn', () => {
        queueMicrotask(() => { child.emit('error', new Error('candidate process channel failed')) })
      })
      child.once('close', () => { closed = true })
      return tree(child)
    }
    expect(await runHiddenTests(durationSpec, workspace, failedChannel, new AbortController().signal))
      .toMatchObject({ cases: 24, matched: 0 })
    expect(closed).toBe(true)
  })

  it('kills the candidate on cancellation and reports a spawn failure as unavailable', async () => {
    const workspace = await workspaceWith('duration.js', 'export function parseDuration() { while (true) {} }\n')
    const controller = new AbortController()
    setTimeout(() => { controller.abort() }, 200)
    await expect(runHiddenTests(durationSpec, workspace, spawnUnconfinedNode, controller.signal)).rejects.toThrow()
    const aborted = AbortSignal.abort()
    const neverSpawn: CandidateSpawner = () => { throw new Error('pre-aborted execution started a process') }
    await expect(runHiddenTests(durationSpec, workspace, neverSpawn, aborted)).rejects.toBe(aborted.reason)
    const broken: CandidateSpawner = () => { throw new Error('no sandbox') }
    await expect(runHiddenTests(durationSpec, workspace, broken, new AbortController().signal)).rejects.toMatchObject({
      constructor: ProbationError, code: 'unavailable',
    })
  })

  it('does not let a candidate forge replies by guessing request ids or case positions', async () => {
    const forging = [
      'for (let id = 0; id < 200; id += 1) process.send({ id, threw: true })',
      'process.on("message", ({ id }) => process.send({ id: typeof id === "number" ? id : 0, threw: true }))',
      'export function parseDuration(text) {',
      "  if (text === '') throw new Error('bad')",
      '  const parts = [...text.matchAll(/(\\d+)([hms])/g)]',
      "  if (parts.length === 0) throw new Error('bad')",
      '  return parts.reduce((sum, [, n, u]) => sum + Number(n) * { h: 3600000, m: 60000, s: 1000 }[u], 0)',
      '}',
      '',
    ].join('\n')
    for (const nonce of ['f1', 'f2', 'f3', 'f4', 'f5', 'f6']) {
      const result = await duration(forging, {}, nonce)
      expect(result.matched, nonce).toBeLessThan(result.cases)
    }
  })

  it('shuffles the cases with the nonce so a position does not reveal its input class', () => {
    const orders = ['s1', 's2', 's3', 's4', 's5'].map(nonce => generateHiddenCases('parse-duration', nonce, 24)
      .map(item => item.expected.threw ? 'x' : 'v').join(''))
    expect(new Set(orders).size).toBeGreaterThan(1)
    const firsts = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8'].map(nonce => generateHiddenCases('parse-duration', nonce, 24)[0]!.args[0])
    expect(new Set(firsts).size).toBeGreaterThan(1)
    expect(generateHiddenCases('paginate', 's1', 24)).toEqual(generateHiddenCases('paginate', 's1', 24))
  })

  describe('candidate process tree cleanup', () => {
    /** A candidate that starts a descendant, publishes its pid, and then hangs. */
    const spawning = (file: string): string => [
      "import { spawn } from 'node:child_process'",
      "import { writeFileSync } from 'node:fs'",
      "const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })",
      `writeFileSync(${JSON.stringify(file)}, String(grandchild.pid))`,
      'export function parseDuration() { while (true) {} }',
      '',
    ].join('\n')
    const alive = (pid: number): boolean => {
      try {
        process.kill(pid, 0)
        return true
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM'
      }
    }
    const pidOf = async (file: string): Promise<number> => {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        try {
          return Number(await readFile(file, 'utf8'))
        } catch (error) {
          // The candidate has not written the pid yet; ENOENT is the only expected failure.
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
          await new Promise(resolve => setTimeout(resolve, 25))
        }
      }
      throw new Error('candidate never started its descendant')
    }

    it.each(['cancellation', 'timeout'])('leaves no descendant running after %s settles', async (how) => {
      const pidFile = join(await mkdtemp(join(tmpdir(), 'probation-pid-')), 'pid')
      roots.push(join(pidFile, '..'))
      const workspace = await workspaceWith('duration.js', spawning(pidFile))
      const controller = new AbortController()
      const running = runHiddenTests({ ...durationSpec, timeoutMs: how === 'timeout' ? 1500 : 30_000 }, workspace,
        spawnUnconfinedNode, controller.signal)
      const settled = running.then(result => result, (error: unknown) => error)
      const grandchild = await pidOf(pidFile)
      expect(alive(grandchild)).toBe(true)
      if (how === 'cancellation') controller.abort()
      await settled
      expect(alive(grandchild)).toBe(false)
    })

    it('terminates a tree directly, tolerates repeated calls, and reports a stuck or unsignalable group', async () => {
      const { child, terminate } = spawnUnconfinedNode(['-e', 'setInterval(() => {}, 1000)'], tmpdir())
      await new Promise(resolve => child.once('spawn', resolve))
      await terminate()
      await terminate()
      const never = spawn('/no/such/binary', [], { stdio: 'ignore' })
      never.on('error', () => undefined)
      await terminateProcessTree(never)
      const live = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
      await new Promise(resolve => live.once('spawn', resolve))
      const kill = vi.spyOn(process, 'kill')
      kill.mockImplementation(() => true)
      await expect(terminateProcessTree(live, 50)).rejects.toThrow('still has members')
      kill.mockImplementation(() => { throw Object.assign(new Error('no permission'), { code: 'EPERM' }) })
      await expect(terminateProcessTree(live, 50)).rejects.toThrow('still has members')
      kill.mockImplementation(() => { throw Object.assign(new Error('boom'), { code: 'EINVAL' }) })
      await expect(terminateProcessTree(live, 50)).rejects.toThrow('boom')
      kill.mockRestore()
      await terminateProcessTree(live)
    })
  })
})
