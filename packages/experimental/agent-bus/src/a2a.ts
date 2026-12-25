/**
 * A2A v1.0 (`lf.a2a.v1`) protocol model, RFC 8785 JCS / RFC 7515 JWS AgentCard signing
 * and verification, push-notification webhook verification, SSE parsing, internal
 * `ctx.agentBus` task bridge, and peer discovery/interop client.
 *
 * Bridges external A2A tasks directly onto `ctx.agentBus` with `trust: 'untrusted'`
 * and K02 `FencingToken` / `canTransitionTaskState` immutability — never introducing
 * a second scheduler or exposing internal MCP tools, prompts, or memory.
 * @module @moonweaveai/orsus-experimental-agent-bus/a2a
 */

import { createHmac, randomUUID, sign as cryptoSign, timingSafeEqual, verify as cryptoVerify, type KeyObject } from 'node:crypto'
import { z } from 'zod'
import type { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { canTransitionTaskState, FencingToken, type TaskState } from '@moonweaveai/orsus-storage-domain'
import { ThreadId, type AgentBusService, type BusDraft, type MemberRef } from './types.ts'

/** Normative A2A protocol version implemented by this adapter (`lf.a2a.v1`). */
export const A2A_PROTOCOL_VERSION = '1.0'
/** HTTP header declaring the requested A2A protocol version. */
export const A2A_VERSION_HEADER = 'a2a-version'
/** HTTP header declaring negotiated A2A extension URIs. */
export const A2A_EXTENSIONS_HEADER = 'a2a-extensions'
/** Well-known discovery URI for signed AgentCard documents. */
export const A2A_WELL_KNOWN_AGENT_CARD_PATH = '/.well-known/agent-card.json'
/** Exact v1.0 task lifecycle states from `spec/a2a.proto`. */
export const A2A_TASK_STATES = [
  'TASK_STATE_UNSPECIFIED',
  'TASK_STATE_SUBMITTED',
  'TASK_STATE_WORKING',
  'TASK_STATE_COMPLETED',
  'TASK_STATE_FAILED',
  'TASK_STATE_CANCELED',
  'TASK_STATE_INPUT_REQUIRED',
  'TASK_STATE_REJECTED',
  'TASK_STATE_AUTH_REQUIRED',
] as const
/** Terminal A2A v1.0 task states that reject further mutations or cancellations. */
export const A2A_TERMINAL_TASK_STATES: ReadonlySet<A2aTaskState> = new Set([
  'TASK_STATE_COMPLETED',
  'TASK_STATE_FAILED',
  'TASK_STATE_CANCELED',
  'TASK_STATE_REJECTED',
])

/** Standardized A2A v1.0 JSON-RPC error codes verified against `a2a-protocol.org` v1.0 reference. */
export const A2A_ERROR_CODES = {
  TASK_NOT_FOUND: -32001,
  TASK_NOT_CANCELABLE: -32002,
  PUSH_NOTIFICATION_NOT_SUPPORTED: -32003,
  UNSUPPORTED_OPERATION: -32004,
  CONTENT_TYPE_NOT_SUPPORTED: -32005,
  INVALID_AGENT_RESPONSE: -32006,
  EXTENDED_AGENT_CARD_NOT_CONFIGURED: -32007,
  EXTENSION_SUPPORT_REQUIRED: -32008,
  VERSION_NOT_SUPPORTED: -32009,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
} as const

/** One standardized A2A JSON-RPC numeric error code. */
export type A2aErrorCode = (typeof A2A_ERROR_CODES)[keyof typeof A2A_ERROR_CODES]

/** HTTP status codes paired with {@link A2A_ERROR_CODES}. */
export const A2A_HTTP_STATUS_BY_CODE: Readonly<Record<A2aErrorCode, number>> = {
  [A2A_ERROR_CODES.TASK_NOT_FOUND]: 404,
  [A2A_ERROR_CODES.TASK_NOT_CANCELABLE]: 400,
  [A2A_ERROR_CODES.PUSH_NOTIFICATION_NOT_SUPPORTED]: 400,
  [A2A_ERROR_CODES.UNSUPPORTED_OPERATION]: 400,
  [A2A_ERROR_CODES.CONTENT_TYPE_NOT_SUPPORTED]: 400,
  [A2A_ERROR_CODES.INVALID_AGENT_RESPONSE]: 500,
  [A2A_ERROR_CODES.EXTENDED_AGENT_CARD_NOT_CONFIGURED]: 400,
  [A2A_ERROR_CODES.EXTENSION_SUPPORT_REQUIRED]: 400,
  [A2A_ERROR_CODES.VERSION_NOT_SUPPORTED]: 400,
  [A2A_ERROR_CODES.INVALID_REQUEST]: 400,
  [A2A_ERROR_CODES.METHOD_NOT_FOUND]: 404,
  [A2A_ERROR_CODES.INVALID_PARAMS]: 400,
  [A2A_ERROR_CODES.INTERNAL_ERROR]: 500,
}

/** Canonical `google.rpc.Code` names paired with {@link A2A_ERROR_CODES}. */
export const A2A_RPC_STATUS_BY_CODE: Readonly<Record<A2aErrorCode, string>> = {
  [A2A_ERROR_CODES.TASK_NOT_FOUND]: 'NOT_FOUND',
  [A2A_ERROR_CODES.TASK_NOT_CANCELABLE]: 'FAILED_PRECONDITION',
  [A2A_ERROR_CODES.PUSH_NOTIFICATION_NOT_SUPPORTED]: 'FAILED_PRECONDITION',
  [A2A_ERROR_CODES.UNSUPPORTED_OPERATION]: 'FAILED_PRECONDITION',
  [A2A_ERROR_CODES.CONTENT_TYPE_NOT_SUPPORTED]: 'INVALID_ARGUMENT',
  [A2A_ERROR_CODES.INVALID_AGENT_RESPONSE]: 'INTERNAL',
  [A2A_ERROR_CODES.EXTENDED_AGENT_CARD_NOT_CONFIGURED]: 'FAILED_PRECONDITION',
  [A2A_ERROR_CODES.EXTENSION_SUPPORT_REQUIRED]: 'FAILED_PRECONDITION',
  [A2A_ERROR_CODES.VERSION_NOT_SUPPORTED]: 'FAILED_PRECONDITION',
  [A2A_ERROR_CODES.INVALID_REQUEST]: 'INVALID_ARGUMENT',
  [A2A_ERROR_CODES.METHOD_NOT_FOUND]: 'NOT_FOUND',
  [A2A_ERROR_CODES.INVALID_PARAMS]: 'INVALID_ARGUMENT',
  [A2A_ERROR_CODES.INTERNAL_ERROR]: 'INTERNAL',
}

/** Canonical reason names emitted in `google.rpc.ErrorInfo`. */
const A2A_REASON_BY_CODE: Readonly<Record<A2aErrorCode, string>> = {
  [A2A_ERROR_CODES.TASK_NOT_FOUND]: 'TASK_NOT_FOUND',
  [A2A_ERROR_CODES.TASK_NOT_CANCELABLE]: 'TASK_NOT_CANCELABLE',
  [A2A_ERROR_CODES.PUSH_NOTIFICATION_NOT_SUPPORTED]: 'PUSH_NOTIFICATION_NOT_SUPPORTED',
  [A2A_ERROR_CODES.UNSUPPORTED_OPERATION]: 'UNSUPPORTED_OPERATION',
  [A2A_ERROR_CODES.CONTENT_TYPE_NOT_SUPPORTED]: 'CONTENT_TYPE_NOT_SUPPORTED',
  [A2A_ERROR_CODES.INVALID_AGENT_RESPONSE]: 'INVALID_AGENT_RESPONSE',
  [A2A_ERROR_CODES.EXTENDED_AGENT_CARD_NOT_CONFIGURED]: 'EXTENDED_AGENT_CARD_NOT_CONFIGURED',
  [A2A_ERROR_CODES.EXTENSION_SUPPORT_REQUIRED]: 'EXTENSION_SUPPORT_REQUIRED',
  [A2A_ERROR_CODES.VERSION_NOT_SUPPORTED]: 'VERSION_NOT_SUPPORTED',
  [A2A_ERROR_CODES.INVALID_REQUEST]: 'INVALID_REQUEST',
  [A2A_ERROR_CODES.METHOD_NOT_FOUND]: 'METHOD_NOT_FOUND',
  [A2A_ERROR_CODES.INVALID_PARAMS]: 'INVALID_PARAMS',
  [A2A_ERROR_CODES.INTERNAL_ERROR]: 'INTERNAL_ERROR',
}

/** Typed A2A v1.0 protocol error mapping cleanly to both JSON-RPC 2.0 and HTTP+JSON/REST. */
export class A2aProtocolError extends Error {
  override readonly name = 'A2aProtocolError'
  /** HTTP status code mapped from {@link code}. */
  readonly httpStatus: number
  /** Canonical `google.rpc.Code` string mapped from {@link code}. */
  readonly rpcStatus: string
  /** Canonical `google.rpc.ErrorInfo.reason` string mapped from {@link code}. */
  readonly reason: string

  /**
   * @param code - standardized {@link A2aErrorCode}.
   * @param message - sanitized client-safe diagnostic message.
   * @param metadata - optional non-secret `ErrorInfo` metadata fields.
   */
  constructor(
    readonly code: A2aErrorCode,
    message: string,
    readonly metadata?: Readonly<Record<string, string>>,
  ) {
    super(scrubSensitiveErrorText(message))
    this.httpStatus = A2A_HTTP_STATUS_BY_CODE[code]
    this.rpcStatus = A2A_RPC_STATUS_BY_CODE[code]
    this.reason = A2A_REASON_BY_CODE[code]
  }

  /**
   * Format as a JSON-RPC 2.0 error object with `ErrorInfo` data.
   * @returns JSON-RPC error payload safe for external transport.
   */
  toJsonRpcError(): {
    readonly code: number
    readonly message: string
    readonly data: {
      readonly reason: string
      readonly domain: 'a2a-protocol.org'
      readonly metadata?: Readonly<Record<string, string>>
    }
  } {
    return {
      code: this.code,
      message: this.message,
      data: {
        reason: this.reason,
        domain: 'a2a-protocol.org',
        ...(this.metadata === undefined ? {} : { metadata: this.metadata }),
      },
    }
  }

  /**
   * Format as a REST `google.rpc.Status` payload.
   * @returns REST error envelope carrying `google.rpc.ErrorInfo` details.
   */
  toRestError(): {
    readonly error: {
      readonly code: number
      readonly status: string
      readonly message: string
      readonly details: readonly [{
        readonly '@type': 'type.googleapis.com/google.rpc.ErrorInfo'
        readonly reason: string
        readonly domain: 'a2a-protocol.org'
        readonly metadata?: Readonly<Record<string, string>>
      }]
    }
  } {
    return {
      error: {
        code: this.httpStatus,
        status: this.rpcStatus,
        message: this.message,
        details: [{
          '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
          reason: this.reason,
          domain: 'a2a-protocol.org',
          ...(this.metadata === undefined ? {} : { metadata: this.metadata }),
        }],
      },
    }
  }
}

const SECRET_SCRUB_RE = new RegExp(
  [
    'bearer\\s+[a-z0-9._~+/-]+=*',
    'sk-[a-z0-9_-]{8,}',
    '(?:api[_-]?key|token|secret|password)\\s*[:=]\\s*\\S+',
    '\\/Users\\/[^\\s]+',
    '\\/home\\/[^\\s]+',
  ].join('|'),
  'giu',
)

/**
 * Strip tokens, API keys, passwords, and absolute home paths from outbound A2A error text.
 * @param text - raw diagnostic string.
 * @returns redacted string safe to send over an external A2A wire interface.
 */
export function scrubSensitiveErrorText(text: string): string {
  return text.replace(SECRET_SCRUB_RE, '[REDACTED]').slice(0, 512)
}

/** Zod schema validating an A2A v1.0 `TaskState` enum (`SCREAMING_SNAKE_CASE` only). */
export const a2aTaskStateSchema = z.enum(A2A_TASK_STATES)
/** One A2A v1.0 `TaskState` enum string. */
export type A2aTaskState = z.infer<typeof a2aTaskStateSchema>

/** Zod schema validating an A2A v1.0 `Role` enum. */
export const a2aRoleSchema = z.enum(['ROLE_UNSPECIFIED', 'ROLE_USER', 'ROLE_AGENT'])
/** One A2A v1.0 `Role` enum string. */
export type A2aRole = z.infer<typeof a2aRoleSchema>

const jsonObjectSchema = z.record(z.string(), z.json())

/** Strict v1.0 `Part` schema (`oneof`: `text` | `raw` | `url` | `data`; rejects deprecated `kind`). */
export const a2aPartSchema = z.strictObject({
  text: z.string().optional(),
  raw: z.string().optional(),
  url: z.string().optional(),
  data: z.json().optional(),
  metadata: jsonObjectSchema.optional(),
  filename: z.string().optional(),
  mediaType: z.string().optional(),
}).refine((part) => {
  let count = 0
  if (part.text !== undefined) count += 1
  if (part.raw !== undefined) count += 1
  if (part.url !== undefined) count += 1
  if (part.data !== undefined) count += 1
  return count === 1
}, { message: 'A2A v1.0 Part must specify exactly one of text, raw, url, or data' })

/** One A2A v1.0 message or artifact part. */
export type A2aPart = z.infer<typeof a2aPartSchema>

/** Strict v1.0 `Message` schema. */
export const a2aMessageSchema = z.strictObject({
  messageId: z.string().min(1),
  contextId: z.string().min(1).optional(),
  taskId: z.string().min(1).optional(),
  role: a2aRoleSchema,
  parts: z.array(a2aPartSchema).min(1),
  metadata: jsonObjectSchema.optional(),
  extensions: z.array(z.string()).optional(),
  referenceTaskIds: z.array(z.string()).optional(),
})
/** One A2A v1.0 `Message`. */
export type A2aMessage = z.infer<typeof a2aMessageSchema>

/** Strict v1.0 `Artifact` schema. */
export const a2aArtifactSchema = z.strictObject({
  artifactId: z.string().min(1),
  name: z.string().optional(),
  description: z.string().optional(),
  parts: z.array(a2aPartSchema).min(1),
  metadata: jsonObjectSchema.optional(),
  extensions: z.array(z.string()).optional(),
})
/** One A2A v1.0 `Artifact`. */
export type A2aArtifact = z.infer<typeof a2aArtifactSchema>

/** Strict v1.0 `TaskStatus` schema. */
export const a2aTaskStatusSchema = z.strictObject({
  state: a2aTaskStateSchema,
  message: a2aMessageSchema.optional(),
  timestamp: z.string().min(1).optional(),
})
/** One A2A v1.0 `TaskStatus`. */
export type A2aTaskStatus = z.infer<typeof a2aTaskStatusSchema>

/** Strict v1.0 `Task` schema. */
export const a2aTaskSchema = z.strictObject({
  id: z.string().min(1),
  contextId: z.string().min(1).optional(),
  status: a2aTaskStatusSchema,
  artifacts: z.array(a2aArtifactSchema).optional(),
  history: z.array(a2aMessageSchema).optional(),
  metadata: jsonObjectSchema.optional(),
})
/** One A2A v1.0 `Task`. */
export type A2aTask = z.infer<typeof a2aTaskSchema>

/** Strict v1.0 `AgentInterface` schema. */
export const a2aAgentInterfaceSchema = z.object({
  url: z.string().min(1),
  protocolBinding: z.string().min(1),
  tenant: z.string().optional(),
  protocolVersion: z.string().min(1),
})
/** One A2A v1.0 `AgentInterface`. */
export type A2aAgentInterface = z.infer<typeof a2aAgentInterfaceSchema>

/** Strict v1.0 `AgentExtension` schema. */
export const a2aAgentExtensionSchema = z.object({
  uri: z.string().min(1),
  description: z.string().optional(),
  required: z.boolean().optional(),
  params: jsonObjectSchema.optional(),
})
/** One A2A v1.0 `AgentExtension`. */
export type A2aAgentExtension = z.infer<typeof a2aAgentExtensionSchema>

/** Strict v1.0 `AgentCapabilities` schema. */
export const a2aAgentCapabilitiesSchema = z.object({
  streaming: z.boolean().optional(),
  pushNotifications: z.boolean().optional(),
  extensions: z.array(a2aAgentExtensionSchema).optional(),
  extendedAgentCard: z.boolean().optional(),
})
/** One A2A v1.0 `AgentCapabilities`. */
export type A2aAgentCapabilities = z.infer<typeof a2aAgentCapabilitiesSchema>

/** Strict v1.0 `AgentSkill` schema. */
export const a2aAgentSkillSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().min(1),
  tags: z.array(z.string()),
  examples: z.array(z.string()).optional(),
  inputModes: z.array(z.string()).optional(),
  outputModes: z.array(z.string()).optional(),
})

