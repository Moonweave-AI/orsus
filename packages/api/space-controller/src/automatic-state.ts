/** Portable durable progress for automatic review and project verification. */
import { z } from 'zod'
import { brandString, type Branded } from '@moonweaveai/cantilune-brand'

/** Exact owner of an unsuccessful independent review; null means no recorded failure. */
export const nativeReviewFailureCode = z.enum([
  'missing_decision', 'provider_error', 'decision_rejected', 'decision_failed', 'admission', 'interrupted',
])
/** Portable classification of an independent review failure. */
export type NativeReviewFailureCode = z.infer<typeof nativeReviewFailureCode>

/** Durable automatic admission progress; pending never implies independent approval. */
export const automaticReviewRecord = z.object({
  spaceId: z.string(), taskId: z.string(), sourceRunId: z.string(),
  phase: z.enum(['pending', 'admitting', 'reviewing', 'settled', 'project_owned']),
  reason: z.string().nullable(), reviewerAgentId: z.string().nullable(),
  reviewId: z.string().transform(brandString<Branded<'NativeReviewId'>>).nullable(),
  attemptedReviewerIds: z.array(z.string()), updatedAt: z.string(),
})
/** Read-only progress of automatic independent review for one submitted attempt. */
export type NativeAutoReviewState = z.infer<typeof automaticReviewRecord>

/** Persisted admission facts; a pending state never implies milestone acceptance. */
export const automaticVerificationRecord = z.object({
  spaceId: z.string(), projectId: z.string(), planVersion: z.number().int().positive().nullable(),
  phase: z.enum(['pending', 'admitting', 'active', 'settled', 'completed']), reason: z.string().nullable(),
  projectRunId: z.string().transform(brandString<Branded<'ProjectRunId'>>).nullable(), sourceDigest: z.string().nullable(), updatedAt: z.string(),
})
/** Read-only automatic verification progress for one logical project. */
export type NativeAutoVerificationState = z.infer<typeof automaticVerificationRecord>
