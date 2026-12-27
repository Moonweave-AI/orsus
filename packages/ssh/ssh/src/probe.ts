/**
 * Lightweight SSH reachability and capability probe for health checks and helper discovery.
 * @module @moonweaveai/orsus-ssh/probe
 */

import { spawn } from 'node:child_process'
import { createAskpassSession, type SshAskpassSession } from './askpass.ts'
import {
  buildSshArgs,
  quotePosixShellArg,
  sshBinaryForPlatform,
  validateSshConnectionOptions,
  type SshConnectionOptions,
} from './transport.ts'

/** Target profile fields consumed by {@link probeHost}. */
export interface SshHostProbeTarget extends SshConnectionOptions {
  /** Optional absolute path to a pre-installed remote helper binary or script. */
  readonly helperPath?: string | undefined
  /** Probe timeout in milliseconds; defaults to `10_000`. */
  readonly timeoutMs?: number | undefined
}

/** Structured outcome of one remote SSH health check. */
export interface SshHostProbeResult {
  /** Whether SSH connected and printed the health marker. */
  readonly ok: boolean
  /** Round-trip probe latency in milliseconds. */
  readonly latencyMs: number
  /** Epoch milliseconds when the probe completed. */
  readonly checkedAt: number
  /** Remote `uname -sm` banner when available (for example `'Linux x86_64'`). */
  readonly remoteOs?: string | undefined
  /** Resolved remote `node` executable path when installed. */
  readonly nodePath?: string | undefined
  /** Whether `node` is installed on the remote host. */
  readonly hasNode: boolean
  /** Whether the configured pre-installed helper path exists and is readable/executable. */
  readonly hasHelper: boolean
  /** Human-readable error summary when `ok` is `false`. */
  readonly error?: string | undefined
  /** Cause of a failed connection, for localized guidance. */
  readonly problem?: SshProblem | undefined
}

/** Why an SSH connection failed, as far as the OpenSSH client says. */
export type SshProblem =
  | 'unknown-host-key' | 'changed-host-key' | 'auth' | 'key-file' | 'unknown-host' | 'refused' | 'timeout' | 'no-route'
  | 'no-client' | 'other'

const SSH_PROBLEMS: readonly (readonly [SshProblem, RegExp])[] = [
  // The changed-key warning also ends with "Host key verification failed", so it is tested first.
  ['changed-host-key', /REMOTE HOST IDENTIFICATION HAS CHANGED/iu],
  ['unknown-host-key', /Host key verification failed|host key is known/iu],
  ['no-client', /spawn (?:[^\r\n]*[\\/])?ssh(?:\.exe)? ENOENT/iu],
  ['unknown-host', /Could not resolve hostname|Name or service not known/iu],
  ['key-file', /UNPROTECTED PRIVATE KEY|Load key .*(invalid format|No such file)|Identity file .* not accessible/iu],
  ['auth', /Permission denied|Too many authentication failures|incorrect passphrase/iu],
  ['refused', /Connection refused/iu],
  ['timeout', /timed out/iu],
  ['no-route', /No route to host|Network is unreachable|Connection (reset|closed) by/iu],
]

/**
 * Name the cause of a failed OpenSSH run from its error output.
 * @param detail - standard error or spawn error text.
 * @returns the first matching cause, `'other'` when none matches.
 */
export function classifySshFailure(detail: string): SshProblem {
  return SSH_PROBLEMS.find(([, pattern]) => pattern.test(detail))?.[0] ?? 'other'
}

/** Low-level SSH command runner output. */
export interface SshCommandOutput {
  /** Captured standard output text. */
  readonly stdout: string
  /** Captured standard error text. */
  readonly stderr: string
  /** Process exit code, or `null` when terminated by a signal. */
  readonly exitCode: number | null
}

/** Injectable command executor for deterministic probe and bootstrap testing. */
export type SshCommandExecutor = (
  binary: string,
  args: readonly string[],
  options: {
    readonly stdin?: string | undefined
    readonly timeoutMs: number
    readonly signal?: AbortSignal | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
  },
) => Promise<SshCommandOutput>

const PROBE_OK_MARKER = 'orsus-ok'
const PROBE_HELPER_MARKER = 'orsus-helper-ok'
const DEFAULT_PROBE_TIMEOUT_MS = 10_000

/**
 * Execute one non-interactive SSH command with bounded output capture and timeout escalation.
 * @param binary - OpenSSH binary path (`ssh` or `ssh.exe`).
 * @param args - validated OpenSSH CLI argument vector.
 * @param options - optional stdin payload, timeout, signal, and child environment.
 * @returns captured stdout, stderr, and exit code.
 */
