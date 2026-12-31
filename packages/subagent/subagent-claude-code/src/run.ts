/**
 * One-shot Claude Code lifecycle: invoke the official Agent SDK, place its
 * real CLI process under the shared subprocess owner, map only strict SDK
 * success to completion, and dispose to whole-range quiescence.
 *
 * @module @moonweaveai/orsus-subagent-claude-code/run
 */

import { randomUUID } from 'node:crypto'
import {
  query as officialQuery,
  type Options,
  type Query,
  type SDKMessage,
  type SDKResultMessage,
  type SpawnOptions,
} from '@anthropic-ai/claude-agent-sdk'
import type { ContentBlock } from '@moonweaveai/orsus-llm'
import { brandString } from '@moonweaveai/orsus-brand'
import type { SessionId } from '@moonweaveai/orsus-session'
import {
  awaitProcessFacts,
  classifyStartFailure,
  createOutputTail,
  DEFAULT_START_TIMEOUT_MS,
  errorOutputTail,
  settleRunResult,
  withErrorOutput,
  type StartFailureCategory,
  subprocessRunHandle,
  type HarnessAction,
  type HarnessApprovalForwardResult,
  type HarnessRunEvent,
  type HarnessTelemetry,
  type SubagentResult,
  type SubagentRun,
  type SubagentStartRequest,
  type SubagentStopReason,
  folderFailureOf,
  isModelRefusal,
} from '@moonweaveai/orsus-subagent'
import {
  scrubbedParentEnv,
  type SubprocessHandle,
  type SubprocessOutcome,
  type SubprocessSpawnSpec,
} from '@moonweaveai/orsus-subprocess'
import { claudeCodeAction } from './action.ts'
import {
  claudeSpawnSpec,
  ManagedClaudeCodeProcess,
} from './process.ts'

/** Default POSIX grace between subprocess termination tiers. */
export const DEFAULT_DISPOSE_GRACE_MS = 3_000

/** Claude Code permission modes that cannot wait for a human response. */
export const CLAUDE_CODE_PERMISSION_MODES = [
  'dontAsk',
  'acceptEdits',
  'auto',
  'plan',
  'bypassPermissions',
] as const satisfies readonly NonNullable<Options['permissionMode']>[]

/** Profile-selectable non-interactive Claude Code permission mode. */
export type ClaudeCodePermissionMode = typeof CLAUDE_CODE_PERMISSION_MODES[number]

/** Safe default for unattended Claude Code runs. */
export const DEFAULT_CLAUDE_CODE_PERMISSION_MODE: ClaudeCodePermissionMode = 'dontAsk'

const SUPPORTED_UNATTENDED_DIALOG_KINDS = [
  'refusal_fallback_prompt',
] satisfies NonNullable<Options['supportedDialogKinds']>

type ClaudeCodeFailureStage =
  | 'query-start'
  | 'query-run'
  | 'process'
  | 'teardown'

type ClaudeCodeFailureCategory =
  | 'limit'
  | 'product-error'
  | 'invalid-result'
  | 'process'
  | 'configuration'
  | 'folder'
  | 'folder-remote'
  | StartFailureCategory

interface ClaudeCodeFailureFacts {
  readonly stage: ClaudeCodeFailureStage
  readonly category: ClaudeCodeFailureCategory
  readonly outcome?: SubprocessOutcome | undefined
  /** Operating-system code of a failed launch. */
  readonly code?: string | undefined
  /** Last lines of the program's error output, without secrets. */
  readonly output?: string | undefined
}

/** A permission decision follows the failure line, so the program's error output stays last. */
function failureDiagnostic(facts: ClaudeCodeFailureFacts, decided?: string): string {
  const fields = [
    'product: Claude Code',
    `stage: ${facts.stage}`,
    `category: ${facts.category}`,
  ]
  const exitCode = facts.outcome?.exitCode
  if (exitCode !== null && exitCode !== undefined) {
    fields.push(`exit code: ${exitCode}`)
  }
  const signal = facts.outcome?.signal
  if (signal !== null && signal !== undefined) {
    fields.push(`signal: ${signal}`)
  }
  if (facts.code !== undefined) fields.push(`code: ${facts.code}`)
  const line = `Product subagent failure (${fields.join('; ')})`
  return withErrorOutput(decided === undefined ? line : `${line}\n${decided}`, facts.output)
}

