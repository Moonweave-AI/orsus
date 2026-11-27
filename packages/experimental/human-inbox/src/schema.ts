/**
 * Stored-record schemas for the human inbox and its append-only audit.
 * @module @moonweaveai/dsh-experimental-human-inbox/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/dsh-storage-domain'
import { SessionId } from '@moonweaveai/dsh-session/types'
import { ToolCallId } from '@moonweaveai/dsh-llm/brand'
import { FactId } from '@moonweaveai/dsh-experimental-memory'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import {
  INBOX_AUDIT_ACTIONS, INBOX_ITEM_KINDS, INBOX_ITEM_STATES, InboxItemId,
} from './types.ts'
import type { InboxAuditEntry, HumanInboxItem } from './types.ts'

const epochMs = z.number().int().nonnegative()
const itemId = z.string().min(1).transform(value => InboxItemId(value))

const memberRef = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human'), principal: z.string().min(1) }),
  z.object({ kind: z.literal('agent'), resident: z.string().min(1).transform(value => ResidentId(value)) }),
])

/** Schema of a stored {@link HumanInboxItem}. */
export const inboxItemSchema: z.ZodType<HumanInboxItem> = z.object({
  id: itemId,
  kind: z.enum(INBOX_ITEM_KINDS),
  to: z.array(z.string().min(1)).min(1),
  from: memberRef,
  title: z.string().min(1),
  body: z.string(),
  basis: z.object({
    trigger: z.string().optional(),
    triage: z.string().optional(),
    facts: z.array(z.string().min(1).transform(value => FactId(value))).optional(),
    diff: z.string().optional(),
  }),
  section: z.string().min(1),
  toolCall: z.object({
    sessionId: z.string().min(1).transform(value => SessionId(value)),
    callId: z.string().min(1).transform(value => ToolCallId(value)).optional(),
    toolName: z.string().min(1),
    pluginId: z.string().min(1).optional(),
    arguments: z.string().optional(),
  }).optional(),
  deferredFor: z.array(z.string().min(1)).optional(),
  snoozedFor: z.array(z.object({ principal: z.string().min(1), until: epochMs })).optional(),
  completion: z.number().int().positive().optional(),
  state: z.enum(INBOX_ITEM_STATES),
  createdAt: epochMs,
  expiresAt: epochMs.optional(),
})

/** Schema of a stored {@link InboxAuditEntry}. */
export const inboxAuditEntrySchema: z.ZodType<InboxAuditEntry> = z.object({
  seq: z.number().int().positive(),
  itemId,
  action: z.enum(INBOX_AUDIT_ACTIONS),
  actor: z.union([memberRef, z.object({ kind: z.literal('system'), source: z.string().min(1).optional() })]),
  at: epochMs,
  note: z.string().optional(),
  restoredCompletion: z.number().int().positive().optional(),
})

/** Atomic storage domain for items keyed by id and audit entries keyed by zero-padded sequence. */
export const inboxItemDomainSpec = defineDomain({
  name: 'inbox_item',
  version: 1,
  layout: 'single',
  tables: {
    items: domainTable<InboxItemId, HumanInboxItem>(inboxItemSchema),
    inbox_audit: domainTable<string, InboxAuditEntry>(inboxAuditEntrySchema),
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
