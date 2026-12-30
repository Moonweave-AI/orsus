/**
 * Minimal Codex app-server 0.153.4 protocol adapter. The shared JSON-RPC
 * transport owns framing and request correlation; this module owns only the
 * product methods, current thread/turn association, unattended approval
 * responses, and terminal-answer selection.
 *
 * @module @moonweaveai/orsus-subagent-codex/wire
 */

import { answeredError, classifyStartFailure, errorOutputTail, isModelRefusal } from '@moonweaveai/orsus-subagent'
import type { Readable, Writable } from 'node:stream'
import type { ContentBlock } from '@moonweaveai/orsus-llm'
import type {
  HarnessAction,
  HarnessApprovalForwardResult,
  HarnessModelOption,
  HarnessRunEvent,
  HarnessTelemetry,
  SubagentResult,
} from '@moonweaveai/orsus-subagent'
import { JsonRpcLineTransport } from '@moonweaveai/orsus-sdk-protocol'
import { codexApprovalAction } from './action.ts'
import type { CodexPermissionMode } from './run.ts'

/** Normalized Codex command/file approval prompt forwarded to Orsus `ctx.approval`. */
export interface CodexApprovalPrompt {
  /** Tool or action name requested by Codex (`commandExecution` or `fileChange`). */
  readonly toolName: string
  /** Normalized risk kind (`execute` or `edit`). */
  readonly kind: 'execute' | 'edit'
  /** Concise safe description of the requested operation. */
  readonly reason: string
  /** The command, address, or files the request is about. */
  readonly action: HarnessAction
}

/** Optional normalized event and approval forwarding hooks for {@link CodexAppServerWire}. */
export interface CodexWireHooks {
  /** `thread/start` permission fields that replace the permission mode's. */
  readonly threadParams?: Readonly<Record<string, string>>
  /** Harness identifier attached to normalized {@link HarnessRunEvent} emissions. */
  readonly harnessId?: string | undefined
  /** Scheduler run identifier attached to normalized {@link HarnessRunEvent} emissions. */
  readonly runId?: string | undefined
  /** Normalized event sink receiving output chunks, tool calls, approvals, and telemetry. */
  readonly onEvent?: ((event: HarnessRunEvent) => void) | undefined
  /** Unified approval bridge invoked for incoming Codex command/file approval requests. */
  readonly requestApproval?: ((prompt: CodexApprovalPrompt) => Promise<HarnessApprovalForwardResult>) | undefined
  /** Inactivity timeout in milliseconds for an active turn before aborting with `category: 'timeout'`. */
  readonly turnInactivityTimeoutMs?: number | undefined
}

type JsonObject = Record<string, unknown>

/** Product facts owned by the Codex wire after publication. */
export interface CodexWireFailureFacts {
  readonly stage: 'turn-start' | 'turn'
  readonly category:
    | 'limit'
    | 'access-policy'
    | 'service'
    | 'transport'
    | 'sign-in'
    | 'product-error'
    | 'invalid-result'
    | 'protocol'
    | 'timeout'
    | 'other'
  readonly httpStatus?: number | undefined
  /** Sanitized error message and details reported by Codex. */
  readonly output?: string | undefined
}

const THREAD_PERMISSION_PARAMS: Readonly<Record<CodexPermissionMode, JsonObject>> = {
  never: { approvalPolicy: 'never' },
  'approve-for-me': {
    approvalPolicy: 'on-request',
    approvalsReviewer: 'auto_review',
    sandbox: 'workspace-write',
  },
  'dangerously-bypass-approvals-and-sandbox': {
    approvalPolicy: 'never',
    sandbox: 'danger-full-access',
  },
}

function object(value: unknown, label: string): JsonObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`subagent-codex: app-server returned invalid ${label}`)
  }
  return value as JsonObject
}

function string(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`subagent-codex: app-server returned invalid ${label}`)
  }
  return value
}

function approvalAcceptDecision(params: JsonObject): string {
  const available = params.availableDecisions
  if (Array.isArray(available)) {
    for (const candidate of ['accept', 'approve', 'allow', 'acceptForSession']) {
      if (available.includes(candidate)) return candidate
    }
  }
  return 'accept'
}

function approvalRejectDecision(params: JsonObject, preferred: 'cancel' | 'decline'): string {
  const available = params.availableDecisions
  if (Array.isArray(available)) {
    if (available.includes(preferred)) return preferred
    const alt = preferred === 'cancel' ? 'decline' : 'cancel'
    if (available.includes(alt)) return alt
  }
  return preferred
}

