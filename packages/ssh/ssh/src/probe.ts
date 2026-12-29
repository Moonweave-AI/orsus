/**
 * Lightweight SSH reachability and capability probe for health checks and helper discovery.
 * @module @moonweaveai/orsus-ssh/probe
 */

import { spawn } from 'node:child_process'
import { once } from 'node:events'
import type { Writable } from 'node:stream'
import { createAskpassSession, type SshAskpassSession } from './askpass.ts'
import { compareVersions, HELPER_NODE_SHELL_PATTERN, helperRunsOn } from './node-runtime.ts'
import { preferredAddressArgs } from './route.ts'
import { SSH_CONNECT_TIMEOUT_SECONDS, SSH_SIGN_IN_MS, type SshSessionPool } from './session.ts'
import { classifySshFailure, type SshProblem } from './ssh-problem.ts'
import { noStartText } from './start-marker.ts'
import {
  buildSshArgs,
  decodeSshText,
  quotePosixShellArg,
  sshBinaryForPlatform,
  sshEnvironment,
  validateSshConnectionOptions,
  type SshConnectionOptions,
} from './transport.ts'

/** Target profile fields consumed by {@link probeHost}. */
export interface SshHostProbeTarget extends SshConnectionOptions {
  /** Optional absolute path to a pre-installed remote helper binary or script. */
  readonly helperPath?: string | undefined
  /**
   * Longest silence of one step in milliseconds, `10_000` by default. Without `session` the whole check may
   * take {@link SSH_SIGN_IN_MS} for the sign-in and then this long.
   */
  readonly timeoutMs?: number | undefined
  /** Files expected in the server's cache folder; the check reports the ones whose content is already right. */
  readonly cachedFiles?: readonly SshCachedFile[] | undefined
  /** Keeps the signed-in client for the next steps of connecting. */
  readonly session?: { readonly pool: SshSessionPool; readonly key: string } | undefined
  /** Node.js programs of the server looked for besides `PATH` and the home folder; defaults to the usual system places. */
  readonly systemNodePaths?: readonly string[] | undefined
}

/** A file a server keeps in `~/.cache/orsus`, with the digest of its content. */
export interface SshCachedFile {
  /** File name. */
  readonly name: string
  /** SHA-256 of the content, in hex. */
  readonly sha256: string
}

/** Structured outcome of one remote SSH health check. */
export interface SshHostProbeResult {
  /** Home folder of the login, or `/tmp` when it has none. */
  readonly home?: string | undefined
  /** Names of the {@link SshHostProbeTarget.cachedFiles} the server already has. */
  readonly cached?: readonly string[] | undefined
  /** Whether SSH connected and printed the health marker. */
  readonly ok: boolean
  /** One round trip in the open session; without a session, the time the whole check took. */
  readonly latencyMs: number
  /** Epoch milliseconds when the probe completed. */
  readonly checkedAt: number
  /** Remote `uname -sm` banner when available (for example `'Linux x86_64'`). */
  readonly remoteOs?: string | undefined
  /** Newest remote `node` that can run the helper. */
  readonly nodePath?: string | undefined
  /** Version of {@link nodePath}. */
  readonly nodeVersion?: string | undefined
  /** Whether a `node` that can run the helper is on the remote host. */
  readonly hasNode: boolean
  /** `glibc X.Y` or `musl` on a Linux host. */
  readonly libc?: string | undefined
  /** Product version of a macOS host. */
  readonly macosVersion?: string | undefined
  /** Folder a command starts in. */
  readonly workdir?: string | undefined
  /** Whether the configured pre-installed helper path exists and is readable/executable. */
  readonly hasHelper: boolean
  /** Human-readable error summary when `ok` is `false`. */
  readonly error?: string | undefined
  /** Cause of a failed connection, for localized guidance. */
  readonly problem?: SshProblem | undefined
}

export { classifySshFailure, type SshProblem }

/** Low-level SSH command runner output. */
export interface SshCommandOutput {
  /** Captured standard output text. */
  readonly stdout: string
  /** Captured standard error text. */
  readonly stderr: string
  /** Process exit code, or `null` when terminated by a signal. */
  readonly exitCode: number | null
  /** In an open session, the time from sending the command to its first output: one round trip. */
  readonly roundTripMs?: number | undefined
}

