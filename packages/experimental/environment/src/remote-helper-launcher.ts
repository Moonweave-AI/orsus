/**
 * Process launcher for environments reached over a remote-helper connection. It starts the on-demand services of an
 * image (`env-gui`: display, VNC, Chromium) through the helper's process requests, so every provider whose lease
 * carries a `'remote-helper'` connection serves them without provider-specific code.
 * @module @moonweaveai/cantilune-experimental-environment/remote-helper-launcher
 */

import type { Socket } from 'node:net'
import { doneSchema, preparedSchema, type RemoteHelperConnection as HelperConnection, type SshProcessId } from '@moonweaveai/cantilune-remote-helper'
import { z } from 'zod'
import { EnvironmentError } from './errors.ts'
import type { EnvironmentProcessLauncherResolver } from './host-types.ts'
import type {
  EnvironmentProcessExit,
  EnvironmentProcessHandle,
  EnvironmentProcessLauncher,
  EnvironmentProcessSpec,
} from './types.ts'

const STARTED = z.object({}).strict()

/**
 * Build the resolver that serves `'remote-helper'` connections and no other kind.
 * @param graceMs - milliseconds the helper waits between the terminate signal and the forced kill of a service.
 * @returns a resolver for {@link import('./host-types.ts').EnvironmentService.registerProcessLauncher}.
 */
export function remoteHelperLauncherResolver(graceMs: number): EnvironmentProcessLauncherResolver {
  return (connection) => {
    if (connection.kind !== 'remote-helper') return undefined
    return remoteHelperLauncher(connection.connection, graceMs)
  }
}

/**
 * Start long-lived services through one helper connection.
 * @param connection - helper connection a lease handle carries; it must outlive every launched process.
 * @param graceMs - milliseconds between the terminate signal and the forced kill.
 * @returns a launcher whose processes run in the helper's default workspace with the helper's own environment.
 */
export function remoteHelperLauncher(connection: HelperConnection, graceMs: number): EnvironmentProcessLauncher {
  return { spawn: spec => new HelperProcess(connection, spec, graceMs) }
}

/** One service process owned by the helper; its output is read and discarded so the helper never blocks on it. */
class HelperProcess implements EnvironmentProcessHandle {
  readonly done: Promise<EnvironmentProcessExit>
  private readonly aborted = new AbortController()
  private readonly started: Promise<SshProcessId>
  private readonly sockets: Socket[] = []
  private id: SshProcessId | undefined
  private terminateRequested = false
  private termination: Promise<void> | undefined

  constructor(
    private readonly connection: HelperConnection,
    private readonly spec: EnvironmentProcessSpec,
    private readonly graceMs: number,
  ) {
    this.started = this.start()
    this.done = this.started.then(async (id) => {
      const result = await this.connection.request('process.done', { id }, doneSchema, undefined, true)
      return { exitCode: result.outcome.exitCode, signal: result.outcome.signal }
    }).catch((error: unknown) => { throw this.failure('could not be observed', error) }).finally(() => { this.closeStreams() })
    // The caller observes `done`; this guard only keeps an unobserved rejection from escaping.
    this.done.catch(() => undefined)
  }

  terminate(): void {
    this.terminateRequested = true
    if (this.id !== undefined) this.requestTermination(this.id)
    else this.aborted.abort(new Error('terminated before launch'))
  }

  async waitForExit(signal?: AbortSignal): Promise<boolean> {
    const cancelled = (): boolean => signal?.aborted === true
    if (cancelled()) return false
    try {
      await this.started
    } catch {
      // A failed start leaves only a reserved process to end; the start error itself is reported through `done`.
      await this.termination
      return true
    }
    if (this.termination !== undefined) {
      await this.termination
      return true
    }
    try {
      return await this.connection.request('process.wait', { id: this.id }, z.boolean(), signal, true)
    } catch (error: unknown) {
      if (cancelled()) return false
      throw this.failure('did not report its exit', error)
    }
  }

  private async start(): Promise<SshProcessId> {
    const signal = this.aborted.signal
    const { workspace } = await this.connection.ready
    const prepared = await this.connection.request('process.prepare', {
      argv: this.spec.argv,
      cwd: workspace,
      graceMs: this.graceMs,
      stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
    }, preparedSchema, signal)
    this.id = prepared.id
    try {
      if (this.terminateRequested) throw new Error('terminated before launch')
      for (const name of ['stdout', 'stderr'] as const) {
        const endpoint = prepared.streams[name]
        if (endpoint === undefined) throw new Error(`the helper published no ${name} stream`)
        const socket = await this.connection.connectStream(endpoint, signal)
        this.sockets.push(socket)
        socket.resume()
      }
      await this.connection.request('process.start', { id: prepared.id }, STARTED, signal)
    } catch (error: unknown) {
      this.requestTermination(prepared.id)
      this.closeStreams()
      throw error
    }
    return prepared.id
  }

  private requestTermination(id: SshProcessId): void {
    this.termination ??= this.connection.request('process.terminate', { id }, z.null(), undefined, true)
      .then(() => undefined, (error: unknown) => { throw this.failure('could not be terminated', error) })
    this.termination.catch(() => undefined)
  }

  private closeStreams(): void {
    for (const socket of this.sockets.splice(0)) socket.destroy()
  }

  private failure(what: string, cause: unknown): EnvironmentError {
    return new EnvironmentError(
      `On-demand service '${this.spec.name}' ${what}.`,
      'ENVIRONMENT_GUI_FAILED',
      { cause },
    )
  }
}