class ClaudeCodeFailure extends Error {
  constructor(
    readonly facts: ClaudeCodeFailureFacts,
    cause?: unknown,
  ) {
    super(
      `subagent-claude-code: ${failureDiagnostic(facts)}`,
      cause === undefined ? undefined : { cause },
    )
    this.name = 'ClaudeCodeFailure'
  }
}

function sdkFailureCategory(
  subtype: string,
): ClaudeCodeFailureCategory {
  switch (subtype) {
    case 'error_max_turns':
    case 'error_max_budget_usd':
    case 'error_max_structured_output_retries':
      return 'limit'
    case 'error_during_execution':
      return 'product-error'
    default:
      return 'product-error'
  }
}

/**
 * Report an unpublished product startup failure with fixed facts, and the folder when it is the reason.
 * @param cause - original host-side failure retained only on the Error cause chain.
 * @returns a rejection safe to expose through the subagent start boundary.
 */
export function claudeCodeStartupFailure(cause: unknown): Error {
  return new ClaudeCodeFailure({
    stage: 'query-start',
    category: 'configuration',
    ...folderFailureOf(cause),
  }, cause)
}

function unattendedDiagnostic(
  mode: ClaudeCodePermissionMode | 'default',
  request: 'tool permission' | 'MCP elicitation' | 'user dialog',
  decision: 'denied' | 'declined' | 'cancelled',
  reason: string,
): string {
  return `Claude Code unattended decision (mode: ${mode}; request: ${request}; decision: ${decision}): ${reason}`
}

/* jscpd:ignore-start -- sibling providers intentionally keep product-private
 * run inputs and error normalization instead of adding a shared lifecycle owner. */
/** Normalized Claude Code tool permission question passed to an Orsus approval bridge. */
export interface ClaudeCodeApprovalPrompt {
  /** Tool name requested by Claude Code. */
  readonly toolName: string
  /** Inferred normalized action kind (`read`, `edit`, `execute`, `delete`, etc.). */
  readonly kind: string
  /** Safe concise description of the tool request. */
  readonly reason: string
  /** What the tool call would do, read from its input. */
  readonly action: HarnessAction
}

/** Extended Claude Code run handle exposing interrupt, steer, and token/cost telemetry. */
export interface ClaudeCodeSubagentRun extends SubagentRun {
  /** Request immediate cancellation of the active Claude Code run. */
  interrupt(): void
  /** Best-effort mid-run steering message delivery. */
  steer(message: string): Promise<boolean>
  /** Read latest accumulated token/cost telemetry observed from SDK messages. */
  telemetry(): HarnessTelemetry
}

/** Fully resolved inputs for one official Claude Agent SDK query. */
export interface ClaudeCodeRunSpec {
  /** Selected child working directory supplied to the SDK and real CLI. */
  readonly cwd: string
  /** The Claude Code program on this computer; omitted to use the one installed beside the SDK, where there is one. */
  readonly executable?: string | undefined
  /** Profile-selected native model; omitted to preserve Claude settings. */
  readonly model?: string
  /** Profile-selected native non-interactive permission mode. */
  readonly permissionMode: ClaudeCodePermissionMode | 'default'
  /** Explicit deployment/test environment layered after shared scrubbing. */
  readonly env: Record<string, string>
  /** Subprocess termination grace passed to the shared managed-range owner. */
  readonly disposeGraceMs: number
  /** Time allowed for the first SDK message before failing with `time-limit`; {@link DEFAULT_START_TIMEOUT_MS} when omitted. */
  readonly startTimeoutMs?: number | undefined
  /** Shared subprocess service spawn operation. */
  readonly spawn: (spec: SubprocessSpawnSpec) => SubprocessHandle
  /** Optional harness identifier attached to normalized {@link HarnessRunEvent} emissions. */
  readonly harnessId?: string | undefined
  /** Optional scheduler run identifier attached to normalized {@link HarnessRunEvent} emissions. */
  readonly runId?: string | undefined
  /** Optional normalized event sink receiving streaming text, tool calls, approvals, and telemetry. */
  readonly onEvent?: ((event: HarnessRunEvent) => void) | undefined
  /** Optional unified approval bridge routing `canUseTool` checks through `ctx.approval`. */
  readonly requestApproval?: ((prompt: ClaudeCodeApprovalPrompt) => Promise<HarnessApprovalForwardResult>) | undefined
  /** Host diagnostic sink for a product failure kept outside model-visible text. */
  readonly onError?: (error: Error, stopReason: SubagentStopReason) => void
}

