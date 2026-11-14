/**
 * Hidden tests evaluated in the trusted grader process against fresh per-run random inputs.
 * @module @moonweaveai/dsh-experimental-workforce/probation-hidden-tests
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { ProbationError } from './probation-errors.ts'
import type { HIDDEN_ORACLE_IDS, ProbationRun, ProbationTask } from './probation-schema.ts'

/** Declared hidden test of a task. */
export type HiddenTestSpec = NonNullable<ProbationTask['hiddenTests']>[number]

/**
 * Starts one candidate child process with an IPC channel and no other stdio. A provider implements this
 * with its sandbox so the candidate stays confined; `spawnUnconfinedNode` is for development and tests only.
 * @param args - Node arguments; the child must run them with the task workspace as its filesystem root.
 * @param cwd - working directory, inside the evaluation workspace.
 * @returns the child, which the caller kills when finished.
 */
export type CandidateSpawner = (args: readonly string[], cwd: string) => ChildProcess

/**
 * Spawn Node directly on the host with an empty environment. This does not confine the candidate.
 * @param args - Node arguments.
 * @param cwd - working directory.
 * @returns child with an IPC channel.
 */
export const spawnUnconfinedNode: CandidateSpawner = (args, cwd) =>
  spawn(process.execPath, [...args], { cwd, env: {}, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })

/** Expected outcome of one call: either a thrown error or a JSON value. */
type Outcome = { readonly threw: true } | { readonly threw: false; readonly value: unknown }

interface Oracle {
  /** Draw the arguments of one call; every draw stays inside the task's stated behavior. */
  readonly generate: (draw: Draw) => unknown[]
  /** Reference behavior of the specified function. */
  readonly reference: (...args: never[]) => unknown
}

/** Deterministic stream of integers derived from the per-run nonce. */
type Draw = (bound: number) => number

const UNITS: ReadonlyArray<readonly [string, number]> = [['h', 3_600_000], ['m', 60_000], ['s', 1000]]

function parseDuration(text: string): number {
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/u.exec(text)
  if (text === '' || match === null) throw new Error('invalid duration')
  return UNITS.reduce((sum, [, factor], index) => sum + Number(match[index + 1] ?? 0) * factor, 0)
}

const oracles: Record<(typeof HIDDEN_ORACLE_IDS)[number], Oracle> = {
  'parse-duration': {
    generate: (draw) => {
      const kind = draw(8)
      if (kind === 0) return ['']
      if (kind <= 2) return [`${draw(100)}${['x', 'q', 'z', 'k'][draw(4)]}`]
      const chosen = UNITS.filter(() => draw(2) === 1)
      const segments = (chosen.length === 0 ? UNITS.slice(draw(3)).slice(0, 1) : chosen).map(([unit]) => `${draw(100)}${unit}`)
      return [kind >= 4 ? segments.join('') : `${segments.join('')}${draw(100)}${['x', 'q'][draw(2)]}`]
    },
    reference: parseDuration,
  },
  'paginate': {
    generate: draw => [Array.from({ length: draw(13) }, () => draw(1000)), 1 + draw(5), draw(6)],
    reference: (items: number[], size: number, page: number) => items.slice(page * size, (page + 1) * size),
  },
}

/** Child program: import the candidate export and answer one request at a time over IPC. */
const CHILD_SOURCE = `
const [href, name] = process.argv.slice(1)
const loaded = import(href).then(module => module[name], () => undefined)
process.on('disconnect', () => process.exit(1))
process.on('message', async ({ id, args }) => {
  const fn = await loaded
  let outcome
  try {
    outcome = { id, threw: false, value: fn(...args) }
  } catch {
    outcome = { id, threw: true }
  }
  process.send(outcome)
})
`

/**
 * Generate the calls of one run. The same nonce reproduces the same calls; the nonce is never given to a candidate.
 * @param oracle - oracle id named by the task.
 * @param nonce - per-run secret.
 * @param cases - number of calls.
 * @returns argument lists with their expected outcomes from the reference implementation.
 */
