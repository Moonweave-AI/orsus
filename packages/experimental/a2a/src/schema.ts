/**
 * Durable schema of the `a2a_task` domain and parsers for JSON-RPC params.
 * @module @moonweaveai/dsh-experimental-a2a/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/dsh-storage-domain'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { ThreadId } from '@moonweaveai/dsh-experimental-agent-bus/types'
import { A2aError } from './errors.ts'
import {
  A2aTaskId,
  A2A_TASK_STATES,
  type A2aTaskState,
  type CancelTaskParams,
  type GetTaskParams,
  type ListTasksParams,
} from './types.ts'

/** One message kept on a stored task. Text only. */
export interface StoredMessage {
  readonly messageId: string
  readonly role: 'ROLE_USER' | 'ROLE_AGENT'
  readonly text: string
  /** Epoch milliseconds. */
  readonly at: number
  /** Bus envelope this message came from or went out as, when it has one. */
  readonly envelopeId?: string | undefined
}

/** An output stored on a task. */
export interface StoredArtifact {
  readonly artifactId: string
  readonly text: string
  /** Epoch milliseconds. */
  readonly at: number
}

/** One stored A2A task, mapped to one bus thread. */
export interface StoredA2aTask {
  readonly id: A2aTaskId
  /** Exposed resident the task addresses. */
  readonly resident: ResidentId
  /** Authenticated external caller that owns the task. */
  readonly callerId: string
  readonly threadId: ThreadId
  /** `Message.messageId` of the first message, kept so a retried send returns the same task. */
  readonly clientMessageId: string
  readonly state: A2aTaskState
  /** Latest status text, when any. */
  readonly statusText?: string | undefined
  /** Epoch milliseconds. */
  readonly createdAt: number
  /** Epoch milliseconds of the last state or message change. */
  readonly updatedAt: number
  readonly messages: readonly StoredMessage[]
  readonly artifacts: readonly StoredArtifact[]
}

const epochMs = z.number().int().nonnegative()

const storedMessageSchema: z.ZodType<StoredMessage> = z.object({
  messageId: z.string().min(1),
  role: z.enum(['ROLE_USER', 'ROLE_AGENT']),
  text: z.string(),
  at: epochMs,
  envelopeId: z.string().min(1).optional(),
})

const storedArtifactSchema: z.ZodType<StoredArtifact> = z.object({
  artifactId: z.string().min(1),
  text: z.string(),
  at: epochMs,
})

/** Durable-row schema of one `a2a_task` record. */
export const a2aTaskSchema: z.ZodType<StoredA2aTask> = z.object({
  id: z.string().min(1).transform(value => A2aTaskId(value)),
  resident: z.string().min(1).transform(value => ResidentId(value)),
  callerId: z.string().min(1),
  threadId: z.string().min(1).transform(value => ThreadId(value)),
  clientMessageId: z.string().min(1),
  state: z.enum(A2A_TASK_STATES),
  statusText: z.string().min(1).optional(),
  createdAt: epochMs,
  updatedAt: epochMs,
  messages: z.array(storedMessageSchema),
  artifacts: z.array(storedArtifactSchema),
})

/** Storage domain for A2A tasks. A transaction on this domain does not include bus threads or envelopes. */
export const a2aTaskDomainSpec = defineDomain({
  name: 'a2a_task',
  version: 1,
  tables: {
    task: domainTable<A2aTaskId, StoredA2aTask>(a2aTaskSchema),
  },
})

const boundedId = z.string().min(1).max(200)
const historyLength = z.number().int().min(0).max(10_000)

const messageEnvelopeSchema = z.object({
  messageId: boundedId,
  contextId: boundedId.optional(),
  taskId: boundedId.optional(),
  role: z.enum(['ROLE_USER', 'ROLE_AGENT']),
  parts: z.array(z.record(z.string(), z.unknown())).min(1).max(64),
  metadata: z.record(z.string(), z.unknown()).optional(),
})

const sendSchema = z.object({
  message: messageEnvelopeSchema,
  configuration: z.object({
    acceptedOutputModes: z.array(z.string()).optional(),
    historyLength: historyLength.optional(),
    returnImmediately: z.boolean().optional(),
  }).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
})

const getSchema = z.object({ id: boundedId, historyLength: historyLength.optional() })
const cancelSchema = z.object({ id: boundedId })
const listSchema = z.object({
  contextId: boundedId.optional(),
  status: z.enum(A2A_TASK_STATES).optional(),
  pageSize: z.number().int().min(1).max(10_000).optional(),
  pageToken: z.string().max(512).optional(),
  historyLength: historyLength.optional(),
  statusTimestampAfter: z.string().max(64).optional(),
  includeArtifacts: z.boolean().optional(),
})

/**
 * Parse params against a schema.
 * @param schema - schema of one method.
 * @param params - JSON-RPC `params`.
 * @returns the parsed value.
 * @throws A2aError `invalid-params` when the value does not match.
 */
function parseParams<T>(schema: z.ZodType<T>, params: unknown): T {
  const parsed = schema.safeParse(params)
  if (parsed.success) return parsed.data
  const paths = parsed.error.issues.map(issue => issue.path.join('.')).filter(path => path !== '')
  throw new A2aError('invalid-params', `Invalid params${paths.length === 0 ? '' : ` at ${paths[0]}`}.`)
}

/**
 * Reject a part that is not plain text and return the message text.
 * @param parts - message parts as received.
 * @returns the parts' text joined with a blank line between parts.
 * @throws A2aError `content-type-not-supported` when a part is not text or its media type is not `text/*`.
 */
export function textOfParts(parts: readonly Readonly<Record<string, unknown>>[]): string {
  const texts: string[] = []
  for (const part of parts) {
    const mediaType = part['mediaType']
    const text = part['text']
    if (typeof text !== 'string' || (mediaType !== undefined && !(typeof mediaType === 'string' && mediaType.startsWith('text/')))) {
      throw new A2aError('content-type-not-supported', 'Only text parts are supported.')
    }
    texts.push(text)
  }
  return texts.join('\n\n')
}

/** `SendMessage` params after parsing; parts are still unchecked JSON objects. */
export type ParsedSendMessage = z.infer<typeof sendSchema>

/**
 * Parse `SendMessage` params. Part contents are checked by {@link textOfParts}.
 * @param params - JSON-RPC `params`.
 * @returns the parsed params.
 * @throws A2aError `invalid-params` when the value does not match.
 */
export function parseSendMessage(params: unknown): ParsedSendMessage {
  return parseParams(sendSchema, params)
}

/**
 * Parse `GetTask` params.
 * @param params - JSON-RPC `params`.
 * @returns the parsed params.
 * @throws A2aError `invalid-params` when the value does not match.
 */
export function parseGetTask(params: unknown): GetTaskParams {
  return parseParams(getSchema, params)
}

/**
 * Parse `CancelTask` params.
 * @param params - JSON-RPC `params`.
 * @returns the parsed params.
 * @throws A2aError `invalid-params` when the value does not match.
 */
export function parseCancelTask(params: unknown): CancelTaskParams {
  return parseParams(cancelSchema, params)
}

/**
 * Parse `ListTasks` params. An absent `params` is an empty filter.
 * @param params - JSON-RPC `params`.
 * @returns the parsed params.
 * @throws A2aError `invalid-params` when the value does not match.
 */
export function parseListTasks(params: unknown): ListTasksParams {
  return parseParams(listSchema, params ?? {})
}
