/** Durable extraction admission and model attempt records. */

import { ExtractionId } from '@moonweaveai/orsus-experimental-memory'
import { MessageId } from '@moonweaveai/orsus-llm'
import { SessionId, SessionSeq } from '@moonweaveai/orsus-session'
import { z } from 'zod'
import { ResidentId } from './types.ts'

const session = z.string().min(1).transform(SessionId)
const sequence = z.number().int().nonnegative().transform(SessionSeq)
const source = {
  id: z.string().min(1).transform(ExtractionId),
  resident: z.string().min(1).transform(ResidentId),
  session,
  from: sequence,
  to: sequence,
  omitted: z.boolean(),
  sourceEvidence: z.literal(true).optional(),
  limits: z.strictObject({
    excerptMaxChars: z.number().int().min(128),
    maxFacts: z.number().int().positive(),
    maxCommitments: z.number().int().positive(),
  }),
}
const attempt = {
  maintenance: session,
  message: z.string().min(1).transform(MessageId),
}

/** Stored job states. Failed or unknown attempts are retained for inspection and never automatically rerun. */
export const extractionJobSchema = z.union([
  z.strictObject({ ...source, state: z.literal('queued') }),
  z.strictObject({ ...source, ...attempt, state: z.literal('attempted') }),
  z.strictObject({ ...source, ...attempt, result: sequence, state: z.literal('complete') }),
  z.strictObject({
    ...source, ...attempt, result: sequence.optional(),
    state: z.literal('failed'), code: z.enum(['invalid-output', 'unknown-outcome', 'commit-refused', 'source-unavailable']),
  }),
  z.strictObject({ ...source, state: z.literal('failed'), code: z.enum(['source-unavailable', 'maintenance-unavailable']) }),
]).refine(job => job.from <= job.to, { message: 'The extraction source range is reversed.' })

/** A persisted episode extraction job. */
export type ExtractionJob = z.infer<typeof extractionJobSchema>
