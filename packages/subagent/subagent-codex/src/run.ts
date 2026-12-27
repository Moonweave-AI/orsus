/**
 * One-shot Codex child lifecycle: spawn the real app-server through the
 * subprocess seam, publish only after initialization and ephemeral thread
 * creation, flatten post-publication failures, and dispose to whole-range
 * quiescence.
 *
 * @module @moonweaveai/orsus-subagent-codex/run
 */

import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { brandString } from '@moonweaveai/orsus-brand'
import type { ContentBlock } from '@moonweaveai/orsus-llm'
import type { SessionId } from '@moonweaveai/orsus-session'
import {
  answeredError,
  classifyStartFailure,
  createOutputTail,
  createPosixPauseController,
  DEFAULT_START_TIMEOUT_MS,
  startDeadline,
  withErrorOutput,
  type StartFailureCategory,
  resolveExecutableOnPath,
  settleRunResult,
  subprocessRunHandle,
  type HarnessApprovalForwardResult,
  type HarnessRunEvent,
  type HarnessTelemetry,
  type SubagentResult,
  type SubagentRun,
  type SubagentStartRequest,
  type SubagentStopReason,
  hostArgv,
} from '@moonweaveai/orsus-subagent'
import type {
  SubprocessHandle,
  SubprocessOutcome,
  SubprocessSpawnSpec,
} from '@moonweaveai/orsus-subprocess'
import {
  CodexAppServerWire,
  type CodexApprovalPrompt,
  type CodexWireFailureFacts,
} from './wire.ts'

export type { CodexApprovalPrompt } from './wire.ts'

/** Extended Codex run handle exposing live interrupt, steer, POSIX pause/resume, and token/cost telemetry. */
export interface CodexSubagentRun extends SubagentRun {
  /** Issue best-effort remote turn/interrupt and local cancellation. */
  interrupt(): void
  /** Deliver a mid-run steering prompt to the active Codex app-server turn. */
  steer(message: string): Promise<boolean>
  /** Suspend the Codex child process (`SIGSTOP` on POSIX). */
  pause(): Promise<boolean>
  /** Resume a suspended Codex child process (`SIGCONT` on POSIX). */
  resume(): Promise<boolean>
  /** Read latest accumulated token/cost telemetry observed from app-server events. */
  telemetry(): HarnessTelemetry
}

/** Default POSIX grace between subprocess termination tiers. */
export const DEFAULT_DISPOSE_GRACE_MS = 3_000

interface CodexPackageManifest {
  readonly bin: {
    readonly codex: string
  }
}

const codexPackageJsonPath = createRequire(import.meta.url).resolve('@openai/codex/package.json')
const codexPackageManifest = JSON.parse(
  readFileSync(codexPackageJsonPath, 'utf8'),
) as CodexPackageManifest

/** Absolute package-local JavaScript wrapper selected by the package manifest. */
const CODEX_PACKAGE_BIN = resolve(
  dirname(codexPackageJsonPath),
  codexPackageManifest.bin.codex,
)

/** Profile-selectable non-interactive Codex permission mode. */
export type CodexPermissionMode =
  | 'never'
  | 'approve-for-me'
  | 'dangerously-bypass-approvals-and-sandbox'

/** Native non-interactive Codex modes mapped to official `thread/start` fields. */
export const CODEX_PERMISSION_MODES = [
  'never',
  'approve-for-me',
  'dangerously-bypass-approvals-and-sandbox',
] as const satisfies readonly CodexPermissionMode[]

/** Safe default for unattended Codex runs. */
export const DEFAULT_CODEX_PERMISSION_MODE: CodexPermissionMode = 'never'

type CodexFailureStage =
  | 'initialize'
  | 'thread-start'
  | CodexWireFailureFacts['stage']
  | 'process'
  | 'teardown'

type CodexFailureCategory =
  | CodexWireFailureFacts['category']
  | StartFailureCategory
  | 'configuration'
  | 'process'

interface CodexFailureFacts {
  readonly stage: CodexFailureStage
  readonly category: CodexFailureCategory
  readonly httpStatus?: number | undefined
  readonly outcome?: SubprocessOutcome | undefined
  /** Operating-system code of a failed launch. */
  readonly code?: string | undefined
  /** Last lines of the program's error output, without secrets. */
  readonly output?: string | undefined
}

