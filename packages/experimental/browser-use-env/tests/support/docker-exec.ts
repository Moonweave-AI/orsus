/**
 * Test-only process runtime that runs argv inside a labelled container through `docker exec -i`. It stands in for an
 * environment's execution world where no helper image is available. Ending the Docker client does not stop a process
 * that ignores end of input, so terminating Chromium also asks the container to stop it.
 */
import { spawn, spawnSync } from 'node:child_process'
import type { SubprocessHandle, SubprocessOutcome, SubprocessRuntime, SubprocessSpawnSpec } from '@moonweaveai/cantilune-subprocess'

/** Label put on every container the e2e creates. */
export const E2E_LABEL = 'cantilune.s2-1-e2e'

/**
 * Run the Docker CLI synchronously.
 * @param args - CLI arguments.
 * @returns standard output.
 * @throws Error with the CLI's standard error on a non-zero exit.
 */
export function docker(...args: string[]): string {
  const result = spawnSync('docker', args, { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`docker ${args[0]} failed: ${result.stderr}`)
  return result.stdout
}

/**
 * Write a file inside a running container through `docker exec -i`, which works on a read-only root's tmpfs where
 * `docker cp` does not.
 * @param container - container name.
 * @param path - absolute file path inside the container.
 * @param content - file content.
 * @param user - user that writes the file; the container's own user when absent.
 */
export function dockerWriteFile(container: string, path: string, content: string, user?: string): void {
  const result = spawnSync('docker', ['exec', '-i', ...user === undefined ? [] : ['-u', user], container, 'sh', '-c', 'cat > "$1"', 'sh', path], { input: content, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`docker exec failed to write ${path}: ${result.stderr}`)
}

/** Whether a Docker engine answers. */
export function dockerAvailable(): boolean {
  return spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { encoding: 'utf8' }).status === 0
}

/**
 * Build a runtime over one container.
 * @param container - container name.
 * @param remoteStop - command line run in the container when a process of the given argv is terminated, or undefined
 * when ending the Docker client is enough.
 * @returns the runtime.
 */
export function dockerExecRuntime(
  container: string, remoteStop: (argv: readonly string[]) => readonly string[] | undefined,
): SubprocessRuntime {
  const spawnExec = (spec: SubprocessSpawnSpec): SubprocessHandle => {
    const env = Object.entries(spec.env ?? {}).flatMap(([key, value]) => (value === undefined ? [] : ['-e', `${key}=${value}`]))
    const child = spawn('docker', ['exec', '-i', '-w', spec.cwd, ...env, container, ...spec.argv], { stdio: ['pipe', 'pipe', 'pipe'] })
    if (typeof spec.stdio.stdin === 'object') child.stdin.end(spec.stdio.stdin.data)
    const done = new Promise<SubprocessOutcome>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (exitCode, signal) => { resolve({ exitCode, signal }) })
    })
    void done.catch(() => {})
    const terminate = (): void => {
      const stop = remoteStop(spec.argv)
      if (stop !== undefined) spawnSync('docker', ['exec', container, ...stop])
      child.kill('SIGTERM')
    }
    return {
      stdin: child.stdin, stdout: child.stdout, stderr: child.stderr, control: undefined, collected: {}, done, terminate,
      waitForExit: async (signal) => {
        if (signal === undefined) { await done; return true }
        return await Promise.race([done.then(() => true), new Promise<boolean>((resolve) => {
          signal.addEventListener('abort', () => { resolve(false) }, { once: true })
        })])
      },
    }
  }
  return { spawn: spawnExec } as SubprocessRuntime
}