/** RFC 7515 JSON Web Signature entry carried on `AgentCard.signatures`. */
export const a2aAgentCardSignatureSchema = z.object({
  protected: z.string().min(1),
  signature: z.string().min(1),
  header: jsonObjectSchema.optional(),
})
/** One RFC 7515 JWS signature on an `AgentCard`. */
export type A2aAgentCardSignature = z.infer<typeof a2aAgentCardSignatureSchema>

/** Schema for `OAuthFlows`, flagging deprecated `implicit`/`password` flows. */
const oauthFlowsSchema = z.object({
  authorizationCode: jsonObjectSchema.optional(),
  clientCredentials: jsonObjectSchema.optional(),
  deviceCode: jsonObjectSchema.optional(),
  implicit: jsonObjectSchema.optional(),
  password: jsonObjectSchema.optional(),
})

const securitySchemeSchema = z.object({
  apiKeySecurityScheme: jsonObjectSchema.optional(),
  httpAuthSecurityScheme: jsonObjectSchema.optional(),
  oauth2SecurityScheme: z.object({
    description: z.string().optional(),
    flows: oauthFlowsSchema,
    oauth2MetadataUrl: z.string().optional(),
  }).optional(),
  openIdConnectSecurityScheme: jsonObjectSchema.optional(),
  mtlsSecurityScheme: jsonObjectSchema.optional(),
})

