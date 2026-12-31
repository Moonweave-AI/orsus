/**
 * Name why a command-line agent did not start or ended early, from the facts every backend has: the launch error,
 * the exit status, the protocol's answer and the last lines of the program's error output.
 *
 * @module @moonweaveai/orsus-subagent/start-failure
 */

import { hideSecrets } from './harness-share.ts'

/** Why a command-line agent failed. `process-start` carries the operating system's code when reported. */
export type StartFailureCategory =
  | 'not-installed'
  | 'too-old'
  | 'sign-in'
  | 'proxy'
  | 'process-start'
  | 'process-exit'
  | 'transport'
  | 'protocol'
  | 'time-limit'
  | 'script-blocked'
  | 'wsl-only'
  | 'other'

/** Default limit for the start of a command-line agent: its first handshake and session. */
export const DEFAULT_START_TIMEOUT_MS = 120_000

const MAX_TAIL_BYTES = 8_192
const MAX_TAIL_LINES = 8
const MAX_TAIL_CHARS = 1_500
const MAX_LINE_CHARS = 400
// Terminal colour, cursor and title sequences.
const ESC = String.fromCodePoint(27)
const ANSI = new RegExp(`${ESC}(?:\\[[0-9;?]*[ -/]*[@-~]|\\][^${ESC}\u0007]*(?:\u0007|${ESC}\\\\))`, 'gu')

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

/** Exit status reported by a child process. */
export interface ProcessExitOutcome {
  readonly exitCode: number | null
  readonly signal?: string | null | undefined
}

/** The facts of one failure; every field is optional because backends observe different ones. */
export interface StartFailureInput {
  /** What rejected: the launch error, the protocol error or the time limit. */
  readonly error?: unknown
  /** Exit status, when the program ended. */
  readonly outcome?: ProcessExitOutcome | undefined
  /** Result of {@link errorOutputTail}. */
  readonly output?: string | undefined
  /** Whether the start time limit passed. */
  readonly timedOut?: boolean
  /**
   * `run` once the program had begun the task: what it wrote then can be the task's own output, so it names no cause.
   * Default `start`.
   */
  readonly phase?: 'start' | 'run'
}

/** A named failure. */
export interface StartFailure {
  readonly category: StartFailureCategory
  /** Operating-system error code of a failed launch, such as `EACCES`. */
  readonly code?: string
}

