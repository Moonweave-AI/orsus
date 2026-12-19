/**
 * Mid-task input (`elicitation/create`) projection and routing for MCP Tasks:
 * foreground turns ask through `ctx.userQuestions`, while unattended turns
 * dispatch the scoped `'mcp/task-input'` waterfall with a single-shot
 * continuation so an inbox provider can queue an item and resume the task once.
 * An unattended request that no provider claims, or whose inbox item expires
 * or is declined, declines with a typed, logged {@link McpTaskError}.
 *
 * @module @moonweaveai/orsus-mcp-client/task-input
 */

import {
  specTypeSchemas,
  type ElicitRequestFormParams,
  type ElicitRequestParams,
  type ElicitResult,
  type PrimitiveSchemaDefinition,
} from '@modelcontextprotocol/client'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { JobId } from '@moonweaveai/orsus-jobs'
import { scopeTarget } from '@moonweaveai/orsus-scope'
import type { Scoped } from '@moonweaveai/orsus-scope'
import { McpTaskError } from './task-error.ts'
import type {
  AskUserQuestionAnswer,
  AskUserQuestionItem,
  AskUserQuestionOption,
} from '@moonweaveai/orsus-user-questions/types'
import type {} from '@moonweaveai/orsus-user-questions'

/** Resolution passed to {@link McpTaskInputRequest.continueWith}. */
export type McpTaskInputResponse =
  | { readonly kind: 'answered'; readonly answer: AskUserQuestionAnswer }
  | {
    readonly kind: 'declined'
    /** Why the input was declined (for example an expired inbox item); recorded in the log and job progress. */
    readonly reason?: string
  }
  | { readonly kind: 'cancelled' }

/** Result returned by a `'mcp/task-input'` waterfall listener. */
export type McpTaskInputClaim =
  | { readonly kind: 'queued'; readonly inboxItemId?: string }
  | { readonly kind: 'unhandled' }

/** Mid-task input request emitted when an MCP task requires user input in an unattended turn. */
export interface McpTaskInputRequest {
  /** Configured MCP server namespace. */
  readonly serverName: string
  /** Raw MCP tool name on the server. */
  readonly rawName: string
  /** Remote MCP task identifier. */
  readonly taskId: string
  /** Owning background job id, when the task runs as a `ctx.jobs` job. */
  readonly jobId?: JobId
  /** Key of this input request inside the task's `inputRequests` map. */
  readonly inputKey: string
  /**
   * Epoch milliseconds (the MCP client clock) at which the task's TTL or maximum
   * duration ends. An inbox item should expire no later, and its expiry should
   * decline through {@link McpTaskInputRequest.continueWith}.
   */
  readonly expiresAt: number
  /** Questions projected from the MCP `elicitation/create` request. */
  readonly questions: readonly AskUserQuestionItem[]
  /** Server-supplied prompt message from the elicitation request. */
  readonly message: string
  /** Owning live agent, when the creating tool call had one. */
  readonly agent?: Agent
  /** Aborted when the task is cancelled, expires, or the connection disposes. */
  readonly signal: AbortSignal
  /**
   * Single-shot continuation that delivers the human's decision to the waiting
   * MCP task via `tasks/update` and resumes polling. Later calls return `false`.
   * @param response - the human's answer, decline, or cancel outcome.
   * @returns `true` if this call settled the waiting continuation, `false` otherwise.
   */
  readonly continueWith: (response: McpTaskInputResponse) => boolean
}

declare module '@moonweaveai/cordis' {
  interface Events {
    /**
     * Route an MCP task's mid-task input request in an unattended turn to an
     * inbox provider with a single-shot continuation. Return `{ kind: 'queued' }`
     * once an inbox item owns the continuation, or call `next()` to delegate.
     * Scope-filtered dispatch (`@moonweaveai/orsus-scope`): agent-scoped listeners
     * receive only that agent.
     * @param request - mid-task input request carrying questions, signal, and continuation.
     * @mode waterfall
     */
    'mcp/task-input'(
      this: Scoped<Agent>,
      request: McpTaskInputRequest,
      next: () => Promise<McpTaskInputClaim>,
    ): Promise<McpTaskInputClaim>
  }
}

