/**
 * MCP 2026-07-28 Tasks wire adaptation, polling backoff, and `ctx.jobs`
 * background-job integration. Ordinary synchronous results retain SDK
 * validation; tool calls whose server returns a task handle become `ctx.jobs`
 * jobs when the job registry is mounted, or poll in the foreground otherwise.
 *
 * @module @moonweaveai/orsus-mcp-client/tasks
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  ProtocolError,
  type Client,
  type JSONRPCResponse,
  type Tool,
  type Transport,
} from '@modelcontextprotocol/client'
import { renameSyncWithRetry } from '@moonweaveai/orsus-atomic-write'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { Branded } from '@moonweaveai/orsus-brand'
import type { JobId, JobOutcome, JobRegistry } from '@moonweaveai/orsus-jobs'
import { MAX_TIMER_DELAY_MS } from '@moonweaveai/orsus-timeout'
import type { ToolExecution } from '@moonweaveai/orsus-tools'
import { assertNever } from '@moonweaveai/orsus-util-values'
import { z } from 'zod'
import { McpTaskError } from './task-error.ts'
import { resolveTaskElicitation } from './task-input.ts'
import type {} from '@moonweaveai/orsus-jobs'

declare module '@moonweaveai/orsus-jobs' {
  interface JobKindMap {
    mcp: 'mcp'
  }
}

/** Default initial polling interval in milliseconds. */
export const DEFAULT_TASK_POLL_INTERVAL_MS = 1000

export { McpTaskError } from './task-error.ts'
export type { McpTaskErrorCode, McpTaskErrorOptions } from './task-error.ts'

/** Official extension identifier used in per-request client and discovery capabilities. */
export const TASKS_EXTENSION = 'io.modelcontextprotocol/tasks'

/** JSON-RPC InvalidParams code returned when a server no longer recognizes an expired task id. */
const RPC_INVALID_PARAMS = -32602

/** Internal synthetic RPC code used only to release the SDK's pending call after job promotion. */
const RPC_PROMOTED_SENTINEL = -32099

/** Branded remote MCP task identifier. */
type McpTaskId = Branded<'McpTaskId'>

/** Polling backoff, lifetime, and mid-task input configuration for MCP Tasks. */
export interface TaskPollConfig {
  /** Initial `tasks/get` polling delay in milliseconds (default 1000, or `taskPollIntervalMs` when set). */
  initialPollIntervalMs?: number
  /** Maximum `tasks/get` polling delay after exponential backoff in milliseconds (default 30000). */
  maxPollIntervalMs?: number
  /** Multiplier applied per consecutive `working` poll; must be finite and >= 1 (default 2). */
  backoffMultiplier?: number
  /** Maximum number of `tasks/get` polls per task before failing the job (default 300). */
  maxPollAttempts?: number
  /** Maximum total wall-clock duration of one background task job in milliseconds (default 3600000). */
  maxDurationMs?: number
  /** Foreground wait timeout for mid-task `ask_user_question` input in milliseconds (default 120000). */
  inputTimeoutMs?: number
}

/** Fully resolved and validated MCP Tasks policy captured at plugin load. */
export type ResolvedTaskPolicy = Readonly<Required<TaskPollConfig>>

/** Defaults applied exclusively by {@link resolveTaskPolicy}. */
export const TASK_POLL_DEFAULTS: ResolvedTaskPolicy = Object.freeze({
  initialPollIntervalMs: DEFAULT_TASK_POLL_INTERVAL_MS,
  maxPollIntervalMs: 30_000,
  backoffMultiplier: 2,
  maxPollAttempts: 300,
  maxDurationMs: 3_600_000,
  inputTimeoutMs: 120_000,
})

/** Inputs accepted by {@link resolveTaskPolicy}. */
export interface TaskPolicyInput {
  readonly taskPollIntervalMs?: number | undefined
  readonly tasks?: TaskPollConfig | undefined
}

/** Validate a positive timer-safe integer config field. */
function assertTimerInt(value: number, field: string): void {
  if (!Number.isInteger(value) || value < 1 || value > MAX_TIMER_DELAY_MS) {
    throw new Error(`${field} must be a positive timer-safe integer`)
  }
}

/**
 * Resolve raw MCP Tasks configuration into a frozen policy. Every default and
 * bound is applied here so programmatic callers bypassing Schemastery still
 * fail loud at plugin load.
 * @param input - raw `taskPollIntervalMs` and `tasks` fields from plugin config.
 * @param path - diagnostic prefix naming the config owner in thrown messages.
 * @returns the frozen, validated policy.
 * @throws {Error} when any field is unknown, out of range, or inconsistent.
 */