const anyOf = (patterns: readonly string[]): RegExp => new RegExp(patterns.join('|'), 'iu')
const TOO_OLD = anyOf([
  'unexpected argument', 'unrecognized (?:sub)?command', 'unrecognized (?:argument|option|flag)',
  'unknown (?:sub)?command', 'unknown (?:argument|option|flag)', 'flag provided but not defined',
  'no such option', 'unsupported version', 'minimum required version',
])
const NOT_INSTALLED = anyOf([
  'Missing optional dependency', 'Cannot find module', 'native (?:CLI )?binary (?:for [\\w-]+ )?not found',
  'executable not found', 'command not found', 'is not recognized as an internal or external command',
  '不是内部或外部命令', '找不到命令', '系统找不到指定的(?:路径|文件)',
  'Windows Subsystem for Linux has no installed distributions',
])
const SIGN_IN = anyOf([
  'not (?:logged|signed) in', 'please (?:run .{0,40})?(?:log|sign) ?in', '401 Unauthorized', '\\bHTTP 401\\b',
  'authentication (?:required|failed|error)', '\\bunauthenticated\\b', 'login required',
  'no (?:API key|credentials)', 'invalid[_ -]?api[_ -]?key', 'api key (?:is )?(?:missing|invalid|expired)',
  'Missing environment variable: [`\'"]?\\w*(?:KEY|TOKEN)', '"loggedIn"\\s*:\\s*false',
  '尚未登录', '未登录', '请先登录',
])
const PROXY_FAILURE = anyOf([
  '\\bProxyError\\b', '\\bUND_ERR_PROXY\\b', '\\bERR_PROXY_CONNECTION_FAILED\\b',
  '\\b407 Proxy Authentication\\b', 'proxy authentication required',
  'tunneling socket could not be established', '\\bSOCKS(?:4|5)?\\b[^\\n]{0,80}(?:fail|refused|error|unreachable|reset)',
  '\\b(?:proxy|HTTPS?_PROXY|ALL_PROXY)\\b[^\\n]{0,120}\\b(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EHOSTUNREACH|invalid|failed|error)\\b',
  '\\b(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH)\\b[^\\n]{0,120}(?:127\\.0\\.0\\.1:(?:789[0-9]|108[0-9]|8080|8888|9090)|198\\.18\\.\\d+\\.\\d+|\\b(?:HTTPS?_PROXY|ALL_PROXY|proxy)\\b)',
  '代理(?:服务器)?(?:连接失败|拒绝连接|错误|不可用)',
])
const SCRIPT_BLOCKED = anyOf([
  'running scripts is disabled on this system', 'is not digitally signed\\. You cannot run this script',
  'PSSecurityException', '禁止运行脚本', '未对文件[^\\n]*进行数字签名',
])
// The next three read only the message of Orsus's own protocol client, never what the program wrote.
const TIME_LIMIT = anyOf([
  'did not start within \\d+ ms', 'start time limit passed', 'startup timed out',
])
const PROTOCOL_FAILURE = anyOf([
  'app-server (?:returned|request referenced) ', ' returned invalid ', 'invalid json', 'unexpected token', 'unsupported protocol', 'schema validation',
  'did not create an ephemeral thread', 'published without a session id',
])
const TRANSPORT_FAILURE = anyOf([
  'stream closed', 'closed stdout', 'closed before', 'process exited before', 'not ready for writing',
  'connection closed', 'broken pipe', '\\bEPIPE\\b', '\\bECONNRESET\\b', 'socket hang up', '\\bdisconnected\\b',
])
const TRANSPORT_CODES: ReadonlySet<string> = new Set(['EPIPE', 'ECONNRESET', 'EOF', 'ERR_STREAM_PREMATURE_CLOSE', 'ERR_STREAM_DESTROYED'])
/** JSON-RPC parse error, invalid request, unknown method and invalid parameters: the two sides disagree on the protocol. */
const PROTOCOL_CODES: ReadonlySet<number> = new Set([-32_700, -32_600, -32_601, -32_602])
const SPAWN_OS_CODES: ReadonlySet<string> = new Set([
  'ENOENT', 'EACCES', 'EPERM', 'EISDIR', 'ENOTDIR', 'ELOOP', 'ENOEXEC', 'EFTYPE', 'EMFILE', 'ENFILE', 'E2BIG', 'ENOMEM',
])

function text(value: unknown, key: string): string | undefined {
  const read: unknown = typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined
  return typeof read === 'string' ? read : undefined
}

/** The launch error on the cause chain from `child_process` or the managed subprocess runner. */
function launchError(error: unknown): { readonly category: 'not-installed' | 'process-start'; readonly code?: string } | undefined {
  for (let current = error, depth = 0; current !== undefined && current !== null && depth < 6; depth += 1) {
    const code = text(current, 'code')
    const syscall = text(current, 'syscall')
    const message = text(current, 'message') ?? ''
    if (code !== undefined && (syscall?.startsWith('spawn') === true || /^spawn\b/iu.test(message) || SPAWN_OS_CODES.has(code))) {
      return { category: code === 'ENOENT' ? 'not-installed' : 'process-start', code }
    }
    if (code === undefined && /^spawn\b/iu.test(message)) {
      return { category: /\bENOENT\b/u.test(message) ? 'not-installed' : 'process-start' }
    }
    current = Reflect.get(Object(current) as object, 'cause')
  }
  return undefined
}

/**
 * Classify one startup or early-exit failure by the facts that decide it; `other` when none does.
 * @param input - the observed facts.
 * @returns the failure category and optional OS error code.
 */
