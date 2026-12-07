/** Immutable task evidence selections, independent of mutable working-page heads. @module dsh-space/task-candidate */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { brandString, type Branded } from '@moonweaveai/cantilune-brand'
import { currentRunArtifacts, runArtifactRecord } from './run-resources.ts'
import { TaskEvidenceReadId } from './task-evidence-read.ts'

/** Identity of one immutable task evidence selection. */
export type TaskEvidenceCandidateId = Branded<'TaskEvidenceCandidateId'>
/**
 * Brand an evidence identity admitted by the Space ledger.
 * @param value - canonical evidence digest.
 * @returns nominal task evidence identity.
 */
export const TaskEvidenceCandidateId = brandString<TaskEvidenceCandidateId>
const id = z.string().min(1)

/** Exact retained input; absence of an upstream binding freezes this revision. */
export const taskEvidenceInputPin = z.object({ pageId: id, revisionId: id,
  role: z.enum(['source', 'project-context']).optional(),
  anchor: z.object({ start: z.number().int().nonnegative(), end: z.number().int().nonnegative(),
    unit: id, blockId: id.optional() }).nullable().default(null),
})

/** Explicit dependency on an accepted producer artifact, rather than its page's working head or decision identity. */
export const taskEvidenceInputBinding = z.object({ kind: z.literal('task-output'), producerTaskId: id,
  pageId: id, revisionId: id, digest: z.string().nullable(), mediaType: z.string(),
})
/** Exact upstream accepted-output contribution followed by a task. */
export type TaskEvidenceInputBinding = z.infer<typeof taskEvidenceInputBinding>

/** Immutable selected versions, requirements, upstream bindings and producer read identities; selection alone grants no approval. */
export const taskEvidenceCandidateRecord = z.object({ taskId: id, runId: id,
  artifacts: z.array(runArtifactRecord), inputPins: z.array(taskEvidenceInputPin),
  inputBindings: z.array(taskEvidenceInputBinding).optional(), requirementDigest: id, createdAt: id,
  /** Producer reads frozen at submission; absence records no observed-read association. */
  observedReadIds: z.array(id.transform(TaskEvidenceReadId)).optional(),
})
/** Retained task evidence without its content-addressed identity. */
export type TaskEvidenceCandidateRecord = z.infer<typeof taskEvidenceCandidateRecord>
/** Identified immutable evidence, read without resolving working heads. */
export type TaskEvidenceCandidate = TaskEvidenceCandidateRecord & { readonly id: TaskEvidenceCandidateId }

/** Explicit replacement evidence and compare-and-set identity; omitted evidence retains the run's submitted versions. */
export interface TaskEvidenceCandidateSelection {
  readonly expectedCandidateId: TaskEvidenceCandidateId | null
  readonly artifacts?: readonly TaskEvidenceCandidateRecord['artifacts'][number][]
  readonly inputPins?: readonly { readonly pageId: string; readonly revisionId: string }[]
  readonly inputBindings?: readonly TaskEvidenceInputBinding[]
}

/** Exact historical selector checked before adopting a rich independent receipt. */
export interface TaskEvidenceCandidateAdoption {
  readonly expectedCandidateId: TaskEvidenceCandidateId | null
  readonly expectedAcceptanceDecisionId: string
}

/**
 * Identify the durable schema's exact evidence independently of creation time and object property insertion order.
 * @param evidence - retained task, attempt, selected outputs, inputs, and requirements.
 * @param createdAt - first publication time; an existing record retains its original time.
 * @returns canonical immutable evidence and identity.
 */
export function makeTaskEvidenceCandidate(evidence: Omit<TaskEvidenceCandidateRecord, 'createdAt'>, createdAt: string): TaskEvidenceCandidate {
  const normalized = taskEvidenceCandidateRecord.parse({ taskId: evidence.taskId, runId: evidence.runId,
    requirementDigest: evidence.requirementDigest, createdAt,
    inputPins: evidence.inputPins, artifacts: currentRunArtifacts(evidence.artifacts).sort((a, b) => a.pageId.localeCompare(b.pageId)),
    ...((evidence.observedReadIds?.length ?? 0) === 0 ? {} : { observedReadIds: [...evidence.observedReadIds ?? []].sort() }),
    inputBindings: [...evidence.inputBindings ?? []]
      .sort((a, b) => a.producerTaskId.localeCompare(b.producerTaskId) || a.pageId.localeCompare(b.pageId)
        || a.revisionId.localeCompare(b.revisionId)) })
  const { createdAt: _createdAt, ...record } = normalized
  const serialized = JSON.stringify(record, (_key, value: unknown) => value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value)
  return structuredClone({ id: TaskEvidenceCandidateId(createHash('sha256').update(serialized).digest('hex')), ...record, createdAt })
}