export function resolveTaskPolicy(input: TaskPolicyInput, path: string): ResolvedTaskPolicy {
  if (input.taskPollIntervalMs !== undefined) {
    assertTimerInt(input.taskPollIntervalMs, `${path}: taskPollIntervalMs`)
  }
  const tasks = input.tasks
  if (tasks !== undefined) {
    for (const key of Object.keys(tasks)) {
      if (!Object.hasOwn(TASK_POLL_DEFAULTS, key)) {
        throw new Error(`${path}: tasks.${key} is not a task polling option`)
      }
    }
  }
  const initialPollIntervalMs = tasks?.initialPollIntervalMs
    ?? input.taskPollIntervalMs
    ?? TASK_POLL_DEFAULTS.initialPollIntervalMs
  assertTimerInt(initialPollIntervalMs, `${path}: tasks.initialPollIntervalMs`)

  const maxPollIntervalMs = tasks?.maxPollIntervalMs
    ?? Math.max(TASK_POLL_DEFAULTS.maxPollIntervalMs, initialPollIntervalMs)
  assertTimerInt(maxPollIntervalMs, `${path}: tasks.maxPollIntervalMs`)
  if (initialPollIntervalMs > maxPollIntervalMs) {
    throw new Error(`${path}: tasks.initialPollIntervalMs must be less than or equal to tasks.maxPollIntervalMs`)
  }

  const backoffMultiplier = tasks?.backoffMultiplier ?? TASK_POLL_DEFAULTS.backoffMultiplier
  if (!Number.isFinite(backoffMultiplier) || backoffMultiplier < 1) {
    throw new Error(`${path}: tasks.backoffMultiplier must be a finite number greater than or equal to 1`)
  }

  const maxPollAttempts = tasks?.maxPollAttempts ?? TASK_POLL_DEFAULTS.maxPollAttempts
  if (!Number.isSafeInteger(maxPollAttempts) || maxPollAttempts < 1) {
    throw new Error(`${path}: tasks.maxPollAttempts must be a positive safe integer`)
  }

  const maxDurationMs = tasks?.maxDurationMs ?? TASK_POLL_DEFAULTS.maxDurationMs
  assertTimerInt(maxDurationMs, `${path}: tasks.maxDurationMs`)

  const inputTimeoutMs = tasks?.inputTimeoutMs ?? TASK_POLL_DEFAULTS.inputTimeoutMs
  assertTimerInt(inputTimeoutMs, `${path}: tasks.inputTimeoutMs`)

  return Object.freeze({
    initialPollIntervalMs,
    maxPollIntervalMs,
    backoffMultiplier,
    maxPollAttempts,
    maxDurationMs,
    inputTimeoutMs,
  })
}

/**
 * Choose the instant a task's relative `ttlMs` counts from. The wire TTL is
 * relative to the server's `createdAt`, so that timestamp anchors it; a task
 * created before the first local observation (slow promotion, queued handle)
 * therefore expires locally when the server expires it. A `createdAt` later than
 * the first observation can only come from a server clock ahead of this one, and
 * the first observation anchors the TTL instead so the local deadline never
 * extends beyond what the server granted. A server clock behind this one makes
 * the local deadline earlier by the skew; the server's own `-32602` reply stays
 * authoritative for expiry.
 * @param createdAt - ISO-8601 `createdAt` from the task handle.
 * @param observedAt - epoch milliseconds of the first local observation.
 * @returns epoch milliseconds the TTL counts from.
 */
export function taskTtlAnchor(createdAt: string, observedAt: number): number {
  return Math.min(Date.parse(createdAt), observedAt)
}

/**
 * Compute the bounded delay before the next `tasks/get` poll.
 * Applies exponential backoff across consecutive unchanged polls, honors the
 * server's suggested interval as a lower bound when it fits under the cap, and
 * never exceeds `policy.maxPollIntervalMs`.
 * @param policy - resolved task polling policy.
 * @param consecutiveWorking - number of prior consecutive `working` polls.
 * @param serverPollIntervalMs - optional server-advised interval in milliseconds.
 * @returns non-negative delay in milliseconds, capped at `policy.maxPollIntervalMs`.
 */
export function computePollDelayMs(
  policy: ResolvedTaskPolicy,
  consecutiveWorking: number,
  serverPollIntervalMs?: number,
): number {
  const scaled = Math.round(policy.initialPollIntervalMs * (policy.backoffMultiplier ** consecutiveWorking))
  const floored = Math.max(scaled, serverPollIntervalMs ?? 0)
  return Math.min(policy.maxPollIntervalMs, floored)
}

const taskFields = {
  taskId: z.string().min(1).transform(value => value as McpTaskId),
  createdAt: z.iso.datetime({ offset: true }),
  lastUpdatedAt: z.iso.datetime({ offset: true }),
  ttlMs: z.number().int().nonnegative().nullable(),
  pollIntervalMs: z.number().int().nonnegative().max(MAX_TIMER_DELAY_MS).optional(),
}
const seedSchema = z.object({ ...taskFields, status: z.enum(['working', 'input_required', 'completed', 'failed', 'cancelled']) })
const inputRequest = z.object({ method: z.string(), params: z.record(z.string(), z.unknown()).optional() })
const taskSchema = z.discriminatedUnion('status', [
  z.object({ ...taskFields, status: z.literal('working') }),
  z.object({ ...taskFields, status: z.literal('input_required'), inputRequests: z.record(z.string(), inputRequest) }),
  z.object({ ...taskFields, status: z.literal('completed'), result: z.record(z.string(), z.unknown()) }),
  z.object({ ...taskFields, status: z.literal('failed'), error: z.object({ code: z.number().int(), message: z.string() }) }),
  z.object({ ...taskFields, status: z.literal('cancelled') }),
])
const acknowledgement = z.object({})
const wireResult = z.looseObject({ resultType: z.literal('complete') })

/** Outcome of one MCP `tools/call` routed through {@link TaskController.callTool}. */
export type McpCallOutcome =
  | { readonly kind: 'complete'; readonly result: unknown }
  | { readonly kind: 'background'; readonly jobId: JobId; readonly taskId: string }

/** Validates and renders a completed MCP task result for `job_output`. */
export type RenderTaskResult = (
  rawName: string,
  rawResult: unknown,
) => { readonly ok: true; readonly text: string } | { readonly ok: false; readonly detail: string }

