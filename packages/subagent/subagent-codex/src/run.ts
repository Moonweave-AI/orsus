/**
 * One-shot Codex child lifecycle: ask the installed `codex` which app-server flags it has, start the app-server,
 * publish only after initialization and thread creation, flatten post-publication failures, and dispose to
 * whole-range quiescence.
 *
 * @module @moonweaveai/orsus-subagent-codex/run
 */

import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { brandString } from '@moonweaveai/orsus-brand'
import type { ContentBlock } from '@moonweaveai/orsus-llm'
import type { SessionId } from '@moonweaveai/orsus-session'
import {
  folderFailureOf,
  answeredError,
  awaitProcessFacts,
  classifyStartFailure,
  codexAppServerArgs,
  createOutputTail,
  createPosixPauseController,
  type CliProbes,
  DEFAULT_START_TIMEOUT_MS,
  hostArgv,
  launchArgv,
  parseCliVersion,
  runCliProbe,
  resolveExecutableOnPath,
  settleRunResult,
  startDeadline,
  subprocessRunHandle,
  withErrorOutput,
  type HarnessApprovalForwardResult,
  type HarnessPlatform,
  type HarnessRunEvent,
  type HarnessTelemetry,
  type StartFailureCategory,
  type SubagentResult,
  type SubagentRun,
  type SubagentStartRequest,
  type SubagentStopReason,
} from '@moonweaveai/orsus-subagent'
import {
  type SubprocessHandle,
  type SubprocessOutcome,
  type SubprocessSpawnSpec,
} from '@moonweaveai/orsus-subprocess'
import {
  CodexAppServerWire,
  type CodexApprovalPrompt,
  type CodexWireFailureFacts,
} from './wire.ts'

export type { CodexApprovalPrompt } from './wire.ts'

/** Command offered when the installed Codex has no app-server. */
export const CODEX_UPDATE_COMMAND = 'npm install -g @openai/codex@latest'

/** Time one question to `codex` gets. A probe that runs out of it starts the plain `app-server`. */
const PROBE_TIMEOUT_MS = 5_000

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

/** Default turn inactivity timeout in milliseconds before aborting a stalled Codex turn. */
export const DEFAULT_TURN_INACTIVITY_TIMEOUT_MS = 180_000

/** Valid Codex `thread/start` approval policies. */
export const CODEX_APPROVAL_POLICIES = ['never', 'on-request', 'untrusted'] as const

/** Native Codex `approvalPolicy` value. */
export type CodexApprovalPolicy = typeof CODEX_APPROVAL_POLICIES[number]

/** Valid Codex `thread/start` sandbox modes. */
export const CODEX_SANDBOX_MODES = ['read-only', 'workspace-write', 'danger-full-access'] as const

/** Native Codex `sandbox` value. */
export type CodexSandboxMode = typeof CODEX_SANDBOX_MODES[number]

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
  | 'folder'
  | 'folder-remote'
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
function launchFailureOf(error: unknown): { readonly category: 'not-installed' | 'process-start'; readonly code?: string } {
  const failure = classifyStartFailure({ error })
  if (failure.category === 'not-installed' || failure.category === 'process-start') {
    return failure.code === undefined
      ? { category: failure.category }
      : { category: failure.category, code: failure.code }
  }
  return { category: 'process-start' }
}

/**
 * Report a working folder that the app-server cannot start in.
 * @param cause Original Host failure retained for internal diagnostics.
 * @returns A startup failure that names the folder.
 */