function extractCodexUsage(container: JsonObject): HarnessTelemetry | undefined {
  const raw = container.usage ?? container.tokenUsage
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const rec = raw as JsonObject
  const inputTokens = typeof rec.inputTokens === 'number'
    ? rec.inputTokens
    : typeof rec.input_tokens === 'number'
      ? rec.input_tokens
      : 0
  const outputTokens = typeof rec.outputTokens === 'number'
    ? rec.outputTokens
    : typeof rec.output_tokens === 'number'
      ? rec.output_tokens
      : 0
  const totalTokens = typeof rec.totalTokens === 'number'
    ? rec.totalTokens
    : typeof rec.total_tokens === 'number'
      ? rec.total_tokens
      : inputTokens + outputTokens
  const costUsd = typeof rec.costUsd === 'number'
    ? rec.costUsd
    : typeof rec.cost_usd === 'number'
      ? rec.cost_usd
      : 0
  if (inputTokens === 0 && outputTokens === 0 && totalTokens === 0 && costUsd === 0) return undefined
  return { inputTokens, outputTokens, totalTokens, costUsd }
}

function unattendedDecision(params: JsonObject): 'cancel' | 'decline' {
  const available = params.availableDecisions
  if (available === undefined || available === null) return 'decline'
  if (Array.isArray(available)) {
    if (available.includes('cancel')) return 'cancel'
    if (available.includes('decline')) return 'decline'
  }
  throw new Error('subagent-codex: app-server offered no unattended approval decision')
}

function numericHttpStatus(value: unknown): number | undefined {
  return typeof value === 'number'
    && Number.isInteger(value)
    && value >= 0
    && value <= 65_535
    ? value
    : undefined
}

interface ParsedFailureInfo {
  readonly category: CodexWireFailureFacts['category']
  readonly httpStatus?: number | undefined
  readonly maxTokens?: true
  readonly sandboxFailure?: true
}

function objectFailureInfo(value: JsonObject): ParsedFailureInfo {
  const keys = Object.keys(value)
  const category = keys[0]
  if (keys.length !== 1 || category === undefined) {
    return { category: 'other' }
  }
  const detail = value[category]
  if (detail === null || typeof detail !== 'object' || Array.isArray(detail)) {
    return { category: 'other' }
  }
  const fields = detail as JsonObject
  switch (category) {
    case 'httpConnectionFailed':
    case 'responseStreamConnectionFailed':
    case 'responseStreamDisconnected':
    case 'responseTooManyFailedAttempts':
    {
      const httpStatus = numericHttpStatus(fields.httpStatusCode)
      if (httpStatus === 401) return { category: 'sign-in', httpStatus }
      return httpStatus === undefined
        ? { category: 'transport' }
        : { category: 'transport', httpStatus }
    }
    case 'activeTurnNotSteerable':
      return { category: 'product-error' }
    default:
      return { category: 'other' }
  }
}

function failureInfo(turn: JsonObject): ParsedFailureInfo {
  if (turn.status !== 'failed') return { category: 'other' }
  const error = turn.error
  if (error === null || typeof error !== 'object' || Array.isArray(error)) {
    return { category: 'other' }
  }
  const info = (error as JsonObject).codexErrorInfo
  if (typeof info === 'string') {
    switch (info) {
      case 'contextWindowExceeded':
        return { category: 'limit', maxTokens: true }
      case 'sessionBudgetExceeded':
      case 'usageLimitExceeded':
        return { category: 'limit' }
      case 'serverOverloaded':
      case 'internalServerError':
        return { category: 'service' }
      case 'unauthorized':
        return { category: 'sign-in' }
      case 'cyberPolicy':
      case 'misalignmentPolicyViolation':
        return { category: 'access-policy' }
      case 'badRequest':
      case 'threadRollbackFailed':
      case 'other':
        return { category: 'product-error' }
      case 'sandboxError':
        return { category: 'access-policy', sandboxFailure: true }
      default:
        return { category: 'other' }
    }
  }
  return info !== null && typeof info === 'object' && !Array.isArray(info)
    ? objectFailureInfo(info as JsonObject)
    : { category: 'other' }
}

function unattendedDiagnostic(
  mode: CodexPermissionMode,
  request: 'command approval' | 'file approval' | 'permission grant' | 'user input' | 'MCP elicitation' | 'command execution' | 'file change' | 'sandbox execution',
  decision: 'cancelled' | 'declined' | 'denied' | 'empty response' | 'failed',
  reason: string,
): string {
  return `Codex unattended decision (mode: ${mode}; request: ${request}; decision: ${decision}): ${reason}`
}

function thrown(value: unknown): Error {
  /* v8 ignore next -- typed protocol and stream failures reject with Error. */
  return value instanceof Error ? value : new Error(String(value))
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error(`subagent-codex: app-server request aborted: ${String(signal.reason)}`)
}

async function raceAbort<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void pending.catch(() => {})
    throw abortError(signal)
  }
  let rejectAbort!: (error: Error) => void
  const aborted = new Promise<never>((_resolve, reject) => { rejectAbort = reject })
  const onAbort = (): void => { rejectAbort(abortError(signal)) }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    return await Promise.race([pending, aborted])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

/**
 * One app-server connection and its single ephemeral thread/turn.
 *
 * The class deliberately exposes no generic request surface. Supporting
 * another product method must first become part of the provider contract.
 */
