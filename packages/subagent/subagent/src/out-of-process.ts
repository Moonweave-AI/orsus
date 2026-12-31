/**
 * Provider-side vocabulary for OUT-OF-PROCESS subagent backends — the pieces
 * that enforce this seam's own contracts around a child in another process:
 * the no-capabilities advertisement, timing-bound validation, child
 * working-directory validation, the never-reject result settlement, and the standard
 * run-handle publication. Backends compose these with their own wire drivers;
 * the process machinery itself (spawn, env scrub, managed-range teardown)
 * belongs to the `orsus-subprocess` seam.
 *
 * @module @moonweaveai/orsus-subagent/out-of-process
 */

import { execFileSync } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { basename, isAbsolute } from 'node:path'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { ContentBlock } from '@moonweaveai/orsus-llm'
import type { WorkingDirectoryService } from '@moonweaveai/orsus-working-directory'
import { withErrorOutput } from './start-failure.ts'
import type { SubagentCapabilities, SubagentResult, SubagentRun, SubagentStopReason } from './types.ts'

/** Maximum UTF-8 size of {@link SubagentResult.diagnostic}. */
const MAX_SUBAGENT_DIAGNOSTIC_BYTES = 4_096

const DIAGNOSTIC_TRUNCATION_SUFFIX = '\n[diagnostic truncated]'
const utf8Encoder = new TextEncoder()
const utf8Decoder = new TextDecoder()

/**
 * Limit provider-authored failure detail without splitting a UTF-8 sequence.
 * @param diagnostic - safe diagnostic text produced by the provider.
 * @returns the original text, or a visibly truncated value within the limit.
 */
function limitSubagentDiagnostic(diagnostic: string): string {
  const bytes = utf8Encoder.encode(diagnostic)
  if (bytes.byteLength <= MAX_SUBAGENT_DIAGNOSTIC_BYTES) return diagnostic

  const suffixBytes = utf8Encoder.encode(DIAGNOSTIC_TRUNCATION_SUFFIX).byteLength
  let prefixBytes = MAX_SUBAGENT_DIAGNOSTIC_BYTES - suffixBytes
  while (((bytes[prefixBytes] as number) & 0b1100_0000) === 0b1000_0000) {
    prefixBytes -= 1
  }
  return utf8Decoder.decode(bytes.subarray(0, prefixBytes))
    + DIAGNOSTIC_TRUNCATION_SUFFIX
}

/** Enforce the byte limit on a provider-returned diagnostic. */
function normalizeSubagentDiagnostic(result: SubagentResult): SubagentResult {
  return result.diagnostic === undefined
    ? result
    : { ...result, diagnostic: limitSubagentDiagnostic(result.diagnostic) }
}

/**
 * The capability advertisement of an out-of-process backend: NONE. A child in
 * another process cannot honor parent-enforced start features
 * (`agentOptions`/`agentPreset`/`outputSchema`/`maxDepth`), so the service rejects a
 * request needing any of them before `start` runs — never accepted-then-ignored.
 */
export const NO_START_CAPABILITIES: SubagentCapabilities = Object.freeze({
  agentOptions: false,
  agentPreset: false,
  outputSchema: false,
  depthLimit: false,
})

/**
 * Assert a configured timing bound is a positive finite number (it bounds a
 * teardown or shutdown wait; zero, negative, or NaN would skip or wedge it).
 * @param prefix - the consuming plugin's diagnostic prefix (e.g. `subagent-acp`).
 * @param name - the config field name, for the diagnostic.
 * @param value - the configured value.
 */
