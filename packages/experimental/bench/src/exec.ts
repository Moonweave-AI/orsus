/**
 * Production exec port: runs a task's processes in its leased environment through the environment's helper
 * connection, the path the remote-helper subprocess provider of an environment-bound Agent uses. A Host-world
 * lease is refused; no process ever runs on the Host.
 * @module @moonweaveai/cantilune-experimental-bench/exec
 */

import type { Context } from '@moonweaveai/cordis'
import type { EnvironmentLease, EnvironmentLeaseId } from '@moonweaveai/cantilune-experimental-environment'
import { RemoteHelperTransportError, type RemoteHelperConnection as HelperConnection } from '@moonweaveai/cantilune-remote-helper'
import RemoteHelperSubprocessRuntime from '@moonweaveai/cantilune-subprocess-remote-helper'
import type { SubprocessOutputReader, SubprocessRuntime } from '@moonweaveai/cantilune-subprocess'
import { deadline, MAX_TIMER_DELAY_MS, timeoutOf } from '@moonweaveai/cantilune-timeout'
import { BenchError } from './errors.ts'
import type { ExecPort, ExecRequest, ExecResult } from './types.ts'

/** Largest `stdin` an exec request may carry, in UTF-8 bytes; it travels through one helper stream write. */
export const MAX_EXEC_STDIN_BYTES = 1_048_576

const EXEC_TIMEOUT_CODE = 'BENCH_EXEC_TIMEOUT'

/** Limits {@link EnvironmentExecPort} applies to every process. */
export interface EnvironmentExecOptions {
  /** Largest number of bytes kept per output stream; the retained tail of a longer stream is returned. */
  readonly outputMaxBytes: number
  /** Absolute POSIX path used as the working directory when a request names none. */
  readonly workspacePath: string
  /** Milliseconds a terminated process has to exit, and a collected stream has to drain, before the helper stops waiting. */
  readonly graceMs: number
}

/** One lease's runtime: the helper connection name and the isolated subprocess provider mounted over it. */
interface LeaseRuntime {
  readonly runtime: SubprocessRuntime
  close(): Promise<void>
}

function invalid(message: string): BenchError {
  return new BenchError(message, 'BENCH_EXEC_INVALID')
}

function checkRequest(request: ExecRequest): void {
  if (request.argv.some(argument => argument.includes('\0'))) throw invalid('An exec argument must not contain a NUL byte.')
  if (request.cwd !== undefined && (!request.cwd.startsWith('/') || request.cwd.includes('\0'))) {
    throw invalid('An exec working directory must be an absolute POSIX path.')
  }
  if (!Number.isFinite(request.timeoutMs) || request.timeoutMs <= 0 || request.timeoutMs > MAX_TIMER_DELAY_MS) {
    throw invalid(`An exec timeout must be between 1 and ${MAX_TIMER_DELAY_MS} milliseconds.`)
  }
  if (request.stdin !== undefined && Buffer.byteLength(request.stdin) > MAX_EXEC_STDIN_BYTES) {
    throw invalid(`Exec input is limited to ${MAX_EXEC_STDIN_BYTES} bytes.`)
  }
  if (request.env !== undefined && Object.entries(request.env).some(([key, value]) => key === '' || key.includes('=') || key.includes('\0') || value.includes('\0'))) {
    throw invalid('Exec environment names must be non-empty without "=", and no entry may contain a NUL byte.')
  }
}

function readAll(reader: SubprocessOutputReader | undefined): { readonly text: string; readonly truncated: boolean } {
  /* v8 ignore next -- the request always asks for collected output on both streams. */
  if (reader === undefined) return { text: '', truncated: false }
  const read = reader.readFrom(0)
  return { text: read.text, truncated: read.lossy }
}

/** Close a lease runtime whose mount may have failed; a failed mount has nothing left to close. */
async function closeMounted(mounted: Promise<LeaseRuntime>): Promise<void> {
  const entry = await mounted.catch(() => undefined)
  await entry?.close()
}

/** Process runner over the helper connection of each task lease. */
export class EnvironmentExecPort implements ExecPort {
  private readonly runtimes = new Map<EnvironmentLeaseId, Promise<LeaseRuntime>>()
  private sequence = 0
  private closed = false

  /**
   * @param ctx - Host context that owns the helper connection registry and the isolated subprocess providers.
   * @param options - output and grace limits.
   */
  constructor(private readonly ctx: Context, private readonly options: EnvironmentExecOptions) {}

