/**
 * Request and result types of the Space work surface: task keys, select-property options, activity records,
 * attempt control, and bulk task operations.
 * @module @moonweaveai/orsus-space/src/work-types
 */

import type { AuditRecord } from './spec.ts'
import type { TaskStatus } from './tasks.ts'

/** Save one option of a `select` or `multi-select` database column; omit `optionId` to add an option. */
export interface PropertyOptionSaveRequest {
  readonly pageId: string
  readonly actorId: string
  readonly expectedRevision: number
  readonly propertyId: string
  readonly optionId?: string
  readonly name: string
  readonly color: string
}

/** Merge one option into another; rows and saved views that name the first now name the second. */
export interface PropertyOptionMergeRequest {
  readonly pageId: string
  readonly actorId: string
  readonly expectedRevision: number
  readonly propertyId: string
  readonly fromOptionId: string
  readonly intoOptionId: string
}

/** Delete one option; rows lose it and saved view clauses naming it are dropped. */
export interface PropertyOptionRemoveRequest {
  readonly pageId: string
  readonly actorId: string
  readonly expectedRevision: number
  readonly propertyId: string
  readonly optionId: string
}

/** Outcome of an option edit; the database schema revision to use next and what the same transaction rewrote. */
export interface PropertyOptionResult {
  /** Saved option id; null for a merge or a delete. */
  readonly optionId: string | null
  readonly revision: number
  readonly rewrittenValues: number
  readonly rewrittenViews: number
}

/** One operation to record in the activity ledger. */
export interface ActivityEntry {
  readonly spaceId: string
  readonly actorId: string
  /** Stable operation name. */
  readonly action: string
  readonly pageId: string | null
  readonly detail: string
  readonly origin?: AuditRecord['origin']
  readonly result?: AuditRecord['result']
  readonly kind?: AuditRecord['kind']
  readonly allowedBy?: string
  readonly forMember?: string
  readonly source?: AuditRecord['source']
  readonly inverse?: AuditRecord['inverse']
  readonly entity?: AuditRecord['entity']
  readonly text?: AuditRecord['text']
  readonly itemId?: AuditRecord['itemId']
}

/** One bulk task operation applied to every selected task. */
export type BulkTaskOperation =
  | { readonly kind: 'assign'; readonly assignee: string | null }
  | { readonly kind: 'queue' }
  | { readonly kind: 'cancel'; readonly reason: string }

/** Apply one operation to several tasks; reuse `requestId` after a lost response. */
export interface BulkTaskRequest {
  readonly spaceId: string
  readonly actorId: string
  readonly requestId: string
  readonly operation: BulkTaskOperation
  readonly taskIds: readonly string[]
}

/** Result of one task of a bulk operation. */
export type BulkTaskItemResult =
  | { readonly taskId: string; readonly ok: true; readonly status: TaskStatus | null }
  | { readonly taskId: string; readonly ok: false; readonly code: string; readonly message: string }

/** Per-task results in request order; one failure never stops the others. */
export interface BulkTaskResult {
  readonly items: readonly BulkTaskItemResult[]
}

/** Stop the open attempt of a task without cancelling the task. */
export interface StopAttemptRequest {
  readonly taskId: string
  readonly actorId: string
  /** Also move the task to rework and carry this note to the next attempt. */
  readonly rework?: { readonly note: string }
}
