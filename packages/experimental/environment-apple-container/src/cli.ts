/**
 * Apple `container` CLI process runner, argument builders, scrubbed environment helper,
 * and machine-readable JSON parsers for `inspect`, `stats`, and version probes.
 * @module @moonweaveai/dsh-experimental-environment-apple-container/cli
 */

import { spawn, type ChildProcess } from 'node:child_process'
import {
  EXEC_STDIO_GUEST_SOCKET_DIRECTORY,
  type ExecSession,
} from '@moonweaveai/dsh-remote-helper'
import type { EnvironmentId, EnvironmentSpec } from '@moonweaveai/dsh-experimental-environment'
import { assertNever } from '@moonweaveai/dsh-util-values'
import { z } from 'zod'
import type {
  AppleContainerCliRunner,
  AppleContainerInspectInfo,
  AppleContainerSpec,
  AppleContainerStatsInfo,
  CliRunOptions,
  CliRunResult,
  PreparedInstanceMounts,
} from './types.ts'

const SECRET_ENV_PATTERN = /KEY|SECRET|TOKEN|PASSWORD/iu
const SHA256_HEX = /^[0-9a-f]{64}$/u
const BYTES_PER_MIB = 1024 * 1024

/**
 * Copy a host environment mapping while stripping any variable whose name carries
 * `KEY`, `SECRET`, `TOKEN`, or `PASSWORD`, so harness credentials never reach spawned CLI processes.
 * @param env - ambient host environment mapping.
 * @returns scrubbed string-only environment mapping.
 */
export function scrubHostEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const scrubbed: Record<string, string> = {}
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue
    if (SECRET_ENV_PATTERN.test(name)) continue
    scrubbed[name] = value
  }
  return scrubbed
}

/**
 * Parse the leading major kernel version from an `os.release()` string (for example `'25.0.0'` -> `25`).
 * @param release - kernel release string.
 * @returns major version integer, or `undefined` when unparseable.
 */
export function parseDarwinMajor(release: string): number | undefined {
  const match = /^([0-9]+)(?:\.|$)/u.exec(release.trim())
  if (match === null) return undefined
  const major = Number(match[1])
  return Number.isSafeInteger(major) ? major : undefined
}

/**
 * Build the `container create` argument vector for one VM-isolated container instance.
 * Mounts are strictly explicit: the per-instance `/run/cantilune-helper` socket directory
 * plus the validated volumes in `mounts`. The Host home directory is never mounted.
 * @param containerName - deterministic Apple container name.
 * @param id - durable environment id recorded as a label.
 * @param spec - resolved environment specification.
 * @param mounts - prepared private socket and volume bind mounts.
 * @param config - validated provider settings.
 * @returns argument list passed directly to the `container` executable without a shell.
 */
export function buildCreateArgs(
  containerName: string,
  id: EnvironmentId,
  spec: EnvironmentSpec,
  mounts: PreparedInstanceMounts,
  config: AppleContainerSpec,
): string[] {
  const cpus = Math.max(1, Math.ceil(spec.resources.cpus))
  const args: string[] = [
    'create',
    '--name',
    containerName,
    '--cpus',
    String(cpus),
    '--memory',
    `${spec.resources.memoryMiB}M`,
    '--workdir',
    config.workspace,
  ]

  if (config.readOnlyRootfs) {
    args.push('--read-only', '--tmpfs', '/tmp')
  }

  if (spec.network.posture === 'disabled') {
    args.push('--network', 'none')
  } else if (config.networkName !== undefined) {
    args.push('--network', config.networkName)
  }

  args.push(
    '--label',
    `cantilune.environment.id=${id}`,
    '--label',
    'cantilune.provider=apple-container',
    '--label',
    `cantilune.egress.posture=${spec.network.posture}`,
  )

  for (const [key, value] of Object.entries(buildHelperExecEnv(config))) {
    args.push('--env', `${key}=${value}`)
  }

  args.push('--mount', `type=bind,source=${mounts.socketDirectory},target=${EXEC_STDIO_GUEST_SOCKET_DIRECTORY}`)
  for (const mount of mounts.mounts) {
    const suffix = mount.readOnly ? ',readonly' : ''
    args.push('--mount', `type=bind,source=${mount.hostPath},target=${mount.mountPath}${suffix}`)
  }

  args.push(spec.image)
  return args
}

/**
 * Build the container-side argv that starts the remote helper inside a running container.
 * @param config - validated provider settings.
 * @returns executable and arguments passed to `container exec -i`.
 */
