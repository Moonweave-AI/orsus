/** An environment world for tests: long-running desktop processes and one-shot commands are scripted. */
import { PassThrough } from 'node:stream'
import type { SubprocessHandle, SubprocessOutcome, SubprocessRuntime, SubprocessSpawnSpec } from '@moonweaveai/cantilune-subprocess'
import type { BrowserWorld } from '@moonweaveai/cantilune-experimental-browser-use-env'

/** Result a one-shot command produces. */
export interface Reply {
  readonly exitCode?: number | null
  readonly stdout?: string | Buffer
  readonly stderr?: string
}

/** One process the fake world started. */
export interface Started {
  readonly argv: readonly string[]
  readonly env: Readonly<Record<string, string | undefined>>
  /** Whether the Host asked the process to terminate. */
  terminated: boolean
  /** Ends a long-running process as a crash would. */
  readonly exit: (code: number, stderr?: string) => void
}

/** Scripted world and the facts tests assert on. */
export interface FakeWorld {
  readonly world: BrowserWorld
  /** Every process started, in order. */
  readonly started: Started[]
  /** Number of `world.close()` calls. */
  closed: number
  /** Answers one-shot commands; the default exits 0 with no output. */
  respond: (argv: readonly string[]) => Reply | Promise<Reply>
  /** Programs that run until terminated. */
  readonly longRunning: Set<string>
  /** Long-running programs that ignore termination. */
  readonly stubborn: Set<string>
  /** Command lines of one-shot commands, in order. */
  commands(): string[]
}

const PNG_HEADER = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8), Buffer.alloc(8)])

/**
 * Build a PNG header with the given dimensions; enough for size reading, not for decoding.
 * @param width - pixel width.
 * @param height - pixel height.
 * @returns the bytes.
 */
export function pngHeader(width: number, height: number): Buffer {
  const png = Buffer.from(PNG_HEADER)
  png.writeUInt32BE(width, 16)
  png.writeUInt32BE(height, 20)
  return png
}

function handle(stdout: PassThrough, stderr: PassThrough, done: Promise<SubprocessOutcome>, terminate: () => void): SubprocessHandle {
  return {
    stdin: new PassThrough(), stdout, stderr, control: undefined, collected: {}, done, terminate,
    waitForExit: async (signal) => {
      if (signal === undefined) { await done.catch(() => {}); return true }
      return await Promise.race([done.then(() => true, () => true), new Promise<boolean>((resolve) => {
        signal.addEventListener('abort', () => { resolve(false) }, { once: true })
      })])
    },
  }
}

/**
 * Build a scripted world.
 * @param workspace - working directory reported by the world.
 * @param longRunning - programs started as long-running processes.
 * @returns the world and its observations.
 */
export function fakeWorld(workspace = '/work', longRunning: readonly string[] = ['dbus-daemon', 'Xvfb', 'startxfce4', 'x11vnc', 'sway', 'ydotoold', 'wayvnc']): FakeWorld {
  const state: FakeWorld = {
    started: [], closed: 0, respond: () => ({}), longRunning: new Set(longRunning), stubborn: new Set(),
    commands: () => state.started.filter(entry => !state.longRunning.has(entry.argv[0] ?? '')).map(entry => entry.argv.join(' ')),
    world: {
      workspace,
      subprocess: {
        spawn: (spec: SubprocessSpawnSpec): SubprocessHandle => {
          const stdout = new PassThrough()
          const stderr = new PassThrough()
          const resolved = Promise.withResolvers<SubprocessOutcome>()
          void resolved.promise.catch(() => {})
          const started: Started = {
            argv: spec.argv, env: spec.env ?? {}, terminated: false,
            exit: (code, text) => {
              if (text !== undefined) stderr.write(text)
              resolved.resolve({ exitCode: code, signal: null })
            },
          }
          state.started.push(started)
          if (state.longRunning.has(spec.argv[0] ?? '')) {
            return handle(stdout, stderr, resolved.promise, () => {
              started.terminated = true
              if (!state.stubborn.has(spec.argv[0] ?? '')) resolved.resolve({ exitCode: null, signal: 'SIGTERM' })
            })
          }
          void Promise.resolve(state.respond(spec.argv)).then((reply) => {
            if (reply.stdout !== undefined) stdout.write(reply.stdout)
            if (reply.stderr !== undefined) stderr.write(reply.stderr)
            resolved.resolve({ exitCode: reply.exitCode === undefined ? 0 : reply.exitCode, signal: reply.exitCode === null ? 'SIGKILL' : null })
          }, (error: unknown) => { resolved.reject(error) })
          return handle(stdout, stderr, resolved.promise, () => { started.terminated = true; resolved.resolve({ exitCode: null, signal: 'SIGTERM' }) })
        },
      } as SubprocessRuntime,
      close: () => { state.closed += 1; return Promise.resolve() },
    },
  }
  return state
}
