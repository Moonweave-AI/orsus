/**
 * {@link NativeChannel} over one spawned JSONL helper process.
 * @module @moonweaveai/orsus-cua/drivers/helper-channel
 */

import { PassThrough } from 'node:stream'
import type { SubprocessRuntime, SubprocessSpawnSpec } from '@moonweaveai/orsus-subprocess'
import type { NativeChannel } from '../native-client.ts'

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
  const stdout = child.stdout ?? new PassThrough()
  child.stderr?.resume()
  const done = child.done.then(() => undefined)
  return {
    stdin,
    stdout,
    done,
    close() {
      stdin.end()
      child.terminate()
    },
    async waitForClose() {
      await child.waitForExit()
    },
  }
}
