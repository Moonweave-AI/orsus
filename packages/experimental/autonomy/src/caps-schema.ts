/**
 * Storage domain of persistent autonomy caps.
 * @module @moonweaveai/dsh-experimental-autonomy/caps-schema
 */

import { z } from 'zod'
import { SessionId } from '@moonweaveai/dsh-session'
import { defineDomain, domainTable } from '@moonweaveai/dsh-storage-domain'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { AutonomyCapRecord } from './caps-types.ts'

/** Validation schema of a stored cap. */
export const autonomyCapSchema: z.ZodType<AutonomyCapRecord> = z.object({
  residentId: z.string().min(1).transform(value => ResidentId(value)),
  level: z.literal(1),
  reason: z.string().min(1),
  cappedAt: z.number().int().nonnegative(),
  observedSession: z.string().min(1).transform(value => SessionId(value)),
  incidentId: z.string().min(1).optional(),
})

/** The `autonomy_cap` domain: `autonomy_caps` keyed by resident id. */
export const autonomyCapDomainSpec = defineDomain({
  name: 'autonomy_cap',
  version: 1,
  tables: {
    autonomy_caps: domainTable<ResidentId, AutonomyCapRecord>(autonomyCapSchema),
  },
})