export function codexStartupFailure(cause: unknown): Error {
  return new CodexRunFailure({
    stage: 'initialize',
    category: 'configuration',
    ...folderFailureOf(cause),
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
 * Ask the installed `codex` for its app-server flags and version at the same time, without blocking the Host.
 * @returns the start arguments; `undefined` for a program that is no file on disk.
 * @throws when this Codex has no app-server, or the request is aborted.
 */
async function probeAppServer(
  executable: string,
  spec: CodexRunSpec,
  signal: AbortSignal,
): Promise<readonly string[] | undefined> {
  const probes = spec.probes
  if (probes === undefined || probes.stamp(executable) === undefined) return undefined
  const at: HarnessPlatform = { platform: process.platform, env: { ...process.env, ...spec.env }, home: homedir() }
  const ask = (args: readonly string[]) => probes.ask(executable, args, async (stop) => {
    const [program, ...rest] = launchArgv(executable, args, at)
    return runCliProbe(program as string, rest, { timeoutMs: PROBE_TIMEOUT_MS, signal: stop, env: spec.env })
  }, signal)
  let answers
  try {
    answers = await Promise.all([ask(['--version']), ask(['app-server', '--help'])])
  } catch (error: unknown) {
    if (signal.aborted) throw new Error('subagent-codex: request was aborted before app-server startup')
    throw new CodexRunFailure({ stage: 'initialize', ...launchFailureOf(error) }, thrown(error))
  }
  const [version, help] = answers
  const appServer = codexAppServerArgs(help)
  if (appServer !== undefined) return appServer
  const installed = parseCliVersion(`${version.stdout}\n${version.stderr}`)
  throw new CodexRunFailure({
    stage: 'initialize',
    category: 'too-old',
    output: `Codex ${installed ?? '(version unknown)'} has no "app-server" mode. Update it with: ${CODEX_UPDATE_COMMAND}`,
  })
}

/** Read a variable whose name Windows compares without regard to case; a blank value counts as absent. */
function envValue(env: Readonly<Record<string, string | undefined>>, name: string): string | undefined {
  return Object.entries(env).find(([key, value]) => key.toUpperCase() === name && (value?.trim().length ?? 0) > 0)?.[1]
}

/** `[mcp_servers.node_repl]`, one of its sub-tables, or a dotted `mcp_servers.node_repl` key. */
const NODE_REPL_TABLE = /^\s*(?:\[\s*)?mcp_servers\s*\.\s*["']?node_repl["']?\s*[\].=]/mu
/** A `node_repl` key inside the `[mcp_servers]` table. */
const NODE_REPL_KEY = /^\s*\[\s*mcp_servers\s*\][^\n]*(?:\n(?!\s*\[)[^\n]*)*?\n\s*["']?node_repl["']?\s*[.=]/mu

/** Whether the person's Codex settings declare the MCP server that Codex Desktop adds. */
function declaresNodeRepl(env: Readonly<Record<string, string | undefined>>): boolean {
  let config: string
  try {
    config = readFileSync(join(envValue(env, 'CODEX_HOME') ?? join(homedir(), '.codex'), 'config.toml'), 'utf8')
  } catch (_unreadable) {
    // Without readable settings there is no server to turn off; Codex reports settings that it cannot read itself.
    return false
  }
  return NODE_REPL_TABLE.test(config) || NODE_REPL_KEY.test(config)
}

function desktopIsolationFlags(
  env: Readonly<Record<string, string | undefined>>,
  appServerArgs: readonly string[],
): readonly string[] {
  if (envValue(env, 'BROWSER_USE_ACCESS_PIPE_PATH') !== undefined) return appServerArgs
  if (appServerArgs.some(arg => arg.includes('mcp_servers.node_repl.enabled'))) return appServerArgs
  // For an undeclared server the flag alone would create an entry without a command, which Codex refuses to load.
  if (!declaresNodeRepl(env)) return appServerArgs
  return ['-c', 'mcp_servers.node_repl.enabled=false', ...appServerArgs]
}

/**
 * Resolve the Codex app-server launch command, preferring the discovered `PATH`
 * `codex` executable before falling back to the bundled `@openai/codex` wrapper.
 * Turns off Codex Desktop's `mcp_servers.node_repl` when the Codex settings declare it and
 * `BROWSER_USE_ACCESS_PIPE_PATH` is absent, so a dead Desktop named pipe never blocks startup.
 * @param env - Environment map supplying `PATH` and `CODEX_HOME` (defaults to `process.env`).
 * @param executable - Program the harness registry found; it wins over a search of `PATH`.
 * @param appServerArgs - Arguments its `--help` offered; stdio is what plain `app-server` speaks.
 * @returns Executable and `app-server` arguments.
 */
export function codexAppServerArgv(
  env: Readonly<Record<string, string | undefined>> = process.env,
  executable?: string,
  appServerArgs: readonly string[] = ['app-server'],
): string[] {
  const effectiveArgs = desktopIsolationFlags(env, appServerArgs)
  const discovered = executable ?? resolveExecutableOnPath('codex', env)
  if (discovered !== undefined) {
    // A Windows `.cmd` shim is started through the program it names.
    return hostArgv(discovered, effectiveArgs, { platform: process.platform, env, home: homedir() })
  }
  return [process.execPath, CODEX_PACKAGE_BIN, ...effectiveArgs]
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
  /** Asks the installed program for its flags; without it the run starts the plain `app-server`. */
  readonly probes?: CliProbes | undefined
  /** Profile-selected native non-interactive permission mode. */
  readonly permissionMode: CodexPermissionMode
  /** Explicit deployment/test environment layered after the shared scrub. */
  readonly env: Record<string, string>
  /** Subprocess termination grace passed to the shared managed-range owner. */
  readonly disposeGraceMs: number
  /** Time allowed for `initialize` and `thread/start`; {@link DEFAULT_START_TIMEOUT_MS} when omitted. */
  readonly startTimeoutMs?: number
  /** Inactivity timeout in milliseconds for an active turn before aborting with `category: 'timeout'`. */
  readonly turnInactivityTimeoutMs?: number | undefined
  /** Prior Codex thread id to resume via `thread/resume` on follow-up turns. */
  readonly resumeThreadId?: string | undefined
  /** Follow-up user prompt sent directly when `thread/resume` succeeds. */
  readonly followUpPrompt?: string | undefined
  /** Whether to create an ephemeral thread (defaults to `true` for one-shot runs). */
  readonly ephemeral?: boolean | undefined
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
      category: outcome === undefined ? 'other' : 'process',
      outcome,
    }, thrown(error))
  }
  await child.done.catch(() => {})
}

/**
 * Start the real `codex app-server` child and publish its one-shot run.
 * @param request - resolved shared subagent request.
 * @param spec - Workspace, environment, process service, and diagnostic policy.
 * @returns the published run after initialization and thread creation.
 */
export async function startCodexRun(
  request: SubagentStartRequest,
  spec: CodexRunSpec,
): Promise<CodexSubagentRun> {
  const texts = textTask(request.prompt)
  if (request.signal.aborted) {
    throw new Error('subagent-codex: request was aborted before app-server startup')
  }

  const mergedEnv = { ...process.env, ...spec.env }
  const discovered = spec.executable ?? resolveExecutableOnPath('codex', mergedEnv)
  const appServerArgs = discovered === undefined ? undefined : await probeAppServer(discovered, spec, request.signal)
  const argv = codexAppServerArgv(mergedEnv, discovered, appServerArgs)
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
  const stdoutStream = child.stdout as NonNullable<SubprocessHandle['stdout']>
  const stdoutBannerTail = createOutputTail()
  const stdoutTapState = { sawJsonStdout: false }
  const onStdoutTap = (chunk: Buffer | string): void => {
    if (stdoutTapState.sawJsonStdout) return
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    for (const line of text.split(/\r?\n/u)) {
      const trimmed = line.trim()
      if (trimmed.length === 0) continue
      if (trimmed.startsWith('{')) {
        stdoutTapState.sawJsonStdout = true
        return
      }
      stdoutBannerTail.push(`${line}\n`)
    }
  }
  stdoutStream.on('data', onStdoutTap)

  const wire = new CodexAppServerWire(
    stdoutStream,
    child.stdin as NonNullable<SubprocessHandle['stdin']>,
    spec.permissionMode,
    spec.model,
    {
      harnessId: spec.harnessId ?? 'codex',
      runId: spec.runId ?? publishedId,
      onEvent: spec.onEvent,
      requestApproval: spec.requestApproval,
      ...spec.threadParams === undefined ? {} : { threadParams: spec.threadParams },
      ...spec.turnInactivityTimeoutMs === undefined ? {} : { turnInactivityTimeoutMs: spec.turnInactivityTimeoutMs },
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
      stdoutStream.off('data', onStdoutTap)
      child.stderr?.off('data', onStderr)
      child.stderr?.off('error', onStderrError)
    }
  }

  const processState: {
    failureFacts: CodexFailureFacts | undefined
    launchFailure: Error | undefined
  } = {
    failureFacts: undefined,
    launchFailure: undefined,
  }
  const readFailureFacts = (): CodexFailureFacts | undefined => processState.failureFacts
  const processFailure: Promise<never> = child.done.then<never>(
    (outcome) => {
      processState.failureFacts = {
        stage: 'process',
        category: 'process',
        outcome,
        output: stderrTail.text() || stdoutBannerTail.text(),
      }
      throw new CodexRunFailure(processState.failureFacts)
    },
    (error: unknown) => {
      const failed = thrown(error)
      processState.launchFailure = failed
      processState.failureFacts = {
        stage: 'process',
        ...launchFailureOf(error),
      }
      throw new CodexRunFailure(processState.failureFacts, failed)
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
  let resumedThread = false
  const deadline = startDeadline(request.signal, spec.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS)
  try {
    wire.start()
    await Promise.race([wire.initialize(deadline.signal), processFailure])
    startupStage = 'thread-start'
    if (spec.resumeThreadId !== undefined && spec.resumeThreadId.trim().length > 0) {
      try {
        await Promise.race([wire.resumeThread(spec.resumeThreadId, spec.cwd, deadline.signal), processFailure])
        resumedThread = true
      } catch (resumeError: unknown) {
        if (runAbort.signal.aborted || deadline.expired() || wire.disconnected() || processState.failureFacts !== undefined) {
          throw resumeError
        }
        await Promise.race([
          wire.startThread(spec.cwd, deadline.signal, { ephemeral: spec.ephemeral ?? false }),
          processFailure,
        ])
      }
    } else {
      await Promise.race([
        wire.startThread(spec.cwd, deadline.signal, { ephemeral: spec.ephemeral ?? true }),
        processFailure,
      ])
    }
    if (spec.onEvent !== undefined) {
      const threadId = wire.currentThreadId()
      if (threadId !== undefined) {
        try {
          spec.onEvent({
            kind: 'session',
            runId: spec.runId ?? publishedId,
            harnessId: spec.harnessId ?? 'codex',
            timestamp: Date.now(),
            cliSessionId: threadId,
          })
        } catch {
          // Session metadata event observers must never disrupt run startup.
        }
      }
    }
    deadline.clear()
  } catch (error: unknown) {
    deadline.clear()
    const timedOut = deadline.expired()
    request.signal.removeEventListener('abort', onAbort)
    const cancelledBeforeCleanup = runAbort.signal.aborted
    const answered = answeredError(error)
    let awaitedOutcome: SubprocessOutcome | undefined
    if (!cancelledBeforeCleanup && !timedOut && answered === undefined) {
      // On Windows, `WindowsJobRunner` delivers exit status over IPC after pipes close or error,
      // and `stderr` chunks can drain right after exit notification. Wait briefly for both.
      if (error instanceof CodexRunFailure) {
        await awaitProcessFacts(child, Math.min(120, spec.disposeGraceMs))
      } else if (processState.launchFailure === undefined && (wire.disconnected() || processState.failureFacts !== undefined)) {
        if (processState.failureFacts === undefined) {
          try {
            const exited = await child.waitForExit(AbortSignal.timeout(Math.ceil(spec.disposeGraceMs)))
            if (exited) await child.done
          } catch {
            // A rejected launch is recorded by `processFailure`.
          }
        }
        const waited = await awaitProcessFacts(child, Math.min(120, spec.disposeGraceMs))
        if (waited !== undefined) {
          awaitedOutcome = { exitCode: waited.exitCode, signal: (waited.signal ?? null) as NodeJS.Signals | null }
        }
      }
    }
    const outcome = error instanceof CodexRunFailure
      ? error.facts.outcome
      : processState.failureFacts?.outcome ?? awaitedOutcome
    const output = stderrTail.text() || (!stdoutTapState.sawJsonStdout ? stdoutBannerTail.text() : '')
    const failure = new CodexRunFailure({
      stage: startupStage,
      ...processState.launchFailure === undefined || timedOut
        ? classifyStartFailure({ error, outcome, output, timedOut })
        : launchFailureOf(processState.launchFailure),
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

  stdoutStream.off('data', onStdoutTap)
  if (spec.onEvent !== undefined) {
    const onEvent = spec.onEvent
    const modelListSignal = AbortSignal.any([runAbort.signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)])
    void wire.listModels(modelListSignal).then((models) => {
      if (models.length === 0 || runAbort.signal.aborted) return
      try {
        onEvent({
          kind: 'session',
          runId: spec.runId ?? publishedId,
          harnessId: spec.harnessId ?? 'codex',
          timestamp: Date.now(),
          models,
        })
      } catch {
        // Session model list observers must never disrupt active runs.
      }
    }).catch(() => {})
  }
  const collectOutput = (): ContentBlock[] => wire.collectOutput()
  let diagnostic: string | undefined
  const recordFailureDiagnostic = (facts: CodexFailureFacts): string => {
    const stderr = stderrTail.text()
    const parts = [facts.output, stderr].filter((part): part is string => part !== undefined && part.length > 0)
    const [first, second] = parts
    const combined = parts.length === 2 && first !== undefined && second !== undefined && first.includes(second)
      ? first
      : parts.join('\n')
    const told = combined.length > 0 ? { ...facts, output: combined } : facts
    diagnostic = failureDiagnostic(told, wire.collectDiagnostic())
    return diagnostic
  }
  const withProcessOutcome = (facts: CodexFailureFacts): CodexFailureFacts => {
    const outcome = processState.failureFacts?.outcome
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
  const turnInput = resumedThread && spec.followUpPrompt !== undefined && spec.followUpPrompt.trim().length > 0
    ? [spec.followUpPrompt]
    : texts
  const result: Promise<SubagentResult> = settleRunResult({
    attempt: async () => {
      try {
        const terminal = await Promise.race([
          wire.runTurn(turnInput, runAbort.signal),
          publishedProcessFailure,
        ])
        if (terminal.stopReason === 'completed') return terminal
        await new Promise<void>((resolve) => { setImmediate(resolve) })
        const facts = withProcessOutcome(wire.collectFailure())
        const reported = recordFailureDiagnostic(facts)
        return { ...terminal, diagnostic: terminal.diagnostic ?? reported }
      } catch (error: unknown) {
        await new Promise<void>((resolve) => { setImmediate(resolve) })
        const endedBeforeTerminal = wire.endedBeforeTerminal()
        if (
          endedBeforeTerminal
          && processState.failureFacts === undefined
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
          await awaitProcessFacts(child, Math.min(80, spec.disposeGraceMs))
          const observedFacts = readFailureFacts()
          if (observedFacts !== undefined) {
            processState.failureFacts = {
              ...observedFacts,
              output: stderrTail.text(),
            }
          }
        }
        const postWaitFacts = readFailureFacts()
        const facts = error instanceof CodexRunFailure
          ? { ...error.facts, output: error.facts.output || stderrTail.text() }
          : endedBeforeTerminal && postWaitFacts !== undefined
            ? postWaitFacts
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