export function generateHiddenCases(
  oracle: HiddenTestSpec['oracle'], nonce: string, cases: number,
): Array<{ args: unknown[]; expected: Outcome }> {
  let counter = 0
  const draw: Draw = bound => createHash('sha256').update(`${nonce}:${counter++}`).digest().readUInt32BE(0) % bound
  const { generate, reference } = oracles[oracle]
  return Array.from({ length: cases }, () => {
    const args = generate(draw)
    try {
      return { args, expected: { threw: false, value: JSON.parse(JSON.stringify(reference(...args as never[]))) } }
    } catch {
      return { args, expected: { threw: true } }
    }
  })
}

/**
 * Run one hidden test: start the candidate in its own process, send it fresh random inputs, and compare its
 * raw replies with the oracle in this process. A reply passes only when it equals the oracle's output for an
 * input the candidate first received after it started, so forged messages pass only by solving the task.
 * Replies not addressed to the outstanding request are ignored, and a candidate that exits, hangs, or
 * answers wrongly fails the remaining calls instead of throwing.
 * @param spec - declared hidden test.
 * @param workspace - evaluation workspace directory; `spec.cwd` and `spec.module` resolve inside it.
 * @param spawnCandidate - confined candidate launcher.
 * @param signal - cancellation; the child is killed and awaited before returning.
 * @param nonce - per-run secret; omit to draw a random one. Callers that fix it make the inputs replayable.
 * @returns observation for the run record.
 * @throws ProbationError when the candidate process cannot be started.
 */
export async function runHiddenTests(
  spec: HiddenTestSpec, workspace: string, spawnCandidate: CandidateSpawner, signal: AbortSignal,
  nonce: string = randomBytes(16).toString('hex'),
): Promise<ProbationRun['hiddenTests'][string]> {
  const cwd = resolve(workspace, spec.cwd)
  const href = pathToFileURL(join(cwd, spec.module)).href
  let child: ChildProcess
  try {
    child = spawnCandidate(['--input-type=module', '-e', CHILD_SOURCE, href, spec.export], cwd)
  } catch (error) {
    throw new ProbationError('unavailable', 'Cannot start the hidden-test candidate process; restore its launcher.', { cause: error })
  }
  let exited = false
  let pending: { id: number; settle: (reply: Record<string, unknown> | undefined) => void } | undefined
  const stopped = new Promise<void>((settled) => {
    const finish = (): void => { exited = true; pending?.settle(undefined); settled() }
    child.once('exit', finish)
    child.once('error', finish)
  })
  child.on('message', (message) => {
    if (pending !== undefined && typeof message === 'object' && message !== null && Reflect.get(message, 'id') === pending.id) {
      const { settle } = pending
      pending = undefined
      settle(message as Record<string, unknown>)
    }
  })
  const stop = (): void => { child.kill('SIGKILL') }
  const timer = setTimeout(stop, spec.timeoutMs)
  signal.addEventListener('abort', stop, { once: true })
  const cases = generateHiddenCases(spec.oracle, nonce, spec.cases)
  let matched = 0
  try {
    for (const [id, item] of cases.entries()) {
      if (exited || signal.aborted) break
      const reply = await new Promise<Record<string, unknown> | undefined>((settle) => {
        pending = { id, settle }
        child.send({ id, args: item.args }, (error) => { if (error !== null) settle(undefined) })
      })
      if (reply !== undefined && sameOutcome(item.expected, reply)) matched += 1
    }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
    stop()
    await stopped
  }
  signal.throwIfAborted()
  return { nonce, cases: cases.length, matched }
}

function sameOutcome(expected: Outcome, reply: Record<string, unknown>): boolean {
  if (expected.threw) return reply.threw === true
  return reply.threw === false && isDeepStrictEqual(reply.value, expected.value)
}