export function classifyStartFailure(input: StartFailureInput): StartFailure {
  const message = text(input.error, 'message') ?? ''
  if (input.timedOut === true || TIME_LIMIT.test(message)) return { category: 'time-limit' }
  const launch = launchError(input.error)
  if (launch !== undefined) return launch
  const rpcCode: unknown = typeof input.error === 'object' && input.error !== null ? Reflect.get(input.error, 'code') : undefined
  // -32000 is the Agent Client Protocol's "authentication required".
  if (rpcCode === -32_000) return { category: 'sign-in' }
  const cause = input.phase === 'run' ? undefined : startCause(`${message}\n${input.output ?? ''}`, input.outcome)
  if (cause !== undefined) return { category: cause }
  if (typeof rpcCode === 'number') return { category: PROTOCOL_CODES.has(rpcCode) ? 'protocol' : 'other' }
  if (PROTOCOL_FAILURE.test(message)) return { category: 'protocol' }
  if (input.outcome !== undefined) return { category: 'process-exit' }
  if (TRANSPORT_FAILURE.test(message) || (typeof rpcCode === 'string' && TRANSPORT_CODES.has(rpcCode))) {
    return { category: 'transport' }
  }
  return { category: 'other' }
}

/** What the words and exit status of a program that did not start say about the reason. */
function startCause(said: string, outcome: ProcessExitOutcome | undefined): StartFailureCategory | undefined {
  const exit = outcome?.exitCode
  // 9009 is `cmd.exe` and 127 is POSIX shell for a program that cannot be found.
  if (exit === 9009 || exit === 127 || NOT_INSTALLED.test(said)) return 'not-installed'
  if (SCRIPT_BLOCKED.test(said)) return 'script-blocked'
  if (SIGN_IN.test(said)) return 'sign-in'
  if (PROXY_FAILURE.test(said)) return 'proxy'
  const failed = outcome === undefined || exit !== 0 || outcome.signal != null
  return failed && TOO_OLD.test(said) ? 'too-old' : undefined
}

/**
 * Wait for a child's exit status and last error output after its protocol pipes close or fail, without
 * `child.waitForExit`, which belongs to disposal. On Windows the exit status arrives after the pipes close.
 * @param child - subprocess handle owning `done` and optional `stderr`.
 * @param graceMs - maximum wait in milliseconds before classification proceeds.
 * @returns observed exit status when the child exited within `graceMs`, otherwise `undefined`.
 */
export async function awaitProcessFacts(
  child: {
    readonly done: Promise<ProcessExitOutcome>
    readonly stderr?: NodeJS.ReadableStream | null | undefined
  },
  graceMs = 250,
): Promise<ProcessExitOutcome | undefined> {
  const budgetMs = Math.min(Math.max(Math.ceil(graceMs), 1), 2_000)
  let timer: ReturnType<typeof setTimeout> | undefined
  const outcome = await Promise.race([
    child.done.then(
      value => value,
      () => undefined,
    ),
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => { resolve(undefined) }, budgetMs)
    }),
  ])
  if (timer !== undefined) clearTimeout(timer)
  const stderr = child.stderr
  if (outcome !== undefined && stderr !== undefined && stderr !== null) {
    const readable = stderr as NodeJS.ReadableStream & { readonly readableEnded?: boolean }
    if (readable.readableEnded !== true) {
      await new Promise<void>((resolve) => {
        const events = ['end', 'close', 'error'] as const
        const finish = (): void => {
          clearTimeout(drainTimer)
          for (const event of events) readable.off(event, finish)
          resolve()
        }
        const drainTimer = setTimeout(finish, 80)
        for (const event of events) readable.on(event, finish)
      })
    }
    await new Promise<void>((resolve) => { setImmediate(resolve) })
  }
  return outcome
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
 * @returns the answer's message with the explanation some programs add to it, or `undefined` when the program did not answer.
 */
export function answeredError(error: unknown): string | undefined {
  const code: unknown = typeof error === 'object' && error !== null ? Reflect.get(error, 'code') : undefined
  const message = text(error, 'message')
  if (typeof code !== 'number' || message === undefined) return undefined
  const explained = text(Reflect.get(Object(error), 'data'), 'message')
  return errorOutputTail(explained === undefined || explained === message ? message : `${message}\n${explained}`)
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
