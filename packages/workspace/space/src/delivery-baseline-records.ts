/** Immutable delivery evidence and separately selected candidate and accepted versions. */
import { z } from 'zod'
import { brandString, type Branded } from '@moonweaveai/cantilune-brand'
import { TaskEvidenceCandidateId } from './task-candidate.ts'

/** Identity of one exact project delivery evidence version. */
export type DeliveryBaselineId = Branded<'DeliveryBaselineId'>
/** Identity of one immutable independently accepted delivery. */
export type DeliveryAcceptanceId = Branded<'DeliveryAcceptanceId'>
/**
 * Brand a delivery evidence identity admitted by its owning ledger.
 * @param value - canonical evidence digest.
 * @returns nominal delivery evidence identity.
 */
export const DeliveryBaselineId = brandString<DeliveryBaselineId>
/**
 * Brand a delivery acceptance identity admitted by its owning ledger.
 * @param value - canonical independent completion digest.
 * @returns nominal delivery acceptance identity.
 */
export const DeliveryAcceptanceId = brandString<DeliveryAcceptanceId>
const id = z.string().min(1)
const pin = z.object({ pageId: id, revisionId: id })

/** Exact task requirements, independent decisions, outputs, and original and reviewed input versions. */
export const deliveryBaselineTask = z.object({ taskId: id, requirementDigest: id, runId: id, decisionId: id,
  /** Exact business evidence selection; absent only on retained legacy baselines. */
  candidateId: id.transform(TaskEvidenceCandidateId).optional(),
  outputs: z.array(pin.extend({ digest: z.string().nullable() })),
  originalInputs: z.array(pin), reviewedInputs: z.array(pin),
})
/** Immutable evidence version; creation time does not participate in its content identity. */
export const deliveryBaselineRecord = z.object({ projectId: id, spaceId: id, planVersion: z.number().int().positive(),
  planDigest: id, businessTaskIds: z.array(id), tasks: z.array(deliveryBaselineTask), createdAt: id,
})
/** Independent final delivery decision attached to an immutable project evidence version. */
export const deliveryAcceptanceRecord = z.object({ projectId: id, spaceId: id,
  baselineId: id.transform(DeliveryBaselineId), deliveryTaskId: id, deliveryRunId: id, deliveryDecisionId: id,
  outputs: z.array(pin.extend({ digest: z.string().nullable() })), acceptedAt: id,
})
/** Candidate selection and accepted delivery selection advance independently; prior receipts remain retained. */
export const projectDeliveryRefs = z.object({
  candidateBaselineId: id.transform(DeliveryBaselineId).nullable(),
  acceptedDeliveryId: id.transform(DeliveryAcceptanceId).nullable(), revision: z.number().int().positive(),
})
/** Retained immutable business evidence version. */
export type DeliveryBaselineRecord = z.infer<typeof deliveryBaselineRecord>
/** Retained immutable independently accepted final delivery. */
export type DeliveryAcceptanceRecord = z.infer<typeof deliveryAcceptanceRecord>
/** Current candidate and historical accepted delivery identities. */
export type ProjectDeliveryRefs = z.infer<typeof projectDeliveryRefs>
