/**
 * Stored form of thread freezes: the record schema of the `thread_freezes` table.
 * @module @moonweaveai/cantilune-experimental-resident/src/controls-schema
 */

import { z } from 'zod'
import { SessionId } from '@moonweaveai/cantilune-session'
import type { ThreadFreezeRecord } from './controls-types.ts'
import { ResidentId, TopicKey } from './types.ts'

/** Stored freeze record; the table key is its `sessionId`. */
export const threadFreezeSchema: z.ZodType<ThreadFreezeRecord> = z.object({
  sessionId: z.string().min(1).transform(value => SessionId(value)),
  residentId: z.string().min(1).transform(value => ResidentId(value)),
  topicKey: z.string().min(1).transform(value => TopicKey(value)),
  reason: z.string().min(1),
  frozenAt: z.number().int().nonnegative(),
  incidentId: z.string().min(1).optional(),
})
