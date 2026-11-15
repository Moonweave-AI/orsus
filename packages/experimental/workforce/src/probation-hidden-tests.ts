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

/** A started candidate and the operation that removes everything it started. */
export interface CandidateProcess {
  /** Child with an IPC channel and no other stdio. */
  readonly child: ChildProcess
  /**
   * Kill the candidate and every process it started, and settle only after none of them remains.
   * Must be idempotent. Called once the run ends for any reason, including timeout and cancellation.
   */
  readonly terminate: () => Promise<void>
}

/**
 * Starts one candidate process tree. A provider implements this with its sandbox so the candidate stays
 * confined and so `terminate` covers every descendant; `spawnUnconfinedNode` is for development and tests only.
 * @param args - Node arguments; the child must run them with the task workspace as its filesystem root.
 * @param cwd - working directory, inside the evaluation workspace.
 * @returns the child and its tree cleanup.
 */
export type CandidateSpawner = (args: readonly string[], cwd: string) => CandidateProcess

/**
 * Kill a process group and wait until no member remains. The group id is the child's pid, so the child must
 * have been spawned `detached` (POSIX). A descendant that leaves the group with `setsid` is not covered;
 * only sandbox-level confinement covers that.
 * @param child - leader of its own process group.
 * @param timeoutMs - how long to wait for the group to disappear.
 * @throws Error when a signal other than "no such process" fails or members remain after `timeoutMs`.
 */