export class CodexAppServerWire {
  private readonly transport: JsonRpcLineTransport
  private readonly fatal = Promise.withResolvers<never>()
  private threadId: string | undefined
  private turnId: string | undefined
  private pendingTurnId: string | undefined
  private turnCompleted: PromiseWithResolvers<{
    readonly params: JsonObject
    readonly order: number
  }> | undefined
  private readonly earlyTurnNotifications: Array<{
    readonly method: string
    readonly params: JsonObject
    readonly order: number
  }> = []
  private lastFinalAnswer: string | undefined
  private lastPartialAnswer: string | undefined
  private lastUnphasedAnswer: string | undefined
  private diagnostic: string | undefined
  private failure: CodexWireFailureFacts | undefined
  private diagnosticOrder = 0
  private observationOrder = 0
  private pendingDiagnostic: {
    readonly order: number
    readonly request: Parameters<typeof unattendedDiagnostic>[1]
    readonly decision: Parameters<typeof unattendedDiagnostic>[2]
    readonly reason: string
  } | undefined
  private inputEnded = false
  private outputFailed = false
  private terminalObserved = false
  private closed = false
  private streamedDelta = false
  private inactivityTimer: ReturnType<typeof setTimeout> | undefined
  private onInactivityTimeout: (() => void) | undefined
  /** Announced command and file change items by id: an approval request refers to one of them. */
  private readonly announcedItems = new Map<string, JsonObject>()
  private telemetry: HarnessTelemetry = { inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0 }

  constructor(
    private readonly input: Readable,
    output: Writable,
    private readonly permissionMode: CodexPermissionMode,
    private readonly model?: string,
    private readonly hooks?: CodexWireHooks,
  ) {
    this.transport = new JsonRpcLineTransport(input, output)
    // Fatal protocol state can arrive after the current guarded operation has
    // already settled. Keep the shared rejection observed without inserting
    // another promise-adoption hop into active races.
    void this.fatal.promise.catch(() => {})
    this.transport.onRequest((method, params) => this.handleServerRequest(method, params))
    this.transport.onNotification((method, params) => {
      try {
        this.handleNotification(method, params)
      } catch (error: unknown) {
        this.fail(thrown(error))
      }
    })
    this.input.on('error', this.onInputError)
    this.input.on('end', this.onInputEnd)
    // Pipe errors can race protocol closure and process teardown. Retain both
    // error listeners for the lifetime of their per-run streams so no late
    // EPIPE or read failure becomes an unhandled EventEmitter error.
    output.on('error', this.onOutputError)
  }

  /** Start reading app-server frames. */
  start(): void {
    this.transport.start()
  }

  /**
   * Whether a protocol pipe ended or failed.
   * @returns `true` when the app-server can no longer be reached.
   */
  disconnected(): boolean {
    return this.inputEnded || this.outputFailed
  }

  /**
   * Whether protocol output ended before a terminal turn notification.
   * @returns `true` only for an early protocol close without a terminal turn.
   */
  endedBeforeTerminal(): boolean {
    return this.inputEnded && !this.terminalObserved
  }

  /**
   * Perform the required app-server initialize/initialized handshake.
   * @param signal - unpublished-start cancellation.
   */
  async initialize(signal: AbortSignal): Promise<void> {
    object(await this.guarded(this.transport.request('initialize', {
      clientInfo: {
        name: 'orsus',
        title: 'Orsus',
        version: '0.0.1',
      },
      capabilities: {
        experimentalApi: true,
        requestAttestation: false,
      },
    }, signal), signal), 'initialize response')
    this.transport.notify('initialized')
    await this.guarded(this.transport.flush(), signal)
  }

  /**
   * Return the active Codex thread identifier once started or resumed.
   * @returns Thread id, or `undefined` before thread creation.
   */
  currentThreadId(): string | undefined {
    return this.threadId
  }

  /**
   * Create the run's thread and retain its identity. A server that does not say whether the thread
   * is ephemeral is accepted.
   * @param cwd - selected child working directory.
   * @param signal - unpublished-start cancellation.
   * @param options - whether the thread should be ephemeral (defaults to `true`).
   */
  async startThread(
    cwd: string,
    signal: AbortSignal,
    options: { readonly ephemeral?: boolean } = {},
  ): Promise<void> {
    const ephemeral = options.ephemeral ?? true
    const response = object(await this.guarded(this.transport.request('thread/start', {
      cwd,
      ephemeral,
      ...this.model === undefined ? {} : { model: this.model },
      ...this.hooks?.threadParams ?? THREAD_PERMISSION_PARAMS[this.permissionMode],
    }, signal), signal), 'thread/start response')
    const thread = object(response.thread, 'thread/start thread')
    const id = string(thread.id, 'thread/start thread id')
    if (ephemeral && thread.ephemeral === false) {
      throw new Error('subagent-codex: app-server did not create an ephemeral thread')
    }
    this.threadId = id
  }

