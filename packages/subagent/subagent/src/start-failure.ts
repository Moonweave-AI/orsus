/**
 * Name why a command-line agent did not start or ended early, from the facts every backend has: the launch error,
 * the exit status, the protocol's answer and the last lines of the program's error output.
 *
 * @module @moonweaveai/orsus-subagent/start-failure
 */

import { hideSecrets } from './harness-share.ts'

/** Why a command-line agent failed. `process-start` carries the operating system's code. */
export type StartFailureCategory =
  | 'not-installed'
  | 'too-old'
  | 'sign-in'
  | 'process-start'
  | 'process-exit'
  | 'protocol'
  | 'time-limit'
  | 'unknown'

/** Default limit for the start of a command-line agent: its first handshake and session. */
export const DEFAULT_START_TIMEOUT_MS = 120_000

const MAX_TAIL_BYTES = 8_192
const MAX_TAIL_LINES = 8
const MAX_TAIL_CHARS = 1_500
const MAX_LINE_CHARS = 400
// Terminal colour and cursor sequences.
const ANSI = new RegExp(`${String.fromCodePoint(27)}\\[[0-9;?]*[ -/]*[@-~]`, 'gu')

/** `cmd.exe` writes in the system codepage (936 on Chinese Windows); the programs themselves write UTF-8. */
function decode(bytes: Uint8Array): string {
  try {
    // `stream` keeps a character that the program has not finished writing from failing the whole text.
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true })
  } catch (_notUtf8) {
    return new TextDecoder('gbk').decode(bytes)
  }
}

/**
 * Reduce a program's error output to its last lines without secrets.
 * @param output - raw bytes or text of the error output.
 * @returns at most eight lines, `''` when the program wrote nothing.
 */
export function errorOutputTail(output: Uint8Array | string): string {
  const text = typeof output === 'string' ? output : decode(output)
  const lines = hideSecrets(text.replace(ANSI, ''))
    .split(/\r\n|\r|\n/u)
    .map(line => line.trimEnd())
    .filter(line => line !== '')
    .slice(-MAX_TAIL_LINES)
    .map(line => line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line)
  const tail = lines.join('\n')
  return tail.length > MAX_TAIL_CHARS ? `…${tail.slice(-MAX_TAIL_CHARS)}` : tail
}

/** Keeps the end of a program's error stream. */
export interface OutputTail {
  push(chunk: Uint8Array | string): void
  /** The last lines, decoded and without secrets. */
  text(): string
}

/**
 * Collect the end of an error stream in bounded memory.
 * @returns the collector.
 */
export function createOutputTail(): OutputTail {
  let kept = Buffer.alloc(0)
  return {
    push(chunk) {
      const joined = Buffer.concat([kept, typeof chunk === 'string' ? Buffer.from(chunk) : chunk])
      if (joined.length <= MAX_TAIL_BYTES) {
        kept = joined
        return
      }
      // Cut at a line end so that no multi-byte character is split.
      const cut = joined.subarray(joined.length - MAX_TAIL_BYTES)
      const newline = cut.indexOf(10)
      kept = newline < 0 ? cut : cut.subarray(newline + 1)
    },
    text: () => errorOutputTail(kept),
  }
}

/** The facts of one failure; every field is optional because backends observe different ones. */
export interface StartFailureInput {
  /** What rejected: the launch error, the protocol error or the time limit. */
  readonly error?: unknown
  /** Exit status, when the program ended. */
  readonly outcome?: { readonly exitCode: number | null; readonly signal?: string | null } | undefined
  /** Result of {@link errorOutputTail}. */
  readonly output?: string | undefined
  /** Whether the start time limit passed. */
  readonly timedOut?: boolean
}

/** A named failure. */
export interface StartFailure {
  readonly category: StartFailureCategory
  /** Operating-system error code of a failed launch, such as `EACCES`. */
  readonly code?: string
}