/** How one SSH command runs. */
export interface SshCommandOptions {
  /** Data for the standard input. */
  readonly stdin?: string | Uint8Array | undefined
  /** Total deadline; without one only cancellation or the end of the connection stops the command. */
  readonly timeoutMs?: number | undefined
  /** Stops the command. */
  readonly signal?: AbortSignal | undefined
  /** Environment of the SSH client. */
  readonly env?: NodeJS.ProcessEnv | undefined
  /** Working directory of the SSH client; the caller's own when absent. */
  readonly cwd?: string | undefined
  /** Called as parts of `stdin` are taken by the SSH client. */
  readonly onStdinProgress?: ((sent: number, total: number) => void) | undefined
}

/** Injectable command executor for deterministic probe and bootstrap testing. */
export type SshCommandExecutor = (binary: string, args: readonly string[], options: SshCommandOptions) => Promise<SshCommandOutput>

const PROBE_OK_MARKER = 'orsus-ok'
const PROBE_HELPER_MARKER = 'orsus-helper-ok'
const DEFAULT_PROBE_TIMEOUT_MS = 10_000
/** Longest one `node --version` of the server may take; a program that hangs is ended and passed over. */
const NODE_VERSION_SECONDS = 3
const STDIN_CHUNK_BYTES = 64 * 1024
/** Reads the probe script from standard input, which every login shell (fish and csh included) can start. */
const PROBE_SHELL = '/bin/sh -s'

const SYSTEM_NODE_PATHS = [
  '/usr/bin/node', '/usr/bin/nodejs', '/usr/local/bin/node', '/usr/local/bin/nodejs', '/snap/bin/node',
  '/opt/homebrew/bin/node', '/opt/homebrew/opt/node@24/bin/node', '/opt/homebrew/opt/node@22/bin/node',
  '/usr/local/opt/node@24/bin/node', '/usr/local/opt/node@22/bin/node', '/home/linuxbrew/.linuxbrew/bin/node',
  '/opt/conda/bin/node', '/usr/local/n/versions/node/*/bin/node',
] as const

/** Where version managers keep their programs, below `$h`, the home folder. Each is a shell pattern. */
const HOME_NODE_PATTERNS = [
  '"$h"/.cache/orsus/node-*/bin/node',
  '"${NVM_DIR:-$h/.nvm}"/versions/node/*/bin/node',
  '"${FNM_DIR:-$h/.local/share/fnm}"/node-versions/*/installation/bin/node',
  '"$h"/.fnm/node-versions/*/installation/bin/node',
  '"$h/Library/Application Support/fnm"/node-versions/*/installation/bin/node',
  '"${VOLTA_HOME:-$h/.volta}"/tools/image/node/*/bin/node',
  '"${ASDF_DATA_DIR:-$h/.asdf}"/installs/nodejs/*/bin/node',
  '"${MISE_DATA_DIR:-$h/.local/share/mise}"/installs/node/*/bin/node',
  '"${N_PREFIX:-$h/n}"/bin/node',
  '"$h"/miniconda3/bin/node', '"$h"/miniconda3/envs/*/bin/node',
  '"$h"/anaconda3/bin/node', '"$h"/anaconda3/envs/*/bin/node',
  '"$h"/miniforge3/bin/node', '"$h"/miniforge3/envs/*/bin/node',
  '"$h"/mambaforge/bin/node', '"$h"/micromamba/envs/*/bin/node',
  '"$h"/.linuxbrew/bin/node',
  '"$h"/.local/bin/node', '"$h"/.local/node/bin/node', '"$h"/.local/share/pnpm/nodejs/*/bin/node',
] as const

