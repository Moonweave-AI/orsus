/**
 * Fresh-process ACP subagent client. Drives one child session and owns cancellation and
 * quiescent disposal.
 *
 * @module @moonweaveai/orsus-subagent-acp/run
 */

import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { pipeline, Readable as NodeReadable, Transform, Writable as NodeWritable } from 'node:stream'
import {
  client as createAcpClientApp,
  type ContentBlock as AcpContentBlock,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  type RequestPermissionResponse,
  type StopReason,
  type ToolCallUpdate,
  type ToolKind,
} from '@agentclientprotocol/sdk'
import type { ContentBlock } from '@moonweaveai/orsus-llm'
import { brandString } from '@moonweaveai/orsus-brand'
import type { SessionId } from '@moonweaveai/orsus-session'
import {
  answeredError,
  assertBatchFileFolder,
  AssistantOutputFold,
  awaitProcessFacts,
  classifyStartFailure,
  createOutputTail,
  createPosixPauseController,
  DEFAULT_START_TIMEOUT_MS,
  errorOutputTail,
  folderFailureOf,
  hostArgv,
  type OutputTail,
  settleRunResult,
  startDeadline,
  subprocessRunHandle,
  UnusableFolderError,
  withErrorOutput,
} from '@moonweaveai/orsus-subagent'
import { acpAction } from './action.ts'
import type {
  HarnessAction,
  HarnessApprovalForwardResult,
  HarnessDiffSummary,
  HarnessPlatform,
  HarnessRunEvent,
  HarnessTelemetry,
  SubagentResult,
  SubagentRun,
  SubagentStartRequest,
  SubagentStopReason,
} from '@moonweaveai/orsus-subagent'
import type { SubprocessHandle, SubprocessOutcome, SubprocessSpawnSpec } from '@moonweaveai/orsus-subprocess'

/** Response policy to child permission prompts: reject, allow, or forward to Orsus `ctx.approval`. */
export type PermissionPolicy = 'allow' | 'reject' | 'orsus-approval'

/** Normalized ACP permission request passed to an external approval bridge. */
export interface AcpApprovalPrompt {
  /** Tool title or identifier supplied by the ACP child. */
  readonly toolName: string
  /** Normalized ACP tool kind (`read`, `edit`, `execute`, `delete`, etc.). */
  readonly kind: ToolKind | 'unknown'
  /** Concise safe description of the requested action. */
  readonly reason: string
  /** The command, files, or address the request is about. */
  readonly action: HarnessAction
}

/** Extended ACP subagent run handle supporting mid-run steer, POSIX pause/resume, interrupt, and telemetry reads. */
export interface AcpSubagentRun extends SubagentRun {
  /** Deliver a mid-run steering message onto the live ACP session. */
  steer(message: string): Promise<boolean>
  /** Suspend the ACP child process (`SIGSTOP` on POSIX). */
  pause(): Promise<boolean>
  /** Resume a suspended ACP child process (`SIGCONT` on POSIX). */
  resume(): Promise<boolean>
  /** Issue immediate cancellation to the live ACP session. */
  interrupt(): void
  /** Read latest accumulated token/cost telemetry observed on this run. */
  telemetry(): HarnessTelemetry
}

/** Resolved spawn spec for an ACP child process (no defaults — see Config). */
export interface AcpRunSpec {
  /** The executable to spawn (the child ACP agent). */
  command: string
  /** Arguments passed to {@link command}. */
  args: string[]
  /** Model to select with the session's model option; absent for the CLI's own default. */
  model?: string | undefined
  /**
   * Absolute working directory for the child process AND its ACP session
   * `cwd`, selected before provider startup.
   */
  cwd: string
  /** How to answer the child's permission prompts (`reject`, `allow`, or `orsus-approval`). */
  permission: PermissionPolicy
  /**
   * Extra environment variables to ADD for the child (e.g. the child harness's
   * `ORSUS_API_KEY`). Merged on top of the subprocess seam's scrubbed
   * parent env. A value here is forwarded even if its name matches the
   * credential-scrub pattern (an explicit opt-in for the child's own creds).
   * Explicit `ORSUS_*` entries are deployment-owned facts for the child harness
   * (e.g. `ORSUS_PERMISSION_MODE`); they simply merge after the scrub that
   * dropped their stale ambient namesakes.
   */
  env: Record<string, string>
  /**
   * Grace period (ms) for the child's EOF-driven quiesce in
   * {@link SubagentRun.dispose} — the window to flush persistence and tear down
   * its OWN nested subprocesses before the parent escalates to a signal. The
   * plugin fills this from its `disposeEofGraceMs` config.
   */
  disposeEofGraceMs: number
  /**
   * Process-observation and termination-escalation grace (ms). Failure
   * classification waits at most this long for structured exit facts; POSIX
   * dispose also waits this long after `SIGTERM` before `SIGKILL`, while
   * Windows force-terminates directly. The plugin fills it from
   * `disposeGraceMs`.
   */
  disposeGraceMs: number
  /** Time allowed for `initialize` and `session/new`; {@link DEFAULT_START_TIMEOUT_MS} when omitted. */
  readonly startTimeoutMs?: number | undefined
  /**
   * Spawn function from the subprocess seam (`ctx.subprocess.spawn`), so the
   * child rides the shared scrub, managed-range teardown, and service-owned
   * lifetime instead of a package-local child_process path.
   */
  spawn: (spec: SubprocessSpawnSpec) => SubprocessHandle
  /** Optional harness identifier attached to normalized {@link HarnessRunEvent} emissions. */
  harnessId?: string | undefined
  /** Optional scheduler run identifier attached to normalized {@link HarnessRunEvent} emissions. */
  runId?: string | undefined
  /** Optional normalized event sink receiving output chunks, tool calls, approvals, diffs, and telemetry. */
  onEvent?: ((event: HarnessRunEvent) => void) | undefined
  /** Optional unified approval bridge used when `permission === 'orsus-approval'`. */
  requestApproval?: ((prompt: AcpApprovalPrompt) => Promise<HarnessApprovalForwardResult>) | undefined
  /**
   * Host sink for startup, published-run, or teardown failures. Model-visible
   * text uses fixed safe facts, while this callback retains the original Error
   * when one exists. A throw from the sink itself is contained.
   */
  onError?: (error: Error, stopReason: SubagentStopReason) => void
}