/** Record of a remote MCP task whose final outcome is unknown after disconnect or failed cancel. */
export interface McpUnreconciledTask {
  readonly serverName: string
  readonly rawName: string
  readonly taskId: string
  readonly jobId?: JobId
  readonly createdAt: string
  readonly ttlMs: number | null
  readonly reason: 'disconnect' | 'cancel-failed'
  readonly recordedAt: number
}

/** Per-connection controller pairing `tools/call` invocations with Tasks wire adaptation. */
export interface TaskController {
  /**
   * Call one MCP tool through the SDK client. When the server returns a task
   * handle and `ctx.jobs` is mounted, registers a `ctx.jobs` job and returns
   * `{ kind: 'background', jobId, taskId }`.
   * @param tool - discovered MCP tool metadata.
   * @param args - model-supplied JSON arguments.
   * @param execution - exact ToolRuntime execution carrying caller agent and abort signal.
   * @param timeoutMs - timeout for the initial RPC request (and foreground polling when `ctx.jobs` is absent).
   * @returns either the complete raw result or the registered background job handle.
   */
  callTool(
    tool: Tool,
    args: Record<string, unknown>,
    execution: ToolExecution,
    timeoutMs: number,
  ): Promise<McpCallOutcome>
  /**
   * List remote tasks marked `external_outcome_unknown` on this connection so
   * callers reconcile remote state before retrying side effects.
   * @returns snapshot of unreconciled task records.
   */
  listUnreconciledTasks(): readonly McpUnreconciledTask[]
  /**
   * Clear one reconciled task handle after its remote outcome has been verified.
   * @param taskId - remote MCP task identifier.
   * @returns true if a pending record existed and was cleared.
   */
  clearUnreconciledTask(taskId: string): boolean
  /**
   * Stop accepting new task calls, abort active task drivers (requesting
   * `tasks/cancel` while the transport is still open), and await quiescence.
   * @returns resolves once every active task driver has settled.
   */
  dispose(): Promise<void>
}

/** Durable store preserving unresolved MCP task outcomes across reconnects and process restarts. */
export interface McpUnreconciledTaskStore {
  /**
   * Read every unresolved task record recorded for one server namespace.
   * @param serverName - configured MCP server namespace.
   * @returns unresolved task records awaiting reconciliation.
   */
  list(serverName: string): readonly McpUnreconciledTask[]
  /**
   * Persist one task record whose remote outcome became unknown.
   * @param entry - frozen unreconciled task record.
   */
  record(entry: McpUnreconciledTask): void
  /**
   * Remove a reconciled task record after its remote state has been verified.
   * @param serverName - configured MCP server namespace.
   * @param taskId - remote MCP task identifier.
   * @returns `true` if a persisted record existed and was removed.
   */
  clear(serverName: string, taskId: string): boolean
  /**
   * Look up any unresolved task record blocking re-dispatch of one raw tool name.
   * @param serverName - configured MCP server namespace.
   * @param rawName - remote MCP tool name.
   * @returns the first matching unreconciled record, or `undefined`.
   */
  hasUnreconciled(serverName: string, rawName: string): McpUnreconciledTask | undefined
}

const unreconciledTaskSchema = z.object({
  serverName: z.string(),
  rawName: z.string(),
  taskId: z.string(),
  jobId: z.string().optional(),
  createdAt: z.string(),
  ttlMs: z.number().nullable(),
  reason: z.enum(['disconnect', 'cancel-failed']),
  recordedAt: z.number(),
})

/**
 * Resolve the default durable file path for one MCP server's unreconciled task ledger.
 * @param serverName - configured MCP server namespace.
 * @returns path below `$ORSUS_HOME/mcp/unreconciled-tasks/`.
 */
export function defaultUnreconciledTasksPath(serverName: string): string {
  const explicit = process.env['ORSUS_HOME']?.trim() || process.env['DSH_HOME']?.trim()
  const base = explicit !== undefined && explicit !== '' ? explicit : join(homedir(), '.orsus')
  return join(base, 'mcp', 'unreconciled-tasks', `${encodeURIComponent(serverName)}.json`)
}

function isEnoentError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

/**
 * Create an atomic JSON-file-backed {@link McpUnreconciledTaskStore}.
 * Fails closed if an existing ledger file is unreadable, inaccessible, or malformed so unknown remote outcomes are never forgotten.
 * @param filePath - absolute path where unresolved task records are stored.
 * @returns durable store safe across reconnects and process restarts.
 */