export async function terminateProcessTree(child: ChildProcess, timeoutMs = 5000): Promise<void> {
  const pid = child.pid
  if (pid === undefined) return
  const exists = (signal: 0 | 'SIGKILL'): boolean => {
    try {
      process.kill(-pid, signal)
      return true
    } catch (error) {
      // ESRCH: the group is gone. EPERM: it exists and is not signalable by this process, so it still exists.
      const code = Reflect.get(error as object, 'code')
      if (code === 'EPERM') return true
      if (code !== 'ESRCH') throw error
      return false
    }
  }
  exists('SIGKILL')
  const deadline = Date.now() + timeoutMs
  while (exists(0)) {
    if (Date.now() > deadline) throw new Error(`candidate process group ${pid} still has members`)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

/**
 * Spawn Node directly on the host in its own process group with an empty environment. This does not confine the candidate.
 * @param args - Node arguments.
 * @param cwd - working directory.
 * @returns child with an IPC channel and group-wide termination.
 */
export const spawnUnconfinedNode: CandidateSpawner = (args, cwd) => {
  const child = spawn(process.execPath, [...args], { cwd, env: {}, detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
  return { child, terminate: () => terminateProcessTree(child) }
}

/** Expected outcome of one call: either a thrown error or a JSON value. */
type Outcome = { readonly threw: true } | { readonly threw: false; readonly value: unknown }

/** Draws the arguments of one call from a named class of inputs. */
type InputClass = (draw: Draw) => unknown[]

interface Oracle {
  /** One generator per input class; every run includes each class at least once, then repeats random classes. */
  readonly classes: readonly InputClass[]
  /** Reference behavior of the specified function. */
  readonly reference: (...args: never[]) => unknown
}

/** Deterministic stream of integers derived from the per-run nonce. */
type Draw = (bound: number) => number

const UNITS: ReadonlyArray<readonly [string, number]> = [['h', 3_600_000], ['m', 60_000], ['s', 1000]]
const UNKNOWN_UNITS = [...'abcdefgijklnopqrtuvwxyz']

function parseDuration(text: string): number {
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/u.exec(text)
  if (text === '' || match === null) throw new Error('invalid duration')
  const total = UNITS.reduce((sum, [, factor], index) => sum + Number(match[index + 1] ?? 0) * factor, 0)
  if (!Number.isSafeInteger(total)) throw new Error('duration out of range')
  return total
}

/** A valid descending sequence of one to three segments, drawn from distinct units. */
function validDuration(draw: Draw): string {
  const chosen = UNITS.filter(() => draw(2) === 1)
  return (chosen.length === 0 ? UNITS.slice(draw(3)).slice(0, 1) : chosen).map(([unit]) => `${draw(100)}${unit}`).join('')
}

const oneOf = <T>(draw: Draw, values: readonly T[]): T => values[draw(values.length)] as T

const oracles: Record<(typeof HIDDEN_ORACLE_IDS)[number], Oracle> = {
  'parse-duration': {
    classes: [
      draw => [validDuration(draw)],
      draw => [`${draw(100)}h${draw(100)}m${draw(100)}s`],
      draw => [`${draw(100)}${oneOf(draw, ['h', 'm', 's'])}`],
      draw => [`00${draw(10)}${oneOf(draw, ['h', 'm', 's'])}`],
      () => [''],
      draw => [`${draw(100)}${oneOf(draw, UNKNOWN_UNITS)}`],
      draw => [`${validDuration(draw)}${draw(100)}${oneOf(draw, UNKNOWN_UNITS)}`],
      draw => [`${draw(1000)}`],
      draw => [`${validDuration(draw)}${draw(100)}`],
      draw => [`${oneOf(draw, ['h', 'm', 's'])}${draw(100)}`],
      (draw) => {
        const unit = oneOf(draw, ['h', 'm', 's'])
        return [`${draw(100)}${unit}${draw(100)}${unit}`]
      },
      draw => [`${validDuration(draw)}${oneOf(draw, ['foo', '!!', 'abc', 'h-'])}`],
      draw => [oneOf(draw, ['garbage', 'abc', 'NaN', '1.5h', '1e3s', 'PT1H'])],
      draw => [`${draw(100)}s${draw(100)}m`],
      draw => [`${draw(100)}m${draw(100)}h`],
      draw => [oneOf(draw, [' 1h', '1h ', '1h 30m', '\t5m', '5m\n', '1 h'])],
      draw => [`-${draw(100)}${oneOf(draw, ['h', 'm', 's'])}`],
      () => ['99999999999999999999h'],
      draw => [`${100 + draw(900_000)}${oneOf(draw, ['h', 'm', 's'])}`],
      draw => [`${100 + draw(900)}h${100 + draw(900)}m${100 + draw(900)}s`],
      draw => [`${1000 + draw(1_000_000_000)}${oneOf(draw, ['m', 's'])}`],
      () => [`${Math.floor(Number.MAX_SAFE_INTEGER / 3_600_000)}h`],
      () => ['9007199254740s'],
    ],
    reference: parseDuration,
  },
  'paginate': {
    classes: [
      draw => [Array.from({ length: draw(13) }, () => draw(1000)), 1 + draw(5), draw(6)],
      () => [[], 2, 0],
      draw => [[1, 2, 3].slice(0, 1 + draw(3)), 5 + draw(5), 0],
      draw => [Array.from({ length: 3 + draw(5) }, (_, index) => index), 2, 10 + draw(10)],
      draw => [Array.from({ length: 5 + draw(5) }, () => draw(1000)), 1 + draw(3), 0],
      (draw) => {
        const size = 2 + draw(3)
        const pages = 2 + draw(3)
        return [Array.from({ length: size * pages }, () => draw(1000)), size, pages - 1]
      },
      (draw) => {
        const size = 2 + draw(3)
        const pages = 2 + draw(3)
        return [Array.from({ length: size * pages }, () => draw(1000)), size, pages]
      },
      (draw) => {
        const size = 2 + draw(3)
        return [Array.from({ length: size * (1 + draw(3)) + 1 + draw(size - 1) }, () => draw(1000)), size, 1 + draw(3)]
      },
      draw => [Array.from({ length: 4 + draw(6) }, () => draw(3)), 1 + draw(3), draw(4)],
      draw => [Array.from({ length: 4 + draw(4) }, () => oneOf(draw, ['a', 'b', null, true, { k: draw(9) }, [draw(9)]])), 1 + draw(3), draw(3)],
      draw => [Array.from({ length: 1 + draw(6) }, () => draw(1000)), 1, draw(8)],
    ],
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
 * @param cases - minimum number of calls; a run always includes one call per input class of the oracle.
 * @returns argument lists in nonce-shuffled order with their expected outcomes from the reference implementation.
 */
export function generateHiddenCases(
  oracle: HiddenTestSpec['oracle'], nonce: string, cases: number,
): Array<{ args: unknown[]; expected: Outcome }> {
  let counter = 0
  const draw: Draw = bound => createHash('sha256').update(`${nonce}:${counter++}`).digest().readUInt32BE(0) % bound
  const { classes, reference } = oracles[oracle]
  const generated = Array.from<unknown, { args: unknown[]; expected: Outcome }>({ length: Math.max(cases, classes.length) }, (_, index) => {
    const args = (index < classes.length ? classes[index] as InputClass : oneOf(draw, classes))(draw)
    try {
      return { args, expected: { threw: false, value: JSON.parse(JSON.stringify(reference(...args as never[]))) } }
    } catch {
      return { args, expected: { threw: true } }
    }
  })
  // Fisher-Yates with the nonce stream: position must not reveal the input class.
  for (let end = generated.length - 1; end > 0; end -= 1) {
    const swap = draw(end + 1)
    const held = generated[end] as (typeof generated)[number]
    generated[end] = generated[swap] as (typeof generated)[number]
    generated[swap] = held
  }
  return generated
}

/**
 * Run one hidden test: start the candidate in its own process, send it fresh random inputs, and compare its
 * raw replies with the oracle in this process. A reply passes only when it equals the oracle's output for an
 * input the candidate first received after it started, so forged messages pass only by solving the task.
 * Replies not addressed to the outstanding request are ignored. Once started, a candidate that exits,
 * hangs, or answers wrongly fails the unanswered calls.
 * @param spec - declared hidden test.
 * @param workspace - evaluation workspace directory; `spec.cwd` and `spec.module` resolve inside it.
 * @param spawnCandidate - confined candidate launcher.
 * @param signal - cancellation; the whole candidate process tree is terminated and awaited before returning.
 * @param nonce - per-run secret; omit to draw a random one. Callers that fix it make the inputs replayable.
 * @returns observation for the run record.
 * @throws ProbationError when the candidate process cannot be started.
 */
export async function runHiddenTests(
  spec: HiddenTestSpec, workspace: string, spawnCandidate: CandidateSpawner, signal: AbortSignal,
  nonce: string = randomBytes(16).toString('hex'),
): Promise<ProbationRun['hiddenTests'][string]> {
  signal.throwIfAborted()
  const cwd = resolve(workspace, spec.cwd)
  const href = pathToFileURL(join(cwd, spec.module)).href
  const cases = generateHiddenCases(spec.oracle, nonce, spec.cases)
  let candidate: CandidateProcess
  try {
    candidate = spawnCandidate(['--input-type=module', '-e', CHILD_SOURCE, href, spec.export], cwd)
  } catch (error) {
    throw new ProbationError('unavailable', 'Cannot start the hidden-test candidate process; restore its launcher.', { cause: error })
  }
  const { child, terminate } = candidate
  let disconnected = false
  let spawnFailure: Error | undefined
  let pending: { id: string; settle: (reply: Record<string, unknown> | undefined) => void } | undefined
  const disconnect = (): void => {
    disconnected = true
    pending?.settle(undefined)
    pending = undefined
  }
  let spawned = false
  child.once('spawn', () => { spawned = true })
  child.on('error', (error) => {
    if (!spawned) spawnFailure = error
    disconnect()
  })
  child.once('disconnect', disconnect)
  const stopped = new Promise<void>((resolve) => {
    child.once('close', () => {
      disconnect()
      resolve()
    })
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
  let matched = 0
  try {
    signal.throwIfAborted()
    for (const [index, item] of cases.entries()) {
      if (disconnected || signal.aborted) break
      // Unguessable per-call token: a candidate cannot reply before it receives the call.
      const id = createHash('sha256').update(`${nonce}:request:${index}`).digest('hex')
      const reply = await new Promise<Record<string, unknown> | undefined>((settle) => {
        pending = { id, settle }
        child.send({ id, args: item.args }, (error) => { if (error !== null) disconnect() })
      })
      if (reply !== undefined && sameOutcome(item.expected, reply)) matched += 1
    }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
    stop()
    await Promise.all([terminate(), stopped])
  }
  signal.throwIfAborted()
  if (spawnFailure !== undefined) {
    throw new ProbationError('unavailable', 'Cannot start the hidden-test candidate process; restore its launcher.', {
      cause: spawnFailure,
    })
  }
  return { nonce, cases: cases.length, matched }
}

function sameOutcome(expected: Outcome, reply: Record<string, unknown>): boolean {
  if (expected.threw) return reply.threw === true
  return reply.threw === false && isDeepStrictEqual(reply.value, expected.value)
}