function thrown(value: unknown): Error {
  /* v8 ignore next -- typed SDK and subprocess failures reject with Error. */
  return value instanceof Error ? value : new Error(String(value))
}

/** Read live request cancellation across awaited startup cleanup. */
function isAborted(signal: AbortSignal): boolean {
  return signal.aborted
}

/* jscpd:ignore-end */

/**
 * Validate and preserve the one-shot task before crossing the SDK boundary.
 * @param prompt - task content accepted from the shared subagent service.
 * @returns the exact text sequence as one SDK prompt.
 */
export function textTask(prompt: readonly ContentBlock[]): string {
  if (prompt.length === 0) {
    throw new Error('subagent-claude-code: the one-shot task must contain only text blocks')
  }
  const texts: string[] = []
  for (const block of prompt) {
    if (block.type !== 'text') {
      throw new Error('subagent-claude-code: the one-shot task must contain only text blocks')
    }
    texts.push(block.text)
  }
  if (texts.every(text => text.trim().length === 0)) {
    throw new Error('subagent-claude-code: the one-shot task must not be empty')
  }
  return texts.join('')
}

/**
 * Strictly derive the only SDK result that can complete a shared run.
 * @param message - an official discriminated result union.
 * @returns exact final text for a successful, non-error result.
 */
export function successfulResult(message: SDKResultMessage): string {
  if (message.subtype !== 'success') {
    const category = sdkFailureCategory(message.subtype)
    const rawErrors = 'errors' in message && Array.isArray(message.errors)
      ? message.errors.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
      : []
    const detail = rawErrors.length > 0 ? rawErrors.join('\n') : undefined
    const output = detail === undefined ? undefined : errorOutputTail(detail)
    throw new ClaudeCodeFailure(
      {
        stage: 'query-run',
        category,
        ...(output !== undefined && output.length > 0 ? { output } : {}),
      },
      detail === undefined
        ? undefined
        : new Error(detail),
    )
  }
  if (message.is_error || message.result.trim().length === 0) {
    const signedOut = message.is_error && classifyStartFailure({ error: new Error(message.result) }).category === 'sign-in'
    const output = message.is_error && message.result.trim().length > 0 ? errorOutputTail(message.result) : undefined
    throw new ClaudeCodeFailure({
      stage: 'query-run',
      category: signedOut ? 'sign-in' : 'invalid-result',
      ...(output !== undefined && output.length > 0 ? { output } : {}),
    })
  }
  return message.result
}

function inferClaudeToolKind(toolName: string): string {
  const lower = toolName.trim().toLowerCase()
  if (lower === 'read' || lower === 'glob' || lower === 'grep' || lower === 'ls') return 'read'
  if (lower === 'edit' || lower === 'write' || lower === 'multiedit' || lower === 'notebookedit') return 'edit'
  if (lower === 'bash' || lower === 'shell') return 'execute'
  if (lower.includes('fetch') || lower.includes('web')) return 'fetch'
  return 'other'
}

const MAX_TOOL_DETAIL_CHARS = 8_000

/** A tool's arguments or result as readable, bounded text. */
function toolDetail(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  const text = typeof value === 'string'
    ? value
    : Array.isArray(value)
      ? value.map(part => (part as { readonly text?: unknown }).text).filter(part => typeof part === 'string').join('\n')
      : JSON.stringify(value, null, 2)
  return text.length > MAX_TOOL_DETAIL_CHARS ? `${text.slice(0, MAX_TOOL_DETAIL_CHARS)}\n…` : text
}

/**
 * Consume the complete SDK stream and require one strict success plus normal
 * iterator completion.
 * @param query - published official SDK query.
 * @param onPermissionDenied - records a safe fact when the SDK reports native denial.
 * @param onResult - records that the SDK supplied a terminal result message.
 * @param hooks - optional normalized event and telemetry hooks.
 * @returns the completed shared result.
 */