export function buildHelperExecArgv(config: AppleContainerSpec): string[] {
  const launch = config.helperLaunch
  switch (launch.kind) {
    case 'executable':
      return [config.helperPath]
    case 'node-script':
      return [launch.node, '--disable-sigusr1', config.helperPath]
    /* v8 ignore next -- closed HelperLaunch union validated at load. */
    default:
      return assertNever(launch, 'HelperLaunch')
  }
}

/**
 * Build the explicit, credential-free environment variables passed to the helper inside the container.
 * @param config - validated provider settings.
 * @returns container-side environment variables.
 */
export function buildHelperExecEnv(config: AppleContainerSpec): Record<string, string> {
  return {
    CANTILUNE_HELPER_SOCKET_DIR: EXEC_STDIO_GUEST_SOCKET_DIRECTORY,
    ...(config.helperLaunch.kind === 'executable' ? { NODE_OPTIONS: '--disable-sigusr1' } : {}),
  }
}

/**
 * Extract a concise runtime banner from `container --version` stdout.
 * @param stdout - standard output of `container --version`.
 * @returns trimmed single-line version banner, or `undefined` when empty.
 */
export function parseVersionOutput(stdout: string): string | undefined {
  const line = stdout.split(/\r?\n/u).map(part => part.trim()).find(part => part.length > 0)
  return line === undefined ? undefined : `apple-container (${line})`
}

/**
 * Validate a helper SHA-256 digest read from the guest image's integrity file.
 * @param stdout - standard output of reading the integrity file.
 * @returns lowercase 64-character SHA-256 hex digest.
 * @throws Error when the digest is missing or malformed.
 */
export function parseHelperDigest(stdout: string): string {
  const token = stdout.trim().split(/\s+/u)[0] ?? ''
  if (!SHA256_HEX.test(token)) {
    throw new Error(`Helper integrity file did not contain a lowercase 64-character SHA-256 digest (got ${JSON.stringify(stdout.trim())}).`)
  }
  return token
}

const rawInspectEntrySchema = z.object({
  id: z.string().optional(),
  status: z.string().optional(),
  state: z.union([z.string(), z.object({ status: z.string().optional(), running: z.boolean().optional() })]).optional(),
  vsockSocketPath: z.string().min(1).optional(),
  vsock: z.object({ socketPath: z.string().min(1).optional() }).optional(),
  configuration: z.object({
    id: z.string().optional(),
    vsockSocketPath: z.string().min(1).optional(),
  }).optional(),
})

const rawInspectPayloadSchema = z.union([
  z.array(rawInspectEntrySchema).min(1),
  rawInspectEntrySchema,
])

/**
 * Parse machine-readable JSON output of `container inspect <id>`.
 * @param stdout - JSON text emitted by `container inspect`.
 * @param fallbackId - container instance name used when the JSON omits an explicit `id`.
 * @returns normalized inspection facts including running state and optional hybrid-vsock socket path.
 * @throws Error when stdout is not valid JSON or lacks expected fields.
 */
export function parseInspectOutput(stdout: string, fallbackId: string): AppleContainerInspectInfo {
  const parsedJson: unknown = JSON.parse(stdout)
  const validated = rawInspectPayloadSchema.parse(parsedJson)
  const entry = Array.isArray(validated) ? validated[0] as (typeof validated)[number] : validated

  const statusFromState = typeof entry.state === 'string'
    ? entry.state
    : entry.state?.status
  const status = (entry.status ?? statusFromState ?? 'unknown').toLowerCase()
  const explicitRunning = typeof entry.state === 'object' ? entry.state.running : undefined
  const running = explicitRunning ?? status === 'running'
  const id = entry.id ?? entry.configuration?.id ?? fallbackId
  const vsockSocketPath = entry.vsockSocketPath ?? entry.vsock?.socketPath ?? entry.configuration?.vsockSocketPath

  return {
    id,
    running,
    status,
    ...(vsockSocketPath === undefined ? {} : { vsockSocketPath }),
  }
}

const rawStatsEntrySchema = z.object({
  memoryMiB: z.number().nonnegative().optional(),
  memoryUsageBytes: z.number().nonnegative().optional(),
  memoryBytes: z.number().nonnegative().optional(),
  cpuSeconds: z.number().nonnegative().optional(),
  cpuUsageUsec: z.number().nonnegative().optional(),
  cpuUsageNsec: z.number().nonnegative().optional(),
  diskMiB: z.number().nonnegative().optional(),
  diskUsageBytes: z.number().nonnegative().optional(),
  running: z.boolean().optional(),
  status: z.string().optional(),
})

