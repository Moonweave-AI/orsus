/**
 * Stored-record schemas for the human inbox and its append-only audit.
 * @module @moonweaveai/orsus-experimental-human-inbox/schema
 */

import { z } from 'zod'
import { brandString } from '@moonweaveai/orsus-brand'
import { defineDomain, domainTable } from '@moonweaveai/orsus-storage-domain'
import { SessionId } from '@moonweaveai/orsus-session/types'
import { ToolCallId } from '@moonweaveai/orsus-llm/brand'
import { FactId } from '@moonweaveai/orsus-experimental-memory'
import { memberRefSchema } from '@moonweaveai/orsus-experimental-resident'
import {
  INBOX_ACTIVITY_VERBS, INBOX_AUDIT_ACTIONS, INBOX_DECISION_SCOPES, INBOX_DECISIONS, INBOX_ITEM_KINDS, INBOX_ITEM_STATES, INBOX_RISK_LEVELS,
  INBOX_RISK_MODES, InboxItemId,
} from './types.ts'
import { AUDIT_STREAM_KINDS } from './audit-stream-types.ts'
import type { AuditStreamRecord } from './audit-stream-types.ts'
import type { ComputerActApprovalPayload, InboxActivationId, InboxAuditEntry, HumanInboxItem, InboxText } from './types.ts'

const epochMs = z.number().int().nonnegative()
const itemId = z.string().min(1).transform(value => InboxItemId(value))

const principal = z.string().min(1)

const questionItem = z.object({
  id: z.string().min(1),
  question: z.string(),
  detail: z.string().optional(),
  header: z.string().optional(),
  options: z.array(z.object({ label: z.string(), description: z.string().optional() })).optional(),
  multiSelect: z.boolean().optional(),
  intent: z.union([
    z.object({
      kind: z.literal('plan-review'),
      approve: z.string(),
      callId: z.string().min(1).transform(value => ToolCallId(value)).optional(),
    }),
    z.object({
      kind: z.literal('app-access'),
      app: z.string(),
      path: z.string(),
      allApps: z.boolean(),
      delegate: z.string().optional(),
    }),
  ]).optional(),
})

const questionAnswer = z.object({
  answers: z.array(z.object({ id: z.string().min(1), selected: z.array(z.string()), custom: z.string().optional() })),
})

const retryTarget = z.union([
  z.object({ kind: z.literal('schedule'), scheduleId: z.string().min(1) }),
  z.object({ kind: z.literal('automation'), automationId: z.string().min(1), runId: z.string().min(1).optional() }),
])

/** Schema of an {@link InboxAction}. */
export const inboxActionSchema = z.union([
  z.object({ kind: z.literal('retry'), target: retryTarget }),
  z.object({ kind: z.literal('reauth'), provider: z.string().min(1), accountId: z.string().min(1).optional() }),
])

/** Schema of the sandbox-derived {@link InboxRisk}. */
export const inboxRiskSchema = z.object({
  level: z.enum(INBOX_RISK_LEVELS),
  tier: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]).optional(),
  sandboxMode: z.enum(INBOX_RISK_MODES),
  note: z.string().min(1),
})

const computerActBoundsSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
})

/** Schema of {@link ComputerActApprovalPayload} persisted on computer-use approval items. */
export const computerActApprovalPayloadSchema: z.ZodType<ComputerActApprovalPayload> = z.object({
  app: z.object({
    name: z.string().min(1),
    bundleId: z.string().min(1).optional(),
    processName: z.string().min(1).optional(),
  }),
  targetLabel: z.string().min(1),
  action: z.string().min(1),
  declaredIntent: z.enum(['send', 'submit', 'delete', 'publish', 'pay', 'none']).optional(),
  cropAttachmentId: z.string().min(1).optional(),
  targetBounds: computerActBoundsSchema.optional(),
  whatGoesOut: z.object({
    summary: z.string().min(1),
    recipients: z.array(z.string().min(1)).optional(),
    fileName: z.string().min(1).optional(),
    recipientFromUntrustedPage: z.boolean().optional(),
  }),
}).transform((raw): ComputerActApprovalPayload => ({
  app: {
    name: raw.app.name,
    ...(raw.app.bundleId === undefined ? {} : { bundleId: raw.app.bundleId }),
    ...(raw.app.processName === undefined ? {} : { processName: raw.app.processName }),
  },
  targetLabel: raw.targetLabel,
  action: raw.action,
  ...(raw.declaredIntent === undefined ? {} : { declaredIntent: raw.declaredIntent }),
  ...(raw.cropAttachmentId === undefined ? {} : { cropAttachmentId: raw.cropAttachmentId }),
  ...(raw.targetBounds === undefined ? {} : { targetBounds: raw.targetBounds }),
  whatGoesOut: {
    summary: raw.whatGoesOut.summary,
    ...(raw.whatGoesOut.recipients === undefined ? {} : { recipients: raw.whatGoesOut.recipients }),
    ...(raw.whatGoesOut.fileName === undefined ? {} : { fileName: raw.whatGoesOut.fileName }),
    ...(raw.whatGoesOut.recipientFromUntrustedPage === undefined
      ? {}
      : { recipientFromUntrustedPage: raw.whatGoesOut.recipientFromUntrustedPage }),
  },
}))

/** Stored form of a text the client renders from its dictionaries: a key with optional scalar parameters. */
export const i18nTextSchema = z.object({
  key: z.string().min(1),
  params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
})

const inboxTextSchema: z.ZodType<InboxText> = i18nTextSchema

