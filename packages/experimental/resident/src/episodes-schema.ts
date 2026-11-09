/** Durable extraction admission and model attempt records. */

import { ExtractionId } from '@moonweaveai/dsh-experimental-memory'
import { MessageId } from '@moonweaveai/dsh-llm'
import { SessionId, SessionSeq } from '@moonweaveai/dsh-session'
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
}
const attempt = {
  maintenance: session,
  message: z.string().min(1).transform(MessageId),
  limits: z.strictObject({
    excerptMaxChars: z.number().int().min(64),
    maxFacts: z.number().int().positive(),
    maxCommitments: z.number().int().positive(),
  }),
}

/** Stored job states. Failed or unknown attempts are retained for inspection and never automatically rerun. */
export const extractionJobSchema = z.discriminatedUnion('state', [
  z.strictObject({ ...source, state: z.literal('queued') }),
  z.strictObject({ ...source, ...attempt, state: z.literal('attempted') }),
  z.strictObject({ ...source, ...attempt, result: sequence, state: z.literal('complete') }),
  z.strictObject({
    ...source, ...attempt, result: sequence.optional(),
    state: z.literal('failed'), code: z.enum(['invalid-output', 'unknown-outcome', 'commit-refused']),
  }),
])

/** A persisted episode extraction job. */
export type ExtractionJob = z.infer<typeof extractionJobSchema>