const rawStatsPayloadSchema = z.union([
  z.array(rawStatsEntrySchema).min(1),
  rawStatsEntrySchema,
])

/**
 * Parse machine-readable JSON output of `container stats --no-stream --format json <id>`.
 * @param stdout - JSON text emitted by `container stats`.
 * @returns normalized resource usage statistics.
 * @throws Error when stdout is not valid JSON or does not match the stats schema.
 */
export function parseStatsOutput(stdout: string): AppleContainerStatsInfo {
  const parsedJson: unknown = JSON.parse(stdout)
  const validated = rawStatsPayloadSchema.parse(parsedJson)
  const entry = Array.isArray(validated) ? validated[0] as (typeof validated)[number] : validated

  const memoryMiB = entry.memoryMiB
    ?? (entry.memoryUsageBytes !== undefined ? Math.round(entry.memoryUsageBytes / BYTES_PER_MIB)
      : entry.memoryBytes !== undefined ? Math.round(entry.memoryBytes / BYTES_PER_MIB) : 0)

  const cpuSeconds = entry.cpuSeconds
    ?? (entry.cpuUsageUsec !== undefined ? entry.cpuUsageUsec / 1_000_000
      : entry.cpuUsageNsec !== undefined ? entry.cpuUsageNsec / 1_000_000_000 : 0)

  const diskMiB = entry.diskMiB
    ?? (entry.diskUsageBytes !== undefined ? Math.round(entry.diskUsageBytes / BYTES_PER_MIB) : undefined)

  const running = entry.running ?? (entry.status === undefined ? true : entry.status.toLowerCase() === 'running')

  return {
    memoryMiB,
    cpuSeconds,
    ...(diskMiB === undefined ? {} : { diskMiB }),
    running,
  }
}

/** Configuration accepted by {@link NodeAppleContainerCliRunner}. */
export interface NodeCliRunnerOptions {
  /** Executable path or command name (typically `'container'`). */
  readonly binaryPath: string
  /** Milliseconds to wait after `SIGTERM` before escalating to `SIGKILL`. */
  readonly killGraceMs: number
  /** Maximum bytes captured from stdout or stderr of one control command. */
  readonly maxOutputBytes: number
}

function appendBounded(chunks: Buffer[], total: number, chunk: Buffer, limit: number): number {
  if (total >= limit) return total
  const remaining = limit - total
  const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining)
  chunks.push(slice)
  return total + slice.length
}

/**
 * Node child-process implementation of {@link AppleContainerCliRunner}.
 * Every spawned child gets a scrubbed environment, is tracked for ownership, and is
 * terminated (`SIGTERM`, then `SIGKILL` after `killGraceMs`) and awaited to quiescence on teardown.
 */
export class NodeAppleContainerCliRunner implements AppleContainerCliRunner {
  private readonly children = new Set<ChildProcess>()
  private readonly exits = new Map<ChildProcess, Promise<void>>()
  private disposed = false

  /**
   * @param options - executable path, kill grace window, and output capture cap.
   */
  constructor(private readonly options: NodeCliRunnerOptions) {}