/** Schema of a stored {@link HumanInboxItem}. */
export const inboxItemSchema: z.ZodType<HumanInboxItem> = z.object({
  id: itemId,
  kind: z.enum(INBOX_ITEM_KINDS),
  to: z.array(z.string().min(1)).min(1),
  from: memberRefSchema,
  title: z.string().min(1),
  body: z.string(),
  basis: z.object({
    trigger: z.string().optional(),
    triage: z.string().optional(),
    facts: z.array(z.string().min(1).transform(value => FactId(value))).optional(),
    diff: z.string().optional(),
  }),
  section: z.string().min(1),
  spaceId: z.string().min(1).optional(),
  toolCall: z.object({
    sessionId: z.string().min(1).transform(value => SessionId(value)),
    callId: z.string().min(1).transform(value => ToolCallId(value)).optional(),
    toolName: z.string().min(1),
    pluginId: z.string().min(1).optional(),
    arguments: z.string().optional(),
    freshApproval: z.boolean().optional(),
    jobScoped: z.boolean().optional(),
    similar: z.object({ en: z.string().min(1) }).catchall(z.string()).optional(),
  }).optional(),
  deferredFor: z.array(z.string().min(1)).optional(),
  snoozedFor: z.array(z.object({ principal: z.string().min(1), until: epochMs })).optional(),
  completion: z.number().int().positive().optional(),
  state: z.enum(INBOX_ITEM_STATES),
  createdAt: epochMs,
  expiresAt: epochMs.optional(),
  readBy: z.array(principal).optional(),
  decision: z.object({
    verdict: z.enum(INBOX_DECISIONS),
    scope: z.enum(INBOX_DECISION_SCOPES).optional(),
    by: memberRefSchema,
    storedAllowance: z.boolean().optional(),
    at: epochMs,
  }).optional(),
  risk: inboxRiskSchema.optional(),
  draft: z.object({ to: z.array(z.string()), subject: z.string().optional(), body: z.string() }).optional(),
  question: z.object({ questions: z.array(questionItem).min(1), answer: questionAnswer.optional() }).optional(),
  review: z.object({
    spaceId: z.string().min(1),
    taskId: z.string().min(1),
    attemptId: z.string().min(1).optional(),
    sessionId: z.string().min(1).transform(value => SessionId(value)).optional(),
  }).optional(),
  actions: z.array(inboxActionSchema).optional(),
  mirrored: z.boolean().optional(),
  continuation: z.object({
    activationId: z.string().min(1).transform(value => brandString<InboxActivationId>(value)),
    argumentsHash: z.string().regex(/^[0-9a-f]{64}$/u),
    toolDigest: z.string().regex(/^[0-9a-f]{64}$/u).optional(),
    validUntil: epochMs.optional(),
    consumedAt: epochMs.optional(),
  }).optional(),
  computerAct: computerActApprovalPayloadSchema.optional(),
  askedBy: z.object({
    actionClass: z.string(),
    level: z.number(),
    mode: z.enum(['ask', 'auto', 'full']),
    by: z.enum(['level', 'mode', 'sensitive-class', 'sink', 'rule']),
    rule: z.string().optional(),
  }).optional(),
  activity: z.object({
    verb: z.enum(INBOX_ACTIVITY_VERBS),
    actor: z.string().min(1),
    // Empty for a record without a title, which each reader words in its own language.
    title: z.string(),
    meta: z.object({
      status: z.string().optional(),
      priority: z.string().optional(),
      health: z.string().optional(),
      summary: z.string().optional(),
    }).optional(),
    slices: z.array(z.object({ who: z.string(), summary: z.string(), state: z.enum(['failed', 'stopped']).optional() })).optional(),
  }).optional(),
  request: z.object({
    action: z.string().min(1),
    text: inboxTextSchema,
    consequence: inboxTextSchema.optional(),
  }).optional(),
  wording: z.object({ title: inboxTextSchema, body: inboxTextSchema.optional() }).optional(),
})

/** Schema of a stored {@link InboxAuditEntry}. */
export const inboxAuditEntrySchema: z.ZodType<InboxAuditEntry> = z.object({
  seq: z.number().int().positive(),
  itemId,
  action: z.enum(INBOX_AUDIT_ACTIONS),
  actor: z.union([memberRefSchema, z.object({ kind: z.literal('system'), source: z.string().min(1).optional() })]),
  at: epochMs,
  note: z.string().optional(),
  restoredCompletion: z.number().int().positive().optional(),
  scope: z.enum(INBOX_DECISION_SCOPES).optional(),
  storedAllowance: z.boolean().optional(),
})

/** Schema of a stored {@link AuditStreamRecord}. */
export const auditStreamRecordSchema: z.ZodType<AuditStreamRecord> = z.object({
  seq: z.number().int().positive(),
  at: epochMs,
  kind: z.enum(AUDIT_STREAM_KINDS),
  actor: z.union([memberRefSchema, z.object({ kind: z.literal('system'), source: z.string().min(1).optional() })]),
  subject: z.string().min(1),
  summary: z.string().min(1),
  detail: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
})

/**
 * Atomic storage domain for items keyed by id, item audit entries and audit stream records keyed by zero-padded sequence.
 * A stream record of an approval commits in the transaction that changes the item.
 */
export const inboxItemDomainSpec = defineDomain({
  name: 'inbox_item',
  version: 1,
  layout: 'single',
  tables: {
    items: domainTable<InboxItemId, HumanInboxItem>(inboxItemSchema),
    inbox_audit: domainTable<string, InboxAuditEntry>(inboxAuditEntrySchema),
    audit_stream: domainTable<string, AuditStreamRecord>(auditStreamRecordSchema),
  },
})

/**
 * Table key of an audit entry; keys sort in append order.
 * @param seq - position in the audit log, starting at 1.
 * @returns the zero-padded key.
 */
export function auditKey(seq: number): string {
  return String(seq).padStart(12, '0')
}