/** Strict v1.0 `AgentCard` schema. */
export const a2aAgentCardSchema = z.object({
  name: z.string().min(1),
  description: z.string().min(1),
  supportedInterfaces: z.array(a2aAgentInterfaceSchema).min(1),
  provider: z.object({
    url: z.string().min(1),
    organization: z.string().min(1),
  }).optional(),
  version: z.string().min(1),
  documentationUrl: z.string().optional(),
  capabilities: a2aAgentCapabilitiesSchema,
  securitySchemes: z.record(z.string(), securitySchemeSchema).optional(),
  securityRequirements: z.array(z.object({
    schemes: z.record(z.string(), z.object({ list: z.array(z.string()) })),
  })).optional(),
  defaultInputModes: z.array(z.string()).min(1),
  defaultOutputModes: z.array(z.string()).min(1),
  skills: z.array(a2aAgentSkillSchema),
  signatures: z.array(a2aAgentCardSignatureSchema).optional(),
  iconUrl: z.string().optional(),
})
/** One A2A v1.0 `AgentCard`. */
export type A2aAgentCard = z.infer<typeof a2aAgentCardSchema>

/** Strict v1.0 `TaskStatusUpdateEvent` schema. */
export const a2aTaskStatusUpdateEventSchema = z.strictObject({
  taskId: z.string().min(1),
  contextId: z.string().min(1),
  status: a2aTaskStatusSchema,
  metadata: jsonObjectSchema.optional(),
})
/** One A2A v1.0 `TaskStatusUpdateEvent`. */
export type A2aTaskStatusUpdateEvent = z.infer<typeof a2aTaskStatusUpdateEventSchema>

/** Strict v1.0 `TaskArtifactUpdateEvent` schema. */
export const a2aTaskArtifactUpdateEventSchema = z.strictObject({
  taskId: z.string().min(1),
  contextId: z.string().min(1),
  artifact: a2aArtifactSchema,
  append: z.boolean().optional(),
  lastChunk: z.boolean().optional(),
  metadata: jsonObjectSchema.optional(),
})
/** One A2A v1.0 `TaskArtifactUpdateEvent`. */
export type A2aTaskArtifactUpdateEvent = z.infer<typeof a2aTaskArtifactUpdateEventSchema>

/** Strict v1.0 `StreamResponse` schema (`oneof`). */
export const a2aStreamResponseSchema = z.strictObject({
  task: a2aTaskSchema.optional(),
  message: a2aMessageSchema.optional(),
  statusUpdate: a2aTaskStatusUpdateEventSchema.optional(),
  artifactUpdate: a2aTaskArtifactUpdateEventSchema.optional(),
}).refine((item) => {
  let count = 0
  if (item.task !== undefined) count += 1
  if (item.message !== undefined) count += 1
  if (item.statusUpdate !== undefined) count += 1
  if (item.artifactUpdate !== undefined) count += 1
  return count === 1
}, { message: 'A2A StreamResponse must contain exactly one payload field' })
/** One A2A v1.0 `StreamResponse`. */
export type A2aStreamResponse = z.infer<typeof a2aStreamResponseSchema>

/** Strict v1.0 `TaskPushNotificationConfig` schema. */
export const a2aTaskPushNotificationConfigSchema = z.object({
  tenant: z.string().optional(),
  id: z.string().min(1).optional(),
  taskId: z.string().min(1).optional(),
  url: z.string().min(1),
  token: z.string().optional(),
  authentication: z.object({
    scheme: z.string().min(1),
    credentials: z.string().optional(),
  }).optional(),
})
/** One A2A v1.0 `TaskPushNotificationConfig`. */
export type A2aTaskPushNotificationConfig = z.infer<typeof a2aTaskPushNotificationConfigSchema>

/** Strict v1.0 `SendMessageRequest` schema. */
export const a2aSendMessageRequestSchema = z.object({
  tenant: z.string().optional(),
  message: a2aMessageSchema,
  configuration: z.object({
    acceptedOutputModes: z.array(z.string()).optional(),
    taskPushNotificationConfig: a2aTaskPushNotificationConfigSchema.optional(),
    historyLength: z.number().int().min(0).optional(),
    returnImmediately: z.boolean().optional(),
  }).optional(),
  metadata: jsonObjectSchema.optional(),
})
/** Validated `SendMessageRequest`. */
export type A2aSendMessageRequest = z.infer<typeof a2aSendMessageRequestSchema>

/** Strict v1.0 `ListTasksResponse` schema. */
export const a2aListTasksResponseSchema = z.object({
  tasks: z.array(a2aTaskSchema),
  nextPageToken: z.string(),
  pageSize: z.number().int().min(1).max(100),
  totalSize: z.number().int().min(0),
})
/** Validated `ListTasksResponse`. */
export type A2aListTasksResponse = z.infer<typeof a2aListTasksResponseSchema>

/**
 * Canonicalize a JSON value following RFC 8785 (JCS) UTF-16 code-unit key ordering.
 * @param value - JSON-compatible value to canonicalize.
 * @returns deterministic canonical JSON string.
 * @throws Error when encountering non-finite numbers or non-JSON values.
 */
export function canonicalizeJsonJcs(value: unknown): string {
  if (value === null) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('JCS cannot serialize non-finite numbers')
    return Object.is(value, -0) ? '0' : JSON.stringify(value)
  }
  if (typeof value === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) {
    return `[${value.map(item => (item === undefined ? 'null' : canonicalizeJsonJcs(item))).join(',')}]`
  }
  if (typeof value === 'object') {
    const rec = value as Record<string, unknown>
    const keys = Object.keys(rec)
      .filter(key => rec[key] !== undefined)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    const parts = keys.map(key => `${JSON.stringify(key)}:${canonicalizeJsonJcs(rec[key])}`)
    return `{${parts.join(',')}}`
  }
  throw new Error(`JCS cannot serialize value of type '${typeof value}'`)
}

/** Allowed JWS algorithms for AgentCard signing and verification. */
export type A2aJwsAlgorithm = 'EdDSA' | 'ES256'

/** Trusted public key entry used when verifying signed AgentCards. */
export interface A2aTrustedKey {
  readonly kid: string
  readonly alg: A2aJwsAlgorithm
  readonly publicKey: KeyObject
}

/**
 * Sign an {@link A2aAgentCard} with detached JCS-canonicalized RFC 7515 JWS metadata.
 * Excludes `signatures` from the signed canonical payload.
 * @param card - AgentCard to sign.
 * @param privateKey - Ed25519 (`EdDSA`) or P-256 (`ES256`) private key.
 * @param options - key identifier, algorithm, and optional epoch-second expiry (`exp`).
 * @returns new card carrying the appended JWS signature entry.
 */
export function signAgentCardJws(
  card: A2aAgentCard,
  privateKey: KeyObject,
  options: { readonly kid: string; readonly alg: A2aJwsAlgorithm; readonly exp?: number | undefined },
): A2aAgentCard {
  const { signatures, ...unsigned } = card
  const canonical = canonicalizeJsonJcs(unsigned)
  const protectedHeader = {
    alg: options.alg,
    kid: options.kid,
    typ: 'JOSE',
    ...(options.exp === undefined ? {} : { exp: options.exp }),
  }
  const encodedProtected = Buffer.from(JSON.stringify(protectedHeader), 'utf8').toString('base64url')
  const encodedPayload = Buffer.from(canonical, 'utf8').toString('base64url')
  const signingInput = Buffer.from(`${encodedProtected}.${encodedPayload}`, 'ascii')
  const rawSig = options.alg === 'EdDSA'
    ? cryptoSign(null, signingInput, privateKey)
    : cryptoSign('sha256', signingInput, { key: privateKey, dsaEncoding: 'ieee-p1363' })
  const entry: A2aAgentCardSignature = {
    protected: encodedProtected,
    signature: rawSig.toString('base64url'),
  }
  return { ...unsigned, signatures: [...(signatures ?? []), entry] }
}

const protectedHeaderSchema = z.object({
  alg: z.enum(['EdDSA', 'ES256']),
  kid: z.string().min(1),
  exp: z.number().int().optional(),
})

/** Verification outcome returned by {@link verifyAgentCardJws}. */
export interface VerifiedAgentCardResult {
  readonly card: A2aAgentCard
  readonly kid: string
  readonly alg: A2aJwsAlgorithm
}

/**
 * Validate an AgentCard against v1.0 rules, verify at least one trusted non-expired JWS
 * signature over its JCS-canonicalized payload, reject deprecated OAuth flows, and verify
 * all `required: true` extensions are supported by this client.
 * @param rawCard - untrusted JSON object fetched from `/.well-known/agent-card.json`.
 * @param trustedKeys - pinned public keys accepted by the caller.
 * @param options - clock timestamp and locally supported extension URIs.
 * @returns verified card metadata and matched key id.
 * @throws A2aProtocolError when malformed, unsigned, expired, tampered, or incompatible.
 */
