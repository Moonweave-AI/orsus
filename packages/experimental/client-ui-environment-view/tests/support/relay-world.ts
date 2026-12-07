/** A world whose relay processes are real local `node` processes, so the Host reaches a TCP server on this machine's loopback. */
import { spawn } from 'node:child_process'
import type { SubprocessHandle, SubprocessOutcome, SubprocessRuntime, SubprocessSpawnSpec } from '@moonweaveai/cantilune-subprocess'
import type { BrowserWorld } from '@moonweaveai/cantilune-experimental-browser-use-env'
import { fakeOf } from './helpers.ts'

/** The world and what tests observe of it. */
export interface RelayWorld {
  readonly world: BrowserWorld
  /** Count of relay processes started. */
  relays: number
  /** Count of times the lease was released. */
  closed: number
}

/**
 * Build a world that forwards relay connections to another local port.
 * @param workspace - existing directory used as the working directory.
 * @param port - local port the relay connects to instead of the requested one.
 * @returns the world.
 */
export function relayWorld(workspace: string, port: number): RelayWorld {
  const state: RelayWorld = {
    relays: 0, closed: 0,
    world: {
      workspace,
      subprocess: fakeOf<SubprocessRuntime>({
        spawn: (spec: SubprocessSpawnSpec): SubprocessHandle => {
          state.relays += 1
          const [, ...rest] = spec.argv
          const child = spawn(process.execPath, [...rest.slice(0, -1), String(port)], { cwd: spec.cwd, stdio: ['pipe', 'pipe', 'pipe'] })
          const done = new Promise<SubprocessOutcome>((resolve, reject) => {
            child.once('error', reject)
            child.once('close', (exitCode, signal) => { resolve({ exitCode, signal }) })
          })
          void done.catch(() => {})
          return fakeOf<SubprocessHandle>({
            stdin: child.stdin, stdout: child.stdout, stderr: child.stderr, control: undefined, collected: {}, done,
            terminate: () => { child.kill('SIGTERM') },
            waitForExit: async () => { await done.catch(() => {}); return true },
          })
        },
      }),
      close: () => { state.closed += 1; return Promise.resolve() },
    },
  }
  return state
}