  /**
   * Resume a previously persisted Codex thread for multi-turn continuation.
   * @param threadId - Prior Codex thread identifier.
   * @param cwd - Selected child working directory.
   * @param signal - Unpublished-start cancellation.
   */
  async resumeThread(threadId: string, cwd: string, signal: AbortSignal): Promise<void> {
    const response = object(await this.guarded(this.transport.request('thread/resume', {
      threadId,
      cwd,
      ...this.model === undefined ? {} : { model: this.model },
      ...this.hooks?.threadParams ?? THREAD_PERMISSION_PARAMS[this.permissionMode],
    }, signal), signal), 'thread/resume response')
    const thread = response.thread !== null && typeof response.thread === 'object' && !Array.isArray(response.thread)
      ? response.thread as JsonObject
      : undefined
    this.threadId = typeof thread?.id === 'string' && thread.id.length > 0 ? thread.id : threadId
  }

  /**
   * Query `model/list` from the app-server, falling back to `[]` if the server does not support it.
   * @param signal - Cancellation signal bounding the lookup.
   * @returns Available model options.
   */
  async listModels(signal: AbortSignal): Promise<readonly HarnessModelOption[]> {
    try {
      const response = await this.guarded(this.transport.request('model/list', {}, signal), signal)
      const rawList: unknown = Array.isArray(response)
        ? response
        : response !== null && typeof response === 'object'
          ? (Reflect.get(response, 'data') ?? Reflect.get(response, 'models'))
          : undefined
      if (!Array.isArray(rawList)) return []
      const models: HarnessModelOption[] = []
      const seen = new Set<string>()
      for (const item of rawList) {
        if (typeof item === 'string' && item.trim().length > 0) {
          const id = item.trim()
          if (!seen.has(id)) {
            seen.add(id)
            models.push({ id, name: id })
          }
          continue
        }
        if (item === null || typeof item !== 'object') continue
        const rec = item as JsonObject
        const id = typeof rec.id === 'string' && rec.id.trim().length > 0
          ? rec.id.trim()
          : typeof rec.model === 'string' && rec.model.trim().length > 0
            ? rec.model.trim()
            : undefined
        if (id === undefined || seen.has(id)) continue
        seen.add(id)
        const name = typeof rec.displayName === 'string' && rec.displayName.trim().length > 0
          ? rec.displayName.trim()
          : typeof rec.name === 'string' && rec.name.trim().length > 0
            ? rec.name.trim()
            : id
        models.push({ id, name })
      }
      return models
    } catch {
      return []
    }
  }

  private resetInactivityTimer(): void {
    const timeoutMs = this.hooks?.turnInactivityTimeoutMs
    if (timeoutMs === undefined || !Number.isFinite(timeoutMs) || timeoutMs <= 0 || this.onInactivityTimeout === undefined) {
      return
    }
    if (this.inactivityTimer !== undefined) clearTimeout(this.inactivityTimer)
    const handler = this.onInactivityTimeout
    this.inactivityTimer = setTimeout(() => {
      this.inactivityTimer = undefined
      handler()
    }, timeoutMs)
  }

  private clearInactivityTimer(): void {
    if (this.inactivityTimer !== undefined) {
      clearTimeout(this.inactivityTimer)
      this.inactivityTimer = undefined
    }
    this.onInactivityTimeout = undefined
  }

