/**
 * Test-only subprocess runtime that runs argv inside a labelled container through `docker exec -i`.
 * It stands in for an environment's execution world where no helper image is available; the Docker CLI client
 * ends with its process, and processes read end of input and exit.
 */
import { spawn, spawnSync } from 'node:child_process'
import type { Context } from '@moonweaveai/cordis'
import { SubprocessRuntime } from '@moonweaveai/cantilune-subprocess'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@moonweaveai/cantilune-subprocess'

/** Label put on every container the e2e creates. */
export const E2E_LABEL = 'cantilune.s1-13-e2e'

/** Run the Docker CLI synchronously; throws with its stderr on failure. */
export function docker(...args: string[]): string {
  const result = spawnSync('docker', args, { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`docker ${args[0]} failed: ${result.stderr}`)
  return result.stdout
}

/** Whether a Docker engine answers. */
export function dockerAvailable(): boolean {
  return spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { encoding: 'utf8' }).status === 0
}

/** Runs processes inside one container. */
export class DockerExecRuntime extends SubprocessRuntime {
  constructor(ctx: Context, private readonly container: string) {
    super(ctx)
  }

  override spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
    const env = Object.entries(spec.env ?? {}).flatMap(([key, value]) => (value === undefined ? [] : ['-e', `${key}=${value}`]))
    const child = spawn('docker', ['exec', '-i', '-w', spec.cwd, ...env, this.container, ...spec.argv], { stdio: ['pipe', 'pipe', 'pipe'] })
    const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (exitCode, signal) => { resolve({ exitCode, signal }) })
    })
    void done.catch(() => {})
    return {
      stdin: child.stdin, stdout: child.stdout, stderr: child.stderr, control: undefined, collected: {}, done,
      terminate: () => { child.kill('SIGTERM') },
      waitForExit: async (signal) => {
        if (signal === undefined) { await done; return true }
        return await Promise.race([done.then(() => true), new Promise<boolean>((resolve) => {
          signal.addEventListener('abort', () => { resolve(false) }, { once: true })
        })])
      },
    }
  }

  override resolveExecutable(): Promise<string> { return Promise.reject(new Error('not used')) }
  override terminalEnvironment(): Promise<never> { return Promise.reject(new Error('not used')) }
  override spawnTerminal(): Promise<never> { return Promise.reject(new Error('not used')) }
}
