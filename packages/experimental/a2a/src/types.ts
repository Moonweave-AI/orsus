/**
 * Browser-safe A2A v1.0 vocabulary: the task id, the JSON-RPC wire records served and consumed by the adapter,
 * and the Agent Card.
 * @module @moonweaveai/dsh-experimental-a2a/types
 */

import type { Branded } from '@moonweaveai/dsh-brand'
import { brandString } from '@moonweaveai/dsh-brand'

/** Identifies one A2A task. The adapter mints it and it is the `Task.id` an external caller sees. */
export type A2aTaskId = Branded<'A2aTaskId'>

/**
 * Brand an A2A task id.
 * @param value - id minted by the adapter or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function A2aTaskId(value: string): A2aTaskId {
  return brandString<A2aTaskId>(value)
}

/** Protocol version served and requested by this adapter. */
export const A2A_PROTOCOL_VERSION = '1.0'

/** JSON-RPC methods this adapter serves. */
export const A2A_METHODS = ['SendMessage', 'GetTask', 'CancelTask', 'ListTasks'] as const

/** One served JSON-RPC method name. */
export type A2aMethod = (typeof A2A_METHODS)[number]

/** A2A v1.0 methods this adapter recognizes and answers with an unsupported-operation error. */
export const A2A_UNSUPPORTED_METHODS = [
  'SendStreamingMessage',
  'SubscribeToTask',
  'GetExtendedAgentCard',
  'CreateTaskPushNotificationConfig',
  'GetTaskPushNotificationConfig',
  'ListTaskPushNotificationConfigs',
  'DeleteTaskPushNotificationConfig',
] as const

/**
 * Every A2A v1.0 task state this adapter stores or reads, spelled as the JSON-RPC binding spells it.
 * The gateway never sets `TASK_STATE_AUTH_REQUIRED`; a peer may.
 */
export const A2A_TASK_STATES = [
  'TASK_STATE_SUBMITTED',
  'TASK_STATE_WORKING',
  'TASK_STATE_INPUT_REQUIRED',
  'TASK_STATE_AUTH_REQUIRED',
  'TASK_STATE_COMPLETED',
  'TASK_STATE_CANCELED',
  'TASK_STATE_FAILED',
  'TASK_STATE_REJECTED',
] as const

/** Lifecycle state of one task. */
export type A2aTaskState = (typeof A2A_TASK_STATES)[number]

/** States after which a task never changes. */
export const A2A_TERMINAL_STATES: readonly A2aTaskState[] = [
  'TASK_STATE_COMPLETED',
  'TASK_STATE_CANCELED',
  'TASK_STATE_FAILED',
  'TASK_STATE_REJECTED',
]

/** Who wrote one message. */
export type A2aRole = 'ROLE_USER' | 'ROLE_AGENT'

/** One text part. The adapter reads and writes text parts only. */
export interface A2aTextPart {
  readonly text: string
  readonly mediaType?: string | undefined
  readonly metadata?: Readonly<Record<string, unknown>> | undefined
}

/** One message of a task. */
export interface A2aMessage {
  readonly messageId: string
  readonly contextId?: string | undefined
  readonly taskId?: string | undefined
  readonly role: A2aRole
  readonly parts: readonly A2aTextPart[]
  readonly metadata?: Readonly<Record<string, unknown>> | undefined
}

/** State and optional message of a task at one time. */
export interface A2aTaskStatus {
  readonly state: A2aTaskState
  readonly message?: A2aMessage | undefined
  /** ISO 8601 UTC time of the last state or message change. */
  readonly timestamp: string
}

/** An output the agent produced for a task. */
export interface A2aArtifact {
  readonly artifactId: string
  readonly name?: string | undefined
  readonly parts: readonly A2aTextPart[]
}

/** The A2A task as served to an external caller. */
export interface A2aTask {
  readonly id: string
  /** The bus thread id. Tasks of one caller on one resident that share it share one conversation. */
  readonly contextId: string
  readonly status: A2aTaskStatus
  readonly artifacts?: readonly A2aArtifact[] | undefined
  readonly history?: readonly A2aMessage[] | undefined
  readonly metadata?: Readonly<Record<string, unknown>> | undefined
}

/** `SendMessage` params. */
export interface SendMessageParams {
  readonly message: A2aMessage
  readonly configuration?: {
    readonly acceptedOutputModes?: readonly string[] | undefined
    readonly historyLength?: number | undefined
    readonly returnImmediately?: boolean | undefined
  } | undefined
  readonly metadata?: Readonly<Record<string, unknown>> | undefined
}

/** `GetTask` params. */
export interface GetTaskParams {
  readonly id: string
  readonly historyLength?: number | undefined
}

/** `CancelTask` params. */
export interface CancelTaskParams {
  readonly id: string
}

/** `ListTasks` params. */
export interface ListTasksParams {
  readonly contextId?: string | undefined
  readonly status?: A2aTaskState | undefined
  readonly pageSize?: number | undefined
  readonly pageToken?: string | undefined
  readonly historyLength?: number | undefined
  /** ISO 8601 time; only tasks whose status changed after it are listed. */
  readonly statusTimestampAfter?: string | undefined
  readonly includeArtifacts?: boolean | undefined
}

/** `SendMessage` result: the adapter always answers with a task. */
export interface SendMessageResult {
  readonly task: A2aTask
}

/** `ListTasks` result. */
export interface ListTasksResult {
  readonly tasks: readonly A2aTask[]
  /** Empty when no page follows. */
  readonly nextPageToken: string
  readonly pageSize: number
  readonly totalSize: number
}

/** One skill of an Agent Card. A skill is a standing duty of the resident. */
export interface AgentSkill {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly tags: readonly string[]
}

/** How to reach an agent over one protocol binding. */
export interface AgentInterface {
  readonly url: string
  readonly protocolBinding: 'JSONRPC'
  readonly protocolVersion: string
}

/** A detached JWS over the card (RFC 7515, canonical JSON per RFC 8785). */
export interface AgentCardSignature {
  /** Base64url of the protected JOSE header. */
  readonly protected: string
  /** Base64url of the signature. */
  readonly signature: string
}

/** The A2A v1.0 Agent Card served for one exposed resident. */
export interface AgentCard {
  readonly name: string
  readonly description: string
  readonly supportedInterfaces: readonly AgentInterface[]
  readonly version: string
  readonly capabilities: {
    readonly streaming: false
    readonly pushNotifications: false
    readonly extendedAgentCard: false
  }
  readonly securitySchemes: Readonly<Record<string, unknown>>
  readonly securityRequirements: readonly Readonly<Record<string, unknown>>[]
  readonly defaultInputModes: readonly string[]
  readonly defaultOutputModes: readonly string[]
  readonly skills: readonly AgentSkill[]
  readonly signatures?: readonly AgentCardSignature[] | undefined
}

/** JSON-RPC 2.0 request id. */
export type JsonRpcId = string | number | null

/** One JSON-RPC response. Exactly one of `result` and `error` is present. */
export type JsonRpcResponse =
  | { readonly jsonrpc: '2.0'; readonly id: JsonRpcId; readonly result: unknown }
  | {
    readonly jsonrpc: '2.0'
    readonly id: JsonRpcId
    readonly error: { readonly code: number; readonly message: string }
  }

/** The authenticated external agent that makes a call. */
export interface A2aCaller {
  /** Stable id matching `^[A-Za-z0-9._-]{1,64}$`. The bus principal is `a2a:` plus this id. */
  readonly id: string
}