  /**
   * Submit the one text-only task and wait for this thread/turn's authoritative
   * terminal notification.
   * @param texts - already validated task text blocks.
   * @param signal - local cancellation for the published run.
   * @returns the shared subagent result.
   */
  async runTurn(
    texts: readonly string[],
    signal: AbortSignal,
  ): Promise<SubagentResult> {
    const completion = Promise.withResolvers<{
      readonly params: JsonObject
      readonly order: number
    }>()
    this.turnCompleted = completion
    const threadId = this.threadId as string
    try {
      const response = object(await this.guarded(this.transport.request('turn/start', {
        threadId,
        input: texts.map(text => ({ type: 'text', text, text_elements: [] })),
      }, signal), signal), 'turn/start response')
      const turn = object(response.turn, 'turn/start turn')
      this.commitTurnId(string(turn.id, 'turn/start turn id'))
    } catch (error: unknown) {
      const output = answeredError(error) ?? errorOutputTail(thrown(error).message)
      this.recordFailure({
        stage: 'turn-start',
        category: this.requestFailure(error),
        ...(output.length > 0 ? { output } : {}),
      })
      throw error
    }

    let completed: {
      readonly params: JsonObject
      readonly order: number
    }
    let terminal: JsonObject
    const inactivity = { timedOut: false }
    const inactivityGuard = Promise.withResolvers<never>()
    void inactivityGuard.promise.catch(() => {})
    this.onInactivityTimeout = (): void => {
      inactivity.timedOut = true
      const message = 'Codex turn timed out due to inactivity'
      this.recordFailure({
        stage: 'turn',
        category: 'timeout',
        output: message,
      })
      this.interrupt()
      inactivityGuard.reject(new Error(`subagent-codex: ${message}`))
    }
    this.resetInactivityTimer()
    try {
      completed = await this.guarded(Promise.race([completion.promise, inactivityGuard.promise]), signal)
      terminal = object(completed.params.turn, 'turn/completed turn')
    } catch (error: unknown) {
      if (!inactivity.timedOut) {
        const output = answeredError(error) ?? errorOutputTail(thrown(error).message)
        this.recordFailure({
          stage: 'turn',
          category: this.requestFailure(error),
          ...(output.length > 0 ? { output } : {}),
        })
      }
      throw error
    } finally {
      this.clearInactivityTimer()
    }
    const status = terminal.status
    if (status !== 'completed') {
      const parsed = failureInfo(terminal)
      const errorObj = typeof terminal.error === 'object' && terminal.error !== null && !Array.isArray(terminal.error)
        ? terminal.error as JsonObject
        : undefined
      const messageText = typeof errorObj?.message === 'string' ? errorObj.message.trim() : ''
      const rawDetails = errorObj?.additionalDetails
      const detailsText = typeof rawDetails === 'string'
        ? rawDetails.trim()
        : rawDetails !== undefined && rawDetails !== null
          ? JSON.stringify(rawDetails)
          : ''
      const combinedErrorText = [messageText, detailsText].filter(part => part.length > 0).join('\n')
      const sanitizedOutput = combinedErrorText.length > 0 ? errorOutputTail(combinedErrorText) : undefined
      this.recordFailure({
        stage: 'turn',
        category: parsed.category,
        ...parsed.httpStatus === undefined ? {} : { httpStatus: parsed.httpStatus },
        ...(sanitizedOutput !== undefined && sanitizedOutput.length > 0 ? { output: sanitizedOutput } : {}),
      })
      if (parsed.sandboxFailure) {
        this.recordDiagnostic(
          'sandbox execution',
          'failed',
          'Codex reported a sandbox failure',
          completed.order,
        )
      }
      if (parsed.maxTokens) {
        return { output: this.collectOutput(), stopReason: 'max-tokens' }
      }
      if (this.model !== undefined && messageText.length > 0 && isModelRefusal(messageText)) {
        return { output: this.collectOutput(), stopReason: 'error', diagnostic: messageText.slice(0, 500) }
      }
      const detail = status === 'failed' ? `: ${parsed.category}` : ''
      throw new Error(`subagent-codex: Codex turn ended with status ${String(status)}${detail}`)
    }
    const output = this.collectOutput()
    if (output.length === 0) {
      this.recordFailure({ stage: 'turn', category: 'invalid-result' })
      throw new Error('subagent-codex: Codex completed without an answer')
    }
    return { output, stopReason: 'completed' }
  }

  /**
   * Best-effort remote cancellation. Local settlement and process teardown
   * remain authoritative when the child no longer accepts protocol requests.
   */
  interrupt(): void {
    if (this.threadId === undefined || this.turnId === undefined || this.closed) return
    void this.transport.request('turn/interrupt', {
      threadId: this.threadId,
      turnId: this.turnId,
    }).catch(() => {})
  }

  /**
   * Deliver a mid-run steering instruction to the active Codex app-server turn.
   * @param message - Steering instruction text.
   * @param signal - Optional cancellation signal.
   * @returns `true` if the server accepted the steer request.
   */
  async steer(message: string, signal?: AbortSignal): Promise<boolean> {
    const trimmed = message.trim()
    if (trimmed.length === 0 || this.threadId === undefined || this.turnId === undefined || this.closed) {
      return false
    }
    try {
      await this.transport.request('turn/steer', {
        threadId: this.threadId,
        turnId: this.turnId,
        input: [{ type: 'text', text: trimmed, text_elements: [] }],
      }, signal)
      this.emitEvent({
        kind: 'steer',
        runId: this.hooks?.runId ?? this.threadId,
        harnessId: this.hooks?.harnessId ?? 'codex',
        timestamp: Date.now(),
        message: trimmed,
      })
      return true
    } catch {
      return false
    }
  }

  /**
   * Read the latest accumulated token and cost telemetry observed on this wire.
   * @returns Detached telemetry snapshot.
   */
  collectTelemetry(): HarnessTelemetry {
    return { ...this.telemetry }
  }

  private emitEvent(event: HarnessRunEvent): void {
    try {
      this.hooks?.onEvent?.(event)
    } catch {
      // Event observers must never interrupt Codex wire processing.
    }
  }

  /**
   * The best non-commentary answer observed so far, preserving exact bytes:
   * the latest `final_answer`, else the latest `partial_answer`, else the
   * latest nullable-phase message.
   * @returns the selected text block, if any.
   */
  collectOutput(): ContentBlock[] {
    const selected = this.lastFinalAnswer ?? this.lastPartialAnswer ?? this.lastUnphasedAnswer
    return selected !== undefined && selected.trim().length > 0
      ? [{ type: 'text', text: selected }]
      : []
  }

