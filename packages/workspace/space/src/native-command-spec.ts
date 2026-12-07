/** Browser-safe durable native-command records and request types. @module dsh-space/native-command-spec */

import { z } from 'zod'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'

/** Pending commands retain uncertain outcomes and are never automatically executed again. */
const commandIdentity = { spaceId: z.string().min(1), actorId: z.string().min(1), operation: z.string().min(1),
  requestId: z.string().min(1), digest: z.string().min(1), createdAt: z.string() }

/** A committed receipt retains its result; an unresolved reservation never claims a result. */
export const nativeCommandRecord = z.discriminatedUnion('state', [
  z.object({ ...commandIdentity, state: z.literal('pending'), result: z.null(), committedAt: z.null() }),
  z.object({ ...commandIdentity, state: z.literal('committed'), result: z.json(), committedAt: z.string() }),
])

/** Stored native-command identity and result. */
export type NativeCommandRecord = z.infer<typeof nativeCommandRecord>

/** One trusted application command; identity and scope are supplied by its execution context. */
export interface NativeCommandRequest {
  readonly spaceId: string
  readonly actorId: string
  readonly operation: string
  readonly requestId: string
  readonly input: JsonValue
}