export async function consumeClaudeQuery(
  query: AsyncIterable<SDKMessage>,
  onPermissionDenied?: () => void,
  onResult?: () => void,
  hooks?: {
    readonly runId?: string | undefined
    readonly harnessId?: string | undefined
    readonly onEvent?: ((event: HarnessRunEvent) => void) | undefined
    readonly onTelemetry?: ((telemetry: HarnessTelemetry) => void) | undefined
    readonly onFirstMessage?: (() => void) | undefined
    /** The first assistant message: the task has begun. */
    readonly onWork?: (() => void) | undefined
  },
): Promise<SubagentResult> {
  let answer: string | undefined
  let sawFirstMessage = false
  const toolNames = new Map<string, string>()
  const harnessId = hooks?.harnessId ?? 'claude-code'
  const runId = hooks?.runId ?? 'claude-code'
  const emit = (event: HarnessRunEvent): void => {
    try {
      hooks?.onEvent?.(event)
    } catch {
      // Event observers must never disrupt SDK consumption.
    }
  }
  for await (const message of query) {
    if (!sawFirstMessage) {
      sawFirstMessage = true
      hooks?.onFirstMessage?.()
    }
    if (message.type === 'assistant') hooks?.onWork?.()
    if (message.type === 'system' && message.subtype === 'permission_denied') {
      onPermissionDenied?.()
      continue
    }
    if (message.type === 'assistant') {
      const msgRecord = message as Readonly<Record<string, unknown>>
      const inner = msgRecord['message'] as Readonly<Record<string, unknown>> | undefined
      const content = inner?.['content']
      if (Array.isArray(content)) {
        for (const block of content) {
          if (typeof block !== 'object' || block === null) continue
          const rec = block as Readonly<Record<string, unknown>>
          if (rec['type'] === 'text' && typeof rec['text'] === 'string' && rec['text'].length > 0) {
            emit({
              kind: 'output-chunk',
              runId,
              harnessId,
              timestamp: Date.now(),
              text: rec['text'],
            })
          } else if (rec['type'] === 'thinking' && typeof rec['thinking'] === 'string' && rec['thinking'].length > 0) {
            emit({ kind: 'thinking', runId, harnessId, timestamp: Date.now(), text: rec['thinking'] })
          } else if (rec['type'] === 'tool_use' && typeof rec['name'] === 'string') {
            const input = toolDetail(rec['input'])
            if (typeof rec['id'] === 'string') toolNames.set(rec['id'], rec['name'])
            emit({
              kind: 'tool-call',
              runId,
              harnessId,
              timestamp: Date.now(),
              toolName: rec['name'],
              ...typeof rec['id'] === 'string' ? { callId: rec['id'] } : {},
              status: 'started',
              ...input === undefined ? {} : { input },
            })
          }
        }
      }
      continue
    }
    if (message.type === 'user') {
      const content = (message as { readonly message?: { readonly content?: unknown } }).message?.content
      for (const block of Array.isArray(content) ? content : []) {
        const rec = block as Readonly<Record<string, unknown>>
        if (rec['type'] !== 'tool_result' || typeof rec['tool_use_id'] !== 'string') continue
        const output = toolDetail(rec['content'])
        emit({
          kind: 'tool-call', runId, harnessId, timestamp: Date.now(), callId: rec['tool_use_id'],
          toolName: toolNames.get(rec['tool_use_id']) ?? 'tool',
          status: rec['is_error'] === true ? 'failed' : 'completed',
          ...output === undefined ? {} : { output },
        })
      }
      continue
    }
    if (message.type !== 'result') continue
    onResult?.()
    const resultRec = message as Readonly<Record<string, unknown>>
    const usage = resultRec['usage'] as Readonly<Record<string, unknown>> | undefined
    const inputTokens = typeof usage?.['input_tokens'] === 'number' ? usage['input_tokens'] : 0
    const outputTokens = typeof usage?.['output_tokens'] === 'number' ? usage['output_tokens'] : 0
    const costUsd = typeof resultRec['total_cost_usd'] === 'number' ? resultRec['total_cost_usd'] : 0
    if (inputTokens > 0 || outputTokens > 0 || costUsd > 0) {
      const telemetry: HarnessTelemetry = {
        inputTokens,
        outputTokens,
        totalTokens: inputTokens + outputTokens,
        costUsd,
      }
      hooks?.onTelemetry?.(telemetry)
      emit({
        kind: 'telemetry',
        runId,
        harnessId,
        timestamp: Date.now(),
        telemetry,
      })
    }
    const said = resultRec['result']
    if (resultRec['is_error'] === true && typeof said === 'string' && isModelRefusal(said)) {
      return { output: [], stopReason: 'error', diagnostic: said.slice(0, 500) }
    }
    answer = successfulResult(message)
  }
  if (answer === undefined) {
    throw new ClaudeCodeFailure({
      stage: 'query-run',
      category: 'invalid-result',
    })
  }
  return {
    output: [{ type: 'text', text: answer }],
    stopReason: 'completed',
  }
}