  /**
   * Run one non-interactive `container` CLI command without a shell.
   * @param args - arguments passed to `binaryPath`.
   * @param options - timeout and optional cancellation signal.
   * @returns orthogonal exit, signal, timeout, abort, spawn-error, stdout, and stderr outcome.
   */
  run(args: readonly string[], options: CliRunOptions): Promise<CliRunResult> {
    if (this.disposed) {
      return Promise.reject(new Error('Apple container CLI runner is disposed.'))
    }
    if (options.signal?.aborted) {
      return Promise.resolve({
        exitCode: null,
        signal: null,
        timedOut: false,
        aborted: true,
        stdout: '',
        stderr: '',
      })
    }

    const child = spawn(this.options.binaryPath, [...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: scrubHostEnv(process.env),
    })
    void this.trackChild(child)

    return new Promise<CliRunResult>((resolveResult) => {
      const stdoutChunks: Buffer[] = []
      const stderrChunks: Buffer[] = []
      let stdoutBytes = 0
      let stderrBytes = 0
      let timedOut = false
      let aborted = false
      let spawnError: string | undefined
      let settled = false

      const finish = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
        resolveResult({
          exitCode,
          signal,
          timedOut,
          aborted,
          ...(spawnError === undefined ? {} : { spawnError }),
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
        })
      }

      const onAbort = (): void => {
        aborted = true
        void this.terminateChild(child)
      }

      const timer = setTimeout(() => {
        timedOut = true
        void this.terminateChild(child)
      }, options.timeoutMs)

      options.signal?.addEventListener('abort', onAbort, { once: true })

      child.stdout.on('data', (chunk: Buffer) => {
        stdoutBytes = appendBounded(stdoutChunks, stdoutBytes, chunk, this.options.maxOutputBytes)
      })
      child.stderr.on('data', (chunk: Buffer) => {
        stderrBytes = appendBounded(stderrChunks, stderrBytes, chunk, this.options.maxOutputBytes)
      })
      child.once('error', (error: Error) => {
        spawnError = error.message
        finish(null, null)
      })
      child.once('close', (code, signal) => {
        finish(code, signal)
      })
    })
  }

  /**
   * Spawn an interactive `container exec -i` child process for {@link ExecStdioTransport}.
   * @param containerName - target container instance name.
   * @param argv - executable and arguments run inside the container.
   * @param env - explicit container-side environment variables passed via `--env`.
   * @param signal - cancels spawning only; the returned session owns its lifetime afterwards.
   * @returns live {@link ExecSession} wired to the child's stdin/stdout and quiescent termination.
   */
  async openExec(
    containerName: string,
    argv: readonly string[],
    env: Readonly<Record<string, string>>,
    signal: AbortSignal,
  ): Promise<ExecSession> {
    if (this.disposed) throw new Error('Apple container CLI runner is disposed.')
    signal.throwIfAborted()

    const execArgs: string[] = ['exec', '-i']
    for (const [key, value] of Object.entries(env)) {
      execArgs.push('--env', `${key}=${value}`)
    }
    execArgs.push(containerName, ...argv)

    const child = spawn(this.options.binaryPath, execArgs, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: scrubHostEnv(process.env),
    })
    const exited = this.trackChild(child)
    // Drain stderr continuously so a verbose helper never blocks on a full OS pipe buffer.
    child.stderr.resume()

    await new Promise<void>((resolveSpawn, rejectSpawn) => {
      const cleanup = (): void => {
        signal.removeEventListener('abort', onAbort)
        child.off('spawn', onSpawn)
        child.off('error', onError)
      }
      const onSpawn = (): void => {
        cleanup()
        resolveSpawn()
      }
      const onError = (error: Error): void => {
        cleanup()
        rejectSpawn(error)
      }
      const onAbort = (): void => {
        cleanup()
        void this.terminateChild(child)
        rejectSpawn(signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason)))
      }
      child.once('spawn', onSpawn)
      child.once('error', onError)
      signal.addEventListener('abort', onAbort, { once: true })
    })

    return {
      input: child.stdout,
      output: child.stdin,
      exited,
      terminate: () => this.terminateChild(child),
    }
  }

  /**
   * Terminate every still-running child process spawned by this runner and await quiescence.
   * @returns resolution once every tracked process has exited.
   */
  async dispose(): Promise<void> {
    this.disposed = true
    const active = [...this.children]
    await Promise.allSettled(active.map(child => this.terminateChild(child)))
  }

  private trackChild(child: ChildProcess): Promise<void> {
    this.children.add(child)
    const exited = new Promise<void>((resolveExit) => {
      const done = (): void => {
        this.children.delete(child)
        this.exits.delete(child)
        resolveExit()
      }
      child.once('close', done)
      child.once('error', done)
    })
    this.exits.set(child, exited)
    return exited
  }

  private async terminateChild(child: ChildProcess): Promise<void> {
    const exited = this.exits.get(child)
    if (exited === undefined || child.exitCode !== null || child.signalCode !== null) {
      await exited
      return
    }
    try {
      child.kill('SIGTERM')
    } catch (error: unknown) {
      /* v8 ignore next 2 -- process exited between state check and kill delivery. */
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const escalate = new Promise<void>((resolveTimer) => {
      timer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          try {
            child.kill('SIGKILL')
          } catch (error: unknown) {
            /* v8 ignore next 2 -- process exited as SIGKILL fired. */
            if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
          }
        }
        resolveTimer()
      }, this.options.killGraceMs)
    })
    try {
      await Promise.race([exited, escalate])
      await exited
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }
}
