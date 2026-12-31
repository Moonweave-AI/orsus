/**
 * An environment world for tests: relay and policy-reader processes run as real local processes, so the relays reach
 * a `FakeBrowser` on the test machine's loopback; the Chromium process is a controllable fake.
 */
import { spawn } from 'node:child_process'
import { join, posix } from 'node:path'
import { PassThrough } from 'node:stream'
import type { SubprocessHandle, SubprocessOutcome, SubprocessRuntime, SubprocessSpawnSpec } from '@moonweaveai/orsus-subprocess'
import type { BrowserWorld } from '../../src/chromium.ts'
import { CHROMIUM_MANAGED_POLICY_DIR } from '../../src/policy.ts'

/** One Chromium launch the fake world saw. */
export interface Launch {
  /** The Chromium command itself, without a step that runs before it. */
  readonly argv: readonly string[]
  /** The whole command the process service received. */
  readonly command: readonly string[]
  readonly env: NodeJS.ProcessEnv
  /** Ends the fake Chromium as a crash or exit would. */
  readonly exit: (code: number, stderr?: string) => void
  /** Whether the Host asked the process to terminate. */
  terminated: boolean
  /** Makes termination ineffective until the process is made to exit. */
  stubborn: boolean
  /** Makes the process outcome unobservable. */
  readonly lose: () => void
}

/** Runtime plus the facts tests assert on. */
export interface FakeWorld {
  readonly world: BrowserWorld
  readonly launches: Launch[]
  closed: number
  /** Makes the policy reader's outcome unobservable. */
  failReader: boolean
  /** Makes `close` of the world reject. */
  failClose: boolean
  /** Count of relay processes started. */
  relays: number
}

function realProcess(command: string, args: readonly string[], cwd: string, input?: string): SubprocessHandle {
  const child = spawn(command, [...args], { cwd, stdio: ['pipe', 'pipe', 'pipe'] })
  if (input !== undefined) child.stdin.end(input)
  const done = new Promise<SubprocessOutcome>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (exitCode, signal) => { resolve({ exitCode, signal }) })
  })
  void done.catch(() => {})
  return handleOf(child.stdin, child.stdout, child.stderr, done, () => { child.kill('SIGTERM') })
}

function handleOf(
  stdin: SubprocessHandle['stdin'], stdout: SubprocessHandle['stdout'], stderr: SubprocessHandle['stderr'],
  done: Promise<SubprocessOutcome>, terminate: () => void,
): SubprocessHandle {
  return {
    stdin, stdout, stderr, control: undefined, collected: {}, done, terminate,
    waitForExit: async (signal) => {
      if (signal === undefined) { await done.catch(() => {}); return true }
      return await Promise.race([done.then(() => true, () => true), new Promise<boolean>((resolve) => {
        signal.addEventListener('abort', () => { resolve(false) }, { once: true })
      })])
    },
  }
}

/**
 * Build a world whose `chromiumCommand` launches are fakes.
 * @param workspace - existing directory used as the working directory.
 * @param chromiumCommand - argument that identifies the Chromium launch and starts its command.
 * @param relayPort - port the relay processes connect to instead of the one they are asked for.
 * @returns the world and its observations.
 */
export function fakeWorld(workspace: string, chromiumCommand = 'fake-chromium', relayPort?: number): FakeWorld {
  const state: FakeWorld = {
    launches: [], closed: 0, relays: 0, failReader: false, failClose: false,
    world: {
      workspace,
      subprocess: {
        spawn: (spec: SubprocessSpawnSpec): SubprocessHandle => {
          const [command, ...rest] = spec.argv
          const start = spec.argv.indexOf(chromiumCommand)
          if (start >= 0) {
            const stderr = new PassThrough()
            const resolved = Promise.withResolvers<SubprocessOutcome>()
            void resolved.promise.catch(() => {})
            const launch: Launch = {
              argv: spec.argv.slice(start), command: spec.argv, env: spec.env ?? {}, terminated: false, stubborn: false,
              lose: () => { resolved.reject(new Error('process lost')) },
              exit: (code, text) => {
                if (text !== undefined) stderr.write(text)
                resolved.resolve({ exitCode: code, signal: null })
              },
            }
            state.launches.push(launch)
            return handleOf(new PassThrough(), new PassThrough(), stderr, resolved.promise, () => { launch.terminated = true; if (!launch.stubborn) resolved.resolve({ exitCode: null, signal: 'SIGTERM' }) })
          }
          if (command === 'node') {
            state.relays += 1
            return realProcess(process.execPath, relayPort === undefined ? rest : [...rest.slice(0, -1), String(relayPort)], spec.cwd)
          }
          const stdin = spec.stdio.stdin
          const [path] = rest
          const policyTarget = command === 'cat' && path !== undefined && posix.dirname(path) === CHROMIUM_MANAGED_POLICY_DIR
            ? join(workspace, 'policies', posix.basename(path))
            : undefined
          const handle = command === 'cat' && (policyTarget !== undefined || path !== undefined)
            ? realProcess(
              process.execPath,
              ['-e', 'const fs=require("node:fs");process.stdout.write(fs.readFileSync(process.argv[1]))', policyTarget ?? path!],
              spec.cwd,
              typeof stdin === 'object' ? stdin.data : undefined,
            )
            : realProcess(command as string, rest, spec.cwd, typeof stdin === 'object' ? stdin.data : undefined)
          return state.failReader ? { ...handle, done: Promise.reject(new Error('lost')) } : handle
        },
      } as SubprocessRuntime,
      close: () => { state.closed += 1; return state.failClose ? Promise.reject(new Error('lease release failed')) : Promise.resolve() },
    },
  }
  return state
}