/** A permission decision follows the failure line, so the program's error output stays last. */
function failureDiagnostic(facts: CodexFailureFacts, decided?: string): string {
  const fields = [
    'product: Codex',
    `stage: ${facts.stage}`,
    `category: ${facts.category}`,
  ]
  if (facts.httpStatus !== undefined) {
    fields.push(`HTTP status: ${facts.httpStatus}`)
  }
  const processFields = [
    ['exit code', facts.outcome?.exitCode],
    ['signal', facts.outcome?.signal],
    ['code', facts.code],
  ] as const
  for (const [label, value] of processFields) {
    if (value !== null && value !== undefined) fields.push(`${label}: ${value}`)
  }
  const line = `Product subagent failure (${fields.join('; ')})`
  return withErrorOutput(decided === undefined ? line : `${line}\n${decided}`, facts.output)
}

class CodexRunFailure extends Error {
  constructor(
    readonly facts: CodexFailureFacts,
    cause?: unknown,
  ) {
    super(
      `subagent-codex: ${failureDiagnostic(facts)}`,
      cause === undefined ? undefined : { cause },
    )
    this.name = 'CodexRunFailure'
  }
}

/** A program that could not be launched never ran, whatever the launch error looks like. */
function launchFailureOf(error: unknown): ReturnType<typeof classifyStartFailure> {
  const failure = classifyStartFailure({ error })
  return failure.category === 'unknown' ? { category: 'process-start' } : failure
}

/**
 * Report a working folder that the app-server cannot start in.
 * @param cause Original Host failure retained for internal diagnostics.
 * @returns A startup failure whose message contains only fixed safe facts.
 */
export function codexStartupFailure(cause: unknown): Error {
  return new CodexRunFailure({
    stage: 'initialize',
    category: 'configuration',
  }, cause)
}

/**
 * Whether the `@openai/codex` package on disk has the program for this computer. A packaged application leaves it
 * out: Orsus then runs only the Codex the person installed.
 * @returns `false` when the bundled wrapper could not start anything.
 */
export function bundledCodexAvailable(): boolean {
  try {
    createRequire(codexPackageJsonPath).resolve(`@openai/codex-${process.platform}-${process.arch}/package.json`)
    return true
  } catch (_platformPackageAbsent) {
    return false
  }
}

/**
 * Resolve the Codex app-server launch command, preferring the discovered `PATH`
 * `codex` executable before falling back to the bundled `@openai/codex` wrapper.
 * @param env - Environment map supplying `PATH` (defaults to `process.env`).
 * @param executable - Program the harness registry found; it wins over a search of `PATH`.
 * @returns Executable and fixed `app-server --stdio` arguments.
 */
export function codexAppServerArgv(
  env: Readonly<Record<string, string | undefined>> = process.env,
  executable?: string,
): string[] {
  const discovered = executable ?? resolveExecutableOnPath('codex', env)
  if (discovered !== undefined) {
    // A Windows `.cmd` shim is started through the program it names.
    return hostArgv(discovered, ['app-server', '--stdio'], { platform: process.platform, env, home: homedir() })
  }
  return [process.execPath, CODEX_PACKAGE_BIN, 'app-server', '--stdio']
}