export function verifyAgentCardJws(
  rawCard: unknown,
  trustedKeys: readonly A2aTrustedKey[],
  options: { readonly nowMs?: number; readonly supportedExtensions?: ReadonlySet<string> } = {},
): VerifiedAgentCardResult {
  const parsed = a2aAgentCardSchema.safeParse(rawCard)
  if (!parsed.success) {
    throw new A2aProtocolError(A2A_ERROR_CODES.INVALID_AGENT_RESPONSE, 'AgentCard failed A2A v1.0 schema validation')
  }
  const card = parsed.data
  assertNoDeprecatedOAuthFlows(card)
  assertRequiredExtensionsSupported(card, options.supportedExtensions ?? new Set())

  const sigs = card.signatures ?? []
  if (sigs.length === 0) {
    throw new A2aProtocolError(A2A_ERROR_CODES.INVALID_AGENT_RESPONSE, 'AgentCard carries no JWS signature')
  }
  const { signatures: _ignored, ...unsigned } = card
  void _ignored
  const encodedPayload = Buffer.from(canonicalizeJsonJcs(unsigned), 'utf8').toString('base64url')
  const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000)

  for (const sig of sigs) {
    let headerJson: unknown
    try {
      headerJson = JSON.parse(Buffer.from(sig.protected, 'base64url').toString('utf8'))
    } catch (_badHeader) {
      // Skip malformed JWS header entries and continue checking remaining signatures.
      void _badHeader
      continue
    }
    const header = protectedHeaderSchema.safeParse(headerJson)
    if (!header.success) continue
    if (header.data.exp !== undefined && header.data.exp <= nowSec) continue
    const key = trustedKeys.find(item => item.kid === header.data.kid && item.alg === header.data.alg)
    if (key === undefined) continue
    const signingInput = Buffer.from(`${sig.protected}.${encodedPayload}`, 'ascii')
    const rawSig = Buffer.from(sig.signature, 'base64url')
    let ok = false
    try {
      ok = key.alg === 'EdDSA'
        ? cryptoVerify(null, signingInput, key.publicKey, rawSig)
        : cryptoVerify('sha256', signingInput, { key: key.publicKey, dsaEncoding: 'ieee-p1363' }, rawSig)
    } catch (_badSig) {
      // Malformed signature bytes or mismatched key parameters fail verification cleanly.
      void _badSig
      continue
    }
    if (ok) return { card, kid: key.kid, alg: key.alg }
  }
  throw new A2aProtocolError(A2A_ERROR_CODES.INVALID_AGENT_RESPONSE, 'AgentCard JWS signature is invalid, expired, or untrusted')
}

function assertNoDeprecatedOAuthFlows(card: A2aAgentCard): void {
  if (card.securitySchemes === undefined) return
  for (const [name, scheme] of Object.entries(card.securitySchemes)) {
    const flows = scheme.oauth2SecurityScheme?.flows
    if (flows === undefined) continue
    if (flows.implicit !== undefined || flows.password !== undefined) {
      throw new A2aProtocolError(
        A2A_ERROR_CODES.INVALID_PARAMS,
        `OAuth2 scheme '${name}' uses deprecated implicit or password flow`,
      )
    }
  }
}

function assertRequiredExtensionsSupported(card: A2aAgentCard, supported: ReadonlySet<string>): void {
  for (const ext of card.capabilities.extensions ?? []) {
    if (ext.required === true && !supported.has(ext.uri)) {
      throw new A2aProtocolError(
        A2A_ERROR_CODES.EXTENSION_SUPPORT_REQUIRED,
        `Required A2A extension '${ext.uri}' is not supported`,
        { extensionUri: ext.uri },
      )
    }
  }
}

/**
 * Validate an A2A-Version header value, rejecting unsupported versions before execution.
 * @param versionHeader - raw `A2A-Version` header value, or undefined when omitted.
 * @throws A2aProtocolError `-32009` when present and not `'1.0'`.
 */
export function assertSupportedA2aVersion(versionHeader: string | undefined): void {
  if (versionHeader === undefined || versionHeader.trim() === '') return
  if (versionHeader.trim() !== A2A_PROTOCOL_VERSION) {
    throw new A2aProtocolError(
      A2A_ERROR_CODES.VERSION_NOT_SUPPORTED,
      `Unsupported A2A protocol version '${versionHeader.trim()}'; supported version is '${A2A_PROTOCOL_VERSION}'`,
      { supportedVersion: A2A_PROTOCOL_VERSION },
    )
  }
}

/* jscpd:ignore-start -- agent-bus and integrations do not depend on each other in package.json, so each keeps its IPv4 parser. */
function parseIpv4Octets(host: string): readonly [number, number, number, number] | undefined {
  const parts = host.split('.')
  if (parts.length !== 4) return undefined
  const nums: number[] = []
  for (const part of parts) {
    if (!/^\d{1,3}$/u.test(part)) return undefined
    const n = Number(part)
    if (n < 0 || n > 255) return undefined
    nums.push(n)
  }
  const [n0, n1, n2, n3] = nums
  if (n0 === undefined || n1 === undefined || n2 === undefined || n3 === undefined) return undefined
  return [n0, n1, n2, n3] as const
}
/* jscpd:ignore-end */

function isLoopbackIpv4(octets: readonly [number, number, number, number]): boolean {
  return octets[0] === 127
}

function isBlockedPrivateIpv4(octets: readonly [number, number, number, number]): boolean {
  const [a, b] = octets
  return a === 0
    || a === 10
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
}

function extractMappedIpv4(unbracketed: string): readonly [number, number, number, number] | undefined {
  if (!unbracketed.startsWith('::ffff:')) return undefined
  const tail = unbracketed.slice('::ffff:'.length)
  const dotted = parseIpv4Octets(tail)
  if (dotted !== undefined) return dotted
  const hexParts = tail.split(':')
  const [h0, h1] = hexParts
  if (hexParts.length !== 2 || h0 === undefined || h1 === undefined || !/^[0-9a-f]{1,4}$/u.test(h0) || !/^[0-9a-f]{1,4}$/u.test(h1)) {
    return undefined
  }
  const hi = Number.parseInt(h0, 16)
  const lo = Number.parseInt(h1, 16)
  return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff] as const
}

/**
 * Validate a webhook URL, requiring HTTPS and rejecting private, link-local, metadata,
 * unspecified, and loopback literals unless loopback is explicitly permitted via `allowLoopbackHttp`.
 * @param rawUrl - candidate webhook destination URL.
 * @param allowLoopbackHttp - allow loopback targets (`127.0.0.0/8`, `localhost`, `[::1]`) for local tests.
 * @throws A2aProtocolError `-32602` on invalid or disallowed destinations.
 */
export function assertValidPushWebhookUrl(rawUrl: string, allowLoopbackHttp = false): void {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch (_badUrl) {
    void _badUrl
    throw new A2aProtocolError(A2A_ERROR_CODES.INVALID_PARAMS, 'Push notification URL is malformed')
  }
  if (parsed.username !== '' || parsed.password !== '' || parsed.hash !== '') {
    throw new A2aProtocolError(A2A_ERROR_CODES.INVALID_PARAMS, 'Push notification URL must not contain credentials or fragments')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new A2aProtocolError(A2A_ERROR_CODES.INVALID_PARAMS, 'Push notification URL must use HTTPS')
  }

  const host = parsed.hostname.toLowerCase().replace(/\.+$/u, '')
  const unbracketed = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  const ipv4 = parseIpv4Octets(unbracketed)
  const mappedIpv4 = unbracketed.includes(':') ? extractMappedIpv4(unbracketed) : undefined
  const resolvedIpv4 = ipv4 ?? mappedIpv4

  const isLoopback = host === 'localhost'
    || host.endsWith('.localhost')
    || unbracketed === '::1'
    || (resolvedIpv4 !== undefined && isLoopbackIpv4(resolvedIpv4))

  if (isLoopback) {
    if (allowLoopbackHttp) return
    throw new A2aProtocolError(A2A_ERROR_CODES.INVALID_PARAMS, 'Push notification URL must not target loopback addresses')
  }

  if (resolvedIpv4 !== undefined && isBlockedPrivateIpv4(resolvedIpv4)) {
    throw new A2aProtocolError(A2A_ERROR_CODES.INVALID_PARAMS, 'Push notification URL must not target private or metadata addresses')
  }

  if (unbracketed.includes(':') && (unbracketed === '::' || /^(?:fe[89ab][0-9a-f]|f[cd][0-9a-f]{2}):/iu.test(unbracketed))) {
    throw new A2aProtocolError(
      A2A_ERROR_CODES.INVALID_PARAMS,
      'Push notification URL must not target private or link-local IPv6 addresses',
    )
  }

  if (parsed.protocol !== 'https:') {
    throw new A2aProtocolError(A2A_ERROR_CODES.INVALID_PARAMS, 'Push notification URL must use HTTPS')
  }
}

/**
 * Compute an HMAC-SHA256 webhook signature over `timestamp.nonce.body`.
 * @param secret - shared webhook signing secret.
 * @param timestampSec - UNIX timestamp in seconds.
 * @param nonce - unique per-delivery replay nonce.
 * @param body - exact UTF-8 request body string.
 * @returns hex-encoded HMAC-SHA256 digest.
 */