/**
 * Close the official query, terminate the managed range, and wait for the
 * subprocess owner to prove it is quiescent.
 * @param query - official SDK query, when creation reached that point.
 * @param child - shared-service handle that owns the CLI managed range, including
 * a published handle whose direct result later rejects.
 */
export async function disposeClaudeCodeChild(
  query: Pick<Query, 'close'> | undefined,
  child: SubprocessHandle,
): Promise<void> {
  const failures: Error[] = []
  let outcome: SubprocessOutcome | undefined
  void child.done.then(
    (value) => { outcome = value },
    () => {},
  )
  try {
    query?.close()
  } catch (error: unknown) {
    failures.push(thrown(error))
  }

  child.terminate()
  try {
    await child.waitForExit()
  } catch (error: unknown) {
    failures.push(thrown(error))
  }

  const firstFailure = failures[0]
  if (firstFailure !== undefined) {
    const facts = {
      stage: 'teardown',
      category: outcome === undefined ? 'other' : 'process',
      outcome,
    } as const
    const cause = failures.length === 1
      ? firstFailure
      : new AggregateError(failures, 'Claude Code teardown failures')
    throw new ClaudeCodeFailure(facts, cause)
  }
  await child.done.catch(() => {})
}

/**
 * Build the fixed official SDK options for one one-shot provider run.
 * @param spec - Workspace, environment, process service, and disposal policy.
 * @param controller - per-run cancellation owner.
 * @param capture - receives the shared child and SDK-facing process synchronously.
 * @param captureDiagnostic - receives safe facts from unattended interaction callbacks.
 * @returns options that inherit native settings while disabling persistence and user questions.
 */
export function claudeQueryOptions(
  spec: ClaudeCodeRunSpec,
  controller: AbortController,
  capture: (
    child: SubprocessHandle,
    process: ManagedClaudeCodeProcess,
  ) => void,
  captureDiagnostic: (diagnostic: string) => void,
): Options {
  return {
    abortController: controller,
    cwd: spec.cwd,
    ...spec.executable === undefined ? {} : { pathToClaudeCodeExecutable: spec.executable },
    ...spec.model === undefined ? {} : { model: spec.model },
    env: { ...scrubbedParentEnv(), ...spec.env },
    persistSession: false,
    disallowedTools: spec.permissionMode === 'plan'
      ? ['AskUserQuestion', 'ExitPlanMode']
      : ['AskUserQuestion'],
    permissionMode: spec.permissionMode,
    ...spec.permissionMode === 'bypassPermissions'
      ? { allowDangerouslySkipPermissions: true }
      : {
        canUseTool: async (toolName, input) => {
          if (spec.requestApproval !== undefined) {
            const kind = inferClaudeToolKind(toolName)
            const verdict = await spec.requestApproval({
              toolName,
              kind,
              reason: `Claude Code requested tool "${toolName}"`,
              action: claudeCodeAction(toolName, input, spec.cwd),
            })
            try {
              spec.onEvent?.({
                kind: 'approval',
                runId: spec.runId ?? 'claude-code',
                harnessId: spec.harnessId ?? 'claude-code',
                timestamp: Date.now(),
                toolName,
                decision: verdict.decision,
                mode: verdict.mode,
              })
            } catch {
              // Event observation must not alter permission enforcement.
            }
            if (verdict.decision === 'allowed') {
              return { behavior: 'allow' as const, updatedInput: input }
            }
            captureDiagnostic(unattendedDiagnostic(
              spec.permissionMode,
              'tool permission',
              verdict.decision === 'cancelled' ? 'cancelled' : 'denied',
              verdict.reason,
            ))
            return {
              behavior: 'deny' as const,
              message: verdict.reason,
            }
          }
          captureDiagnostic(unattendedDiagnostic(
            spec.permissionMode,
            'tool permission',
            'denied',
            'the provider does not request human approval',
          ))
          return {
            behavior: 'deny' as const,
            message: 'This unattended Claude Code subagent cannot request human approval.',
          }
        },
      },
    onElicitation: () => {
      captureDiagnostic(unattendedDiagnostic(
        spec.permissionMode,
        'MCP elicitation',
        'declined',
        'the provider does not collect interactive MCP input',
      ))
      return Promise.resolve({ action: 'decline' })
    },
    onUserDialog: () => {
      captureDiagnostic(unattendedDiagnostic(
        spec.permissionMode,
        'user dialog',
        'cancelled',
        'the provider does not render blocking dialogs',
      ))
      return Promise.resolve({ behavior: 'cancelled' as const })
    },
    supportedDialogKinds: SUPPORTED_UNATTENDED_DIALOG_KINDS,
    spawnClaudeCodeProcess: (options: SpawnOptions) => {
      const child = spec.spawn(claudeSpawnSpec(options, spec.disposeGraceMs))
      const process = new ManagedClaudeCodeProcess(child)
      capture(child, process)
      return process
    },
  }
}