/** EOF grace for child flush and nested-process teardown; wider than the signal grace below. */
export const DEFAULT_DISPOSE_EOF_GRACE_MS = 6_000

/** Default POSIX grace between SIGTERM and SIGKILL on dispose (the `disposeGraceMs` config). */
export const DEFAULT_DISPOSE_GRACE_MS = 3_000

type AcpFailureStage = 'initialize' | 'new-session' | 'prompt' | 'process' | 'teardown'

type AcpFailureCategory =
  | 'protocol'
  | 'configuration'
  | 'folder'
  | 'folder-remote'
  | 'transport'
  | 'sign-in'
  | 'proxy'
  | 'process-start'
  | 'process-exit'
  | 'not-installed'
  | 'too-old'
  | 'time-limit'
  | 'remote-limit'
  | 'script-blocked'
  | 'wsl-only'
  | 'other'

interface AcpFailureFacts {
  readonly stage: AcpFailureStage
  readonly category: AcpFailureCategory
  readonly stopReason?: StopReason | 'unknown'
  readonly outcome?: SubprocessOutcome | undefined
  /** Operating-system code of a failed launch. */
  readonly code?: string | undefined
  /** Last lines of the program's error output, without secrets. */
  readonly output?: string | undefined
}

interface AcpPermissionDecision {
  readonly policy: PermissionPolicy
  readonly request: ToolKind | 'unknown'
  readonly decision: 'allowed' | 'denied'
}

const ACP_TOOL_KINDS: ReadonlySet<string> = new Set([
  'read', 'edit', 'delete', 'move', 'search',
  'execute', 'think', 'fetch', 'switch_mode', 'other',
])

/**
 * Fixed safe failure text derived only from provider-owned structured facts. A permission decision follows the
 * failure line, so the program's error output stays last.
 */
function failureDiagnostic(facts: AcpFailureFacts, decided?: string): string {
  const fields = [
    'provider: ACP',
    `stage: ${facts.stage}`,
    `category: ${facts.category}`,
  ]
  if (facts.stopReason !== undefined) fields.push(`stop reason: ${facts.stopReason}`)
  if (facts.outcome?.exitCode !== null && facts.outcome?.exitCode !== undefined) {
    fields.push(`exit code: ${facts.outcome.exitCode}`)
  }
  /* v8 ignore next -- Windows does not report POSIX child signals in SubprocessOutcome. */
  if (facts.outcome?.signal !== null && facts.outcome?.signal !== undefined) {
    fields.push(`signal: ${facts.outcome.signal}`)
  }
  if (facts.code !== undefined) fields.push(`code: ${facts.code}`)
  const line = `Subagent failure (${fields.join('; ')})`
  return withErrorOutput(decided === undefined ? line : `${line}\n${decided}`, facts.output)
}

/** Fixed permission fact; ACP tool titles and option text never enter it. */
function permissionDiagnostic(permission: AcpPermissionDecision): string {
  return `ACP unattended decision (policy: ${permission.policy}; request: ${permission.request}; decision: ${permission.decision})`
}

/** Put the operation failure first, followed by the latest permission decision. */
function diagnosticText(facts: AcpFailureFacts, permission?: AcpPermissionDecision): string {
  return failureDiagnostic(facts, permission === undefined ? undefined : permissionDiagnostic(permission))
}

class AcpRunFailure extends Error {
  constructor(facts: AcpFailureFacts, cause: unknown) {
    super(
      `subagent-acp: ${failureDiagnostic(facts)}`,
      { cause },
    )
    this.name = 'AcpRunFailure'
  }
}

/**
 * Report a failure found before the program was started.
 * @param cause - original Host failure retained on the Error cause chain.
 * @returns an Error whose message is the fixed ACP failure line, with the folder when it is the reason.
 */
export function acpConfigurationFailure(cause: unknown): Error {
  return new AcpRunFailure({ stage: 'initialize', category: 'configuration', ...folderFailureOf(cause) }, cause)
}

/** Keep only the closed ACP tool-kind vocabulary; future values use a fixed fallback. */
function permissionRequestKind(kind: ToolKind | null | undefined): ToolKind | 'unknown' {
  const candidate = kind ?? 'unknown'
  return ACP_TOOL_KINDS.has(candidate)
    ? candidate
    : 'unknown'
}

/** Refuse one action and let the turn go on. `cancelled` ends the turn, so it is left for a program without a one-time refusal. */
function refusal(option: { readonly optionId: string } | undefined): RequestPermissionResponse {
  return { outcome: option === undefined ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: option.optionId } }
}