export function signPushWebhook(secret: string, timestampSec: number, nonce: string, body: string): string {
  return createHmac('sha256', secret).update(`${timestampSec}.${nonce}.${body}`, 'utf8').digest('hex')
}

/** Bounded HMAC + timestamp-skew + nonce replay verifier for A2A push webhooks. */
export interface PushWebhookVerifier {
  /** Verify signature, skew window, and nonce uniqueness; throws {@link A2aProtocolError} on failure. */
  verify(input: {
    readonly secret: string
    readonly timestampHeader: string | undefined
    readonly nonceHeader: string | undefined
    readonly signatureHeader: string | undefined
    readonly body: string
    readonly nowMs?: number
  }): void
}

/**
 * Create a replay-resistant verifier for incoming A2A push notification webhooks.
 * @param options - allowed clock skew (default `300` s) and max retained nonces (default `2048`).
 * @returns verifier handle.
 */
export function createPushWebhookVerifier(
  options: { readonly maxSkewSeconds?: number; readonly maxNonces?: number } = {},
): PushWebhookVerifier {
  const maxSkewSeconds = options.maxSkewSeconds ?? 300
  const maxNonces = options.maxNonces ?? 2048
  const seenNonces = new Map<string, number>()

  const prune = (nowSec: number): void => {
    for (const [nonce, ts] of seenNonces.entries()) {
      if (nowSec - ts > maxSkewSeconds) seenNonces.delete(nonce)
    }
    while (seenNonces.size > maxNonces) {
      const oldest = seenNonces.keys().next().value
      if (oldest === undefined) break
      seenNonces.delete(oldest)
    }
  }

  return {
    verify(input): void {
      const tsRaw = input.timestampHeader?.trim() ?? ''
      const nonce = input.nonceHeader?.trim() ?? ''
      const sigRaw = input.signatureHeader?.trim() ?? ''
      const ts = Number(tsRaw)
      const nowSec = Math.floor((input.nowMs ?? Date.now()) / 1000)
      if (!Number.isSafeInteger(ts) || nonce === '' || sigRaw === '') {
        throw new A2aProtocolError(A2A_ERROR_CODES.INVALID_PARAMS, 'Webhook signature headers are missing or invalid')
      }
      if (Math.abs(nowSec - ts) > maxSkewSeconds) {
        throw new A2aProtocolError(A2A_ERROR_CODES.INVALID_PARAMS, 'Webhook timestamp is outside the allowed skew window')
      }
      prune(nowSec)
      if (seenNonces.has(nonce)) {
        throw new A2aProtocolError(A2A_ERROR_CODES.INVALID_PARAMS, 'Webhook nonce was already accepted')
      }
      const expectedHex = signPushWebhook(input.secret, ts, nonce, input.body)
      const expected = Buffer.from(expectedHex, 'hex')
      const provided = Buffer.from(sigRaw, 'hex')
      if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
        throw new A2aProtocolError(A2A_ERROR_CODES.INVALID_PARAMS, 'Webhook signature mismatch')
      }
      seenNonces.set(nonce, ts)
    },
  }
}

/**
 * Parse an A2A Server-Sent Events payload into validated {@link A2aStreamResponse} frames.
 * @param sseText - raw UTF-8 `text/event-stream` response text.
 * @returns ordered validated stream frames.
 */
export function parseA2aSseStream(sseText: string): A2aStreamResponse[] {
  const events: A2aStreamResponse[] = []
  let dataLines: string[] = []
  const flush = (): void => {
    if (dataLines.length === 0) return
    const raw = dataLines.join('\n').trim()
    dataLines = []
    if (raw === '' || raw === '[DONE]') return
    const decoded: unknown = JSON.parse(raw)
    const candidate = typeof decoded === 'object' && decoded !== null && 'result' in decoded
      ? (decoded as { readonly result: unknown }).result
      : decoded
    events.push(a2aStreamResponseSchema.parse(candidate))
  }
  for (const line of sseText.split(/\r?\n/u)) {
    if (line === '') {
      flush()
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart())
    }
  }
  flush()
  return events
}

function toStorageTaskState(state: A2aTaskState): TaskState {
  switch (state) {
    case 'TASK_STATE_UNSPECIFIED':
    case 'TASK_STATE_SUBMITTED':
      return 'queued'
    case 'TASK_STATE_WORKING':
      return 'running'
    case 'TASK_STATE_INPUT_REQUIRED':
    case 'TASK_STATE_AUTH_REQUIRED':
      return 'waiting_input_or_approval'
    case 'TASK_STATE_COMPLETED':
    case 'TASK_STATE_FAILED':
    case 'TASK_STATE_CANCELED':
    case 'TASK_STATE_REJECTED':
      return 'terminal'
  }
}

/** Authenticated principal resolved for one incoming A2A request. */
export interface A2aAuthPrincipal {
  readonly principalId: string
  readonly spaceId: string
  readonly revoked?: boolean | undefined
}

/** Options configuring {@link createA2aTaskBridge}. */
export interface A2aTaskBridgeOptions {
  /** Existing internal `ctx.agentBus` service (zero second scheduler). */
  readonly bus?: AgentBusService | undefined
  /** Default internal resident receiving bridged external A2A messages. */
  readonly targetResident: ResidentId
  /** Optional clock returning epoch milliseconds. */
  readonly now?: (() => number) | undefined
  /** Whether task push-notification CRUD endpoints are enabled. */
  readonly pushNotificationsEnabled?: boolean | undefined
  /** Allow loopback HTTP webhook URLs during local interop testing. */
  readonly allowLoopbackPushHttp?: boolean | undefined
  /** Optional handler transforming an accepted external message into status/artifact updates. */
  readonly onDispatch?: ((input: {
    readonly spaceId: string
    readonly taskId: string
    readonly contextId: string
    readonly message: A2aMessage
    readonly fencingToken: FencingToken
    readonly trust: 'untrusted'
    readonly threadId?: ThreadId | undefined
    readonly bridge: A2aTaskBridge
  }) => Promise<void> | void) | undefined
}

/** Stream event listener subscribed to one A2A task. */
export type A2aStreamListener = (event: A2aStreamResponse) => void

interface StoredA2aTask {
  readonly spaceId: string
  readonly id: string
  readonly contextId: string
  readonly threadId?: ThreadId | undefined
  fencingToken: FencingToken
  status: A2aTaskStatus
  readonly artifacts: Map<string, A2aArtifact>
  readonly history: A2aMessage[]
  readonly metadata?: A2aTask['metadata'] | undefined
  readonly pushConfigs: Map<string, A2aTaskPushNotificationConfig>
  readonly listeners: Set<A2aStreamListener>
}

/** Bridge mapping A2A v1.0 tasks cleanly onto `ctx.agentBus` with K02 fencing and tenant isolation. */
export interface A2aTaskBridge {
  /** Submit a validated `SendMessageRequest`, deduplicating repeated `messageId` values. */
  sendMessage(
    principal: A2aAuthPrincipal,
    request: A2aSendMessageRequest,
    options?: { readonly onEvent?: A2aStreamListener | undefined },
  ): Promise<A2aTask>
  /** Retrieve one task strictly within `principal.spaceId`. */
  getTask(principal: A2aAuthPrincipal, taskId: string, historyLength?: number): A2aTask
  /** Paginate tasks strictly within `principal.spaceId`. */
  listTasks(
    principal: A2aAuthPrincipal,
    filter?: {
      readonly contextId?: string | undefined
      readonly status?: A2aTaskState | undefined
      readonly pageSize?: number | undefined
      readonly pageToken?: string | undefined
      readonly includeArtifacts?: boolean | undefined
      readonly historyLength?: number | undefined
    },
  ): A2aListTasksResponse
  /** Cancel a non-terminal task first-wins; terminal tasks fail with `-32002`. */
  cancelTask(principal: A2aAuthPrincipal, taskId: string): A2aTask
  /** Subscribe to live updates for a non-terminal task; terminal tasks fail with `-32004`. */
  subscribeToTask(principal: A2aAuthPrincipal, taskId: string, listener: A2aStreamListener): () => void
  /** Transition task status if non-terminal and `fencingToken` matches; rejects stale attempts silently. */
  transitionStatus(
    spaceId: string,
    taskId: string,
    nextState: A2aTaskState,
    options?: {
      readonly fencingToken?: FencingToken | undefined
      readonly message?: A2aMessage | undefined
    },
  ): boolean
  /** Append or replace an artifact chunk on a non-terminal task. */
  emitArtifact(
    spaceId: string,
    taskId: string,
    artifact: A2aArtifact,
    options?: {
      readonly append?: boolean | undefined
      readonly lastChunk?: boolean | undefined
      readonly fencingToken?: FencingToken | undefined
    },
  ): boolean
  /** Register a push-notification webhook config for one task. */
  createPushConfig(principal: A2aAuthPrincipal, taskId: string, config: A2aTaskPushNotificationConfig): A2aTaskPushNotificationConfig
  /** Read one push-notification webhook config for one task. */
  getPushConfig(principal: A2aAuthPrincipal, taskId: string, configId: string): A2aTaskPushNotificationConfig
  /** List push-notification webhook configs for one task. */
  listPushConfigs(principal: A2aAuthPrincipal, taskId: string): readonly A2aTaskPushNotificationConfig[]
  /** Delete one push-notification webhook config for one task. */
  deletePushConfig(principal: A2aAuthPrincipal, taskId: string, configId: string): void
  /** Release all active stream listeners and stored in-memory state. */
  dispose(): void
}

