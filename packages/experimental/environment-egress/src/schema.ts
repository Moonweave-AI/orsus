/**
 * Durable Zod schemas and storage domain specification for the `egress_policy` domain
 * (table `egress_policies`, version 1).
 * @module @moonweaveai/orsus-experimental-environment-egress/schema
 */

import { EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import { defineDomain, domainTable, type Domain, type DomainFacility } from '@moonweaveai/orsus-storage-domain'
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

/** The person's permission for this PC to use a VPN's stand-in addresses. */
export interface EgressVpnConsentRecord {
  /** Whether it is allowed; `false` once withdrawn. */
  readonly allowed: boolean
  /** Epoch milliseconds of the person's last choice. */
  readonly updatedAt: number
}

/** Storage domain specification for `egress_host`, settings of this PC rather than of one environment. Version 1. */
export const egressHostDomainSpec = defineDomain({
  name: 'egress_host',
  version: 1,
  tables: {
    egress_vpn_consent: domainTable<string, EgressVpnConsentRecord>(z.object({ allowed: z.boolean(), updatedAt: epochMs })),
  },
})

/** Opened handle of the `egress_host` storage domain. */
export type EgressHostDomain = Domain<typeof egressHostDomainSpec>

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

/**
 * Open the `egress_host` storage domain.
 * @param facility - mounted storage domain facility (`ctx.storageDomain`).
 * @returns the opened typed domain handle.
 */
export function openEgressHostDomain(facility: DomainFacility): Promise<EgressHostDomain> {
  return facility.open(egressHostDomainSpec)
}
