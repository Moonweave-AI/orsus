/**
 * Durable Zod schemas and storage domain specification for the `egress_policy` domain
 * (table `egress_policies`, version 1).
 * @module @moonweaveai/cantilune-experimental-environment-egress/schema
 */

import { EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'
import { defineDomain, domainTable, type Domain, type DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { z } from 'zod'
import type { EgressPolicyRecord } from './types.ts'

const nonEmptyString = z.string().min(1)
const epochMs = z.number().int().nonnegative()
const positiveInt = z.number().int().positive()
const environmentIdSchema = nonEmptyString.transform(value => EnvironmentId(value))

/** Durable schema for one row in the `egress_policies` table. */
export const egressPolicyRecordSchema: z.ZodType<EgressPolicyRecord> = z.object({
  environmentId: environmentIdSchema,
  agentId: nonEmptyString,
  posture: z.enum(['balanced', 'strict', 'disabled']),
  allow: z.array(nonEmptyString),
  deny: z.array(nonEmptyString),
  allowedWriteDomains: z.array(nonEmptyString),
  grantedServices: z.array(nonEmptyString),
  revision: positiveInt,
  updatedAt: epochMs,
})

/** Storage domain specification for `egress_policy`. Version 1. */
export const egressPolicyDomainSpec = defineDomain({
  name: 'egress_policy',
  version: 1,
  tables: {
    egress_policies: domainTable<EnvironmentId, EgressPolicyRecord>(egressPolicyRecordSchema),
  },
})

/** Opened handle of the `egress_policy` storage domain. */
export type EgressPolicyDomain = Domain<typeof egressPolicyDomainSpec>

/**
 * Open the `egress_policy` storage domain.
 * @param facility - mounted storage domain facility (`ctx.storageDomain`).
 * @returns the opened typed domain handle.
 */
export function openEgressPolicyDomain(facility: DomainFacility): Promise<EgressPolicyDomain> {
  return facility.open(egressPolicyDomainSpec)
}