function cloneTask(record: StoredA2aTask, historyLength?: number, includeArtifacts = true): A2aTask {
  const history = historyLength === undefined
    ? record.history
    : historyLength <= 0
      ? []
      : record.history.slice(-historyLength)
  return {
    id: record.id,
    contextId: record.contextId,
    status: record.status,
    ...(includeArtifacts && record.artifacts.size > 0 ? { artifacts: [...record.artifacts.values()] } : {}),
    ...(history.length > 0 ? { history } : {}),
    ...(record.metadata === undefined ? {} : { metadata: record.metadata }),
  }
}

function messageSummaryText(message: A2aMessage): string {
  const chunks: string[] = []
  for (const part of message.parts) {
    if (part.text !== undefined) chunks.push(part.text)
    else if (part.data !== undefined) chunks.push(JSON.stringify(part.data))
    else if (part.url !== undefined) chunks.push(part.url)
    else if (part.filename !== undefined) chunks.push(`[file: ${part.filename}]`)
  }
  return chunks.join('\n').trim() || '[A2A payload]'
}

/**
 * Create a tenant-isolated {@link A2aTaskBridge} backed by `ctx.agentBus`.
 * @param options - bus instance, default target resident, and optional dispatch hook.
 * @returns live bridge handle.
 */
export function createA2aTaskBridge(options: A2aTaskBridgeOptions): A2aTaskBridge {
  const tasks = new Map<string, StoredA2aTask>()
  const dedupeMessageToTask = new Map<string, string>()
  const inFlightMessages = new Map<string, Promise<A2aTask>>()
  const contextThreads = new Map<string, ThreadId>()
  const tokenCounter = new Map<string, number>()
  const now = options.now ?? Date.now
  const pushEnabled = options.pushNotificationsEnabled === true
  let disposed = false

  const nextToken = (key: string): FencingToken => {
    const next = (tokenCounter.get(key) ?? 0) + 1
    tokenCounter.set(key, next)
    return FencingToken(next)
  }

  const requireOwned = (principal: A2aAuthPrincipal, taskId: string): StoredA2aTask => {
    const record = tasks.get(taskId)
    if (record === undefined || record.spaceId !== principal.spaceId) {
      throw new A2aProtocolError(A2A_ERROR_CODES.TASK_NOT_FOUND, `Task '${taskId}' not found`)
    }
    return record
  }

  const notify = (record: StoredA2aTask, event: A2aStreamResponse): void => {
    for (const listener of record.listeners) {
      try {
        listener(event)
      } catch (_listenerError) {
        // Isolate failing stream subscribers so other listeners continue receiving updates.
        void _listenerError
      }
    }
  }

  const ensureBusThread = async (
    principal: A2aAuthPrincipal,
    contextId: string,
  ): Promise<ThreadId | undefined> => {
    if (options.bus === undefined) return undefined
    const key = `${principal.spaceId}\0${contextId}`
    const existing = contextThreads.get(key)
    if (existing !== undefined) return existing
    const actor: MemberRef = { kind: 'human', principal: principal.principalId }
    const thread = await options.bus.openThread(actor, {
      topic: `a2a:${contextId}`,
      participants: [actor, { kind: 'agent', resident: options.targetResident }],
      budgetRef: `space:${principal.spaceId}`,
      requestKey: `a2a-ctx:${principal.spaceId}:${contextId}`,
    })
    contextThreads.set(key, thread.id)
    return thread.id
  }

  const bridge: A2aTaskBridge = {
    async sendMessage(principal, rawRequest, callOptions): Promise<A2aTask> {
      const request = a2aSendMessageRequestSchema.parse(rawRequest)
      if (request.tenant !== undefined && request.tenant !== '' && request.tenant !== principal.spaceId) {
        throw new A2aProtocolError(A2A_ERROR_CODES.TASK_NOT_FOUND, 'Tenant mismatch')
      }
      const dedupeKey = `${principal.spaceId}\0${request.message.messageId}`
      const existingTaskId = dedupeMessageToTask.get(dedupeKey)
      if (existingTaskId !== undefined) {
        const existing = tasks.get(existingTaskId)
        if (existing !== undefined) {
          const snapshot = cloneTask(existing, request.configuration?.historyLength)
          callOptions?.onEvent?.({ task: snapshot })
          return snapshot
        }
      }
      const pending = inFlightMessages.get(dedupeKey)
      if (pending !== undefined) {
        const resolved = await pending
        callOptions?.onEvent?.({ task: resolved })
        return resolved
      }

      if (request.configuration?.taskPushNotificationConfig !== undefined) {
        if (!pushEnabled) {
          throw new A2aProtocolError(A2A_ERROR_CODES.PUSH_NOTIFICATION_NOT_SUPPORTED, 'Push notifications are disabled')
        }
        assertValidPushWebhookUrl(request.configuration.taskPushNotificationConfig.url, options.allowLoopbackPushHttp === true)
      }

      const execute = async (): Promise<A2aTask> => {
        if (request.message.taskId !== undefined) {
          const existing = requireOwned(principal, request.message.taskId)
          if (A2A_TERMINAL_TASK_STATES.has(existing.status.state)) {
            throw new A2aProtocolError(
              A2A_ERROR_CODES.TASK_NOT_CANCELABLE,
              `Task '${existing.id}' is already in terminal state '${existing.status.state}'`,
            )
          }
          if (request.message.contextId !== undefined && request.message.contextId !== existing.contextId) {
            throw new A2aProtocolError(A2A_ERROR_CODES.INVALID_PARAMS, 'message.contextId does not match task.contextId')
          }
          const expectedFencingToken = existing.fencingToken
          if (options.bus !== undefined && existing.threadId !== undefined) {
            const draft: BusDraft = {
              to: { kind: 'agent', resident: options.targetResident },
              act: 'request',
              content: `[A2A untrusted] ${messageSummaryText(request.message)}`,
              threadId: existing.threadId,
            }
            await options.bus.send({ kind: 'human', principal: principal.principalId }, draft)
          }
          // Re-check terminal state and fencing token after awaiting delivery so a cancel
          // arriving mid-await prevents post-cancel history appends, events, and dispatch.
          if (A2A_TERMINAL_TASK_STATES.has(existing.status.state) || existing.fencingToken !== expectedFencingToken) {
            throw new A2aProtocolError(
              A2A_ERROR_CODES.TASK_NOT_CANCELABLE,
              `Task '${existing.id}' is already in terminal state '${existing.status.state}'`,
            )
          }
          existing.history.push(request.message)
          dedupeMessageToTask.set(dedupeKey, existing.id)
          if (callOptions?.onEvent !== undefined) existing.listeners.add(callOptions.onEvent)
          try {
            callOptions?.onEvent?.({ task: cloneTask(existing, request.configuration?.historyLength) })
            if (options.onDispatch !== undefined
              && !disposed
              && !A2A_TERMINAL_TASK_STATES.has(existing.status.state)
              && existing.fencingToken === expectedFencingToken) {
              await options.onDispatch({
                spaceId: principal.spaceId,
                taskId: existing.id,
                contextId: existing.contextId,
                message: request.message,
                fencingToken: existing.fencingToken,
                trust: 'untrusted',
                ...(existing.threadId === undefined ? {} : { threadId: existing.threadId }),
                bridge,
              })
            }
            return cloneTask(existing, request.configuration?.historyLength)
          } finally {
            if (callOptions?.onEvent !== undefined) existing.listeners.delete(callOptions.onEvent)
          }
        }

        const taskId = randomUUID()
        const contextId = request.message.contextId ?? randomUUID()
        const threadId = await ensureBusThread(principal, contextId)
        if (options.bus !== undefined && threadId !== undefined) {
          const draft: BusDraft = {
            to: { kind: 'agent', resident: options.targetResident },
            act: 'request',
            content: `[A2A untrusted] ${messageSummaryText(request.message)}`,
            threadId,
          }
          await options.bus.send({ kind: 'human', principal: principal.principalId }, draft)
        }

        const fencingToken = nextToken(`${principal.spaceId}\0${taskId}`)
        const record: StoredA2aTask = {
          spaceId: principal.spaceId,
          id: taskId,
          contextId,
          ...(threadId === undefined ? {} : { threadId }),
          fencingToken,
          status: { state: 'TASK_STATE_SUBMITTED', timestamp: new Date(now()).toISOString() },
          artifacts: new Map(),
          history: [request.message],
          ...(request.metadata === undefined ? {} : { metadata: request.metadata }),
          pushConfigs: new Map(),
          listeners: new Set(),
        }
        if (request.configuration?.taskPushNotificationConfig !== undefined) {
          const cfgId = request.configuration.taskPushNotificationConfig.id ?? randomUUID()
          record.pushConfigs.set(cfgId, { ...request.configuration.taskPushNotificationConfig, id: cfgId, taskId })
        }
        tasks.set(taskId, record)
        dedupeMessageToTask.set(dedupeKey, taskId)
        if (callOptions?.onEvent !== undefined) record.listeners.add(callOptions.onEvent)
        try {
          callOptions?.onEvent?.({ task: cloneTask(record, request.configuration?.historyLength) })
          if (options.onDispatch !== undefined
            && !disposed
            && !A2A_TERMINAL_TASK_STATES.has(record.status.state)
            && record.fencingToken === fencingToken) {
            await options.onDispatch({
              spaceId: principal.spaceId,
              taskId,
              contextId,
              message: request.message,
              fencingToken,
              trust: 'untrusted',
              ...(threadId === undefined ? {} : { threadId }),
              bridge,
            })
          }
          return cloneTask(record, request.configuration?.historyLength)
        } finally {
          if (callOptions?.onEvent !== undefined) record.listeners.delete(callOptions.onEvent)
        }
      }

      const work = execute()
      inFlightMessages.set(dedupeKey, work)
      try {
        return await work
      } finally {
        inFlightMessages.delete(dedupeKey)
      }
    },

    getTask(principal, taskId, historyLength): A2aTask {
      return cloneTask(requireOwned(principal, taskId), historyLength)
    },

    listTasks(principal, filter = {}): A2aListTasksResponse {
      const pageSize = Math.min(Math.max(filter.pageSize ?? 50, 1), 100)
      const matched = [...tasks.values()]
        .filter(record => record.spaceId === principal.spaceId)
        .filter(record => filter.contextId === undefined || record.contextId === filter.contextId)
        .filter(record => filter.status === undefined || record.status.state === filter.status)
      const startIndex = filter.pageToken === undefined || filter.pageToken === ''
        ? 0
        : Math.max(0, Number.parseInt(filter.pageToken, 10) || 0)
      const page = matched.slice(startIndex, startIndex + pageSize)
      const nextIndex = startIndex + page.length
      return {
        tasks: page.map(record => cloneTask(record, filter.historyLength, filter.includeArtifacts === true)),
        nextPageToken: nextIndex < matched.length ? String(nextIndex) : '',
        pageSize,
        totalSize: matched.length,
      }
    },

    cancelTask(principal, taskId): A2aTask {
      const record = requireOwned(principal, taskId)
      if (A2A_TERMINAL_TASK_STATES.has(record.status.state)) {
        throw new A2aProtocolError(
          A2A_ERROR_CODES.TASK_NOT_CANCELABLE,
          `Task '${taskId}' cannot be canceled from terminal state '${record.status.state}'`,
        )
      }
      record.fencingToken = nextToken(`${record.spaceId}\0${record.id}`)
      record.status = { state: 'TASK_STATE_CANCELED', timestamp: new Date(now()).toISOString() }
      notify(record, {
        statusUpdate: { taskId: record.id, contextId: record.contextId, status: record.status },
      })
      record.listeners.clear()
      return cloneTask(record)
    },

    subscribeToTask(principal, taskId, listener): () => void {
      const record = requireOwned(principal, taskId)
      if (A2A_TERMINAL_TASK_STATES.has(record.status.state)) {
        throw new A2aProtocolError(
          A2A_ERROR_CODES.UNSUPPORTED_OPERATION,
          `Cannot subscribe to terminal task '${taskId}' in state '${record.status.state}'`,
        )
      }
      record.listeners.add(listener)
      return () => { record.listeners.delete(listener) }
    },

    transitionStatus(spaceId, taskId, nextState, opts = {}): boolean {
      const record = tasks.get(taskId)
      if (record === undefined || record.spaceId !== spaceId) return false
      if (opts.fencingToken !== undefined && opts.fencingToken !== record.fencingToken) return false
      if (A2A_TERMINAL_TASK_STATES.has(record.status.state)) return false
      const from = toStorageTaskState(record.status.state)
      const to = toStorageTaskState(nextState)
      if (from !== to && !canTransitionTaskState(from, to)) return false
      if (A2A_TERMINAL_TASK_STATES.has(nextState)) {
        record.fencingToken = nextToken(`${record.spaceId}\0${record.id}`)
      }
      record.status = {
        state: nextState,
        ...(opts.message === undefined ? {} : { message: opts.message }),
        timestamp: new Date(now()).toISOString(),
      }
      notify(record, {
        statusUpdate: { taskId: record.id, contextId: record.contextId, status: record.status },
      })
      if (A2A_TERMINAL_TASK_STATES.has(nextState)) record.listeners.clear()
      return true
    },

    emitArtifact(spaceId, taskId, artifact, opts = {}): boolean {
      const record = tasks.get(taskId)
      if (record === undefined || record.spaceId !== spaceId) return false
      if (opts.fencingToken !== undefined && opts.fencingToken !== record.fencingToken) return false
      if (A2A_TERMINAL_TASK_STATES.has(record.status.state)) return false
      const validated = a2aArtifactSchema.parse(artifact)
      const existing = record.artifacts.get(validated.artifactId)
      const merged: A2aArtifact = opts.append === true && existing !== undefined
        ? { ...existing, ...validated, parts: [...existing.parts, ...validated.parts] }
        : validated
      record.artifacts.set(merged.artifactId, merged)
      notify(record, {
        artifactUpdate: {
          taskId: record.id,
          contextId: record.contextId,
          artifact: validated,
          ...(opts.append === undefined ? {} : { append: opts.append }),
          ...(opts.lastChunk === undefined ? {} : { lastChunk: opts.lastChunk }),
        },
      })
      return true
    },

    createPushConfig(principal, taskId, config): A2aTaskPushNotificationConfig {
      if (!pushEnabled) {
        throw new A2aProtocolError(A2A_ERROR_CODES.PUSH_NOTIFICATION_NOT_SUPPORTED, 'Push notifications are disabled')
      }
      const record = requireOwned(principal, taskId)
      const parsed = a2aTaskPushNotificationConfigSchema.parse(config)
      assertValidPushWebhookUrl(parsed.url, options.allowLoopbackPushHttp === true)
      const id = parsed.id ?? randomUUID()
      const stored: A2aTaskPushNotificationConfig = { ...parsed, id, taskId: record.id }
      record.pushConfigs.set(id, stored)
      return stored
    },

    getPushConfig(principal, taskId, configId): A2aTaskPushNotificationConfig {
      if (!pushEnabled) {
        throw new A2aProtocolError(A2A_ERROR_CODES.PUSH_NOTIFICATION_NOT_SUPPORTED, 'Push notifications are disabled')
      }
      const record = requireOwned(principal, taskId)
      const found = record.pushConfigs.get(configId)
      if (found === undefined) {
        throw new A2aProtocolError(A2A_ERROR_CODES.TASK_NOT_FOUND, `Push notification config '${configId}' not found`)
      }
      return found
    },

    listPushConfigs(principal, taskId): readonly A2aTaskPushNotificationConfig[] {
      if (!pushEnabled) {
        throw new A2aProtocolError(A2A_ERROR_CODES.PUSH_NOTIFICATION_NOT_SUPPORTED, 'Push notifications are disabled')
      }
      return [...requireOwned(principal, taskId).pushConfigs.values()]
    },

    deletePushConfig(principal, taskId, configId): void {
      if (!pushEnabled) {
        throw new A2aProtocolError(A2A_ERROR_CODES.PUSH_NOTIFICATION_NOT_SUPPORTED, 'Push notifications are disabled')
      }
      const record = requireOwned(principal, taskId)
      if (!record.pushConfigs.delete(configId)) {
        throw new A2aProtocolError(A2A_ERROR_CODES.TASK_NOT_FOUND, `Push notification config '${configId}' not found`)
      }
    },

    dispose(): void {
      disposed = true
      for (const record of tasks.values()) record.listeners.clear()
      tasks.clear()
      dedupeMessageToTask.clear()
      inFlightMessages.clear()
      contextThreads.clear()
      tokenCounter.clear()
    },
  }
  return bridge
}