export async function execSshCommand(
  binary: string,
  args: readonly string[],
  options: {
    readonly stdin?: string | undefined
    readonly timeoutMs: number
    readonly signal?: AbortSignal | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
  },
): Promise<SshCommandOutput> {
  const timeoutSignal = AbortSignal.timeout(options.timeoutMs)
  const combined = options.signal === undefined
    ? timeoutSignal
    : AbortSignal.any([options.signal, timeoutSignal])
  combined.throwIfAborted()

  return new Promise<SshCommandOutput>((resolve, reject) => {
    const child = spawn(binary, [...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      ...(options.env === undefined ? {} : { env: options.env }),
    })
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    const MAX_CAPTURE = 256 * 1024
    let settled = false

    const finish = (action: () => void): void => {
      if (settled) return
      settled = true
      combined.removeEventListener('abort', onAbort)
      action()
    }
    const onAbort = (): void => {
      child.kill('SIGTERM')
      const reason: unknown = options.signal?.aborted
        ? options.signal.reason
        : new Error(`SSH command timed out after ${options.timeoutMs}ms`)
      finish(() => { reject(reason instanceof Error ? reason : new Error(String(reason))) })
    }
    combined.addEventListener('abort', onAbort, { once: true })

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdoutBytes < MAX_CAPTURE) {
        stdoutChunks.push(chunk)
        stdoutBytes += chunk.length
      }
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrBytes < MAX_CAPTURE) {
        stderrChunks.push(chunk)
        stderrBytes += chunk.length
      }
    })
    child.once('error', (error) => {
      finish(() => { reject(error) })
    })
    child.once('close', (exitCode) => {
      finish(() => {
        resolve({
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
          exitCode,
        })
      })
    })
    // A remote command may end before it has read all input; `close` then reports its exit code and stderr.
    child.stdin.on('error', () => {})
    child.stdin.end(options.stdin)
  })
}

/**
 * Build the remote shell command string run by {@link probeHost}.
 * @param helperPath - optional pre-installed helper path to check on the remote host.
 * @returns POSIX shell command printing health, OS, Node path, and optional helper marker.
 */
export function buildProbeCommand(helperPath?: string): string {
  const base = `echo ${PROBE_OK_MARKER} && uname -sm && (command -v node || true)`
  if (helperPath === undefined || helperPath.trim().length === 0) return base
  const quoted = quotePosixShellArg(helperPath)
  return `${base} && (test -r ${quoted} && echo ${PROBE_HELPER_MARKER} || true)`
}

/**
 * Execute a lightweight real SSH health check against a target host.
 * Checks connectivity, remote OS (`uname -sm`), Node availability (`command -v node`),
 * and optional pre-installed helper presence.
 * @param profile - SSH host target and optional authentication/helper coordinates.
 * @param signal - optional caller cancellation.
 * @param executor - optional SSH command runner override for unit testing.
 * @returns structured health status, measured latency, OS banner, and capability flags.
 */
export async function probeHost(
  profile: SshHostProbeTarget,
  signal?: AbortSignal,
  executor: SshCommandExecutor = execSshCommand,
): Promise<SshHostProbeResult> {
  const startedAt = Date.now()
  signal?.throwIfAborted()
  try {
    validateSshConnectionOptions(profile)
  } catch (error) {
    const checkedAt = Date.now()
    return {
      ok: false,
      latencyMs: Math.max(0, checkedAt - startedAt),
      checkedAt,
      hasNode: false,
      hasHelper: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }

  const timeoutMs = profile.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS
  const platform = profile.platform ?? process.platform
  const binary = sshBinaryForPlatform(platform, profile.sshBinary)
  let askpass: SshAskpassSession | undefined
  try {
    if (profile.resolveSecret !== undefined) {
      askpass = await createAskpassSession(profile.resolveSecret, { platform })
    }
    const connectTimeoutSeconds = Math.max(1, Math.ceil(timeoutMs / 1000))
    const args = buildSshArgs({
      ...profile,
      platform,
      useAskpass: askpass !== undefined,
      connectTimeoutSeconds,
      remoteCommand: buildProbeCommand(profile.helperPath),
    })
    const env = askpass === undefined ? undefined : { ...process.env, ...askpass.env }
    const output = await executor(binary, args, { timeoutMs, signal, env })
    const checkedAt = Date.now()
    const latencyMs = Math.max(0, checkedAt - startedAt)
    const lines = output.stdout
      .split(/\r?\n/u)
      .map(line => line.trim())
      .filter(line => line.length > 0)
    const markerIndex = lines.indexOf(PROBE_OK_MARKER)
    if (output.exitCode !== 0 || markerIndex === -1) {
      const detail = output.stderr.trim() || `SSH exited with code ${String(output.exitCode)}`
      return { ok: false, latencyMs, checkedAt, hasNode: false, hasHelper: false, error: detail, problem: classifySshFailure(detail) }
    }
    const remoteOs = lines[markerIndex + 1]
    const rest = lines.slice(markerIndex + 2)
    const hasHelper = rest.includes(PROBE_HELPER_MARKER)
    const nodeCandidate = rest.find(line => line !== PROBE_HELPER_MARKER && line.startsWith('/'))
    const hasNode = nodeCandidate !== undefined
    return {
      ok: true,
      latencyMs,
      checkedAt,
      ...(remoteOs === undefined ? {} : { remoteOs }),
      ...(nodeCandidate === undefined ? {} : { nodePath: nodeCandidate }),
      hasNode,
      hasHelper,
    }
  } catch (error) {
    if (signal?.aborted) throw error
    const checkedAt = Date.now()
    const detail = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      latencyMs: Math.max(0, checkedAt - startedAt),
      checkedAt,
      hasNode: false,
      hasHelper: false,
      error: detail,
      problem: classifySshFailure(detail),
    }
  } finally {
    await askpass?.close().catch(() => {})
  }
}