/** Hand `data` to the client in parts, waiting whenever its pipe is full. */
async function feed(
  stdin: Writable,
  data: Uint8Array,
  onProgress: ((sent: number, total: number) => void) | undefined,
): Promise<void> {
  for (let offset = 0; offset < data.length; offset += STDIN_CHUNK_BYTES) {
    const chunk = data.subarray(offset, offset + STDIN_CHUNK_BYTES)
    if (!stdin.write(chunk)) await once(stdin, 'drain')
    onProgress?.(offset + chunk.length, data.length)
  }
  stdin.end()
}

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
  options: SshCommandOptions,
): Promise<SshCommandOutput> {
  const signals = [
    ...(options.signal === undefined ? [] : [options.signal]),
    ...(options.timeoutMs === undefined ? [] : [AbortSignal.timeout(options.timeoutMs)]),
  ]
  const combined = AbortSignal.any(signals)
  combined.throwIfAborted()

  return new Promise<SshCommandOutput>((resolve, reject) => {
    const child = spawn(binary, [...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: sshEnvironment(options.env),
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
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
        : new Error(`SSH command timed out after ${String(options.timeoutMs)}ms`)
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
          stderr: decodeSshText(Buffer.concat(stderrChunks)),
          exitCode,
        })
      })
    })
    // A remote command may end before it has read all input; `close` then reports its exit code and stderr.
    child.stdin.on('error', () => {})
    if (typeof options.stdin === 'string' || options.stdin === undefined) child.stdin.end(options.stdin)
    else void feed(child.stdin, options.stdin, options.onStdinProgress).catch(() => {})
  })
}

/**
 * Build the POSIX `sh` script run by {@link probeHost}. It starts no login script and asks each `node` it
 * finds for its version, those in folders named after a release first and newest first, until one can run
 * the helper.
 * @param helperPath - optional pre-installed helper path to check on the remote host.
 * @param systemNodePaths - programs outside `PATH` and the home folder; defaults to the usual system places.
 * @param cachedFiles - files to look for in the cache folder, compared by digest.
 * @returns script printing health, system facts, the cached files found, one line per Node.js asked and the
 *   optional helper marker.
 */