/** Bounded managed-range exit wait: observes the handle's range until it is empty or `ms` elapses. */
async function rangeExitsWithin(child: SubprocessHandle, ms: number): Promise<boolean> {
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort() }, ms)
  try {
    return await child.waitForExit(controller.signal)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Cooperative teardown ladder for an out-of-process agent, over the seam's
 * public verbs; resolves only at whole-range quiescence: stdin EOF (the child's
 * window to flush persistence and reap its own descendants), then the
 * terminate() escalation (SIGTERM → spec grace → SIGKILL) and its
 * whole-range exit proof.
 * @param child - the spawned ACP child's handle.
 * @param eofGraceMs - tier-1 window after stdin EOF.
 */
export async function disposeAcpChild(child: SubprocessHandle, eofGraceMs: number): Promise<void> {
  const failures: Error[] = []
  child.stdin?.end()
  let exited = false
  try {
    exited = await rangeExitsWithin(child, eofGraceMs)
  } catch (error: unknown) {
    failures.push(toError(error))
  }
  if (exited) return
  // terminate() owns the bounded SIGTERM→SIGKILL timer. Its unbounded wait is
  // the process owner's exit proof, not a second derived grace that can overflow.
  child.terminate()
  try {
    await child.waitForExit()
  } catch (error: unknown) {
    failures.push(toError(error))
  }
  if (failures.length === 1) throw failures[0] as Error
  if (failures.length > 1) throw new AggregateError(failures, 'ACP subprocess teardown failed')
}

/**
 * Map an ACP {@link StopReason} to a harness {@link SubagentStopReason}.
 * @param reason - the terminal reason from the child's `session/prompt` response.
 * @returns the harness equivalent; `max_turn_requests` and any unknown future
 * variant map to `error`, so an unclean stop is never reported as `completed`.
 */
export function acpStopReason(reason: StopReason): SubagentStopReason {
  switch (reason) {
    case 'end_turn':
      return 'completed'
    case 'max_tokens':
      return 'max-tokens'
    case 'refusal':
      return 'refusal'
    case 'cancelled':
      return 'aborted'
    // `max_turn_requests` (the child hit its turn-request budget) has no direct
    // harness equivalent and means the task did NOT finish cleanly — surface it
    // as a generic failure so the consumer maps it to an isError result rather
    // than reporting a partial answer as success.
    case 'max_turn_requests':
      return 'error'
    // ACP StopReason is a closed wire union, but a future SDK could add a
    // variant; treat an unknown terminal reason as a failure (never silently
    // 'completed').
    default:
      return 'error'
  }
}

/**
 * Collect the text of an ACP content block (non-text blocks contribute nothing).
 * @param content - the content block off a streamed `agent_message_chunk`.
 * @returns the block's text, or `''` for a non-text block.
 */
export function acpContentText(content: AcpContentBlock): string {
  return content.type === 'text' ? content.text : ''
}

/**
 * Translate the harness prompt blocks into ACP prompt blocks (text only).
 * @param prompt - the harness prompt; non-text blocks are dropped.
 * @returns the ACP text blocks, in order.
 */
export function toAcpPrompt(prompt: ContentBlock[]): AcpContentBlock[] {
  const blocks: AcpContentBlock[] = []
  for (const block of prompt) {
    if (block.type === 'text') blocks.push({ type: 'text', text: block.text })
  }
  return blocks
}

/** Normalize an unknown thrown value to an Error (the catch binding is `unknown`). */
function toError(value: unknown): Error {
  // The catch only sees rejections from the ACP SDK RPCs and the spawn `error`
  // event, which are always `Error`s; the `String(value)` arm is a defensive
  // fallback for a non-Error throw that the typed APIs cannot produce.
  /* v8 ignore next */
  return value instanceof Error ? value : new Error(String(value))
}

/** Report an original Host failure without letting the observation sink replace it. */
function reportFailure(spec: AcpRunSpec, error: unknown): void {
  try {
    spec.onError?.(toError(error), 'error')
  } catch {
    // Host diagnostic logging cannot replace the child failure.
  }
}

/** Classify an unpublished failure from the active protocol operation and observed process facts. */
function startupFailure(
  error: unknown,
  stage: Extract<AcpFailureStage, 'initialize' | 'new-session'>,
  observed: {
    readonly launch: Error | undefined
    readonly outcome: SubprocessOutcome | undefined
    readonly output: string
    readonly timedOut: boolean
  },
): AcpRunFailure {
  const { launch, outcome, output, timedOut } = observed
  const failure = classifyStartFailure({ error: launch ?? error, outcome, output, timedOut })
  const answered = answeredError(error)
  return new AcpRunFailure({
    stage,
    // A launch error of no known code leaves only that the connection could not be made.
    category: launch !== undefined && failure.category === 'other' ? 'transport' : failure.category,
    ...failure.code === undefined ? {} : { code: failure.code },
    outcome,
    output: [answered, output].filter(part => part !== undefined && part !== '').join('\n'),
  }, error)
}

/** Map one remote terminal reason to the optional safe failure line it needs. */
function terminalFailure(
  reason: StopReason,
  permission: AcpPermissionDecision | undefined,
  stderrOutput?: string,
): string | undefined {
  const output = stderrOutput !== undefined && stderrOutput.length > 0 ? stderrOutput : undefined
  switch (reason) {
    case 'end_turn':
      return undefined
    case 'max_turn_requests':
      return diagnosticText({
        stage: 'prompt',
        category: 'remote-limit',
        stopReason: 'max_turn_requests',
        ...(output === undefined ? {} : { output }),
      }, permission)
    case 'max_tokens':
    case 'refusal':
    case 'cancelled':
      return permission === undefined
        ? undefined
        : permissionDiagnostic(permission)
    default:
      return diagnosticText({
        stage: 'prompt',
        category: 'other',
        stopReason: 'unknown',
        ...(output === undefined ? {} : { output }),
      }, permission)
  }
}

/**
 * Start and publish one ACP child after initialization and session creation.
 * Child failures resolve through the run result. Startup rejects with fixed
 * safe facts after provider-owned cleanup; successful cleanup proves managed
 * range quiescence. Cleanup failure preserves startup plus teardown facts for an ordinary
 * failure, or teardown alone after cancellation, without claiming quiescence.
 * Disposal cancels, terminates, and settles the child's managed range.
 * @param request - the start request; its signal is the cancellation channel.
 * @param spec - the resolved spawn spec: command/args/cwd, env, permission
 * policy, dispose graces, and the optional error sink.
 * @returns the ready run handle for the child subprocess.
 */
function extractUsageTelemetry(raw: unknown): HarnessTelemetry | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const rec = raw as Readonly<Record<string, unknown>>
  const usageSource = typeof rec['usage'] === 'object' && rec['usage'] !== null
    ? rec['usage'] as Readonly<Record<string, unknown>>
    : typeof rec['_meta'] === 'object' && rec['_meta'] !== null
      ? ((rec['_meta'] as Readonly<Record<string, unknown>>)['usage'] as Readonly<Record<string, unknown>> | undefined)
      : undefined
  if (usageSource === undefined) return undefined
  const inputTokens = typeof usageSource['inputTokens'] === 'number'
    ? usageSource['inputTokens']
    : typeof usageSource['input_tokens'] === 'number'
      ? usageSource['input_tokens']
      : 0
  const outputTokens = typeof usageSource['outputTokens'] === 'number'
    ? usageSource['outputTokens']
    : typeof usageSource['output_tokens'] === 'number'
      ? usageSource['output_tokens']
      : 0
  const totalTokens = typeof usageSource['totalTokens'] === 'number'
    ? usageSource['totalTokens']
    : typeof usageSource['total_tokens'] === 'number'
      ? usageSource['total_tokens']
      : inputTokens + outputTokens
  const costUsd = typeof usageSource['costUsd'] === 'number'
    ? usageSource['costUsd']
    : typeof usageSource['cost_usd'] === 'number'
      ? usageSource['cost_usd']
      : 0
  if (inputTokens === 0 && outputTokens === 0 && totalTokens === 0 && costUsd === 0) return undefined
  return { inputTokens, outputTokens, totalTokens, costUsd }
}