export function createFileUnreconciledTaskStore(filePath: string): McpUnreconciledTaskStore {
  const loadAll = (): McpUnreconciledTask[] => {
    let raw: string
    try {
      raw = readFileSync(filePath, 'utf8')
    } catch (error: unknown) {
      if (isEnoentError(error)) return []
      throw new McpTaskError(
        'MCP_TASK_OUTCOME_UNKNOWN',
        `Failed to read unreconciled MCP task ledger at "${filePath}"; refusing to assume remote tasks settled`,
        { cause: error },
      )
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch (error: unknown) {
      throw new McpTaskError(
        'MCP_TASK_OUTCOME_UNKNOWN',
        `Failed to read unreconciled MCP task ledger at "${filePath}"; refusing to assume remote tasks settled`,
        { cause: error },
      )
    }
    const validated = z.array(unreconciledTaskSchema).safeParse(parsed)
    if (!validated.success) {
      throw new McpTaskError(
        'MCP_TASK_OUTCOME_UNKNOWN',
        `Unreconciled MCP task ledger at "${filePath}" has invalid format; refusing to assume remote tasks settled`,
      )
    }
    return validated.data.map(entry => Object.freeze({
      serverName: entry.serverName,
      rawName: entry.rawName,
      taskId: entry.taskId,
      ...(entry.jobId === undefined ? {} : { jobId: entry.jobId as JobId }),
      createdAt: entry.createdAt,
      ttlMs: entry.ttlMs,
      reason: entry.reason,
      recordedAt: entry.recordedAt,
    }))
  }
  const writeAll = (entries: readonly McpUnreconciledTask[]): void => {
    if (entries.length === 0) {
      try {
        unlinkSync(filePath)
      } catch (error: unknown) {
        if (!isEnoentError(error)) throw error
      }
      return
    }
    mkdirSync(dirname(filePath), { recursive: true })
    const tmpPath = `${filePath}.tmp-${process.pid}-${randomUUID()}`
    writeFileSync(tmpPath, `${JSON.stringify(entries, null, 2)}\n`, 'utf8')
    renameSyncWithRetry(tmpPath, filePath)
  }
  return {
    list: serverName => loadAll().filter(entry => entry.serverName === serverName),
    record(entry: McpUnreconciledTask): void {
      const next = loadAll().filter(item => !(item.serverName === entry.serverName && item.taskId === entry.taskId))
      next.push(entry)
      writeAll(next)
    },
    clear(serverName: string, taskId: string): boolean {
      const current = loadAll()
      const next = current.filter(item => !(item.serverName === serverName && item.taskId === taskId))
      if (next.length === current.length) return false
      writeAll(next)
      return true
    },
    hasUnreconciled: (serverName, rawName) => loadAll().find(item => item.serverName === serverName && item.rawName === rawName),
  }
}

/** Options for {@link installTasks}. */
export interface InstallTasksOptions {
  readonly ctx: Context
  readonly client: Client
  readonly transport: Transport
  readonly serverName: string
  readonly policy: ResolvedTaskPolicy
  readonly requestTimeoutMs: number
  readonly renderResult: RenderTaskResult
  readonly reportCancelFailure: (error: unknown) => void
  /** Optional durable store persisting unresolved task outcomes across reconnects and restarts. */
  readonly unreconciledStore?: McpUnreconciledTaskStore
  /** Optional supervisor-owned in-memory map preserving unresolved tasks across reconnects even when disk writes fail. */
  readonly memoryUnreconciled?: Map<string, McpUnreconciledTask>
  /** Optional durable sink notified whenever a task transitions to `external_outcome_unknown`. */
  readonly onOutcomeUnknown?: (record: McpUnreconciledTask) => void
  readonly now?: () => number
}

/** Per-call correlation record carried across `client.callTool` via an instance-owned `AsyncLocalStorage`. */
interface ActiveToolCall {
  readonly rawName: string
  readonly execution: ToolExecution
  promoted?: { readonly jobId: JobId; readonly taskId: string }
  promotionError?: unknown
  disconnectedTaskId?: string
}

/** Tracked in-flight `tools/call` request awaiting its first response. */
interface TrackedRequest {
  readonly controller: AbortController
  readonly meta: Record<string, unknown>
  readonly call: ActiveToolCall | undefined
}

/** Cancellation cause for a background MCP task job. */
type BackgroundStopKind = 'kill' | 'dispose' | 'disconnect'

/** Active background job cancellation entry owned by one connection generation. */
interface BackgroundDriver {
  readonly abort: (kind: BackgroundStopKind, reason?: string) => void
}

/** Format a task error for `JobOutcome.detail` without leaking stack traces or host paths. */
function formatTaskError(error: unknown): string {
  if (error instanceof McpTaskError) return `[${error.code}] ${error.message}`
  return error instanceof Error ? error.message : String(error)
}

/**
 * Intercept MCP 2026-07-28 task handles on a negotiated transport.
 * When `ctx.jobs` is mounted, a task handle becomes a `ctx.jobs` background
 * job with exponential backoff polling, mid-task input routing, and `job_kill`
 * cancellation (`tasks/cancel`). Without `ctx.jobs`, polling runs in the
 * foreground under the original tool deadline.
 * @param options - context, negotiated client/transport, task policy, and callbacks.
 * @returns per-generation controller for tool calls and teardown quiescence.
 */
export function installTasks(options: InstallTasksOptions): TaskController {
  const {
    ctx,
    client,
    transport,
    serverName,
    policy,
    requestTimeoutMs,
    renderResult,
    reportCancelFailure,
  } = options
  const now = options.now ?? Date.now

  const activeCall = new AsyncLocalStorage<ActiveToolCall>()
  const requests = new Map<string | number, TrackedRequest>()
  const replies = new Map<string, (response: JSONRPCResponse) => void>()
  const driving = new Set<string | number>()
  const pending = new Set<Promise<void>>()
  const backgroundDrivers = new Set<BackgroundDriver>()
  const foregroundTasks = new Map<string | number, {
    readonly seed: z.infer<typeof seedSchema>
    readonly rawName: string
    readonly call: ActiveToolCall | undefined
    disconnectRecorded: boolean
  }>()
  const store = options.unreconciledStore ?? createFileUnreconciledTaskStore(defaultUnreconciledTasksPath(serverName))
  // Validate the durable ledger on connect so malformed or inaccessible storage fails reconnect
  // without copying healthy persisted records into supervisor memory.
  store.list(serverName)
  // Supervisor memory holds ONLY records whose durable store.record() threw, so clearing durable records unblocks reconnects.
  const failedMemory = options.memoryUnreconciled ?? new Map<string, McpUnreconciledTask>()

  function recordOutcomeUnknown(
    seed: z.infer<typeof seedSchema>,
    rawName: string,
    reason: McpUnreconciledTask['reason'],
    jobId?: JobId,
  ): McpUnreconciledTask {
    const record: McpUnreconciledTask = Object.freeze({
      serverName,
      rawName,
      taskId: seed.taskId,
      ...jobId === undefined ? {} : { jobId },
      createdAt: seed.createdAt,
      ttlMs: seed.ttlMs,
      reason,
      recordedAt: now(),
    })
    try {
      store.record(record)
      failedMemory.delete(seed.taskId)
    } catch (error: unknown) {
      failedMemory.set(seed.taskId, record)
      throw error
    }
    options.onOutcomeUnknown?.(record)
    return record
  }

  const send = transport.send.bind(transport)
  const receive = transport.onmessage
  const close = transport.onclose
  const disconnected = new AbortController()
  let stopped = false
  let stopping = false
  let disposing = false

  function trackPending(work: Promise<unknown>): void {
    const settled = work.then(
      () => undefined,
      (error: unknown) => {
        ctx.logger.warn(`mcp-client(${serverName}): background task driver rejected: ${String(error)}`)
      },
    )
    pending.add(settled)
    void settled.finally(() => { pending.delete(settled) })
  }

  transport.send = async (message, sendOptions) => {
    if ('method' in message && message.method === 'tools/call' && 'id' in message) {
      if (stopping) throw new ProtocolError(-32603, 'MCP Tasks connection is stopping')
      const controller = new AbortController()
      requests.set(message.id, {
        controller,
        meta: message.params?._meta ?? {},
        call: activeCall.getStore(),
      })
      const abort = (): void => { controller.abort() }
      controller.signal.addEventListener('abort', () => {
        if (!driving.has(message.id)) requests.delete(message.id)
      }, { once: true })
      sendOptions?.requestSignal?.addEventListener('abort', abort, { once: true, signal: controller.signal })
      if (sendOptions?.requestSignal?.aborted) abort()
      try {
        await send(message, sendOptions)
      } catch (error) {
        requests.delete(message.id)
        controller.abort()
        throw error
      }
      return
    }
    if ('method' in message && message.method === 'notifications/cancelled') {
      const id: unknown = message.params?.requestId
      if (typeof id === 'string' || typeof id === 'number') {
        const task = driving.has(id)
        requests.get(id)?.controller.abort()
        if (task) return
      }
    }
    await send(message, sendOptions)
  }

  transport.onmessage = (message, extra) => {
    if (!('id' in message) || 'method' in message) return receive?.(message, extra)
    if (typeof message.id === 'string') {
      const reply = replies.get(message.id)
      if (reply !== undefined) {
        reply(message)
        return
      }
    }
    if (message.id === undefined) return receive?.(message, extra)
    const context = requests.get(message.id)
    if (context === undefined) return receive?.(message, extra)
    const { controller, meta, call } = context
    if (!('result' in message) || message.result.resultType !== 'task') {
      requests.delete(message.id)
      controller.abort()
      return receive?.(message, extra)
    }
    if (driving.has(message.id)) return
    driving.add(message.id)

    const parsedSeed = validateTaskSeed(message.result)
    if (!parsedSeed.ok) {
      driving.delete(message.id)
      requests.delete(message.id)
      controller.abort()
      receive?.({
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32603, message: parsedSeed.error.message },
      }, extra)
      return
    }

    const seed = parsedSeed.seed
    const jobs = call !== undefined ? ctx.get('jobs') : undefined
    if (jobs !== undefined && call !== undefined) {
      promoteToBackgroundJob(message.id, seed, meta, call, jobs, controller, extra)
      return
    }

    const work = runForegroundTask(message.id, seed, meta, call, controller, extra)
    trackPending(work)
  }

  transport.onclose = () => {
    stopped = true
    stopping = true
    try {
      if (!disposing) {
        for (const entry of foregroundTasks.values()) {
          if (entry.disconnectRecorded) continue
          entry.disconnectRecorded = true
          if (entry.call !== undefined) entry.call.disconnectedTaskId = entry.seed.taskId
          try {
            recordOutcomeUnknown(entry.seed, entry.rawName, 'disconnect')
          } catch (error: unknown) {
            ctx.logger.warn(`mcp-client(${serverName}): failed to persist disconnect outcome for "${entry.seed.taskId}": ${String(error)}`)
          }
        }
      }
    } finally {
      for (const { controller } of requests.values()) controller.abort()
      for (const driver of backgroundDrivers) driver.abort('disconnect')
      disconnected.abort()
      close?.()
    }
  }

  function validateTaskSeed(
    raw: Record<string, unknown>,
  ): { readonly ok: true; readonly seed: z.infer<typeof seedSchema> } | { readonly ok: false; readonly error: McpTaskError } {
    if (client.getServerCapabilities()?.extensions?.[TASKS_EXTENSION] === undefined) {
      return {
        ok: false,
        error: new McpTaskError('MCP_TASK_UNDECLARED', 'Server returned a task without declaring the Tasks extension'),
      }
    }
    const parsed = seedSchema.safeParse(raw)
    if (!parsed.success) {
      return {
        ok: false,
        error: new McpTaskError(
          'MCP_TASK_PROTOCOL_ERROR',
          `Invalid MCP task handle: ${parsed.error.issues.map(issue => issue.message).join('; ')}`,
          { cause: parsed.error },
        ),
      }
    }
    return { ok: true, seed: parsed.data }
  }

  function promoteToBackgroundJob(
    messageId: string | number,
    seed: z.infer<typeof seedSchema>,
    meta: Record<string, unknown>,
    call: ActiveToolCall,
    jobs: JobRegistry,
    requestController: AbortController,
    extra: Parameters<NonNullable<Transport['onmessage']>>[1],
  ): void {
    driving.delete(messageId)
    requests.delete(messageId)
    requestController.abort()

    try {
      const jobId = jobs.start({
        kind: 'mcp',
        label: `${serverName}/${call.rawName}`,
        ...call.execution.agent === undefined ? {} : { owner: call.execution.agent.id },
        toolCall: { callId: call.execution.callId, rootCallId: call.execution.rootCallId },
        run: (jobHandle) => {
          jobHandle.updateProgress('working')
          const jobController = new AbortController()
          let stopKind: BackgroundStopKind | undefined
          let stopReason: string | undefined
          const driver: BackgroundDriver = {
            abort: (kind, reason) => {
              if (jobController.signal.aborted) return
              stopKind = kind
              stopReason = reason
              jobController.abort(reason)
            },
          }
          backgroundDrivers.add(driver)

          const done: Promise<JobOutcome> = (async (): Promise<JobOutcome> => {
            try {
              const rawResult = await poll(seed, jobController.signal, meta, policy.maxDurationMs, {
                rawName: call.rawName,
                jobId: jobHandle.id,
                agent: call.execution.agent,
                onProgress: (line) => { jobHandle.updateProgress(line) },
              })
              const rendered = renderResult(call.rawName, rawResult)
              if (!rendered.ok) return { status: 'failed', detail: rendered.detail }
              return { status: 'completed', result: rendered.text }
            } catch (error: unknown) {
              if (stopKind === 'kill') {
                return { status: 'killed', ...stopReason === undefined ? {} : { detail: stopReason } }
              }
              if (stopKind === 'dispose') {
                return { status: 'killed', detail: 'MCP connection closed' }
              }
              if (stopKind === 'disconnect') {
                let persistenceNote = ''
                try {
                  recordOutcomeUnknown(seed, call.rawName, 'disconnect', jobHandle.id)
                } catch (persistError: unknown) {
                  // failedMemory already retained the record; still settle the job with the typed unknown outcome.
                  const message = persistError instanceof Error ? persistError.message : String(persistError)
                  persistenceNote = `; durable ledger write failed: ${message}`
                  ctx.logger.warn(`mcp-client: failed to persist unknown outcome for ${serverName}/${call.rawName} task "${seed.taskId}": ${message}`)
                }
                return {
                  status: 'failed',
                  detail: `[MCP_TASK_OUTCOME_UNKNOWN] external_outcome_unknown: MCP transport closed while task "${seed.taskId}" was running; reconcile remote state before retrying${persistenceNote}`,
                }
              }
              if (error instanceof McpTaskError && error.code === 'MCP_TASK_CANCELLED') {
                return { status: 'killed', detail: error.message }
              }
              return { status: 'failed', detail: formatTaskError(error) }
            } finally {
              backgroundDrivers.delete(driver)
            }
          })()
          trackPending(done)
          return {
            cancel: (reason) => { driver.abort('kill', reason) },
            done,
          }
        },
      })
      call.promoted = { jobId, taskId: seed.taskId }
      receive?.({
        jsonrpc: '2.0',
        id: messageId,
        error: { code: RPC_PROMOTED_SENTINEL, message: 'promoted to background job' },
      }, extra)
    } catch (error: unknown) {
      call.promotionError = error
      trackPending(cancelRemoteTask(seed, call.rawName, meta))
      receive?.({
        jsonrpc: '2.0',
        id: messageId,
        error: { code: -32603, message: formatTaskError(error) },
      }, extra)
    }
  }

  async function runForegroundTask(
    messageId: string | number,
    seed: z.infer<typeof seedSchema>,
    meta: Record<string, unknown>,
    call: ActiveToolCall | undefined,
    controller: AbortController,
    extra: Parameters<NonNullable<Transport['onmessage']>>[1],
  ): Promise<void> {
    const rawName = call?.rawName ?? 'task'
    const tracked = { seed, rawName, call, disconnectRecorded: false }
    foregroundTasks.set(messageId, tracked)
    let response: JSONRPCResponse
    try {
      const result = await poll(seed, controller.signal, meta, policy.maxDurationMs, {
        rawName,
        agent: call?.execution.agent,
      })
      response = { jsonrpc: '2.0', id: messageId, result: { ...result, resultType: 'complete' } }
    } catch (error: unknown) {
      if (!disposing && disconnected.signal.aborted && !tracked.disconnectRecorded) {
        tracked.disconnectRecorded = true
        if (call !== undefined) call.disconnectedTaskId = seed.taskId
        try {
          recordOutcomeUnknown(seed, rawName, 'disconnect')
        } catch (persistError: unknown) {
          ctx.logger.warn(`mcp-client(${serverName}): failed to persist disconnect outcome for "${seed.taskId}": ${String(persistError)}`)
        }
      }
      if (tracked.disconnectRecorded) {
        response = {
          jsonrpc: '2.0',
          id: messageId,
          error: {
            code: -32603,
            message: `[MCP_TASK_OUTCOME_UNKNOWN] external_outcome_unknown: MCP transport closed while task "${seed.taskId}" `
              + 'was running; reconcile remote state before retrying',
          },
        }
      } else {
        const code = error instanceof McpTaskError && error.rpcCode !== undefined ? error.rpcCode : -32603
        response = {
          jsonrpc: '2.0',
          id: messageId,
          error: { code, message: formatTaskError(error) },
        }
      }
    } finally {
      foregroundTasks.delete(messageId)
    }
    driving.delete(messageId)
    requests.delete(messageId)
    const cancelled = controller.signal.aborted
    controller.abort()
    if (!stopped && !cancelled) receive?.(response, extra)
  }

  async function request<T>(
    method: string,
    params: Record<string, unknown>,
    schema: z.ZodType<T>,
    meta: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<T> {
    const id = `orsus-task-${randomUUID()}`
    const deadline = AbortSignal.timeout(requestTimeoutMs)
    const cancelled = AbortSignal.any([disconnected.signal, deadline, ...signal === undefined ? [] : [signal]])
    cancelled.throwIfAborted()
    return new Promise<T>((resolve, reject) => {
      const cleanup = (): void => {
        replies.delete(id)
        cancelled.removeEventListener('abort', abort)
      }
      const abort = (): void => {
        cleanup()
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Preserve the caller-owned AbortSignal reason.
        reject(cancelled.reason)
      }
      cancelled.addEventListener('abort', abort, { once: true })
      replies.set(id, (response) => {
        cleanup()
        try {
          if ('error' in response) throw new ProtocolError(response.error.code, response.error.message)
          const { resultType: _type, ...result } = wireResult.parse(response.result)
          resolve(schema.parse(result))
        } catch (error) {
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Preserve the parser or protocol failure value.
          reject(error)
        }
      })
      void send({ jsonrpc: '2.0', id, method, params: { ...params, _meta: meta } }, { requestSignal: cancelled })
        .catch((error: unknown) => {
          cleanup()
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Preserve the transport failure value.
          reject(error)
        })
    })
  }

  async function cancelRemoteTask(
    seed: z.infer<typeof seedSchema>,
    rawName: string,
    meta: Record<string, unknown>,
    jobId?: JobId,
  ): Promise<void> {
    try {
      await request('tasks/cancel', { taskId: seed.taskId }, acknowledgement, meta)
    } catch (error: unknown) {
      recordOutcomeUnknown(seed, rawName, 'cancel-failed', jobId)
      reportCancelFailure(error)
    }
  }

  async function poll(
    seed: z.infer<typeof seedSchema>,
    signal: AbortSignal,
    meta: Record<string, unknown>,
    maxDurationMs: number,
    context: {
      readonly rawName: string
      readonly jobId?: JobId
      readonly agent: Agent | undefined
      readonly onProgress?: (line: string) => void
    },
  ): Promise<Record<string, unknown>> {
    const startedAt = now()
    const maxDeadlineAt = startedAt + maxDurationMs
    const ttlAnchorAt = taskTtlAnchor(seed.createdAt, startedAt)
    let expiresAt: number | undefined = seed.ttlMs === null ? undefined : ttlAnchorAt + seed.ttlMs
    let serverInterval = seed.pollIntervalMs
    let polls = 0
    let consecutiveWorking = 0
    const answered = new Set<string>()
    let terminal = false

    const assertWithinLimits = (): void => {
      signal.throwIfAborted()
      const current = now()
      if (expiresAt !== undefined && current >= expiresAt) {
        terminal = true
        throw new McpTaskError('MCP_TASK_EXPIRED', `MCP task "${seed.taskId}" expired before completion`, {
          taskId: seed.taskId,
        })
      }
      if (current >= maxDeadlineAt) {
        throw new McpTaskError(
          'MCP_TASK_TIMEOUT',
          `MCP task "${seed.taskId}" exceeded maximum duration (${maxDurationMs}ms)`,
          { taskId: seed.taskId },
        )
      }
    }

    try {
      while (true) {
        assertWithinLimits()
        if (polls >= policy.maxPollAttempts) {
          throw new McpTaskError(
            'MCP_TASK_POLL_LIMIT',
            `MCP task "${seed.taskId}" exceeded maximum poll attempts (${policy.maxPollAttempts})`,
            { taskId: seed.taskId },
          )
        }
        const remainingDuration = Math.max(0, maxDeadlineAt - now())
        const remainingTtl = expiresAt === undefined ? remainingDuration : Math.max(0, expiresAt - now())
        const boundedWait = Math.min(
          computePollDelayMs(policy, consecutiveWorking, serverInterval),
          remainingDuration,
          remainingTtl,
        )
        if (boundedWait > 0) await delay(boundedWait, undefined, { signal })
        assertWithinLimits()

        polls += 1
        let task: z.infer<typeof taskSchema>
        try {
          task = await request('tasks/get', { taskId: seed.taskId }, taskSchema, meta, signal)
        } catch (error: unknown) {
          if (error instanceof ProtocolError) {
            if (error.code === RPC_INVALID_PARAMS) {
              terminal = true
              throw new McpTaskError('MCP_TASK_EXPIRED', `MCP task "${seed.taskId}" is unknown or expired: ${error.message}`, {
                taskId: seed.taskId,
                rpcCode: error.code,
                cause: error,
              })
            }
            throw new McpTaskError('MCP_TASK_SERVER_ERROR', error.message, {
              taskId: seed.taskId,
              rpcCode: error.code,
              cause: error,
            })
          }
          if (error instanceof z.ZodError) {
            throw new McpTaskError(
              'MCP_TASK_PROTOCOL_ERROR',
              `Invalid tasks/get reply for "${seed.taskId}": ${error.issues.map(issue => issue.message).join('; ')}`,
              { taskId: seed.taskId, cause: error },
            )
          }
          throw error
        }

        if (task.taskId !== seed.taskId) {
          throw new McpTaskError('MCP_TASK_PROTOCOL_ERROR', 'MCP task response changed taskId', { taskId: seed.taskId })
        }
        serverInterval = task.pollIntervalMs
        if (task.ttlMs !== null) expiresAt = ttlAnchorAt + task.ttlMs

        switch (task.status) {
          case 'completed':
            terminal = true
            return task.result
          case 'failed':
            terminal = true
            throw new McpTaskError('MCP_TASK_FAILED', task.error.message, {
              taskId: seed.taskId,
              rpcCode: task.error.code,
            })
          case 'cancelled':
            terminal = true
            throw new McpTaskError('MCP_TASK_CANCELLED', 'MCP task was cancelled by the server', { taskId: seed.taskId })
          case 'input_required': {
            const pendingInputs = Object.entries(task.inputRequests).filter(([key]) => !answered.has(key))
            if (pendingInputs.length > 0) {
              const inputResponses: Record<string, unknown> = {}
              for (const [key, input] of pendingInputs) {
                if (input.method !== 'elicitation/create') {
                  throw new McpTaskError(
                    'MCP_TASK_UNSUPPORTED_INPUT',
                    `Unsupported client input method: ${input.method}`,
                    { taskId: seed.taskId, rpcCode: -32601 },
                  )
                }
                const remainingMs = Math.max(
                  1,
                  Math.min(
                    maxDeadlineAt - now(),
                    expiresAt === undefined ? maxDeadlineAt - now() : expiresAt - now(),
                  ),
                )
                const inputBudget = AbortSignal.timeout(remainingMs)
                const inputSignal = AbortSignal.any([signal, inputBudget])
                try {
                  inputResponses[key] = await resolveTaskElicitation({
                    ctx,
                    serverName,
                    rawName: context.rawName,
                    taskId: seed.taskId,
                    ...context.jobId === undefined ? {} : { jobId: context.jobId },
                    inputKey: key,
                    params: input.params,
                    expiresAt: Math.min(maxDeadlineAt, expiresAt ?? maxDeadlineAt),
                    ...context.agent === undefined ? {} : { agent: context.agent },
                    inputTimeoutMs: policy.inputTimeoutMs,
                    signal: inputSignal,
                    ...context.onProgress === undefined ? {} : { onProgress: context.onProgress },
                  })
                } catch (error: unknown) {
                  assertWithinLimits()
                  throw error
                }
                assertWithinLimits()
              }
              try {
                await request('tasks/update', { taskId: task.taskId, inputResponses }, acknowledgement, meta, signal)
              } catch (error: unknown) {
                if (error instanceof ProtocolError) {
                  throw new McpTaskError('MCP_TASK_SERVER_ERROR', error.message, {
                    taskId: seed.taskId,
                    rpcCode: error.code,
                    cause: error,
                  })
                }
                throw error
              }
              for (const [key] of pendingInputs) answered.add(key)
              consecutiveWorking = 0
              context.onProgress?.('working')
            } else {
              consecutiveWorking += 1
            }
            break
          }
          case 'working':
            consecutiveWorking += 1
            context.onProgress?.('working')
            break
          /* v8 ignore next -- taskSchema rejects unknown statuses before this closed switch. */
          default: assertNever(task)
        }
      }
    } finally {
      if (!terminal && !stopped) {
        await cancelRemoteTask(seed, context.rawName, meta, context.jobId)
      }
    }
  }

  return {
    async callTool(tool, args, execution, timeoutMs): Promise<McpCallOutcome> {
      const blocked = [...failedMemory.values()].find(entry => entry.rawName === tool.name)
        ?? store.hasUnreconciled(serverName, tool.name)
      if (blocked !== undefined) {
        throw new McpTaskError(
          'MCP_TASK_OUTCOME_UNKNOWN',
          `Cannot re-dispatch MCP tool "${tool.name}" on server "${serverName}": task "${blocked.taskId}" `
            + `has an unresolved remote outcome (${blocked.reason}); reconcile and clear it before retrying`,
          { taskId: blocked.taskId },
        )
      }
      const state: ActiveToolCall = { rawName: tool.name, execution }
      try {
        const result = await activeCall.run(state, () => client.callTool(
          { name: tool.name, arguments: args },
          { signal: execution.signal, timeout: timeoutMs, toolDefinition: tool },
        ))
        return { kind: 'complete', result }
      } catch (error: unknown) {
        if (state.promoted !== undefined) {
          return { kind: 'background', jobId: state.promoted.jobId, taskId: state.promoted.taskId }
        }
        // oxlint-disable-next-line typescript/only-throw-error -- Rethrow the exact admission error thrown by ctx.jobs.start.
        if (state.promotionError !== undefined) throw state.promotionError
        if (state.disconnectedTaskId !== undefined) {
          throw new McpTaskError(
            'MCP_TASK_OUTCOME_UNKNOWN',
            `external_outcome_unknown: MCP transport closed while task "${state.disconnectedTaskId}" was running; `
              + 'reconcile remote state before retrying',
            { taskId: state.disconnectedTaskId, cause: error },
          )
        }
        throw error
      }
    },
    listUnreconciledTasks(): readonly McpUnreconciledTask[] {
      const merged = new Map<string, McpUnreconciledTask>()
      for (const entry of store.list(serverName)) merged.set(entry.taskId, entry)
      for (const [taskId, entry] of failedMemory) merged.set(taskId, entry)
      return [...merged.values()]
    },
    clearUnreconciledTask(taskId: string): boolean {
      const diskDeleted = store.clear(serverName, taskId)
      const memDeleted = failedMemory.delete(taskId)
      return memDeleted || diskDeleted
    },
    async dispose(): Promise<void> {
      disposing = true
      stopping = true
      for (const { controller } of requests.values()) controller.abort()
      for (const driver of backgroundDrivers) driver.abort('dispose')
      await Promise.all(pending)
      stopped = true
      requests.clear()
    },
  }
}