/** Fully resolved inputs for one Codex app-server run. */
export interface CodexRunSpec {
  /** Selected child working directory, also supplied to `thread/start`. */
  readonly cwd: string
  /** Profile-selected native model; omitted to preserve Codex settings. */
  readonly model?: string
  /** `thread/start` permission fields that replace the permission mode's. */
  readonly threadParams?: Readonly<Record<string, string>>
  /** The `codex` program found on this computer. */
  readonly executable?: string | undefined
  /** Profile-selected native non-interactive permission mode. */
  readonly permissionMode: CodexPermissionMode
  /** Explicit deployment/test environment layered after the shared scrub. */
  readonly env: Record<string, string>
  /** Subprocess termination grace passed to the shared managed-range owner. */
  readonly disposeGraceMs: number
  /** Time allowed for `initialize` and `thread/start`; {@link DEFAULT_START_TIMEOUT_MS} when omitted. */
  readonly startTimeoutMs?: number
  /** Test replacement for {@link bundledCodexAvailable}. */
  readonly bundledAvailable?: () => boolean
  /** Shared subprocess service spawn operation. */
  readonly spawn: (spec: SubprocessSpawnSpec) => SubprocessHandle
  /** Optional harness identifier attached to normalized {@link HarnessRunEvent} emissions. */
  readonly harnessId?: string | undefined
  /** Optional scheduler run identifier attached to normalized {@link HarnessRunEvent} emissions. */
  readonly runId?: string | undefined
  /** Optional normalized event sink receiving output chunks, tool calls, approvals, and telemetry. */
  readonly onEvent?: ((event: HarnessRunEvent) => void) | undefined
  /** Optional unified approval bridge forwarding Codex approval requests to `ctx.approval`. */
  readonly requestApproval?: ((prompt: CodexApprovalPrompt) => Promise<HarnessApprovalForwardResult>) | undefined
  /** Diagnostic sink for a post-publication error flattened into a result. */
  readonly onError?: (error: Error, stopReason: SubagentStopReason) => void
}

function thrown(value: unknown): Error {
  /* v8 ignore next -- typed subprocess/wire failures reject with Error. */
  return value instanceof Error ? value : new Error(String(value))
}

/**
 * Validate and preserve the one-shot task before crossing the process boundary.
 * @param prompt - task content accepted from the shared subagent service.
 * @returns the exact non-empty text block sequence.
 */
export function textTask(prompt: readonly ContentBlock[]): string[] {
  if (prompt.length === 0) {
    throw new Error('subagent-codex: the one-shot task must contain only text blocks')
  }
  const texts: string[] = []
  for (const block of prompt) {
    if (block.type !== 'text') {
      throw new Error('subagent-codex: the one-shot task must contain only text blocks')
    }
    texts.push(block.text)
  }
  if (texts.every(text => text.trim().length === 0)) {
    throw new Error('subagent-codex: the one-shot task must not be empty')
  }
  return texts
}

/**
 * Close the private wire, terminate the managed range, and wait for the
 * subprocess owner to prove it is quiescent.
 * @param wire - private app-server protocol connection.
 * @param child - shared-service handle that owns the managed range.
 */
export async function disposeCodexChild(
  wire: CodexAppServerWire,
  child: SubprocessHandle,
): Promise<void> {
  wire.close()

  let outcome: SubprocessOutcome | undefined
  void child.done.then(
    (value) => { outcome = value },
    () => {},
  )
  try {
    child.stdin?.end()
  } catch {
    // A concurrently closed stdin does not change range ownership below.
  }
  child.terminate()
  try {
    await child.waitForExit()
  } catch (error: unknown) {
    throw new CodexRunFailure({
      stage: 'teardown',
      category: 'unknown',
      outcome,
    }, thrown(error))
  }
  await child.done.catch(() => {})
}

/**
 * Start the real `codex app-server --stdio` child and publish its one-shot run.
 * @param request - resolved shared subagent request.
 * @param spec - Workspace, environment, process service, and diagnostic policy.
 * @returns the published run after initialization and ephemeral thread creation.
 */
