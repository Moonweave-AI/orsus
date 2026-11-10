/**
 * Stored-record schemas and the two storage domains of the human inbox.
 * @module @moonweaveai/dsh-experimental-human-inbox/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/dsh-storage-domain'
import { FactId } from '@moonweaveai/dsh-experimental-memory'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import {
  INBOX_AUDIT_ACTIONS, INBOX_ITEM_KINDS, INBOX_ITEM_STATES, InboxItemId,
} from './types.ts'
import type { InboxAuditEntry, InboxItem } from './types.ts'

const epochMs = z.number().int().nonnegative()
const itemId = z.string().min(1).transform(value => InboxItemId(value))

const memberRef = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human'), principal: z.string().min(1) }),
  z.object({ kind: z.literal('agent'), resident: z.string().min(1).transform(value => ResidentId(value)) }),
])

/** Schema of a stored {@link InboxItem}. */
export const inboxItemSchema: z.ZodType<InboxItem> = z.object({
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
  state: z.enum(INBOX_ITEM_STATES),
  createdAt: epochMs,
  expiresAt: epochMs.optional(),
})

/** Schema of a stored {@link InboxAuditEntry}. */
export const inboxAuditEntrySchema: z.ZodType<InboxAuditEntry> = z.object({
  seq: z.number().int().positive(),
  itemId,
  action: z.enum(INBOX_AUDIT_ACTIONS),
  actor: z.union([memberRef, z.object({ kind: z.literal('system') })]),
  at: epochMs,
  note: z.string().optional(),
})

/** Storage domain holding inbox items, keyed by item id. */
export const inboxItemDomainSpec = defineDomain({
  name: 'inbox_item',
  version: 1,
  tables: {
    items: domainTable<InboxItemId, InboxItem>(inboxItemSchema),
  },
})

/** Append-only storage domain holding audit entries, keyed by zero-padded `seq`. */
export const inboxAuditDomainSpec = defineDomain({
  name: 'inbox_audit',
  version: 1,
  tables: {
    entries: domainTable<string, InboxAuditEntry>(inboxAuditEntrySchema),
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