export function buildProbeCommand(helperPath?: string, systemNodePaths: readonly string[] = SYSTEM_NODE_PATHS,
  cachedFiles: readonly SshCachedFile[] = []): string {
  const patterns = [...HOME_NODE_PATTERNS, ...systemNodePaths.map(path => path.includes('*') ? path : quotePosixShellArg(path))]
  const helper = helperPath === undefined || helperPath.trim().length === 0
    ? []
    : [`test -r ${quotePosixShellArg(helperPath)} && echo ${PROBE_HELPER_MARKER}`]
  return [
    // A start-up file can leave a line unfinished, which the marker must not join.
    'echo',
    `echo ${PROBE_OK_MARKER}`,
    'uname -sm',
    'echo "orsus-pwd $PWD"',
    'if [ "$(uname -s)" = Linux ]; then',
    '  if v=$(getconf GNU_LIBC_VERSION 2>/dev/null) && [ -n "$v" ]; then echo "orsus-libc $v"',
    '  else for l in /lib/ld-musl-*; do [ -e "$l" ] && { echo "orsus-libc musl"; break; }; done; fi',
    'fi',
    'if command -v sw_vers >/dev/null 2>&1; then echo "orsus-macos $(sw_vers -productVersion)"; fi',
    'found() { if [ -f "$1" ] && [ -x "$1" ]; then printf "%s\\n" "$1"; fi; }',
    // A candidate must not read the rest of the script or of the list from standard input. The watchdog holds
    // none of the output, so that nothing waits for its `sleep`.
    'version_of() { "$1" --version </dev/null 2>/dev/null & p=$!; '
    + `(sleep ${String(NODE_VERSION_SECONDS)}; kill -9 "$p") </dev/null >/dev/null 2>&1 & w=$!; `
    + 'wait "$p" 2>/dev/null; r=$?; kill "$w" 2>/dev/null; return "$r"; }',
    'h=${HOME:-/nonexistent}',
    // The tools of the search are in the system folders, whatever the account's `PATH` lists.
    'account_path=$PATH; PATH=$PATH:/usr/bin:/bin',
    'echo "orsus-home ${HOME:-/tmp}"',
    ...cachedFiles.length === 0 ? [] : [
      'digest() { { sha256sum "$1" || shasum -a 256 "$1"; } 2>/dev/null | cut -c1-64; }',
      ...cachedFiles.map(file => `[ "$(digest "\${HOME:-/tmp}/.cache/orsus/${file.name}")" = ${file.sha256} ] && echo "orsus-cached ${file.name}"`),
    ],
    `candidates() { for n in ${patterns.join(' ')}; do found "$n"; done; IFS=:; `
    + 'for d in $account_path; do case $d in /*) found "$d/node"; found "$d/nodejs";; esac; done; unset IFS; }',
    // The release a folder is named after sorts first; the order of listing breaks a tie.
    'candidates | awk \'{ v = "000000000000000"; if (match($0, /[0-9]+\\.[0-9]+\\.[0-9]+/)) { '
    + 'split(substr($0, RSTART, RLENGTH), r, "."); v = sprintf("%05d%05d%05d", r[1], r[2], r[3]) } '
    + 'printf "%s %07d %s\\n", v, 9999999 - NR, $0 }\' | sort -r | while read -r key order n; do',
    '  v=$(version_of "$n") || continue',
    '  case $v in v[0-9]*) printf "orsus-node %s %s\\n" "$v" "$n";; esac',
    `  case $v in ${HELPER_NODE_SHELL_PATTERN}) break;; esac`,
    'done',
    ...helper,
    'exit 0',
    '',
  ].join('\n')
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
      askpass = await createAskpassSession(profile.resolveSecret, { platform, connection: profile })
    }
    const run = profile.session === undefined ? executor
      : profile.session.pool.executor(profile.session.key, executor, () => preferredAddressArgs({ ...profile, platform }))
    const args = buildSshArgs({
      ...profile,
      platform,
      useAskpass: askpass !== undefined,
      connectTimeoutSeconds: SSH_CONNECT_TIMEOUT_SECONDS,
      remoteCommand: PROBE_SHELL,
    })
    const stdin = buildProbeCommand(profile.helperPath, profile.systemNodePaths, profile.cachedFiles)
    const output = await run(binary, [...askpass?.args ?? [], ...args], {
      stdin, timeoutMs: profile.session === undefined ? SSH_SIGN_IN_MS + timeoutMs : timeoutMs, signal, ...askpass?.processOptions(),
    })
    const checkedAt = Date.now()
    const latencyMs = profile.session === undefined ? Math.max(0, checkedAt - startedAt)
      : output.roundTripMs ?? Math.max(0, checkedAt - startedAt)
    const lines = output.stdout
      .split(/\r?\n/u)
      .map(line => line.trim())
      .filter(line => line.length > 0)
    const markerIndex = lines.indexOf(PROBE_OK_MARKER)
    if (output.exitCode !== 0 || markerIndex === -1) {
      // A command that succeeded without running the script was replaced by the account's start-up files.
      const said = output.stderr.trim() || (output.exitCode === 0
        ? noStartText(output.stdout) : `SSH exited with code ${String(output.exitCode)}`)
      // Names the sign-in an older client leaves out, for the reason given with a refusal.
      const detail = askpass?.olderClient === true ? `\x1eorsus-ssh:older-client\n${said}` : said
      return { ok: false, latencyMs, checkedAt, hasNode: false, hasHelper: false, error: detail, problem: classifySshFailure(detail) }
    }
    const remoteOs = lines[markerIndex + 1]
    const rest = lines.slice(markerIndex + 2)
    const value = (marker: string): string | undefined =>
      rest.find(line => line.startsWith(`${marker} `))?.slice(marker.length + 1)
    const hasHelper = rest.includes(PROBE_HELPER_MARKER)
    let best: { version: string; path: string } | undefined
    for (const line of rest) {
      const found = /^orsus-node (v\S+) (\/.*)$/u.exec(line)
      const [, version, path] = found ?? []
      if (version === undefined || path === undefined || !helperRunsOn(version)) continue
      // The first listed wins a tie, so a manager's real folder is preferred over its stand-in on `PATH`.
      if (best === undefined || compareVersions(version, best.version) > 0) best = { version, path }
    }
    const libc = value('orsus-libc')
    const macosVersion = value('orsus-macos')
    const workdir = value('orsus-pwd')
    const home = value('orsus-home')
    const cached = rest.filter(line => line.startsWith('orsus-cached ')).map(line => line.slice('orsus-cached '.length))
    return {
      ok: true,
      latencyMs,
      checkedAt,
      ...(remoteOs === undefined ? {} : { remoteOs }),
      ...(best === undefined ? {} : { nodePath: best.path, nodeVersion: best.version }),
      ...(libc === undefined ? {} : { libc }),
      ...(macosVersion === undefined ? {} : { macosVersion }),
      ...(workdir === undefined ? {} : { workdir }),
      ...(home === undefined ? {} : { home }),
      ...(cached.length === 0 ? {} : { cached }),
      hasNode: best !== undefined,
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