export async function startCodexRun(
  request: SubagentStartRequest,
  spec: CodexRunSpec,
): Promise<CodexSubagentRun> {
  const texts = textTask(request.prompt)
  if (request.signal.aborted) {
    throw new Error('subagent-codex: request was aborted before app-server startup')
  }

  const argv = codexAppServerArgv({ ...process.env, ...spec.env }, spec.executable)
  if (argv[1] === CODEX_PACKAGE_BIN && !(spec.bundledAvailable ?? bundledCodexAvailable)()) {
    throw new CodexRunFailure({ stage: 'initialize', category: 'not-installed' })
  }

  let child: SubprocessHandle
  try {
    child = spec.spawn({
      argv,
      cwd: spec.cwd,
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
      graceMs: spec.disposeGraceMs,
      env: spec.env,
    })
  } catch (error: unknown) {
    throw new CodexRunFailure({
      stage: 'initialize',
      ...launchFailureOf(error),
    }, thrown(error))
  }

  const publishedId = brandString<SessionId>(randomUUID())
  const wire = new CodexAppServerWire(
    child.stdout as NonNullable<SubprocessHandle['stdout']>,
    child.stdin as NonNullable<SubprocessHandle['stdin']>,
    spec.permissionMode,
    spec.model,
    {
      harnessId: spec.harnessId ?? 'codex',
      runId: spec.runId ?? publishedId,
      onEvent: spec.onEvent,
      requestApproval: spec.requestApproval,
      ...spec.threadParams === undefined ? {} : { threadParams: spec.threadParams },
    },
  )
  const stderrTail = createOutputTail()
  const onStderr = (chunk: Buffer | string): void => {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    stderrTail.push(bytes)
    try {
      // Synchronous fd forwarding preserves byte order without owning a
      // backpressure queue. A slow host sink can block this event-loop turn.
      writeFileSync(process.stderr.fd, bytes)
    } catch {
      // Host stderr is an observation sink, not a child-run failure authority.
    }
  }
  const onStderrError = (): void => {
    // Stderr observation is auxiliary. JSON-RPC and child.done remain the
    // only terminal authorities if the diagnostic stream itself fails.
  }
  child.stderr?.on('data', onStderr)
  child.stderr?.on('error', onStderrError)
  const pauseController = createPosixPauseController(
    child,
    'codex',
  )
  const disposeProcess = async (): Promise<void> => {
    try {
      pauseController.resumeIfPaused()
      await disposeCodexChild(wire, child)
      // Let stderr already queued by the process close reach the Host before
      // its forwarding listeners are detached.
      await new Promise<void>((resolve) => { setImmediate(resolve) })
    } finally {
      child.stderr?.off('data', onStderr)
      child.stderr?.off('error', onStderrError)
    }
  }

  let processFailureFacts: CodexFailureFacts | undefined
  let launchFailure: Error | undefined
  const processFailure: Promise<never> = child.done.then<never>(
    (outcome) => {
      processFailureFacts = {
        stage: 'process',
        category: 'process',
        outcome,
        output: stderrTail.text(),
      }
      throw new CodexRunFailure(processFailureFacts)
    },
    (error: unknown) => {
      launchFailure = thrown(error)
      processFailureFacts = {
        stage: 'process',
        ...launchFailureOf(error),
      }
      throw new CodexRunFailure(processFailureFacts, launchFailure)
    },
  )
  // A normal post-result dispose also closes the process. Keep its expected
  // late rejection observed when the terminal result settles first.
  processFailure.catch(() => {})

  const runAbort = new AbortController()
  const requestCancel = (): void => {
    if (runAbort.signal.aborted) return
    pauseController.resumeIfPaused()
    runAbort.abort(new Error('subagent-codex: run cancelled locally'))
    wire.interrupt()
  }
  const onAbort = (): void => { requestCancel() }
  request.signal.addEventListener('abort', onAbort, { once: true })

  let startupStage: 'initialize' | 'thread-start' = 'initialize'
  const deadline = startDeadline(request.signal, spec.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS)
  try {
    wire.start()
    await Promise.race([wire.initialize(deadline.signal), processFailure])
    startupStage = 'thread-start'
    await Promise.race([wire.startThread(spec.cwd, deadline.signal), processFailure])
    deadline.clear()
  } catch (error: unknown) {
    deadline.clear()
    const timedOut = deadline.expired()
    request.signal.removeEventListener('abort', onAbort)
    const cancelledBeforeCleanup = runAbort.signal.aborted
    const answered = answeredError(error)
    if (!(error instanceof CodexRunFailure) && !cancelledBeforeCleanup && !timedOut && answered === undefined) {
      // The pipes close before the exit status or the launch error arrives, on Windows through a separate
      // runner process. Wait for it, within the termination grace, so the failure can name it.
      await new Promise<void>((resolve) => { setImmediate(resolve) })
      if (processFailureFacts === undefined && wire.disconnected()) {
        try {
          await child.waitForExit(AbortSignal.timeout(Math.ceil(spec.disposeGraceMs)))
          await child.done
        } catch (_reportedByProcessFailure) {
          // A rejected launch is recorded by the `processFailure` handler.
        }
      }
    }
    const outcome = error instanceof CodexRunFailure ? error.facts.outcome : processFailureFacts?.outcome
    const output = stderrTail.text()
    const failure = new CodexRunFailure({
      stage: startupStage,
      ...launchFailure === undefined || timedOut
        ? classifyStartFailure({ error, outcome, output, timedOut })
        : launchFailureOf(launchFailure),
      outcome,
      output: [answered, output].filter(part => part !== undefined && part !== '').join('\n'),
    }, thrown(error))
    try {
      await disposeProcess()
    } catch (disposeError: unknown) {
      const cleanupFailure = thrown(disposeError)
      throw new AggregateError(
        [failure, cleanupFailure],
        `${failure.message}; ${cleanupFailure.message}`,
      )
    }
    if (cancelledBeforeCleanup) {
      throw new Error('subagent-codex: request was aborted before run publication')
    }
    try {
      request.signal.throwIfAborted()
    } catch {
      throw new Error('subagent-codex: request was aborted before run publication')
    }
    throw failure
  }

  const collectOutput = (): ContentBlock[] => wire.collectOutput()
  let diagnostic: string | undefined
  const recordFailureDiagnostic = (facts: CodexFailureFacts): string => {
    diagnostic = failureDiagnostic(facts, wire.collectDiagnostic())
    return diagnostic
  }
  const withProcessOutcome = (facts: CodexFailureFacts): CodexFailureFacts => {
    const outcome = processFailureFacts?.outcome
    return outcome === undefined
      ? facts
      : { ...facts, outcome }
  }
  const publishedProcessFailure = processFailure.catch(
    async (error: unknown): Promise<never> => {
      // Frames already queued by the exiting app-server remain authoritative.
      // One I/O turn lets them settle before process exit ends the run.
      await new Promise<void>((resolve) => { setImmediate(resolve) })
      throw error
    },
  )
  const result: Promise<SubagentResult> = settleRunResult({
    attempt: async () => {
      try {
        const terminal = await Promise.race([
          wire.runTurn(texts, runAbort.signal),
          publishedProcessFailure,
        ])
        if (terminal.stopReason === 'completed') return terminal
        // Let stderr already queued with the terminal frame reach the Host
        // before the non-completed result settles.
        await new Promise<void>((resolve) => { setImmediate(resolve) })
        const facts = withProcessOutcome(wire.collectFailure())
        const reported = recordFailureDiagnostic(facts)
        return { ...terminal, diagnostic: terminal.diagnostic ?? reported }
      } catch (error: unknown) {
        // Give stderr data already queued in Node one turn to reach the Host
        // before error settlement.
        await new Promise<void>((resolve) => { setImmediate(resolve) })
        const endedBeforeTerminal = wire.endedBeforeTerminal()
        if (
          endedBeforeTerminal
          && processFailureFacts === undefined
          && !runAbort.signal.aborted
        ) {
          try {
            const exited = await child.waitForExit(
              AbortSignal.timeout(Math.ceil(spec.disposeGraceMs)),
            )
            if (exited) await child.done
          } catch {
            // The wire failure remains authoritative when exit observation fails.
          }
        }
        const facts = error instanceof CodexRunFailure
          ? error.facts
          : endedBeforeTerminal && processFailureFacts !== undefined
            ? processFailureFacts
            : withProcessOutcome(wire.collectFailure())
        recordFailureDiagnostic(facts)
        throw error instanceof CodexRunFailure
          ? error
          : new CodexRunFailure(facts, thrown(error))
      }
    },
    collectOutput,
    collectDiagnostic: () => diagnostic,
    cancelled: () => runAbort.signal.aborted,
    onError: spec.onError,
    signal: request.signal,
    onAbort,
  })

  const baseHandle = subprocessRunHandle({
    id: publishedId,
    result,
    signal: request.signal,
    onAbort,
    requestCancel,
    teardown: disposeProcess,
  })
  return {
    ...baseHandle,
    interrupt(): void {
      requestCancel()
    },
    steer(message: string): Promise<boolean> {
      return wire.steer(message, runAbort.signal)
    },
    pause(): Promise<boolean> {
      return pauseController.pause()
    },
    resume(): Promise<boolean> {
      return pauseController.resume()
    },
    telemetry(): HarnessTelemetry {
      return wire.collectTelemetry()
    },
  }
}
