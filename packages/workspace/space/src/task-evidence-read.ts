/** Immutable successful tool-read metadata, separate from retained bytes and approval.
 * @module dsh-space/task-evidence-read
 */
import { z } from 'zod'
import { brandString, type Branded } from '@moonweaveai/cantilune-brand'
import { dataReference, type DataReference } from '@moonweaveai/cantilune-data-tree'

/** Identity of one successful producer tool read. */
export type TaskEvidenceReadId = Branded<'TaskEvidenceReadId'>
/**
 * Brand a successful read identity admitted by its owning Space ledger.
 * @param value - digest of producer run, Session, tool call and read index.
 * @returns nominal observed-read identity.
 */
export const TaskEvidenceReadId = brandString<TaskEvidenceReadId>
const id = z.string().min(1)

/** Exact source metadata returned by a successful bounded read; no source body is duplicated here. */
export const taskEvidenceReadRecord = z.object({ runId: id, sessionId: id, toolCallId: id, toolName: id,
  readIndex: z.number().int().nonnegative(),
  reference: dataReference.extend({ selection: z.object({ mode: z.literal('pinned'), versionId: id }) }),
  digest: z.string().nullable(),
  range: z.object({ unit: id, start: z.number().int().nonnegative(), end: z.number().int().nonnegative() })
    .refine(range => range.end >= range.start, 'Read range end must follow its start.').nullable(),
  truncated: z.boolean(), availability: z.enum(['readable', 'metadata-only', 'unavailable']),
  retention: z.enum(['source', 'retained', 'observed']), recordedAt: id,
  /** Successful exact-version capture; original read-time availability and retention remain unchanged. */
  capture: z.object({ versionId: id, availability: z.literal('readable'), retention: z.enum(['source', 'retained']) }).optional(),
})
/** Immutable successful producer read, independent of declared inputs and reviewer observations. */
export type TaskEvidenceReadRecord = z.infer<typeof taskEvidenceReadRecord>
/** Identified successful producer read; availability describes the observed source version. */
export type TaskEvidenceRead = TaskEvidenceReadRecord & { readonly id: TaskEvidenceReadId }
/** Trusted after-success hook metadata; the ledger requires the returned version to be pinned. */
export type TaskEvidenceReadRequest = Omit<TaskEvidenceReadRecord, 'recordedAt' | 'reference'> & { readonly reference: DataReference }

/**
 * Check whether observed content has an exact durable source or successful capture.
 * @param read - original successful read metadata and optional verified capture result.
 * @param observations - other immutable reads that can establish retention of the same exact source version.
 * @returns whether the observed version has readable retained bytes without upgrading its original metadata.
 */
export function taskEvidenceReadDurable(read: TaskEvidenceReadRecord, observations: readonly TaskEvidenceReadRecord[] = []): boolean {
  return read.availability === 'readable' && read.retention !== 'observed'
    || read.capture?.availability === 'readable' && read.capture.versionId === read.reference.selection.versionId
    || observations.some(other => taskEvidenceReadDurable(other) && other.digest === read.digest
      && other.reference.selection.versionId === read.reference.selection.versionId
      && other.reference.target.sourceKind === read.reference.target.sourceKind
      && other.reference.target.scopeId === read.reference.target.scopeId
      && other.reference.target.objectId === read.reference.target.objectId)
}