/**
 * Start one official Claude Agent SDK query and publish its one-shot run.
 * @param request - resolved shared subagent request.
 * @param spec - Workspace, environment, process service, and diagnostic policy.
 * @returns the published run after both Query and the real CLI handle exist.
 */
export async function startClaudeCodeRun(
  request: SubagentStartRequest,
  spec: ClaudeCodeRunSpec,
): Promise<ClaudeCodeSubagentRun> {
  const prompt = textTask(request.prompt)
  if (request.signal.aborted) {
    throw new Error('subagent-claude-code: request was aborted before SDK startup')
  }

  const controller = new AbortController()
  // The start limit aborts the same controller as a cancellation and is a failure, not a cancellation.
  let startExpired = false
  const requestCancel = (): void => {
    if (!controller.signal.aborted) {
      controller.abort(new Error('subagent-claude-code: run cancelled locally'))
    }
  }
  const onAbort = (): void => { requestCancel() }
  request.signal.addEventListener('abort', onAbort, { once: true })
  const reportFailure = (error: Error): void => {
    try {
      spec.onError?.(error, 'error')
    } catch {
      // Host diagnostic logging cannot replace the product failure.
    }
  }

  const stderrTail = createOutputTail()
  let child: SubprocessHandle | undefined
  let childFailure: Error | undefined
  let childProcessFailure: Promise<never> | undefined
  let query: Query | undefined
  let managedProcess: ManagedClaudeCodeProcess | undefined
  let diagnostic: string | undefined
  const capturePermissionDiagnostic = (value: string): void => {
    diagnostic = value
  }
  const prependFailureDiagnostic = (facts: ClaudeCodeFailureFacts): void => {
    diagnostic = failureDiagnostic(facts, diagnostic)
  }
  const captureChild = (
    captured: SubprocessHandle,
    process: ManagedClaudeCodeProcess,
  ): void => {
    child = captured
    managedProcess = process
    captured.stderr?.on('data', (chunk: Buffer | string) => {
      stderrTail.push(chunk)
      globalThis.process.stderr.write(chunk)
    })
    captured.stderr?.on('error', () => {
      // The error stream is an observation; the SDK and exit status decide the run.
    })
    childProcessFailure = captured.done.then(
      () => new Promise<never>(() => {}),
      (error: unknown) => {
        childFailure = thrown(error)
        throw childFailure
      },
    )
    void childProcessFailure.catch(() => {})
  }
  try {
    query = officialQuery({
      prompt,
      options: claudeQueryOptions(
        spec,
        controller,
        captureChild,
        capturePermissionDiagnostic,
      ),
    })
    if (child === undefined || childProcessFailure === undefined || managedProcess === undefined) {
      throw new Error(
        'subagent-claude-code: official SDK did not publish a controllable Claude Code process',
      )
    }
    if (isAborted(controller.signal)) {
      throw new Error('subagent-claude-code: request was aborted before SDK startup')
    }
  } catch (error: unknown) {
    request.signal.removeEventListener('abort', onAbort)
    const cancelledBeforeCleanup = controller.signal.aborted
    // On Windows the exit status and the last error output arrive after the pipes close.
    if (child !== undefined && !cancelledBeforeCleanup && managedProcess !== undefined
      && managedProcess.outcome === undefined && childFailure === undefined) {
      await awaitProcessFacts(child, Math.min(spec.disposeGraceMs, 250))
    } else {
      await Promise.resolve()
    }
    const startupOutcome = managedProcess?.outcome
    const output = stderrTail.text()
    const startupFacts = {
      stage: 'query-start',
      ...classifyStartFailure({ error: childFailure ?? error, outcome: startupOutcome, output }),
      outcome: startupOutcome,
      output,
    } as const
    const startupFailure = (cause: unknown = childFailure ?? error): ClaudeCodeFailure => new ClaudeCodeFailure(
      startupFacts,
      thrown(cause),
    )
    requestCancel()
    if (child !== undefined) {
      try {
        await disposeClaudeCodeChild(query, child)
      } catch (disposeError: unknown) {
        const failure = startupFailure()
        const cleanupFailure = thrown(disposeError)
        const aggregate = new AggregateError(
          [failure, cleanupFailure],
          `${failure.message}; ${cleanupFailure.message}`,
        )
        reportFailure(aggregate)
        throw aggregate
      }
      if (cancelledBeforeCleanup || isAborted(request.signal)) {
        throw new Error('subagent-claude-code: request was aborted before SDK startup')
      }
      const failure = startupFailure()
      reportFailure(failure)
      throw failure
    } else if (query !== undefined) {
      try {
        query.close()
      } catch (disposeError: unknown) {
        const failure = startupFailure()
        const cleanupFailure = new ClaudeCodeFailure({
          stage: 'teardown',
          category: 'other',
        }, thrown(disposeError))
        const aggregate = new AggregateError(
          [failure, cleanupFailure],
          `${failure.message}; ${cleanupFailure.message}`,
        )
        reportFailure(aggregate)
        throw aggregate
      }
    }
    if (cancelledBeforeCleanup || isAborted(request.signal)) {
      throw new Error('subagent-claude-code: request was aborted before SDK startup')
    }
    const failure = startupFailure()
    reportFailure(failure)
    throw failure
  }

  const publishedQuery = query
  const publishedChild = child
  const publishedManagedProcess = managedProcess
  const publishedProcessFailure = childProcessFailure
  const publishedId = brandString<SessionId>(randomUUID())
  let receivedResult = false
  let sawWork = false
  let accumulatedTelemetry: HarnessTelemetry = { inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0 }
  const startTimeoutMs = spec.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS
  const result = settleRunResult({
    attempt: async () => {
      let startTimer: ReturnType<typeof setTimeout> | undefined
      const clearStartTimer = (): void => {
        if (startTimer !== undefined) {
          clearTimeout(startTimer)
          startTimer = undefined
        }
      }
      const startupDeadline = new Promise<never>((_resolve, reject) => {
        startTimer = setTimeout(() => {
          startTimer = undefined
          if (!controller.signal.aborted) {
            startExpired = true
            controller.abort(new Error(`subagent-claude-code: did not start within ${String(startTimeoutMs)} ms`))
          }
          publishedChild.terminate()
          reject(new ClaudeCodeFailure({
            stage: 'query-start',
            category: 'time-limit',
          }))
        }, startTimeoutMs)
      })
      startupDeadline.catch(() => {})
      try {
        return await Promise.race([
          consumeClaudeQuery(publishedQuery, () => {
            capturePermissionDiagnostic(unattendedDiagnostic(
              spec.permissionMode,
              'tool permission',
              'denied',
              'Claude Code denied the request before an interactive prompt',
            ))
          }, () => {
            receivedResult = true
          }, {
            runId: spec.runId ?? publishedId,
            harnessId: spec.harnessId ?? 'claude-code',
            onEvent: spec.onEvent,
            onTelemetry: (telemetry) => { accumulatedTelemetry = telemetry },
            onFirstMessage: clearStartTimer,
            onWork: () => { sawWork = true },
          }),
          publishedProcessFailure,
          startupDeadline,
        ])
      } catch (error: unknown) {
        clearStartTimer()
        if (
          !(error instanceof ClaudeCodeFailure)
          && !receivedResult
          && !controller.signal.aborted
          && publishedManagedProcess.outcome === undefined
          && childFailure === undefined
        ) {
          await awaitProcessFacts(publishedChild, Math.min(spec.disposeGraceMs, 250))
        } else if (publishedManagedProcess.outcome !== undefined && !receivedResult) {
          await awaitProcessFacts(publishedChild, Math.min(spec.disposeGraceMs, 80))
        }
        const processOutcome = publishedManagedProcess.outcome
        const stderrOutput = stderrTail.text()
        let facts: ClaudeCodeFailureFacts
        if (error instanceof ClaudeCodeFailure) {
          const parts = [error.facts.output, stderrOutput].filter((part): part is string => part !== undefined && part.length > 0)
          const [first, second] = parts
          const combined = parts.length === 2 && first !== undefined && second !== undefined && first.includes(second)
            ? first
            : parts.join('\n')
          facts = {
            ...error.facts,
            outcome: processOutcome,
            ...(combined.length > 0 ? { output: combined } : {}),
          }
        } else {
          const output = stderrOutput
          const exited = processOutcome !== undefined && !receivedResult
          const named = classifyStartFailure({
            error: childFailure ?? error, outcome: exited ? processOutcome : undefined, output,
            phase: sawWork ? 'run' : 'start',
          })
          facts = {
            stage: exited ? 'process' : 'query-run',
            ...named,
            // A plain exit keeps the `process` category that readers of the log know.
            category: exited && named.category === 'process-exit' ? 'process' : named.category,
            outcome: processOutcome,
            output,
          }
        }
        prependFailureDiagnostic(facts)
        // Keep the SDK category and cause; the diagnostic adds later process facts.
        throw error instanceof ClaudeCodeFailure
          ? error
          : new ClaudeCodeFailure(facts, thrown(error))
      } finally {
        clearStartTimer()
      }
    },
    collectOutput: () => [],
    collectDiagnostic: () => diagnostic,
    cancelled: () => controller.signal.aborted && !startExpired,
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
    teardown: async () => {
      try {
        await disposeClaudeCodeChild(publishedQuery, publishedChild)
      } catch (error: unknown) {
        const failure = thrown(error)
        reportFailure(failure)
        throw failure
      }
    },
  })

  return {
    ...baseHandle,
    interrupt(): void {
      requestCancel()
      if (typeof publishedQuery.interrupt === 'function') {
        void publishedQuery.interrupt().catch(() => undefined)
      }
    },
    async steer(message: string): Promise<boolean> {
      const trimmed = message.trim()
      if (trimmed.length === 0 || controller.signal.aborted || receivedResult) return false
      const maybeStreamInput = (publishedQuery as { streamInput?: (stream: AsyncIterable<unknown>) => Promise<void> })
        .streamInput
      if (typeof maybeStreamInput !== 'function') return false
      try {
        const singleMessage: AsyncIterable<{
          readonly type: 'user'
          readonly message: { readonly role: 'user'; readonly content: string }
        }> = {
          [Symbol.asyncIterator]() {
            let sent = false
            return {
              next: () => Promise.resolve(
                sent
                  ? { value: undefined, done: true as const }
                  : (sent = true, { value: { type: 'user' as const, message: { role: 'user' as const, content: trimmed } }, done: false as const }),
              ),
            }
          },
        }
        await maybeStreamInput.call(publishedQuery, singleMessage)
        spec.onEvent?.({
          kind: 'steer',
          runId: spec.runId ?? publishedId,
          harnessId: spec.harnessId ?? 'claude-code',
          timestamp: Date.now(),
          message: trimmed,
        })
        return true
      } catch {
        return false
      }
    },
    telemetry(): HarnessTelemetry {
      return { ...accumulatedTelemetry }
    },
  }
}
