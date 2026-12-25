/** Runs the fixed macOS system programs that decode copied Apple News bytes. */
import { execFile } from 'node:child_process'
import { AppleNewsCacheError } from './apple-news-cache-types.ts'
import type { AppleNewsNativeLimits } from './apple-news-native-provider.ts'

/**
 * How long a killed program may take to end. macOS can keep a killed process in its exiting state for minutes, for
 * example while it still checks the program's signature, so the caller must not wait for the end itself.
 */
const KILLED_EXIT_WAIT_MS = 1_000

/**
 * Run one system program on supplied bytes and return what it prints.
 * @param program - absolute path of a program that macOS ships.
 * @param args - fixed arguments; never text from a store.
 * @param input - bytes for standard input.
 * @param maxBytes - largest accepted output.
 * @param signal - cancellation and time limit; the program is killed when it aborts.
 * @returns the program's standard output.
 * @throws the reason of the signal after an abort, at most one second later even when the killed process has not
 * ended; otherwise the failure of the program, or that of its input when the program itself reported none.
 */
export function runAppleNewsTool(program: string, args: readonly string[], input: string | Uint8Array, maxBytes: number,
  signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    let failure: Error | undefined
    let inputFailure: Error | undefined
    let output = ''
    let killedWait: NodeJS.Timeout | undefined
    const cancelled = () => {
      reject(signal.reason instanceof Error ? signal.reason : new Error('Apple News decoder cancelled'))
    }
    const onAbort = () => { killedWait = setTimeout(cancelled, KILLED_EXIT_WAIT_MS) }
    const child = execFile(program, [...args], {
      cwd: '/', env: { LANG: 'C' }, maxBuffer: maxBytes, encoding: 'utf8', signal, killSignal: 'SIGKILL',
    }, (error, stdout) => { failure = error ?? undefined; output = stdout })
    // A program that ends before it read everything also breaks the input pipe; its own exit says more.
    child.stdin?.on('error', (error) => { inputFailure = error })
    child.stdin?.end(input)
    child.once('close', () => {
      clearTimeout(killedWait)
      signal.removeEventListener('abort', onAbort)
      const reason = failure ?? inputFailure
      if (signal.aborted) cancelled()
      else if (reason === undefined) resolve(output)
      else reject(reason)
    })
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Decode copied store bytes with a fixed script for the Foundation classes that macOS ships.
 * @param script - fixed JavaScript for Automation source that prints JSON.
 * @param input - bytes for the script's standard input.
 * @param limits - output size and time limit.
 * @param signal - decoder cancellation.
 * @param read - checks the printed value and gives it its type.
 * @returns the checked value.
 * @throws AppleNewsCacheError `failed` when the decoder was cancelled or did not answer in time, which says nothing
 * about the store; `invalid-store` when the store cannot be decoded.
 */
export async function decodeAppleNewsStore<T>(script: string, input: string | Uint8Array, limits: AppleNewsNativeLimits,
  signal: AbortSignal, read: (value: unknown) => T): Promise<T> {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(limits.timeoutMs)])
  try {
    return read(JSON.parse(await runAppleNewsTool('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], input, limits.maxBytes, bounded)))
  } catch (error) {
    throw new AppleNewsCacheError(bounded.aborted ? 'failed' : 'invalid-store', { cause: error })
  }
}