function extractDiffFromUpdate(update: Readonly<Record<string, unknown>>): HarnessDiffSummary | undefined {
  const content = update['content']
  if (!Array.isArray(content)) return undefined
  const patchParts: string[] = []
  const files: Array<{
    readonly path: string
    readonly insertions: number
    readonly deletions: number
    readonly status: 'added' | 'modified' | 'deleted'
  }> = []
  let insertions = 0
  let deletions = 0
  for (const item of content) {
    if (typeof item !== 'object' || item === null) continue
    const rec = item as Readonly<Record<string, unknown>>
    if (rec['type'] !== 'diff' || typeof rec['path'] !== 'string') continue
    const oldText = typeof rec['oldText'] === 'string' ? rec['oldText'] : ''
    const newText = typeof rec['newText'] === 'string' ? rec['newText'] : ''
    const oldLines = oldText.length === 0 ? 0 : oldText.split(/\r?\n/u).length
    const newLines = newText.length === 0 ? 0 : newText.split(/\r?\n/u).length
    const ins = Math.max(0, newLines - oldLines) || (newText !== oldText ? newLines : 0)
    const del = Math.max(0, oldLines - newLines)
    insertions += ins
    deletions += del
    files.push({
      path: rec['path'],
      insertions: ins,
      deletions: del,
      status: oldText.length === 0 ? 'added' : newText.length === 0 ? 'deleted' : 'modified',
    })
    patchParts.push(`--- a/${rec['path']}\n+++ b/${rec['path']}\n${newText}`)
  }
  if (files.length === 0) return undefined
  return {
    filesChanged: files.length,
    insertions,
    deletions,
    files,
    patch: patchParts.join('\n'),
  }
}

/** The session's model selector, when the CLI has one. Options may be grouped. */
function modelOption(configOptions: unknown):
  { readonly id: string; readonly current?: string; readonly models: readonly { id: string; name: string }[] } | undefined {
  if (!Array.isArray(configOptions)) return undefined
  for (const entry of configOptions as readonly unknown[]) {
    const option = entry as { id?: unknown; category?: unknown; type?: unknown; currentValue?: unknown; options?: unknown }
    if (option.type !== 'select' || (option.category !== 'model' && option.id !== 'model')) continue
    if (typeof option.id !== 'string' || !Array.isArray(option.options)) continue
    const models = (option.options as readonly { value?: unknown; name?: unknown; options?: unknown }[])
      .flatMap(item => Array.isArray(item.options) ? item.options as readonly { value?: unknown; name?: unknown }[] : [item])
      .flatMap(item => typeof item.value === 'string'
        ? [{ id: item.value, name: typeof item.name === 'string' ? item.name : item.value }]
        : [])
    return { id: option.id, models, ...typeof option.currentValue === 'string' ? { current: option.currentValue } : {} }
  }
  return undefined
}

/**
 * Resolve the child argv for an ACP command, unwrapping Windows `.cmd` shims with `env` layered over `process.env`.
 * @param command - Executable name or path.
 * @param args - Arguments passed to the executable.
 * @param env - Explicit child environment overrides.
 * @param at - Platform facts (defaults to the current Host with `env` overlaid).
 * @returns Spawnable argv.
 */
export function acpChildArgv(
  command: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  at: HarnessPlatform = { platform: process.platform, env: { ...process.env, ...env }, home: homedir() },
): string[] {
  return at.platform === 'win32' ? hostArgv(command, args, at) : [command, ...args]
}

/**
 * Pass on the protocol frames of an ACP child's standard output and keep the other lines it writes before the first
 * frame: the SDK would answer such a line with a parse error, and it can be the only word about why nothing starts.
 */
function createAcpJsonStdoutStream(rawStdout: NodeJS.ReadableStream, bannerTail: OutputTail): ReadableStream<Uint8Array> {
  let carry = Buffer.alloc(0)
  let framed = false
  const keep = (frames: Transform, line: Buffer): void => {
    const words = line.toString('utf8').trim()
    if (words === '') return
    if (words.startsWith('{') && words.endsWith('}')) {
      framed = true
      frames.push(`${words}\n`)
    } else if (!framed) {
      bannerTail.push(`${words}\n`)
    }
  }
  const frames = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      carry = Buffer.concat([carry, chunk])
      for (let end = carry.indexOf(10); end >= 0; end = carry.indexOf(10)) {
        keep(this, carry.subarray(0, end))
        carry = carry.subarray(end + 1)
      }
      done()
    },
    flush(done) {
      keep(this, carry)
      done()
    },
  })
  // A failed pipe fails the stream the SDK reads.
  pipeline(rawStdout, frames, () => {})
  return NodeReadable.toWeb(frames) as ReadableStream<Uint8Array>
}

