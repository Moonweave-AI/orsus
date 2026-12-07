/**
 * Storage domain of persistent autonomy caps.
 * @module @moonweaveai/cantilune-experimental-autonomy/caps-schema
 */

import { z } from 'zod'
import { SessionId } from '@moonweaveai/cantilune-session'
import { defineDomain, domainTable, type DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { allowanceSchema } from './allowance-schema.ts'
import type { AllowanceId, AllowanceRecord } from './allowance-types.ts'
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

/**
 * The `autonomy_cap` domain: `autonomy_caps` keyed by resident id, and `autonomy_allowances` keyed by allowance id.
 * The domain keeps its name because version 1 data lives under it.
 */
export const autonomyCapDomainSpec = defineDomain({
  name: 'autonomy_cap',
  version: 2,
  tables: {
    autonomy_caps: domainTable<ResidentId, AutonomyCapRecord>(autonomyCapSchema),
    autonomy_allowances: domainTable<AllowanceId, AllowanceRecord>(allowanceSchema),
  },
})

/** Version 2 adds the empty `autonomy_allowances` table and keeps every stored cap. */
export const autonomyCapDomainMigration = {
  fromVersion: 1,
  prepare: () => [],
} satisfies NonNullable<Parameters<DomainFacility['open']>[1]>
