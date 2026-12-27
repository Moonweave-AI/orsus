/**
 * {@link NativeChannel} over one spawned JSONL helper process.
 * @module @moonweaveai/orsus-cua/drivers/helper-channel
 */

import { PassThrough } from 'node:stream'
import type { SubprocessRuntime, SubprocessSpawnSpec } from '@moonweaveai/orsus-subprocess'
import type { NativeChannel } from '../native-client.ts'

/** Last characters of the helper's error output quoted when it ends without answering. */
const STDERR_KEPT = 600

/**
 * Spawn a helper with piped stdio and expose it as a channel. Closing ends stdin and terminates the child.
 * @param subprocess - spawner owning the child's lifetime.
 * @param spawn - helper argv, working directory, environment, and termination grace.
 * @returns channel over the child's stdin and stdout.
 */
export function spawnHelperChannel(
  subprocess: Pick<SubprocessRuntime, 'spawn'>,
  spawn: Omit<SubprocessSpawnSpec, 'stdio'>,
): NativeChannel {
  const child = subprocess.spawn({ ...spawn, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' } })
  const stdin = child.stdin ?? new PassThrough()
  const output = child.stdout ?? new PassThrough()
  const stdout = new PassThrough()
  let answered = false
  let closed = false
  let diagnostics = ''
  output.on('data', (chunk: Buffer) => {
    answered = true
    if (!stdout.destroyed) stdout.write(chunk)
  })
  output.on('error', (error: Error) => { stdout.destroy(error) })
  child.stderr?.on('data', (chunk: Buffer) => { diagnostics = (diagnostics + chunk.toString('utf8')).slice(-STDERR_KEPT) })
  // A helper that ends without one reply never ran its program; say so instead of only closing the connection.
  const report = (ending: string): void => {
    if (answered || closed) return
    const detail = diagnostics.trim()
    stdout.write(`${JSON.stringify({ type: 'fatal', error: {
      code: 'HELPER_BLOCKED',
      message: `The Computer Use helper ${spawn.argv[0] ?? ''} ${ending} before answering${detail === '' ? '' : `: ${detail}`}. No permission is missing. Check that it is installed and that system policy or security software allows it to run.`,
    } })}\n`)
  }
  const done = child.done.then(
    (result) => {
      if (result.exitCode !== 0) report(`ended with exit code ${String(result.exitCode)}`)
    },
    (error: unknown) => {
      report('could not be started')
      throw error
    },
  )
  // The stream ends after the exit has been judged, so a reason reaches the reader before the end does.
  const end = (): void => { stdout.end() }
  output.on('end', () => { void done.then(end, end) })
  return {
    stdin,
    stdout,
    done,
    close() {
      closed = true
      stdin.end()
      child.terminate()
    },
    async waitForClose() {
      await child.waitForExit()
    },
  }
}