  /**
   * The latest safe unattended permission fact observed for this run.
   * @returns provider-authored diagnostic text, when one was observed.
   */
  collectDiagnostic(): string | undefined {
    return this.diagnostic
  }

  /**
   * The structured failure fact observed for this published turn.
   * Call only after a non-completed return or rejection from {@link runTurn}.
   * @returns the fixed stage/category pair and optional HTTP status.
   */
  collectFailure(): CodexWireFailureFacts {
    return this.failure as CodexWireFailureFacts
  }

  /** Detach JSON-RPC listeners and reject outstanding requests. Idempotent. */
  close(): void {
    if (this.closed) return
    this.closed = true
    this.clearInactivityTimer()
    this.input.off('end', this.onInputEnd)
    this.transport.close()
  }

  private async guarded<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
    const withFatal = Promise.race([this.fatal.promise, pending])
    return raceAbort(withFatal, signal)
  }

  private fail(error: Error): void {
    this.fatal.reject(error)
  }

  private readonly onInputError = (error: Error): void => {
    this.inputEnded = true
    this.fail(error)
  }

  private readonly onOutputError = (error: Error): void => {
    this.outputFailed = true
    this.fail(error)
  }

  private readonly onInputEnd = (): void => {
    this.inputEnded = true
    this.fail(new Error('subagent-codex: app-server protocol stream closed'))
  }

  private observePendingTurnId(id: string): void {
    if (this.turnCompleted === undefined) {
      throw new Error('subagent-codex: app-server referenced a turn before turn/start')
    }
    if (this.pendingTurnId !== undefined && this.pendingTurnId !== id) {
      throw new Error('subagent-codex: app-server referenced conflicting turns')
    }
    this.pendingTurnId = id
  }

  private commitTurnId(id: string): void {
    if (this.pendingTurnId !== undefined && this.pendingTurnId !== id) {
      throw new Error('subagent-codex: turn/start response did not match the active turn')
    }
    this.turnId = id
    const pendingDiagnostic = this.pendingDiagnostic
    this.pendingDiagnostic = undefined
    if (pendingDiagnostic !== undefined) {
      this.recordDiagnostic(
        pendingDiagnostic.request,
        pendingDiagnostic.decision,
        pendingDiagnostic.reason,
        pendingDiagnostic.order,
      )
    }
    const notifications = this.earlyTurnNotifications.splice(0)
    for (const notification of notifications) {
      this.handleNotification(
        notification.method,
        notification.params,
        notification.order,
      )
    }
  }

  /**
   * Validate the request's thread and turn association.
   * @returns `true` when the matching turn is still provisional, so the caller
   * defers its diagnostic until `commitTurnId()`.
   */
  private validateRunIds(
    params: JsonObject,
    nullableTurn = false,
  ): boolean {
    if (params.threadId !== this.threadId) {
      throw new Error('subagent-codex: app-server request referenced another thread')
    }
    if (nullableTurn && params.turnId === null) return false
    const id = string(params.turnId, 'server request turn id')
    if (this.turnId === undefined) {
      this.observePendingTurnId(id)
      return true
    }
    if (id !== this.turnId) {
      throw new Error('subagent-codex: app-server request referenced another turn')
    }
    return false
  }

  private recordRequestDiagnostic(
    provisional: boolean,
    request: Parameters<typeof unattendedDiagnostic>[1],
    decision: Parameters<typeof unattendedDiagnostic>[2],
    reason: string,
  ): void {
    const order = this.nextObservationOrder()
    if (provisional) {
      this.pendingDiagnostic = {
        order,
        request,
        decision,
        reason,
      }
      return
    }
    this.recordDiagnostic(request, decision, reason, order)
  }

  private recordDiagnostic(
    request: Parameters<typeof unattendedDiagnostic>[1],
    decision: Parameters<typeof unattendedDiagnostic>[2],
    reason: string,
    order = this.nextObservationOrder(),
  ): void {
    if (order < this.diagnosticOrder) return
    this.diagnosticOrder = order
    this.diagnostic = unattendedDiagnostic(
      this.permissionMode,
      request,
      decision,
      reason,
    )
  }

  private requestFailure(error: unknown): CodexWireFailureFacts['category'] {
    if (this.disconnected()) return 'transport'
    const { category } = classifyStartFailure({ error, phase: 'run' })
    return category === 'protocol' ? 'protocol' : 'other'
  }

  private recordFailure(facts: CodexWireFailureFacts): void {
    this.failure = facts
  }

  private nextObservationOrder(): number {
    this.observationOrder += 1
    return this.observationOrder
  }

  private recordDeclinedItem(item: JsonObject, order?: number): boolean {
    if (item.type === 'commandExecution' && item.status === 'declined') {
      this.recordDiagnostic(
        'command execution',
        'declined',
        'Codex declined the command under the selected permission mode',
        order,
      )
      return true
    }
    if (item.type === 'fileChange' && item.status === 'declined') {
      this.recordDiagnostic(
        'file change',
        'declined',
        'Codex declined the file change under the selected permission mode',
        order,
      )
      return true
    }
    return false
  }

  private handleServerRequest(method: string, params: JsonObject): Promise<unknown> {
    this.resetInactivityTimer()
    try {
      switch (method) {
        case 'item/commandExecution/requestApproval':
        {
          const provisional = this.validateRunIds(params)
          if (this.hooks?.requestApproval !== undefined) {
            return this.forwardApproval(provisional, 'commandExecution', 'execute', 'command approval', params)
          }
          const decision = unattendedDecision(params)
          this.recordRequestDiagnostic(
            provisional,
            'command approval',
            decision === 'cancel' ? 'cancelled' : 'declined',
            'the provider does not grant interactive approval',
          )
          return Promise.resolve({ decision })
        }
        case 'item/fileChange/requestApproval':
        {
          const provisional = this.validateRunIds(params)
          if (this.hooks?.requestApproval !== undefined) {
            return this.forwardApproval(provisional, 'fileChange', 'edit', 'file approval', params)
          }
          const decision = unattendedDecision(params)
          this.recordRequestDiagnostic(
            provisional,
            'file approval',
            decision === 'cancel' ? 'cancelled' : 'declined',
            'the provider does not grant interactive approval',
          )
          return Promise.resolve({ decision })
        }
        case 'item/permissions/requestApproval':
          this.recordRequestDiagnostic(
            this.validateRunIds(params),
            'permission grant',
            'denied',
            'the provider grants no additional turn permissions',
          )
          return Promise.resolve({ permissions: {}, scope: 'turn' })
        case 'item/tool/requestUserInput':
          this.recordRequestDiagnostic(
            this.validateRunIds(params),
            'user input',
            'empty response',
            'the provider does not collect interactive answers',
          )
          return Promise.resolve({ answers: {} })
        case 'mcpServer/elicitation/request':
          this.recordRequestDiagnostic(
            this.validateRunIds(params, true),
            'MCP elicitation',
            'declined',
            'the provider does not collect interactive MCP input',
          )
          return Promise.resolve({ action: 'decline', content: null, _meta: null })
        default:
          throw new Error(`subagent-codex: unsupported app-server request ${JSON.stringify(method)}`)
      }
    } catch (error: unknown) {
      const normalized = thrown(error)
      this.fail(normalized)
      return Promise.reject(normalized)
    }
  }

  private async forwardApproval(
    provisional: boolean,
    toolName: 'commandExecution' | 'fileChange',
    kind: 'execute' | 'edit',
    requestKind: 'command approval' | 'file approval',
    params: JsonObject,
  ): Promise<{ readonly decision: string }> {
    const bridge = this.hooks?.requestApproval
    if (bridge === undefined) return { decision: unattendedDecision(params) }
    const item = typeof params.itemId === 'string' ? this.announcedItems.get(params.itemId) : undefined
    const verdict = await bridge({
      toolName,
      kind,
      reason: `Codex requested ${requestKind}`,
      action: codexApprovalAction(toolName, params, item),
    })
    this.emitEvent({
      kind: 'approval',
      runId: this.hooks?.runId ?? this.threadId ?? 'codex',
      harnessId: this.hooks?.harnessId ?? 'codex',
      timestamp: Date.now(),
      toolName,
      decision: verdict.decision,
      mode: verdict.mode,
    })
    if (verdict.decision === 'allowed') {
      return { decision: approvalAcceptDecision(params) }
    }
    const wireDecision = approvalRejectDecision(
      params,
      verdict.decision === 'cancelled' ? 'cancel' : 'decline',
    )
    this.recordRequestDiagnostic(
      provisional,
      requestKind,
      verdict.decision === 'cancelled' ? 'cancelled' : 'declined',
      verdict.reason,
    )
    return { decision: wireDecision }
  }

  /** A command, file change or MCP call of the turn, with what it was given and what it answered. */
  private emitToolItem(item: JsonObject, status: 'started' | 'completed' | 'denied' | 'failed'): void {
    if (item.type !== 'commandExecution' && item.type !== 'fileChange' && item.type !== 'mcpToolCall') return
    const detail = (value: unknown): string | undefined => {
      if (value === undefined || value === null || value === '') return undefined
      const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
      return text.length > 8_000 ? `${text.slice(0, 8_000)}\n…` : text
    }
    const input = detail(item.type === 'commandExecution' ? item.command : item.type === 'fileChange' ? item.changes : item.arguments)
    const output = status === 'started' ? undefined : detail(item.aggregatedOutput ?? item.result ?? item.error)
    this.emitEvent({
      kind: 'tool-call',
      runId: this.hooks?.runId ?? this.threadId ?? 'codex',
      harnessId: this.hooks?.harnessId ?? 'codex',
      timestamp: Date.now(),
      toolName: item.type,
      ...typeof item.id === 'string' ? { callId: item.id } : {},
      status,
      ...input === undefined ? {} : { input },
      ...output === undefined ? {} : { output },
    })
  }

  private handleNotification(
    method: string,
    params: JsonObject,
    order?: number,
  ): void {
    this.resetInactivityTimer()
    if (method === 'item/agentMessage/delta') {
      const delta = typeof params.delta === 'string'
        ? params.delta
        : typeof params.text === 'string'
          ? params.text
          : ''
      if (delta.length > 0) {
        this.streamedDelta = true
        this.emitEvent({
          kind: 'output-chunk',
          runId: this.hooks?.runId ?? this.threadId ?? 'codex',
          harnessId: this.hooks?.harnessId ?? 'codex',
          timestamp: Date.now(),
          text: delta,
        })
      }
      return
    }
    if (method === 'item/reasoning/textDelta' || method === 'item/reasoning/summaryTextDelta') {
      if (typeof params.delta === 'string' && params.delta.length > 0) {
        this.emitEvent({
          kind: 'thinking',
          runId: this.hooks?.runId ?? this.threadId ?? 'codex',
          harnessId: this.hooks?.harnessId ?? 'codex',
          timestamp: Date.now(),
          text: params.delta,
        })
      }
      return
    }
    if (method === 'item/started') {
      const item = params.item
      if (params.threadId !== this.threadId || item === null || typeof item !== 'object' || Array.isArray(item)) return
      const announced = item as JsonObject
      if (typeof announced.id === 'string') this.announcedItems.set(announced.id, announced)
      this.emitToolItem(announced, 'started')
      return
    }
    if (method === 'turn/started') {
      const threadId = string(params.threadId, 'turn/started thread id')
      if (threadId !== this.threadId) return
      const turn = object(params.turn, 'turn/started turn')
      if (this.turnCompleted !== undefined && this.turnId === undefined) {
        this.observePendingTurnId(string(turn.id, 'turn/started turn id'))
      }
      return
    }
    if (method === 'item/completed') {
      const threadId = string(params.threadId, 'item/completed thread id')
      if (threadId !== this.threadId) return
      const id = string(params.turnId, 'item/completed turn id')
      if (this.turnId === undefined) {
        if (this.turnCompleted !== undefined) {
          this.observePendingTurnId(id)
          this.earlyTurnNotifications.push({
            method,
            params,
            order: this.nextObservationOrder(),
          })
        }
        return
      }
      if (id !== this.turnId) return
      const item = object(params.item, 'item/completed item')
      this.emitToolItem(item, item.status === 'declined' ? 'denied' : item.status === 'failed' ? 'failed' : 'completed')
      if (this.recordDeclinedItem(item, order)) return
      if (item.type !== 'agentMessage') return
      const text = typeof item.text === 'string'
        ? item.text
        : (() => { throw new Error('subagent-codex: app-server returned an invalid agent message') })()
      if (!this.streamedDelta && text.length > 0) {
        this.emitEvent({
          kind: 'output-chunk',
          runId: this.hooks?.runId ?? this.threadId,
          harnessId: this.hooks?.harnessId ?? 'codex',
          timestamp: Date.now(),
          text,
        })
      }
      if (item.phase === 'final_answer') {
        this.lastFinalAnswer = text
      } else if (item.phase === 'partial_answer') {
        // `MessagePhase::PartialAnswer` (openai/codex codex-rs/protocol/src/models.rs,
        // app-server 0.162+): stable answer text that later assistant output
        // or tool calls may follow; it outranks only unphased text.
        this.lastPartialAnswer = text
      } else if (item.phase !== 'commentary') {
        // Tolerate nullable and future/unknown non-commentary phases without throwing.
        this.lastUnphasedAnswer = text
      }
      return
    }
    if (method !== 'turn/completed') return
    const threadId = string(params.threadId, 'turn/completed thread id')
    if (threadId !== this.threadId) return
    const turn = object(params.turn, 'turn/completed turn')
    const id = string(turn.id, 'turn/completed turn id')
    const turnCompleted = this.turnCompleted
    if (turnCompleted === undefined) return
    if (this.turnId === undefined) {
      this.observePendingTurnId(id)
      this.earlyTurnNotifications.push({
        method,
        params,
        order: this.nextObservationOrder(),
      })
      return
    }
    if (id !== this.turnId) return
    const usage = extractCodexUsage(turn) ?? extractCodexUsage(params)
    if (usage !== undefined) {
      this.telemetry = usage
      this.emitEvent({
        kind: 'telemetry',
        runId: this.hooks?.runId ?? this.threadId,
        harnessId: this.hooks?.harnessId ?? 'codex',
        timestamp: Date.now(),
        telemetry: usage,
      })
    }
    this.terminalObserved = true
    if (!['completed', 'interrupted', 'failed'].includes(String(turn.status))) {
      throw new Error(`subagent-codex: app-server returned invalid terminal turn status ${String(turn.status)}`)
    }
    turnCompleted.resolve({
      params,
      order: order ?? this.nextObservationOrder(),
    })
  }
}
