/** One-shot commands inside an environment world. @module */

import type { SubprocessRuntime } from '@moonweaveai/dsh-subprocess'
import type { Clock } from '@moonweaveai/dsh-util-time'
import { ComputerEnvironmentError } from './errors.ts'

/** Result of a command that exited. */
export interface CommandOutput {
  /** Process exit code; a signal-terminated process reports -1. */
  readonly exitCode: number
  /** Standard output. */
  readonly stdout: Buffer
  /** Last characters of standard error, for diagnostics. */
  readonly stderr: string
}

/** Resource bounds of one command. */
export interface CommandLimits {
  /** Milliseconds before the command is terminated. */
  readonly timeoutMs: number
  /** Largest standard output accepted, in bytes. */
  readonly maxOutputBytes: number
  /** Milliseconds a terminated process may take to exit. */
  readonly graceMs: number
}

const MAX_DIAGNOSTIC_CHARS = 200

/**
 * Run one command to completion inside the environment.
 * @param runtime - process service of the environment.
 * @param cwd - working directory inside the environment.
 * @param argv - program and arguments; nothing is interpolated into a shell.
 * @param env - extra environment variables.
 * @param limits - timeout and output bounds.
 * @param clock - clock owning the timeout.
 * @param signal - cancels the command.
 * @returns the exit code and output; a nonzero exit code is a result, not a failure.
 * @throws ComputerEnvironmentError `COMPUTER_ENV_COMMAND` when the command times out, overflows, or cannot be observed.
 */
export async function runCommand(
  runtime: Pick<SubprocessRuntime, 'spawn'>,
  cwd: string,
  argv: readonly string[],
  env: Readonly<Record<string, string>>,
  limits: CommandLimits,
  clock: Clock,
  signal: AbortSignal,
): Promise<CommandOutput> {
  signal.throwIfAborted()
  const [program = ''] = argv
  const handle = runtime.spawn({ argv: [...argv], cwd, env: { ...env }, graceMs: limits.graceMs, signal, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' } })
  handle.stdin?.end()
  const chunks: Buffer[] = []
  let bytes = 0
  const flags = { overflow: false, timedOut: false }
  let diagnostic = ''
  handle.stdout?.on('data', (chunk: Buffer) => {
    bytes += chunk.length
    if (bytes > limits.maxOutputBytes) {
      flags.overflow = true
      handle.terminate()
      return
    }
    chunks.push(chunk)
  })
  handle.stderr?.on('data', (chunk: Buffer) => { diagnostic = (diagnostic + chunk.toString('utf8')).slice(-MAX_DIAGNOSTIC_CHARS) })
  const timer = clock.setTimeout(() => { flags.timedOut = true; handle.terminate() }, limits.timeoutMs)
  try {
    const outcome = await handle.done
    if (flags.timedOut) throw new ComputerEnvironmentError(`${program} did not finish within ${limits.timeoutMs} ms.`, 'COMPUTER_ENV_COMMAND')
    if (flags.overflow) throw new ComputerEnvironmentError(`${program} produced more than ${limits.maxOutputBytes} bytes of output.`, 'COMPUTER_ENV_COMMAND')
    return { exitCode: outcome.exitCode ?? -1, stdout: Buffer.concat(chunks), stderr: diagnostic.trim() }
  } catch (error) {
    if (error instanceof ComputerEnvironmentError) throw error
    signal.throwIfAborted()
    throw new ComputerEnvironmentError(`${program} could not be observed inside the environment.`, 'COMPUTER_ENV_COMMAND', { cause: error })
  } finally {
    clock.clearTimeout(timer)
  }
}

/**
 * Run a command that must succeed.
 * @param args - the arguments of {@link runCommand}.
 * @returns the output of a command that exited with code 0.
 * @throws ComputerEnvironmentError `COMPUTER_ENV_COMMAND` on a nonzero exit code, with the diagnostic text.
 */
export async function runChecked(...args: Parameters<typeof runCommand>): Promise<CommandOutput> {
  const output = await runCommand(...args)
  if (output.exitCode !== 0) {
    throw new ComputerEnvironmentError(
      `${args[2][0] as string} failed with exit code ${output.exitCode}${output.stderr === '' ? '' : `: ${output.stderr}`}`, 'COMPUTER_ENV_COMMAND',
    )
  }
  return output
}

/**
 * Wait on a clock.
 * @param clock - clock owning the timer.
 * @param ms - milliseconds to wait.
 * @param signal - cancels the wait.
 * @returns resolution after the wait; rejects with the signal's reason when cancelled first.
 */
export function sleep(clock: Clock, ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = clock.setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve() }, ms)
    const onAbort = (): void => { clock.clearTimeout(timer); reject(signal.reason as Error) }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}