/** Configured external A2A peer endpoint verified before task dispatch. */
export interface A2aPeerConfig {
  readonly baseUrl: string
  readonly bearerToken?: string | undefined
  readonly tenant?: string | undefined
  readonly trustedKeys: readonly A2aTrustedKey[]
  readonly supportedExtensions?: ReadonlySet<string> | undefined
}

/** Outbound A2A peer client compatible with `ctx.a2aPeers` (`automations/src/a2a-call.ts`). */
export interface A2aPeerClient {
  /** Discover and JWS-verify the remote peer's `/.well-known/agent-card.json`. */
  discover(peer: string, signal?: AbortSignal): Promise<VerifiedAgentCardResult>
  /** Send one message to a verified peer, matching `automations` `A2aCallClient`. */
  sendMessage(
    peer: string,
    message: { readonly text: string; readonly taskId?: string | undefined; readonly contextId?: string | undefined },
    options: { readonly actor: ResidentId; readonly signal: AbortSignal; readonly messageId?: string | undefined },
  ): Promise<{ readonly task: A2aTask }>
  /** Fetch current state of a remote task (used for disconnect reconciliation without resending writes). */
  getTask(peer: string, taskId: string, signal?: AbortSignal): Promise<A2aTask>
  /** List tasks on a remote peer within the caller's tenant scope. */
  listTasks(peer: string, signal?: AbortSignal): Promise<A2aListTasksResponse>
  /** Cancel a remote task. */
  cancelTask(peer: string, taskId: string, signal?: AbortSignal): Promise<A2aTask>
  /** Stream a message via SSE; reconciles via `getTask` if stream drops after task creation. */
  streamMessage(
    peer: string,
    message: { readonly text: string; readonly taskId?: string | undefined; readonly contextId?: string | undefined },
    options: { readonly signal: AbortSignal; readonly messageId?: string | undefined },
  ): Promise<{ readonly events: readonly A2aStreamResponse[]; readonly reconciledTask?: A2aTask | undefined }>
}