export function assertPositiveFinite(prefix: string, name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${prefix}: ${name} must be a positive finite number`)
  }
}

/**
 * Why an agent program cannot work in a folder. `remote` names a folder of an SSH host or an agent computer; `network`
 * a Windows network folder for a program that a batch file starts.
 */
export type UnusableFolderReason = 'relative' | 'missing' | 'not-a-folder' | 'no-access' | 'remote' | 'network'

const FOLDER_REASONS: Record<UnusableFolderReason, string> = {
  relative: 'it must be an absolute path',
  missing: 'it does not exist on this computer',
  'not-a-folder': 'it is a file, not a folder',
  'no-access': 'Orsus may not open it',
  remote: 'it is on another computer, and this program runs only on this one',
  network: 'Windows cannot start this program in a network folder; map the folder to a drive letter',
}

/** A folder that an agent program cannot start in. */
export class UnusableFolderError extends Error {
  /**
   * @param folder - the folder as given.
   * @param reason - what is wrong with it.
   * @param prefix - the consuming plugin's diagnostic prefix.
   */
  constructor(readonly folder: string, readonly reason: UnusableFolderReason, prefix?: string) {
    super(`${prefix === undefined ? '' : `${prefix}: `}cannot work in the folder "${folder}": ${FOLDER_REASONS[reason]}`)
    this.name = 'UnusableFolderError'
  }
}

/**
 * The part of a start failure that an unusable folder decides. The person needs the folder's name to choose another one,
 * and the model already knows it as its own working folder.
 * @param cause - what stopped the start.
 * @returns the failure category with the folder and the reason, or `undefined` for any other cause.
 */
export function folderFailureOf(cause: unknown): { readonly category: 'folder' | 'folder-remote'; readonly output: string } | undefined {
  if (!(cause instanceof UnusableFolderError)) return undefined
  return { category: cause.reason === 'remote' ? 'folder-remote' : 'folder', output: `${cause.folder}: ${FOLDER_REASONS[cause.reason]}` }
}

/**
 * The folder of a conversation, for a command-line agent that runs on this computer.
 * @param directory - the working-directory service.
 * @param agent - agent of the conversation.
 * @param signal - cancellation of the folder check.
 * @returns the existing folder.
 * @throws {UnusableFolderError} when the conversation works on an SSH host or an agent computer.
 */
export async function cliWorkFolder(directory: WorkingDirectoryService, agent: Agent, signal?: AbortSignal): Promise<string> {
  committedHostFolder(directory, agent)
  return directory.ensure(agent, signal)
}

/**
 * The folder a conversation has chosen on this computer, without a look at the disk.
 * @param directory - the working-directory service.
 * @param agent - agent of the conversation.
 * @returns the folder.
 * @throws {UnusableFolderError} when the conversation works on an SSH host or an agent computer.
 */
export function committedHostFolder(directory: WorkingDirectoryService, agent: Agent): string {
  const folder = directory.get(agent.session)
  if (directory.location(agent.session).kind !== 'host') throw new UnusableFolderError(folder, 'remote')
  return folder
}

/**
 * Word an unusable folder like every other start failure of a command-line agent.
 * @param program - name of the program.
 * @param cause - the folder and the reason.
 * @returns the failure to report.
 */
export function folderStartFailure(program: string, cause: UnusableFolderError): Error {
  const facts = folderFailureOf(cause)
  return new Error(withErrorOutput(`Subagent failure (program: ${program}; stage: start; category: ${facts?.category ?? 'folder'})`, facts?.output), { cause })
}

/**
 * What keeps a process from starting in `path`. The search-permission probe matters: `statSync().isDirectory()` is true
 * for a mode-600 directory, but a subprocess cwd needs `X_OK` or spawn fails EACCES.
 */
function folderFault(path: string): UnusableFolderReason | undefined {
  if (!isAbsolute(path)) return 'relative'
  try {
    if (!statSync(path).isDirectory()) return 'not-a-folder'
    accessSync(path, constants.X_OK)
    return undefined
  } catch (error: unknown) {
    const code: unknown = error instanceof Error ? Reflect.get(error, 'code') : undefined
    return code === 'EACCES' || code === 'EPERM' ? 'no-access' : 'missing'
  }
}

/**
 * Assert `cwd` can actually host the child: absolute (it doubles as the
 * child's workspace identity, and a relative path would be re-anchored to the
 * server process's launch directory) and an existing directory (fail here,
 * before the process boundary, instead of as an ambiguous spawn ENOENT).
 * @param prefix - the consuming plugin's diagnostic prefix.
 * @param cwd - the candidate working directory.
 * @param failure - turns the reason into the plugin's own start failure.
 * @returns `cwd`, validated.
 * @throws {UnusableFolderError} when a process cannot start in it, or what `failure` makes of it.
 */
export function assertUsableCwd(prefix: string, cwd: string, failure?: (cause: UnusableFolderError) => Error): string {
  const reason = folderFault(cwd)
  if (reason === undefined) return cwd
  const error = new UnusableFolderError(cwd, reason, prefix)
  throw failure === undefined ? error : failure(error)
}

/**
 * Assert that the program about to start keeps `cwd`: `cmd.exe` prints a warning about a network folder and then works
 * in the Windows folder instead.
 * @param prefix - the consuming plugin's diagnostic prefix.
 * @param argv - what is about to be spawned.
 * @param cwd - its working directory.
 * @param failure - turns the reason into the plugin's own start failure.
 * @throws {UnusableFolderError} for a batch file in a network folder, or what `failure` makes of it.
 */
export function assertBatchFileFolder(
  prefix: string, argv: readonly string[], cwd: string, failure?: (cause: UnusableFolderError) => Error,
): void {
  if (/(?:^|[\\/])cmd(?:\.exe)?$/iu.test(argv[0] ?? '') && /^[\\/]{2}(?![?.][\\/])/u.test(cwd)) {
    const error = new UnusableFolderError(cwd, 'network', prefix)
    throw failure === undefined ? error : failure(error)
  }
}

/** Normalize an unknown thrown value to an Error (the catch binding is `unknown`). */
function toError(value: unknown): Error {
  // The rejecting surfaces (wire clients, spawn failures) only throw
  // `Error`s; the `String(value)` arm is a defensive fallback for a non-Error
  // throw the typed surfaces cannot produce.
  /* v8 ignore next */
  return value instanceof Error ? value : new Error(String(value))
}

/** Inputs to {@link settleRunResult}. */
export interface RunResultSettlement {
  /** The turn attempt (typically racing local cancellation); returns the terminal result. */
  attempt: () => Promise<SubagentResult>
  /** Snapshot the provider exposes when cancellation or failure wins settlement. */
  collectOutput: () => readonly ContentBlock[]
  /** Snapshot safe provider-authored detail when a failure wins settlement. */
  collectDiagnostic?: (() => string | undefined) | undefined
  /** Whether local cancellation settled before the attempt's outcome is observed. */
  cancelled: () => boolean
  /** Diagnostic sink for a failure flattened to a stop reason; a throw from it is contained. */
  onError?: ((error: Error, stopReason: SubagentStopReason) => void) | undefined
  /** The request's cancellation signal (the listener is removed at settlement). */
  signal: AbortSignal
  /** The abort listener registered on {@link signal} at start. */
  onAbort: () => void
}

/**
 * Settle an out-of-process run result under the seam contract: `result` never
 * rejects after publication. A normally completed or rejected attempt resolves
 * as `aborted` when cancellation already settled locally; another rejection is
 * flattened to `stopReason: 'error'` through the contained diagnostic sink.
 * Provider-returned diagnostics use the same byte limit. The abort listener is
 * removed on every path.
 * @param parts - the attempt, output snapshot, cancellation state, sink, and signal wiring.
 * @returns the terminal result (never a rejection).
 */
export async function settleRunResult(parts: RunResultSettlement): Promise<SubagentResult> {
  try {
    const result = await parts.attempt()
    return parts.cancelled()
      ? { output: parts.collectOutput(), stopReason: 'aborted' }
      : normalizeSubagentDiagnostic(result)
  } catch (error: unknown) {
    // Cover a rejection already queued when cancellation arrives.
    if (parts.cancelled()) return { output: parts.collectOutput(), stopReason: 'aborted' }
    // Flatten post-publication transport failures while preserving diagnostics.
    try {
      parts.onError?.(toError(error), 'error')
    } catch {
      // The diagnostic sink cannot reject the run result.
    }
    const collected = parts.collectDiagnostic?.()
    const diagnostic = collected === undefined
      ? undefined
      : limitSubagentDiagnostic(collected)
    return {
      output: parts.collectOutput(),
      ...diagnostic === undefined ? {} : { diagnostic },
      stopReason: 'error',
    }
  } finally {
    parts.signal.removeEventListener('abort', parts.onAbort)
  }
}

/** Inputs to {@link subprocessRunHandle}. */
export interface SubprocessRunHandleParts {
  /** The parent-scoped run id. */
  id: SubagentRun['id']
  /** The flattened, never-rejecting result (the seam contract). */
  result: Promise<SubagentResult>
  /** The request's cancellation signal (the listener is removed on dispose). */
  signal: AbortSignal
  /** The abort listener registered on {@link signal} at start. */
  onAbort: () => void
  /** Settle local cancellation so {@link result} resolves without the child. */
  requestCancel: () => void
  /** Tear the child process down to quiescence (backend-owned ladder). */
  teardown: () => Promise<void>
}

/**
 * Publish the seam run handle for an out-of-process child. `dispose()` is
 * idempotent (one memoized teardown): it removes the abort listener, settles
 * local cancellation — there is no assumption the child cooperates — and then
 * awaits the backend's teardown to actual exit.
 * @param parts - the run identity, result, cancellation wiring, and teardown.
 * @returns the external run handle.
 */
export function subprocessRunHandle(parts: SubprocessRunHandleParts): SubagentRun {
  let disposal: Promise<void> | undefined
  return {
    id: parts.id,
    result: parts.result,
    dispose(): Promise<void> {
      if (disposal !== undefined) return disposal
      parts.signal.removeEventListener('abort', parts.onAbort)
      parts.requestCancel()
      disposal = parts.teardown()
      return disposal
    },
  }
}

/** Controllable POSIX `SIGSTOP` / `SIGCONT` process suspension helper for out-of-process child handles. */
export interface PosixPauseController {
  /** Suspend the live child process (`SIGSTOP` on POSIX) and pause stdout flow. */
  pause(): Promise<boolean>
  /** Resume a suspended child process (`SIGCONT` on POSIX) and resume stdout flow. */
  resume(): Promise<boolean>
  /** Synchronously resume if currently suspended (call before interrupt/terminate). */
  resumeIfPaused(): void
}

function discoverDirectChildPids(commandHint: string): number[] {
  if (process.platform === 'win32') return []
  const token = basename(commandHint).trim().toLowerCase()
  if (token.length === 0) return []
  try {
    const out = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], {
      encoding: 'utf8',
      timeout: 1_500,
    })
    const parentPid = String(process.pid)
    const matched: number[] = []
    for (const line of out.split(/\r?\n/u)) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.+)$/u.exec(line)
      if (m === null || m[2] !== parentPid) continue
      const cmd = (m[3] ?? '').toLowerCase()
      if (cmd.includes(token)) {
        const pid = Number.parseInt(m[1] ?? '', 10)
        if (Number.isSafeInteger(pid) && pid > 0) matched.push(pid)
      }
    }
    return matched
  } catch {
    return []
  }
}

/**
 * Build a POSIX `SIGSTOP` / `SIGCONT` pause/resume controller around an out-of-process handle.
 * Uses `child.pid` directly when exposed, otherwise locates matching direct child PIDs on POSIX
 * and pairs process suspension with stdout stream backpressure.
 * @param child - Live subprocess handle (with optional numeric `pid` and `stdout` stream).
 * @param commandHint - Executable name or path hint used when `child.pid` is hidden by a wrapper.
 * @returns Controller exposing `pause()`, `resume()`, and `resumeIfPaused()`.
 */
export function createPosixPauseController(
  child: {
    readonly pid?: number | undefined
    readonly stdout?: { pause(): unknown; resume(): unknown } | null | undefined
  },
  commandHint: string,
): PosixPauseController {
  let paused = false
  let suspendedPids: number[] = []

  const resolvePids = (): number[] => {
    if (typeof child.pid === 'number' && Number.isSafeInteger(child.pid) && child.pid > 0) {
      return [child.pid]
    }
    return discoverDirectChildPids(commandHint)
  }

  const signalPids = (pids: readonly number[], sig: 'SIGSTOP' | 'SIGCONT'): boolean => {
    if (process.platform === 'win32') return false
    let signalled = false
    for (const pid of pids) {
      try {
        process.kill(pid, sig)
        signalled = true
      } catch {
        // Process may have exited concurrently.
      }
    }
    return signalled
  }

  const resumeIfPaused = (): void => {
    if (!paused) return
    paused = false
    const targets = suspendedPids.length > 0 ? suspendedPids : resolvePids()
    suspendedPids = []
    signalPids(targets, 'SIGCONT')
    try {
      child.stdout?.resume()
    } catch {
      // Ignore already-closed stdout.
    }
  }

  return {
    pause(): Promise<boolean> {
      if (paused) return Promise.resolve(true)
      const targets = resolvePids()
      const signalled = signalPids(targets, 'SIGSTOP')
      if (signalled) suspendedPids = targets
      try {
        child.stdout?.pause()
      } catch {
        // Ignore already-closed stdout.
      }
      paused = true
      return Promise.resolve(signalled || process.platform !== 'win32')
    },
    resume(): Promise<boolean> {
      if (!paused) return Promise.resolve(true)
      resumeIfPaused()
      return Promise.resolve(true)
    },
    resumeIfPaused,
  }
}