/**
 * Spawns and handshakes an ACP subprocess run for the given subagent request and resolved spec.
 *
 * @param request Subagent prompt, abort signal, and parent execution context.
 * @param spec Resolved ACP process command, permission policy, event sink, and approval bridge.
 * @returns Active ACP subagent run handle supporting steering, interruption, telemetry, and disposal.
 */
export async function startAcpRun(request: SubagentStartRequest, spec: AcpRunSpec): Promise<AcpSubagentRun> {
  if (request.signal.aborted) throw new Error('subagent request was aborted before the ACP child started')
  // ACP session ids are unique only within the child server. The lifecycle id
  // is minted in the parent namespace so fresh processes cannot collide with
  // each other or with a local agent that happens to use the same session id.
  const id = brandString<SessionId>(randomUUID())

  // Error output is forwarded to the parent's stderr and its end is kept for a
  // failure report; only ACP output contributes to the result. The seam's scrub drops ambient credentials and ORSUS_* names
  // while spec.env (the child's own key, its deployment facts) merges after it.
  let child: SubprocessHandle
  // A Windows `.cmd`/`.ps1` shim is started through the program it names.
  const argv = acpChildArgv(spec.command, spec.args, spec.env)
  try {
    assertBatchFileFolder('subagent-acp', argv, spec.cwd)
    child = spec.spawn({
      argv,
      cwd: spec.cwd,
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
      graceMs: spec.disposeGraceMs,
      env: spec.env,
    })
  } catch (error: unknown) {
    reportFailure(spec, error)
    if (error instanceof UnusableFolderError) throw acpConfigurationFailure(error)
    const failure = classifyStartFailure({ error })
    throw new AcpRunFailure({
      stage: 'process',
      ...failure,
      category: failure.category === 'not-installed' ? 'not-installed' : 'process-start',
    }, error)
  }
  /* v8 ignore start -- 'pipe' dispositions expose both streams by the seam contract; defensive. */
  if (child.stdin === undefined || child.stdout === undefined) {
    throw new Error('subagent-acp: subprocess implementation dropped a piped protocol stream')
  }
  /* v8 ignore stop */
  const stderrTail = createOutputTail()
  const stdoutBannerTail = createOutputTail()
  child.stderr?.on('data', (chunk: Buffer | string) => {
    stderrTail.push(chunk)
    process.stderr.write(chunk)
  })
  child.stderr?.on('error', () => {
    // The error stream is an observation; the protocol and exit status decide the run.
  })
  let processOutcome: SubprocessOutcome | undefined
  let processFailure: Error | undefined
  const processDone = child.done.then(
    (outcome) => {
      processOutcome = outcome
      return outcome
    },
    (error: unknown) => {
      processFailure = toError(error)
      throw processFailure
    },
  )

  // A rejected direct result surfaces into the startup race; a clean exit must
  // never win it, so the success arm parks forever. (The ACP connection
  // observing its streams closing bounds a child that exits without speaking
  // the protocol.)
  const processRejected: Promise<never> = processDone.then(
    /* v8 ignore next -- the success arm's never-settling executor is intentionally empty. */
    () => new Promise<never>(() => {}),
    (err: unknown) => Promise.reject(toError(err)),
  )
  processRejected.catch(() => { /* observed by the startup race; never unhandled */ })

  const observeProcessOutcome = async (signal?: AbortSignal): Promise<SubprocessOutcome | undefined> => {
    if (processOutcome !== undefined) return processOutcome
    const timeout = AbortSignal.timeout(Math.ceil(spec.disposeGraceMs))
    const bound = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    const aborted = Promise.withResolvers<undefined>()
    /* v8 ignore next -- Windows cannot expose the live-child protocol close needed to await this abort. */
    const onObservationAbort = (): void => { aborted.resolve(undefined) }
    bound.addEventListener('abort', onObservationAbort, { once: true })
    /* v8 ignore next -- closes the event-loop race between listener registration and the preceding derived-signal check. */
    if (bound.aborted) onObservationAbort()
    try {
      return await Promise.race([processDone, aborted.promise])
    } catch {
      // A provider rejection after handle publication leaves no direct outcome;
      // the active protocol failure remains authoritative.
      return processOutcome
    } finally {
      bound.removeEventListener('abort', onObservationAbort)
    }
  }

  const pauseController = createPosixPauseController(
    child,
    spec.command,
  )
  // Startup rollback and the published handle share one process teardown.
  let processDisposal: Promise<void> | undefined
  const disposeProcess = (): Promise<void> => {
    pauseController.resumeIfPaused()
    return (processDisposal ??= disposeAcpChild(child, spec.disposeEofGraceMs))
  }

  // ACP exposes no complete assistant messages, so the shared fold selects its
  // accumulated assistant text.
  const fold = new AssistantOutputFold()
  // Shared mutable state keeps cancellation visible across async closures.
  const flags = { cancelled: false, settled: false }
  let latestPermission: AcpPermissionDecision | undefined
  let accumulatedTelemetry: HarnessTelemetry = { inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0 }
  const eventHarnessId = spec.harnessId ?? 'acp'
  const eventRunId = spec.runId ?? id
  const emitEvent = (event: HarnessRunEvent): void => {
    try {
      spec.onEvent?.(event)
    } catch {
      // Event observers must never interrupt ACP protocol handling.
    }
  }
  const recordTelemetry = (incoming: HarnessTelemetry | undefined): void => {
    if (incoming === undefined) return
    accumulatedTelemetry = {
      inputTokens: Math.max(accumulatedTelemetry.inputTokens, incoming.inputTokens),
      outputTokens: Math.max(accumulatedTelemetry.outputTokens, incoming.outputTokens),
      totalTokens: Math.max(
        accumulatedTelemetry.totalTokens,
        incoming.totalTokens,
        incoming.inputTokens + incoming.outputTokens,
      ),
      costUsd: Math.max(accumulatedTelemetry.costUsd, incoming.costUsd),
    }
    emitEvent({
      kind: 'telemetry',
      runId: eventRunId,
      harnessId: eventHarnessId,
      timestamp: Date.now(),
      telemetry: accumulatedTelemetry,
    })
  }

  // Later updates of one tool call usually omit its title.
  const toolNames = new Map<string, string>()
  /** What the updates of each tool call said so far: a permission request may repeat none of it. */
  const toolCalls = new Map<string, Partial<ToolCallUpdate>>()
  const known = (call: ToolCallUpdate): Partial<ToolCallUpdate> =>
    Object.fromEntries(Object.entries(call).filter(([, value]) => value !== undefined && value !== null))
  const clientApp = createAcpClientApp({ name: 'orsus-subagent-acp' })
    .onNotification(methods.client.session.update, ({ params }) => {
      const update = params.update
      if (update.sessionUpdate === 'agent_message_chunk') {
        const chunk = acpContentText(update.content)
        fold.pushText(chunk)
        if (chunk.length > 0) {
          emitEvent({
            kind: 'output-chunk',
            runId: eventRunId,
            harnessId: eventHarnessId,
            timestamp: Date.now(),
            text: chunk,
          })
        }
      } else if (update.sessionUpdate === 'agent_thought_chunk') {
        const text = acpContentText(update.content)
        if (text.length > 0) {
          emitEvent({ kind: 'thinking', runId: eventRunId, harnessId: eventHarnessId, timestamp: Date.now(), text })
        }
      } else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
        const rec = update as Readonly<Record<string, unknown>>
        const callId = typeof rec['toolCallId'] === 'string' ? rec['toolCallId'] : undefined
        const toolName = typeof rec['title'] === 'string' && rec['title'].trim().length > 0
          ? rec['title'].trim()
          : toolNames.get(callId ?? '') ?? (typeof rec['kind'] === 'string' ? rec['kind'] : 'tool')
        if (callId !== undefined) {
          toolNames.set(callId, toolName)
          toolCalls.set(callId, { ...toolCalls.get(callId), ...known(update) })
        }
        const input = rec['rawInput'] === undefined ? undefined : JSON.stringify(rec['rawInput'], null, 2)
        const output = Array.isArray(rec['content'])
          ? rec['content'].map((part: unknown) => typeof part === 'object' && part !== null && 'content' in part
            ? acpContentText(part.content as Parameters<typeof acpContentText>[0])
            : '').join('')
          : ''
        const rawStatus = typeof rec['status'] === 'string' ? rec['status'] : ''
        const status: 'started' | 'completed' | 'denied' | 'failed' = rawStatus === 'completed'
          ? 'completed'
          : rawStatus === 'failed'
            ? 'failed'
            : rawStatus === 'denied' || rawStatus === 'cancelled'
              ? 'denied'
              : 'started'
        emitEvent({
          kind: 'tool-call',
          runId: eventRunId,
          harnessId: eventHarnessId,
          timestamp: Date.now(),
          toolName,
          ...callId === undefined ? {} : { callId },
          status,
          ...input === undefined ? {} : { input },
          ...output === '' ? {} : { output },
        })
        const diff = extractDiffFromUpdate(rec)
        if (diff !== undefined) {
          emitEvent({
            kind: 'diff',
            runId: eventRunId,
            harnessId: eventHarnessId,
            timestamp: Date.now(),
            diff,
          })
        }
      }
      recordTelemetry(extractUsageTelemetry(update))
      return Promise.resolve()
    })
    .onRequest(methods.client.session.requestPermission, async ({ params }) => {
      const toolCall = {
        ...toolCalls.get(params.toolCall.toolCallId),
        ...known(params.toolCall),
      }
      const reqKind = permissionRequestKind(params.toolCall.kind)
      const toolTitle = typeof params.toolCall.title === 'string' && params.toolCall.title.trim().length > 0
        ? params.toolCall.title.trim()
        : reqKind

      if (spec.permission === 'orsus-approval' && spec.requestApproval !== undefined) {
        const forwarded = await spec.requestApproval({
          toolName: toolTitle,
          kind: reqKind,
          reason: `ACP harness "${eventHarnessId}" requested permission for ${toolTitle} (${reqKind})`,
          action: acpAction(toolCall, permissionRequestKind(toolCall.kind)),
        })
        if (forwarded.decision === 'allowed') {
          // An `allow_always` answer would let the harness stop asking Orsus, so the one-time option comes first.
          const allow = params.options.find(o => o.kind === 'allow_once') ?? params.options.find(o => o.kind === 'allow_always')
          if (allow !== undefined) {
            latestPermission = {
              policy: 'orsus-approval',
              request: reqKind,
              decision: 'allowed',
            }
            emitEvent({
              kind: 'approval',
              runId: eventRunId,
              harnessId: eventHarnessId,
              timestamp: Date.now(),
              toolName: toolTitle,
              decision: 'allowed',
              mode: forwarded.mode,
            })
            return { outcome: { outcome: 'selected', optionId: allow.optionId } }
          }
        }
        const refused = forwarded.decision === 'cancelled' ? undefined : params.options.find(o => o.kind === 'reject_once')
        latestPermission = {
          policy: 'orsus-approval',
          request: reqKind,
          decision: 'denied',
        }
        emitEvent({
          kind: 'approval',
          runId: eventRunId,
          harnessId: eventHarnessId,
          timestamp: Date.now(),
          toolName: toolTitle,
          decision: forwarded.decision === 'cancelled' ? 'cancelled' : 'denied',
          mode: forwarded.mode,
        })
        return refusal(refused)
      }

      // Auto-answer by the configured policy. `allow` selects the first option
      // whose kind is `allow_once` or `allow_always`; otherwise the action is refused.
      if (spec.permission === 'allow') {
        const allow = params.options.find(o => o.kind === 'allow_once' || o.kind === 'allow_always')
        if (allow !== undefined) {
          latestPermission = {
            policy: 'allow',
            request: reqKind,
            decision: 'allowed',
          }
          emitEvent({
            kind: 'approval',
            runId: eventRunId,
            harnessId: eventHarnessId,
            timestamp: Date.now(),
            toolName: toolTitle,
            decision: 'allowed',
            mode: 'allow',
          })
          return { outcome: { outcome: 'selected', optionId: allow.optionId } }
        }
      }
      latestPermission = {
        policy: spec.permission,
        request: reqKind,
        decision: 'denied',
      }
      emitEvent({
        kind: 'approval',
        runId: eventRunId,
        harnessId: eventHarnessId,
        timestamp: Date.now(),
        toolName: toolTitle,
        decision: 'denied',
        mode: spec.permission,
      })
      return refusal(params.options.find(o => o.kind === 'reject_once'))
    })

  const connection = clientApp.connect(ndJsonStream(
    NodeWritable.toWeb(child.stdin) as WritableStream<Uint8Array>,
    createAcpJsonStdoutStream(child.stdout, stdoutBannerTail),
  ))
  const agent = connection.agent

  let sessionId: string | undefined
  let startupStage: Extract<AcpFailureStage, 'initialize' | 'new-session'> = 'initialize'
  // Cancellation settles the result without waiting for a cooperative child.
  let signalCancelSettled!: () => void
  const cancelSettled = new Promise<void>((resolve) => { signalCancelSettled = resolve })
  const requestCancel = (): void => {
    if (flags.cancelled) return
    flags.cancelled = true
    signalCancelSettled()
    // Best-effort ACP cancel; process teardown remains authoritative.
    /* v8 ignore next */
    if (sessionId !== undefined) {
      void agent.notify(methods.agent.session.cancel, { sessionId }).catch(() => { /* child gone / no session */ })
    }
  }
  const onAbort = (): void => { requestCancel() }
  request.signal.addEventListener('abort', onAbort, { once: true })

  // Read at every return so a partial answer survives a later cancel/error.
  const collectOutput = (): readonly ContentBlock[] => fold.collect() ?? []

  let modelRefusal: string | undefined
  /** What the program said about the missing sign-in, while Orsus carries out its sign-in step. */
  let signInAnswer: string | undefined
  // Establish the remote session before publishing a handle. Any failure owns
  // the still-private process and therefore reaps it before rejecting.
  const deadline = startDeadline(request.signal, spec.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS)
  const timeLimit = new Promise<never>((_resolve, reject) => {
    deadline.signal.addEventListener('abort', () => {
      if (deadline.expired()) reject(new Error('subagent-acp: the start time limit passed'))
    }, { once: true })
  })
  timeLimit.catch(() => { /* observed by the startup race */ })
  try {
    await Promise.race([
      timeLimit,
      (async (): Promise<void> => {
        const { authMethods } = await agent.request(methods.agent.initialize, {
          protocolVersion: PROTOCOL_VERSION,
          // Advertise NO optional client capabilities (no fs, no terminal): the
          // child self-serves in its own process.
          clientCapabilities: {},
        })
        startupStage = 'new-session'
        const openSession = () => agent.request(methods.agent.session.new, { cwd: spec.cwd, mcpServers: [] })
        const session = await openSession().catch(async (error: unknown) => {
          // Only one protocol-driven method can be chosen without asking the person which account to use.
          const [method, ...others] = (authMethods ?? []).filter(offered => (Reflect.get(offered, 'type') ?? 'agent') === 'agent')
          if (method === undefined || others.length > 0 || classifyStartFailure({ error }).category !== 'sign-in') throw error
          signInAnswer = answeredError(error)
          await agent.request(methods.agent.authenticate, { methodId: method.id })
          const opened = await openSession()
          signInAnswer = undefined
          return opened
        })
        const returnedSessionId: unknown = Reflect.get(session, 'sessionId')
        if (typeof returnedSessionId !== 'string') {
          throw new AcpRunFailure(
            { stage: 'new-session', category: 'protocol' },
            new Error('ACP child published without a session id'),
          )
        }
        sessionId = returnedSessionId
        const option = modelOption(Reflect.get(session, 'configOptions'))
        if (option !== undefined) {
          emitEvent({
            kind: 'session', runId: eventRunId, harnessId: eventHarnessId, timestamp: Date.now(),
            models: option.models, ...option.current === undefined ? {} : { model: option.current },
          })
        }
        if (spec.model !== undefined && spec.model !== option?.current) {
          if (option?.models.some(model => model.id === spec.model) !== true) {
            modelRefusal = `The CLI does not offer the model "${spec.model}".`
          } else {
            try {
              await agent.request(methods.agent.session.setConfigOption, { sessionId, configId: option.id, value: spec.model })
            } catch (error: unknown) {
              reportFailure(spec, error)
              modelRefusal = `The CLI does not accept the model "${spec.model}".`
            }
          }
        }
        /* v8 ignore next -- cancelSettled wins the startup race before this post-response guard can settle it. */
        if (flags.cancelled) throw new Error('subagent cancelled before the ACP session started')
      })(),
      processRejected,
      cancelSettled.then((): never => { throw new Error('subagent cancelled before the ACP session started') }),
    ])
    deadline.clear()
  } catch (error: unknown) {
    deadline.clear()
    const timedOut = deadline.expired()
    request.signal.removeEventListener('abort', onAbort)
    const cancelledBeforeCleanup = flags.cancelled
    // A child closing its protocol stream can precede whole-range exit
    // observation. Local cancellation does not need the discarded startup
    // classification; other failures use the configured process grace.
    // A program that answered, or is still starting, has no exit to wait for.
    const observedOutcome = !cancelledBeforeCleanup && !(error instanceof AcpRunFailure)
      && !timedOut && answeredError(error) === undefined
      ? (await awaitProcessFacts(child, spec.disposeGraceMs)) ?? await observeProcessOutcome()
      : undefined
    const normalizedOutcome: SubprocessOutcome | undefined = observedOutcome === undefined
      ? undefined
      : { exitCode: observedOutcome.exitCode, signal: (observedOutcome.signal ?? null) as NodeJS.Signals | null }
    const combinedOutput = stderrTail.text() || stdoutBannerTail.text()
    const startup = cancelledBeforeCleanup
      ? { kind: 'cancelled' } as const
      : {
        kind: 'failed',
        failure: error instanceof AcpRunFailure
          ? error
          : signInAnswer !== undefined && processFailure === undefined ? new AcpRunFailure({
            stage: 'new-session', category: 'sign-in', outcome: normalizedOutcome,
            output: [signInAnswer, answeredError(error)].filter(part => part !== undefined).join('\n'),
          }, error) : startupFailure(error, startupStage, {
            launch: processFailure, outcome: normalizedOutcome, output: combinedOutput, timedOut,
          }),
      } as const
    if (startup.kind === 'cancelled') {
      // Local cancellation owns the startup outcome; only cleanup failure is
      // reported below when teardown itself rejects.
    } else {
      reportFailure(spec, error instanceof AcpRunFailure
        ? error.cause
        : processFailure ?? error)
    }
    try {
      await disposeProcess()
    } catch (cleanupError: unknown) {
      reportFailure(spec, cleanupError)
      const cleanupFailure = new AcpRunFailure({
        stage: 'teardown',
        category: processOutcome === undefined ? 'other' : 'process-exit',
        ...(processOutcome === undefined ? {} : { outcome: processOutcome }),
      }, cleanupError)
      if (startup.kind === 'cancelled') {
        throw new AggregateError([cleanupFailure], cleanupFailure.message)
      }
      throw new AggregateError(
        [startup.failure, cleanupFailure],
        `${startup.failure.message}; ${cleanupFailure.message}`,
      )
    }
    if (startup.kind === 'cancelled') {
      throw new Error('subagent request was aborted before the ACP child started')
    }
    throw startup.failure
  }
  // The startup transaction validates the returned id before it can fulfill.
  // This assertion carries that cross-closure invariant into TypeScript.
  /* v8 ignore next */
  if (sessionId === undefined) throw new Error('unreachable: ACP startup fulfilled without a session id')
  const remoteSessionId = sessionId

  let diagnostic: string | undefined
  const result: Promise<SubagentResult> = settleRunResult({
    attempt: async (): Promise<SubagentResult> => {
      if (modelRefusal !== undefined) {
        flags.settled = true
        diagnostic = modelRefusal
        return { output: [], diagnostic, stopReason: 'error' }
      }
      try {
        const promptResult = await Promise.race([
          agent.request(methods.agent.session.prompt, {
            sessionId: remoteSessionId,
            prompt: toAcpPrompt(request.prompt),
          }),
          cancelSettled.then((): never => { throw new Error('subagent cancelled while the ACP prompt was running') }),
        ])
        recordTelemetry(extractUsageTelemetry(promptResult))
        const stopReason = acpStopReason(promptResult.stopReason)
        diagnostic = terminalFailure(promptResult.stopReason, latestPermission, stderrTail.text())
        flags.settled = true
        return {
          output: collectOutput(),
          ...(diagnostic === undefined ? {} : { diagnostic }),
          stopReason,
        }
      } catch (error: unknown) {
        flags.settled = true
        if (!flags.cancelled) {
          const outcome = await observeProcessOutcome(request.signal)
          const stderrOutput = stderrTail.text()
          const answered = answeredError(error)
          const fallbackOutput = [answered, stderrOutput].filter((part): part is string => part !== undefined && part.length > 0).join('\n')
          const promptOutput = fallbackOutput.length > 0 ? fallbackOutput : errorOutputTail(toError(error).message)
          const facts = outcome === undefined
            ? {
              stage: 'prompt',
              category: classifyStartFailure({ error }).category === 'sign-in' ? 'sign-in' : 'transport',
              ...(promptOutput.length > 0 ? { output: promptOutput } : {}),
            } as const
            : {
              stage: 'process',
              category: 'process-exit',
              outcome,
              output: fallbackOutput.length > 0 ? fallbackOutput : stderrOutput,
            } as const
          diagnostic = diagnosticText(facts, latestPermission)
        }
        throw processFailure ?? error
      }
    },
    collectOutput,
    collectDiagnostic: () => diagnostic,
    cancelled: () => flags.cancelled,
    onError: spec.onError,
    signal: request.signal,
    onAbort,
  })

  const baseHandle = subprocessRunHandle({
    id,
    result,
    signal: request.signal,
    onAbort,
    requestCancel,
    teardown: async () => {
      try {
        // ACP normally quiesces from stdin EOF, including the final flush, so
        // this backend uses a wider EOF grace before process termination.
        await disposeProcess()
      } catch (error: unknown) {
        reportFailure(spec, error)
        throw new AcpRunFailure({
          stage: 'teardown',
          category: processOutcome === undefined ? 'other' : 'process-exit',
          ...(processOutcome === undefined ? {} : { outcome: processOutcome }),
        }, error)
      }
    },
  })

  return {
    ...baseHandle,
    async steer(message: string): Promise<boolean> {
      const trimmed = message.trim()
      if (trimmed.length === 0 || flags.cancelled || flags.settled) return false
      try {
        await agent.request(methods.agent.session.prompt, {
          sessionId: remoteSessionId,
          prompt: [{ type: 'text', text: trimmed }],
        })
        emitEvent({
          kind: 'steer',
          runId: eventRunId,
          harnessId: eventHarnessId,
          timestamp: Date.now(),
          message: trimmed,
        })
        return true
      } catch {
        return false
      }
    },
    pause(): Promise<boolean> {
      return pauseController.pause()
    },
    resume(): Promise<boolean> {
      return pauseController.resume()
    },
    interrupt(): void {
      pauseController.resumeIfPaused()
      requestCancel()
    },
    telemetry(): HarnessTelemetry {
      return { ...accumulatedTelemetry }
    },
  }
}