/**
 * Create an outbound A2A v1.0 peer client verifying signed AgentCards before dispatching.
 * @param peers - map of logical peer name to endpoint configuration and pinned public keys.
 * @param options - optional `fetch` implementation and clock override.
 * @returns {@link A2aPeerClient} suitable for `ctx.provide('a2aPeers', client)`.
 */
export function createA2aPeerClient(
  peers: Readonly<Record<string, A2aPeerConfig>>,
  options: { readonly fetchImpl?: typeof fetch; readonly now?: () => number } = {},
): A2aPeerClient {
  const fetchFn = options.fetchImpl ?? globalThis.fetch
  const verifiedCards = new Map<string, VerifiedAgentCardResult>()

  const getPeer = (peer: string): A2aPeerConfig => {
    const cfg = peers[peer]
    if (cfg === undefined) {
      throw new A2aProtocolError(A2A_ERROR_CODES.TASK_NOT_FOUND, `Unknown A2A peer '${peer}'`)
    }
    return cfg
  }

  const headersOf = (cfg: A2aPeerConfig, accept = 'application/json'): Record<string, string> => ({
    'content-type': 'application/json',
    accept,
    [A2A_VERSION_HEADER]: A2A_PROTOCOL_VERSION,
    ...(cfg.bearerToken === undefined ? {} : { authorization: `Bearer ${cfg.bearerToken}` }),
  })

  const tenantPrefix = (cfg: A2aPeerConfig): string =>
    cfg.tenant === undefined || cfg.tenant === '' ? '' : `/${encodeURIComponent(cfg.tenant)}`

  const readJsonOrThrow = async (res: Response): Promise<unknown> => {
    const bodyText = await res.text()
    let parsed: unknown
    try {
      parsed = JSON.parse(bodyText)
    } catch (_badJson) {
      void _badJson
      throw new A2aProtocolError(A2A_ERROR_CODES.INVALID_AGENT_RESPONSE, `A2A peer returned non-JSON HTTP ${res.status}`)
    }
    if (!res.ok) {
      let msg = `A2A peer returned HTTP ${res.status}`
      if (typeof parsed === 'object' && parsed !== null && 'error' in parsed) {
        const errField = parsed.error
        if (typeof errField === 'object' && errField !== null && 'message' in errField && typeof errField.message === 'string') {
          msg = errField.message
        }
      }
      throw new A2aProtocolError(
        res.status === 404 ? A2A_ERROR_CODES.TASK_NOT_FOUND : A2A_ERROR_CODES.INVALID_AGENT_RESPONSE,
        msg,
      )
    }
    return parsed
  }

  const discover = async (peer: string, signal?: AbortSignal): Promise<VerifiedAgentCardResult> => {
    const cfg = getPeer(peer)
    const url = `${cfg.baseUrl.replace(/\/+$/u, '')}${A2A_WELL_KNOWN_AGENT_CARD_PATH}`
    const res = await fetchFn(url, {
      method: 'GET',
      headers: { [A2A_VERSION_HEADER]: A2A_PROTOCOL_VERSION, accept: 'application/json' },
      ...(signal === undefined ? {} : { signal }),
    })
    const json = await readJsonOrThrow(res)
    const verified = verifyAgentCardJws(json, cfg.trustedKeys, {
      ...(options.now === undefined ? {} : { nowMs: options.now() }),
      ...(cfg.supportedExtensions === undefined ? {} : { supportedExtensions: cfg.supportedExtensions }),
    })
    verifiedCards.set(peer, verified)
    return verified
  }

  const ensureVerified = async (peer: string, signal?: AbortSignal): Promise<VerifiedAgentCardResult> =>
    verifiedCards.get(peer) ?? await discover(peer, signal)

  const getTask = async (peer: string, taskId: string, signal?: AbortSignal): Promise<A2aTask> => {
    const cfg = getPeer(peer)
    const url = `${cfg.baseUrl.replace(/\/+$/u, '')}${tenantPrefix(cfg)}/tasks/${encodeURIComponent(taskId)}`
    const res = await fetchFn(url, {
      method: 'GET',
      headers: headersOf(cfg),
      ...(signal === undefined ? {} : { signal }),
    })
    return a2aTaskSchema.parse(await readJsonOrThrow(res))
  }

  const buildSendMessagePayload = (
    cfg: A2aPeerConfig,
    message: { readonly text: string; readonly contextId?: string | undefined; readonly taskId?: string | undefined },
    opts: { readonly messageId?: string | undefined },
  ): A2aSendMessageRequest => ({
    ...(cfg.tenant === undefined ? {} : { tenant: cfg.tenant }),
    message: {
      messageId: opts.messageId ?? randomUUID(),
      role: 'ROLE_USER',
      parts: [{ text: message.text }],
      ...(message.contextId === undefined ? {} : { contextId: message.contextId }),
      ...(message.taskId === undefined ? {} : { taskId: message.taskId }),
    },
  })

  return {
    discover,
    async sendMessage(peer, message, opts): Promise<{ readonly task: A2aTask }> {
      const cfg = getPeer(peer)
      await ensureVerified(peer, opts.signal)
      const url = `${cfg.baseUrl.replace(/\/+$/u, '')}${tenantPrefix(cfg)}/message:send`
      const payload = buildSendMessagePayload(cfg, message, opts)
      const res = await fetchFn(url, {
        method: 'POST',
        headers: headersOf(cfg),
        body: JSON.stringify(payload),
        signal: opts.signal,
      })
      const json = await readJsonOrThrow(res)
      const taskRaw = typeof json === 'object' && json !== null && 'task' in json
        ? (json as { readonly task: unknown }).task
        : json
      return { task: a2aTaskSchema.parse(taskRaw) }
    },
    getTask,
    async listTasks(peer, signal): Promise<A2aListTasksResponse> {
      const cfg = getPeer(peer)
      const url = `${cfg.baseUrl.replace(/\/+$/u, '')}${tenantPrefix(cfg)}/tasks`
      const res = await fetchFn(url, {
        method: 'GET',
        headers: headersOf(cfg),
        ...(signal === undefined ? {} : { signal }),
      })
      return a2aListTasksResponseSchema.parse(await readJsonOrThrow(res))
    },
    async cancelTask(peer, taskId, signal): Promise<A2aTask> {
      const cfg = getPeer(peer)
      const url = `${cfg.baseUrl.replace(/\/+$/u, '')}${tenantPrefix(cfg)}/tasks/${encodeURIComponent(taskId)}:cancel`
      const res = await fetchFn(url, {
        method: 'POST',
        headers: headersOf(cfg),
        body: JSON.stringify({}),
        ...(signal === undefined ? {} : { signal }),
      })
      return a2aTaskSchema.parse(await readJsonOrThrow(res))
    },
    async streamMessage(peer, message, opts) {
      const cfg = getPeer(peer)
      await ensureVerified(peer, opts.signal)
      const url = `${cfg.baseUrl.replace(/\/+$/u, '')}${tenantPrefix(cfg)}/message:stream`
      const payload = buildSendMessagePayload(cfg, message, opts)
      const res = await fetchFn(url, {
        method: 'POST',
        headers: headersOf(cfg, 'text/event-stream'),
        body: JSON.stringify(payload),
        signal: opts.signal,
      })
      if (!res.ok) {
        await readJsonOrThrow(res)
      }
      let rawText = ''
      if (res.body !== null) {
        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        try {
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            rawText += decoder.decode(value, { stream: true })
          }
          rawText += decoder.decode()
        } catch (streamError: unknown) {
          if (opts.signal.aborted) throw streamError
          const lastSep = rawText.lastIndexOf('\n\n')
          rawText = lastSep >= 0 ? rawText.slice(0, lastSep + 2) : ''
          if (rawText === '') throw streamError
        }
      } else {
        rawText = await res.text()
      }
      const events = parseA2aSseStream(rawText)
      const lastTaskId = events.at(-1)?.statusUpdate?.taskId
        ?? events.at(-1)?.artifactUpdate?.taskId
        ?? events.at(-1)?.task?.id
        ?? message.taskId
      const hasTerminal = events.some((ev) => {
        const state = ev.statusUpdate?.status.state ?? ev.task?.status.state
        return state !== undefined && A2A_TERMINAL_TASK_STATES.has(state)
      })
      if (!hasTerminal && lastTaskId !== undefined) {
        // Reconcile via GetTask rather than re-sending the side-effecting SendMessage write.
        const reconciledTask = await getTask(peer, lastTaskId, opts.signal)
        return { events, reconciledTask }
      }
      return { events }
    },
  }
}