/** Confirmation question id used for URL or empty-form elicitations. */
const CONFIRM_QUESTION_ID = '__confirm__'

/** Option label accepting a confirmation-only elicitation. */
const ACCEPT_LABEL = 'Accept'

/** Option label declining a confirmation-only elicitation. */
const DECLINE_LABEL = 'Decline'

/** Form-mode field names that collect secrets or payment credentials, forbidden by MCP 2026-07-28. */
const FORBIDDEN_FORM_SECRET_KEY = new RegExp([
  '^(?:password|passwd|passphrase|api[_-]?key|access[_-]?token|refresh[_-]?token',
  'auth[_-]?token|client[_-]?secret|private[_-]?key|secret[_-]?key',
  'credit[_-]?card|card[_-]?number|cvv|cvc|ssn)$',
].join('|'), 'iu')

/** Return true when a dotted IPv4 address belongs to a non-public range. */
function isPrivateIpv4(host: string): boolean {
  const parts = host.split('.')
  if (parts.length !== 4 || !parts.every(part => /^\d{1,3}$/u.test(part))) return false
  const octets = parts.map(Number)
  if (octets.some(octet => octet > 255)) return false
  const [a = -1, b = -1] = octets
  return a === 0
    || a === 10
    || a === 127
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
}

/** Return true when a normalized hostname targets loopback, link-local, or private space. */
function isNonPublicHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/^\[|\]$/gu, '')
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (isPrivateIpv4(host)) return true
  if (host === '::' || host === '::1') return true
  if (host.includes(':') && /^(?:fe[89ab][0-9a-f]|f[cd][0-9a-f]{2}):/iu.test(host)) return true
  if (host.startsWith('::ffff:')) {
    const tail = host.slice('::ffff:'.length)
    if (isPrivateIpv4(tail)) return true
    const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/iu.exec(tail)
    if (hex !== null) {
      const hi = Number.parseInt(hex[1] as string, 16)
      const lo = Number.parseInt(hex[2] as string, 16)
      return isPrivateIpv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`)
    }
  }
  return false
}

/**
 * Validate an MCP `mode: 'url'` elicitation destination per MCP 2026-07-28:
 * requires `https:`, forbids embedded credentials, and blocks loopback,
 * link-local metadata, and private IP targets.
 * @param raw - untrusted URL supplied by the MCP server.
 * @returns true when the URL is safe to present for out-of-band confirmation.
 */
export function isSafeElicitationUrl(raw: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch (error) {
    // Malformed server URL is rejected as an invalid elicitation request.
    void error
    return false
  }
  if (parsed.protocol !== 'https:') return false
  if (parsed.username !== '' || parsed.password !== '') return false
  return !isNonPublicHost(parsed.hostname)
}

/** Parsed elicitation request paired with the questions presented to the user. */
export interface ProjectedElicitation {
  readonly params: ElicitRequestParams
  readonly questions: readonly AskUserQuestionItem[]
  readonly labelToConst: ReadonlyMap<string, ReadonlyMap<string, string>>
}

/**
 * Validate raw `elicitation/create` params against the MCP specification and
 * project them to `ask_user_question` items.
 * @param rawParams - untrusted server `params` object from `inputRequests`.
 * @returns the projected questions and decode map, or `undefined` when invalid.
 */
export function projectElicitation(rawParams: Record<string, unknown> | undefined): ProjectedElicitation | undefined {
  if (rawParams === undefined) return undefined
  const validated = specTypeSchemas.ElicitRequestParams['~standard'].validate(rawParams)
  if (validated.issues !== undefined) return undefined
  const params = validated.value
  const labelToConst = new Map<string, Map<string, string>>()

  if (params.mode === 'url') {
    if (!isSafeElicitationUrl(params.url)) return undefined
    const questions: AskUserQuestionItem[] = [{
      id: CONFIRM_QUESTION_ID,
      header: 'Confirmation',
      question: `${params.message}\nURL: ${params.url}`,
      options: [{ label: ACCEPT_LABEL }, { label: DECLINE_LABEL }],
    }]
    return { params, questions, labelToConst }
  }

  const entries = Object.entries(params.requestedSchema.properties)
  if (entries.some(([key]) => FORBIDDEN_FORM_SECRET_KEY.test(key))) return undefined
  if (entries.length === 0) {
    const questions: AskUserQuestionItem[] = [{
      id: CONFIRM_QUESTION_ID,
      header: 'Confirmation',
      question: params.message,
      options: [{ label: ACCEPT_LABEL }, { label: DECLINE_LABEL }],
    }]
    return { params, questions, labelToConst }
  }

  const questions: AskUserQuestionItem[] = []
  for (const [key, schema] of entries) {
    const labelMap = new Map<string, string>()
    const question = projectField(key, schema, params.message, labelMap)
    if (labelMap.size > 0) labelToConst.set(key, labelMap)
    questions.push(question)
  }
  return { params, questions, labelToConst }
}

/** Build one `AskUserQuestionItem` from a primitive MCP elicitation field schema. */
function projectField(
  key: string,
  schema: PrimitiveSchemaDefinition,
  message: string,
  labelMap: Map<string, string>,
): AskUserQuestionItem {
  const header = schema.title ?? key
  const prompt = schema.description ?? schema.title ?? key
  const question = prompt === message ? message : `${message}: ${prompt}`

  if (schema.type === 'boolean') {
    return {
      id: key,
      header,
      question,
      options: [{ label: 'true' }, { label: 'false' }],
    }
  }
  if (schema.type === 'array') {
    const options: AskUserQuestionOption[] = 'anyOf' in schema.items
      ? schema.items.anyOf.map((item) => {
        labelMap.set(item.title, item.const)
        return { label: item.title }
      })
      : schema.items.enum.map(value => ({ label: value }))
    return { id: key, header, question, options, multiSelect: true }
  }
  if (schema.type === 'string' && 'oneOf' in schema) {
    const options = schema.oneOf.map((item) => {
      labelMap.set(item.title, item.const)
      return { label: item.title }
    })
    return { id: key, header, question, options }
  }
  if (schema.type === 'string' && 'enum' in schema) {
    const enumNames = 'enumNames' in schema ? schema.enumNames : undefined
    const options = schema.enum.map((value, index) => {
      const label = enumNames?.[index] ?? value
      if (label !== value) labelMap.set(label, value)
      return { label }
    })
    return { id: key, header, question, options }
  }
  return { id: key, header, question }
}

/**
 * Encode a human `AskUserQuestionAnswer` back into a specification-valid MCP
 * `ElicitResult`. Missing required fields or unparseable values decline cleanly
 * rather than sending malformed data to the server.
 * @param projected - validated elicitation request and option lookup tables.
 * @param answer - structured answer returned by `ctx.userQuestions` or an inbox item.
 * @returns a validated MCP `ElicitResult`.
 */
export function encodeElicitationAnswer(
  projected: ProjectedElicitation,
  answer: AskUserQuestionAnswer,
): ElicitResult {
  const byId = new Map(answer.answers.map(item => [item.id, item] as const))
  if (projected.params.mode === 'url') {
    const choice = byId.get(CONFIRM_QUESTION_ID)?.selected[0]
    return choice === ACCEPT_LABEL ? { action: 'accept' } : { action: 'decline' }
  }
  return encodeFormAnswer(projected.params, projected.labelToConst, byId)
}

/** Encode form-mode answers according to each declared property schema. */
function encodeFormAnswer(
  params: ElicitRequestFormParams,
  labelToConst: ReadonlyMap<string, ReadonlyMap<string, string>>,
  byId: ReadonlyMap<string, AskUserQuestionAnswer['answers'][number]>,
): ElicitResult {
  const entries = Object.entries(params.requestedSchema.properties)
  if (entries.length === 0) {
    const choice = byId.get(CONFIRM_QUESTION_ID)?.selected[0]
    return choice === ACCEPT_LABEL ? { action: 'accept', content: {} } : { action: 'decline' }
  }
  const required = new Set(params.requestedSchema.required ?? [])
  const content: Record<string, string | number | boolean | string[]> = {}
  for (const [key, schema] of entries) {
    const item = byId.get(key)
    const labelMap = labelToConst.get(key)
    const parsed = decodeFieldValue(schema, item, labelMap)
    if (parsed === undefined) {
      if (required.has(key)) return { action: 'decline' }
      continue
    }
    if (parsed === null) return { action: 'decline' }
    content[key] = parsed
  }
  return { action: 'accept', content }
}

/**
 * Decode one answered field against its MCP primitive schema.
 * Returns `undefined` when omitted/skipped, or `null` when invalid.
 */
function decodeFieldValue(
  schema: PrimitiveSchemaDefinition,
  item: AskUserQuestionAnswer['answers'][number] | undefined,
  labelMap: ReadonlyMap<string, string> | undefined,
): string | number | boolean | string[] | undefined | null {
  if (item === undefined || (item.selected.length === 0 && item.custom === undefined)) return undefined
  if (schema.type === 'array') {
    const values = item.selected.map(label => labelMap?.get(label) ?? label)
    if (item.custom !== undefined) values.push(item.custom)
    const allowed = new Set('anyOf' in schema.items ? schema.items.anyOf.map(o => o.const) : schema.items.enum)
    if (!values.every(value => allowed.has(value))) return null
    if (schema.minItems !== undefined && values.length < schema.minItems) return null
    if (schema.maxItems !== undefined && values.length > schema.maxItems) return null
    return values
  }
  const raw = item.custom ?? item.selected.join('')
  if (schema.type === 'boolean') {
    const normalized = raw.trim().toLowerCase()
    if (normalized === 'true' || normalized === 'yes') return true
    if (normalized === 'false' || normalized === 'no') return false
    return null
  }
  if (schema.type === 'number' || schema.type === 'integer') {
    const numeric = Number(raw)
    if (!Number.isFinite(numeric)) return null
    if (schema.type === 'integer' && !Number.isInteger(numeric)) return null
    if (schema.minimum !== undefined && numeric < schema.minimum) return null
    if (schema.maximum !== undefined && numeric > schema.maximum) return null
    return numeric
  }
  const mapped = labelMap?.get(raw) ?? raw
  if ('oneOf' in schema && !schema.oneOf.some(o => o.const === mapped)) return null
  if ('enum' in schema && !schema.enum.includes(mapped)) return null
  return mapped
}

/** Runtime context for resolving one MCP task's mid-task elicitation request. */
export interface ResolveTaskInputOptions {
  readonly ctx: Context
  readonly serverName: string
  readonly rawName: string
  readonly taskId: string
  readonly jobId?: JobId
  readonly inputKey: string
  readonly params: Record<string, unknown> | undefined
  /** Epoch milliseconds at which the task's TTL or maximum duration ends; becomes {@link McpTaskInputRequest.expiresAt}. */
  readonly expiresAt: number
  readonly agent?: Agent
  /** Foreground `userQuestions` wait ceiling in milliseconds. */
  readonly inputTimeoutMs: number
  /** Aborted when the task is cancelled, expires, or the connection disposes. */
  readonly signal: AbortSignal
  /** Optional live progress callback for job observers. */
  readonly onProgress?: (line: string) => void
}

/** Check whether an error carries the `NO_PROVIDER` code from `ctx.userQuestions`. */
function isNoProviderError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'NO_PROVIDER'
}

/**
 * Decline one input request and make the reason visible: a warning in the log and a progress line on the job.
 * The reason is a typed {@link McpTaskError} (`MCP_TASK_INPUT_DECLINED`) so log consumers can match its code.
 */
function declineWithReason(options: ResolveTaskInputOptions, reason: string): ElicitResult {
  const error = new McpTaskError('MCP_TASK_INPUT_DECLINED', reason, { taskId: options.taskId })
  options.ctx.logger.warn(
    `mcp-client(${options.serverName}): task "${options.taskId}" input "${options.inputKey}" declined [${error.code}]: ${reason}`,
  )
  options.onProgress?.(`input declined: ${reason}`)
  return { action: 'decline' }
}

/**
 * Resolve one `elicitation/create` input request for an MCP task.
 * Foreground turns (`agent.status === 'running'` with an answering
 * `ctx.userQuestions` provider) prompt inline and never create an inbox item;
 * unattended turns (idle agent or no foreground answerer) dispatch
 * `'mcp/task-input'` with a single-shot continuation. Every decline (invalid
 * request, foreground failure, no listener claiming the request, or a declined
 * or expired inbox item) is logged with `MCP_TASK_INPUT_DECLINED` and reported
 * as job progress instead of passing silently.
 * @param options - task identity, elicitation payload, owner agent, and timeout.
 * @returns the `ElicitResult` to submit through `tasks/update`.
 */
export async function resolveTaskElicitation(options: ResolveTaskInputOptions): Promise<ElicitResult> {
  const projected = projectElicitation(options.params)
  if (projected === undefined) return declineWithReason(options, 'the server sent an invalid elicitation request')

  const { ctx, agent, signal } = options
  const inForegroundTurn = agent !== undefined && agent.status === 'running'

  if (inForegroundTurn) {
    const userQuestions = ctx.get('userQuestions')
    if (userQuestions !== undefined) {
      const timeoutSignal = AbortSignal.timeout(options.inputTimeoutMs)
      const askSignal = AbortSignal.any([signal, timeoutSignal])
      options.onProgress?.('waiting for user input')
      try {
        const answer = await userQuestions.ask({
          questions: [...projected.questions],
          agent,
          signal: askSignal,
        })
        return encodeElicitationAnswer(projected, answer)
      } catch (error: unknown) {
        if (signal.aborted) throw signal.reason
        if (!isNoProviderError(error)) {
          // A foreground turn that timed out or failed never falls back to an inbox item.
          return declineWithReason(options, 'the foreground question timed out or failed')
        }
        // No foreground answerer accepted the request; treat as unattended and route to inbox.
      }
    }
  }

  return await routeUnattendedInput(options, projected)
}

/** Dispatch `'mcp/task-input'` with a single-shot continuation for unattended turns. */
async function routeUnattendedInput(
  options: ResolveTaskInputOptions,
  projected: ProjectedElicitation,
): Promise<ElicitResult> {
  const { ctx, agent, signal } = options
  signal.throwIfAborted()

  const deferred: PromiseWithResolvers<McpTaskInputResponse> = Promise.withResolvers()
  let settled = false
  const continueWith = (response: McpTaskInputResponse): boolean => {
    if (settled || signal.aborted) return false
    settled = true
    deferred.resolve(response)
    return true
  }

  const request: McpTaskInputRequest = {
    serverName: options.serverName,
    rawName: options.rawName,
    taskId: options.taskId,
    ...options.jobId === undefined ? {} : { jobId: options.jobId },
    inputKey: options.inputKey,
    expiresAt: options.expiresAt,
    questions: projected.questions,
    message: projected.params.message,
    ...agent === undefined ? {} : { agent },
    signal,
    continueWith,
  }

  const fallback = (): Promise<McpTaskInputClaim> => Promise.resolve({ kind: 'unhandled' })
  const claim = await (agent === undefined
    ? ctx.waterfall('mcp/task-input', request, fallback)
    : ctx.waterfall(scopeTarget(agent, agent), 'mcp/task-input', request, fallback))

  if (claim.kind === 'unhandled') {
    return declineWithReason(options, 'no inbox provider claimed the input request of this unattended turn')
  }

  options.onProgress?.('waiting for inbox input')
  const response = await new Promise<McpTaskInputResponse>((resolve, reject) => {
    if (signal.aborted) {
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Preserve AbortSignal reason.
      reject(signal.reason)
      return
    }
    const onAbort = (): void => {
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Preserve AbortSignal reason.
      reject(signal.reason)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    void deferred.promise.then((value) => {
      signal.removeEventListener('abort', onAbort)
      resolve(value)
    })
  })

  switch (response.kind) {
    case 'answered':
      return encodeElicitationAnswer(projected, response.answer)
    case 'declined':
      return declineWithReason(options, response.reason ?? 'the human declined the input request')
    case 'cancelled':
      return { action: 'cancel' }
  }
}