  async exec(lease: EnvironmentLease, request: ExecRequest, signal: AbortSignal): Promise<ExecResult> {
    checkRequest(request)
    const { runtime } = await this.runtimeOf(lease)
    using limit = deadline(signal, request.timeoutMs, EXEC_TIMEOUT_CODE)
    let handle: ReturnType<SubprocessRuntime['spawn']>
    try {
      handle = runtime.spawn({
        argv: request.argv,
        cwd: request.cwd ?? this.options.workspacePath,
        graceMs: this.options.graceMs,
        signal: limit.signal,
        ...(request.env === undefined ? {} : { env: request.env }),
        stdio: {
          stdin: request.stdin === undefined ? 'ignore' : 'pipe',
          stdout: { maxBytes: this.options.outputMaxBytes },
          stderr: { maxBytes: this.options.outputMaxBytes },
        },
      })
    } catch (cause: unknown) {
      /* v8 ignore next -- spawn throws synchronously only for requests that checkRequest already refused. */
      throw this.failure(cause)
    }
    /* v8 ignore next -- a failed stdin write also fails the process, which `done` reports. */
    handle.stdin?.on('error', () => {})
    if (request.stdin !== undefined) handle.stdin?.end(request.stdin)
    let outcome: Awaited<typeof handle.done>
    try {
      outcome = await handle.done
      await handle.waitForExit()
    } catch (cause: unknown) {
      handle.terminate()
      throw this.failure(cause)
    }
    if (signal.aborted) throw new BenchError('The process was cancelled with its task.', 'BENCH_ABORTED', { cause: signal.reason })
    const stdout = readAll(handle.collected.stdout)
    const stderr = readAll(handle.collected.stderr)
    return {
      exitCode: outcome.exitCode,
      stdout: stdout.text,
      stderr: stderr.text,
      timedOut: timeoutOf(limit.signal, EXEC_TIMEOUT_CODE) !== undefined,
      truncated: stdout.truncated || stderr.truncated,
    }
  }

  async release(lease: EnvironmentLease): Promise<void> {
    const mounted = this.runtimes.get(lease.id)
    if (mounted === undefined) return
    this.runtimes.delete(lease.id)
    await closeMounted(mounted)
  }

  /**
   * Release every lease's runtime and refuse later processes.
   * @returns resolution once every mounted runtime and connection name is released.
   */
  async dispose(): Promise<void> {
    this.closed = true
    const mounted = [...this.runtimes.values()]
    this.runtimes.clear()
    const closed = await Promise.allSettled(mounted.map(closeMounted))
    const failures: unknown[] = []
    for (const outcome of closed) {
      if (outcome.status === 'rejected') {
        const reason: unknown = outcome.reason
        failures.push(reason)
      }
    }
    if (failures.length > 0) throw new AggregateError(failures, 'The exec port could not release every environment connection.')
  }

  private failure(cause: unknown): BenchError {
    if (cause instanceof RemoteHelperTransportError && cause.code === 'TRANSPORT_STREAM_FAILED') {
      return new BenchError(
        'This environment cannot run processes: its helper could not open a process stream. Check that the environment image carries a helper with the `stream-bridge` mode and that the container Engine accepts execs.',
        'BENCH_EXEC_UNAVAILABLE',
        { cause },
      )
    }
    return new BenchError('The environment could not run the process.', 'BENCH_EXEC_FAILED', { cause })
  }

  private runtimeOf(lease: EnvironmentLease): Promise<LeaseRuntime> {
    if (this.closed) return Promise.reject(new BenchError('The exec port is closed.', 'BENCH_EXEC_UNAVAILABLE'))
    const existing = this.runtimes.get(lease.id)
    if (existing !== undefined) return existing
    const mounted = this.mount(lease)
    this.runtimes.set(lease.id, mounted)
    mounted.catch(() => {
      // A failed mount is reported to the caller that started it; the entry only stops later calls from reusing it.
      if (this.runtimes.get(lease.id) === mounted) this.runtimes.delete(lease.id)
    })
    return mounted
  }

  private async mount(lease: EnvironmentLease): Promise<LeaseRuntime> {
    const connection = lease.requireConnection()
    if (connection.kind !== 'remote-helper') {
      throw new BenchError('A bench task runs only in an isolated environment, never in the Host world.', 'BENCH_EXEC_UNAVAILABLE')
    }
    const helper = this.ctx.get('remoteHelper')
    if (helper === undefined) throw new BenchError('The remote-helper service is not mounted, so no process can run in an environment.', 'BENCH_EXEC_UNAVAILABLE')
    const name = `bench-exec:${lease.environmentId}:${++this.sequence}`
    const unregister = helper.registerConnection(name, connection.connection satisfies HelperConnection)
    const realm = this.ctx.isolate('subprocess')
    const fiber = realm.plugin(RemoteHelperSubprocessRuntime, { connection: name })
    let closing: Promise<void> | undefined
    /* jscpd:ignore-start */ // The same teardown as browser-use-env's leased world; sharing needs an export from that package.
    const close = (): Promise<void> => closing ??= (async () => {
      try {
        await fiber.dispose()
      } finally {
        await unregister()
      }
    })()
    /* jscpd:ignore-end */
    try {
      await fiber
    } catch (error: unknown) {
      await close()
      throw new BenchError('The environment helper could not start its process provider.', 'BENCH_EXEC_UNAVAILABLE', { cause: error })
    }
    const runtime = realm.get('subprocess')
    /* v8 ignore next 4 -- the plugin awaited above provides the service. */
    if (runtime === undefined) {
      await close()
      throw new BenchError('The remote-helper subprocess runtime did not mount.', 'BENCH_EXEC_UNAVAILABLE')
    }
    return { runtime, close }
  }
}

/**
 * Build the production exec port over the leased environments of the Host.
 * @param ctx - Host Cordis context; its `remoteHelper` service is read when the first process of a lease runs.
 * @param options - output and grace limits.
 * @returns the port; the caller disposes it once no task can run.
 */
export function createEnvironmentExecPort(ctx: Context, options: EnvironmentExecOptions): EnvironmentExecPort {
  return new EnvironmentExecPort(ctx, options)
}