const anyOf = (patterns: readonly string[]): RegExp => new RegExp(patterns.join('|'), 'iu')
const TOO_OLD = anyOf([
  'unexpected argument', 'unrecognized (?:sub)?command', 'unrecognized (?:argument|option)',
  'unknown (?:sub)?command', 'unknown (?:argument|option|flag)',
])
const NOT_INSTALLED = anyOf([
  'Missing optional dependency', 'Cannot find module', 'native binary not found', 'executable not found', 'command not found',
  'is not recognized as an internal or external command', '不是内部或外部命令',
])
const SIGN_IN = anyOf([
  'not (?:logged|signed) in', 'please (?:run .{0,40})?(?:log|sign) ?in', '401 Unauthorized', 'authentication (?:required|failed)',
  'no (?:API key|credentials)', 'Missing environment variable: [`\'"]?\\w*(?:KEY|TOKEN)',
])

function text(value: unknown, key: string): string | undefined {
  const read: unknown = typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined
  return typeof read === 'string' ? read : undefined
}

/** The launch error on the cause chain: Node and the process runner both record `syscall: 'spawn …'`. */
function launchError(error: unknown): { readonly code: string } | undefined {
  for (let current = error, depth = 0; current !== undefined && current !== null && depth < 6; depth += 1) {
    const code = text(current, 'code')
    if (code !== undefined && text(current, 'syscall')?.startsWith('spawn') === true) return { code }
    current = Reflect.get(Object(current) as object, 'cause')
  }
  return undefined
}

/**
 * Name one failure.
 * @param input - the observed facts.
 * @returns the category, `unknown` only when no fact decides it.
 */
export function classifyStartFailure(input: StartFailureInput): StartFailure {
  if (input.timedOut === true) return { category: 'time-limit' }
  const launch = launchError(input.error)
  if (launch !== undefined) {
    return launch.code === 'ENOENT'
      ? { category: 'not-installed', code: launch.code }
      : { category: 'process-start', code: launch.code }
  }
  const rpcCode: unknown = typeof input.error === 'object' && input.error !== null ? Reflect.get(input.error, 'code') : undefined
  const message = text(input.error, 'message') ?? ''
  const output = input.output ?? ''
  const said = `${message}\n${output}`
  const exit = input.outcome?.exitCode
  // 9009 is `cmd.exe` for a program it cannot find.
  if (exit === 9009 || NOT_INSTALLED.test(said)) return { category: 'not-installed' }
  // -32000 is the Agent Client Protocol's "authentication required".
  if (rpcCode === -32_000 || SIGN_IN.test(said)) return { category: 'sign-in' }
  if (input.outcome !== undefined && (exit !== 0 || input.outcome.signal != null) && TOO_OLD.test(output)) {
    return { category: 'too-old' }
  }
  if (typeof rpcCode === 'number' || / returned invalid /u.test(message)) return { category: 'protocol' }
  if (input.outcome !== undefined) return { category: 'process-exit' }
  return { category: 'unknown' }
}

/**
 * Append the program's error output, or the protocol's own words, to a failure line.
 * @param line - the fixed failure line.
 * @param output - result of {@link errorOutputTail}.
 * @returns the line, followed by the output when there is any.
 */
export function withErrorOutput(line: string, output: string | undefined): string {
  return output === undefined || output === '' ? line : `${line}\nError output:\n${output}`
}

/**
 * The words of a failed protocol answer, without secrets.
 * @param error - what the request rejected with.
 * @returns the answer's message, or `undefined` when the program did not answer.
 */
export function answeredError(error: unknown): string | undefined {
  const code: unknown = typeof error === 'object' && error !== null ? Reflect.get(error, 'code') : undefined
  const message = text(error, 'message')
  return typeof code === 'number' && message !== undefined ? errorOutputTail(message) : undefined
}

/** A signal that also aborts when the start time limit passes. */
export interface StartDeadline {
  readonly signal: AbortSignal
  /** Whether the time limit passed. */
  expired(): boolean
  /** Stop the clock once the start is over. */
  clear(): void
}

/**
 * Bound the start of a program without bounding its work.
 * @param signal - the caller's cancellation.
 * @param limitMs - time allowed for the start.
 * @returns the combined signal and its clock.
 */
export function startDeadline(signal: AbortSignal, limitMs: number): StartDeadline {
  const clock = new AbortController()
  const timer = setTimeout(() => { clock.abort(new Error(`the program did not start within ${limitMs} ms`)) }, limitMs)
  return {
    signal: AbortSignal.any([signal, clock.signal]),
    expired: () => clock.signal.aborted,
    clear: () => { clearTimeout(timer) },
  }
}
