/**
 * Durable Zod schemas and storage domain specification for the `environment` domain
 * (tables `environments`, `environment_leases`, and `environment_snapshots`).
 * @module @moonweaveai/orsus-experimental-environment/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable, type Domain, type DomainFacility } from '@moonweaveai/orsus-storage-domain'
import {
  ENVIRONMENT_STATES,
  EnvironmentId,
  EnvironmentLeaseId,
  EnvironmentSnapshotId,
  ImageRef,
  isDigestPinnedImageRef,
  isValidVolumeName,
  volumeMountPathProblem,
  type EnvironmentState,
} from './ids.ts'
import type {
  EgressPolicyRef,
  EnvironmentActor,
  EnvironmentIsolation,
  EnvironmentLeaseHolder,
  EnvironmentLeaseRecord,
  EnvironmentOwner,
  EnvironmentRecord,
  EnvironmentResources,
  EnvironmentSnapshotRecord,
  EnvironmentVolumeSpec,
} from './types.ts'

const epochMs = z.number().int().nonnegative()
const positiveInt = z.number().int().positive()
const nonEmptyString = z.string().min(1)

const environmentIdSchema = nonEmptyString.transform(value => EnvironmentId(value))
const leaseIdSchema = nonEmptyString.transform(value => EnvironmentLeaseId(value))
const snapshotIdSchema = nonEmptyString.transform(value => EnvironmentSnapshotId(value))
const imageRefSchema = nonEmptyString
  .refine(value => isDigestPinnedImageRef(value), 'image reference must be pinned by digest')
  .transform(value => ImageRef(value))

const isolationSchema: z.ZodType<EnvironmentIsolation> = z.enum(['same-world', 'container', 'vm', 'remote'])
const stateSchema: z.ZodType<EnvironmentState> = z.enum(ENVIRONMENT_STATES)

/** Durable schema for {@link EnvironmentOwner}. */
export const environmentOwnerSchema: z.ZodType<EnvironmentOwner> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('resident'), id: nonEmptyString }),
  z.object({ kind: z.literal('session'), id: nonEmptyString }),
  z.object({ kind: z.literal('project'), id: nonEmptyString }),
  z.object({ kind: z.literal('human'), id: nonEmptyString }),
  z.object({ kind: z.literal('ssh-profile'), id: nonEmptyString }),
])

/** Durable schema for {@link EnvironmentActor}. */
export const environmentActorSchema: z.ZodType<EnvironmentActor> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human'), id: nonEmptyString }),
  z.object({ kind: z.literal('resident'), id: nonEmptyString }),
  z.object({ kind: z.literal('system'), id: nonEmptyString }),
])

/** Durable schema for {@link EnvironmentVolumeSpec}. */
export const environmentVolumeSchema: z.ZodType<EnvironmentVolumeSpec> = z.object({
  name: nonEmptyString.refine(isValidVolumeName, 'volume name must be letters, digits, \'_\', \'.\', or \'-\' and start with a letter or digit'),
  mountPath: z.string().refine(path => volumeMountPathProblem(path) === undefined, 'volume mountPath must be a normalized absolute path outside helper-reserved directories'),
  readOnly: z.boolean(),
  scope: z.enum(['environment', 'owner']).optional(),
})

/** Durable schema for {@link EgressPolicyRef}. */
export const egressPolicyRefSchema: z.ZodType<EgressPolicyRef> = z.object({
  posture: z.enum(['balanced', 'strict', 'disabled']),
  policyId: nonEmptyString.optional(),
  allow: z.array(nonEmptyString).optional(),
  deny: z.array(nonEmptyString).optional(),
})

/** Durable schema for {@link EnvironmentResources}. */
export const environmentResourcesSchema: z.ZodType<EnvironmentResources> = z.object({
  cpus: z.number().positive(),
  memoryMiB: positiveInt,
  gpus: z.number().int().nonnegative(),
})

/** Durable schema for one row in the `environments` table. */
export const environmentRecordSchema: z.ZodType<EnvironmentRecord> = z.object({
  id: environmentIdSchema,
  owner: environmentOwnerSchema,
  provider: nonEmptyString,
  providerInstanceId: nonEmptyString.optional(),
  isolation: isolationSchema,
  image: imageRefSchema,
  workspacePath: nonEmptyString.optional(),
  volumes: z.array(environmentVolumeSchema),
  network: egressPolicyRefSchema,
  resources: environmentResourcesSchema,
  state: stateSchema,
  revision: positiveInt,
  createdAt: epochMs,
  lastLeaseAt: epochMs.optional(),
  suspendedAt: epochMs.optional(),
  hold: z.object({ by: nonEmptyString, reason: nonEmptyString, at: epochMs }).optional(),
  idleSuspendMinutes: positiveInt,
  destroyAfterDays: positiveInt,
  guiIdleStopMinutes: positiveInt,
  createdBy: environmentActorSchema,
  failureReason: nonEmptyString.optional(),
  destroyedAt: epochMs.optional(),
  destroyedBy: environmentActorSchema.optional(),
})

const leaseHolderSchema: z.ZodType<EnvironmentLeaseHolder> = z.object({
  id: nonEmptyString,
  kind: z.enum(['session', 'resident', 'job', 'human', 'system']),
  priority: z.enum(['work', 'heartbeat']),
  ttlMs: positiveInt.optional(),
})

/** Durable schema for one row in the `environment_leases` table. */
export const environmentLeaseRecordSchema: z.ZodType<EnvironmentLeaseRecord> = z.object({
  id: leaseIdSchema,
  environmentId: environmentIdSchema,
  holder: leaseHolderSchema,
  acquiredAt: epochMs,
  releasedAt: epochMs.optional(),
  state: z.enum(['active', 'released', 'expired']),
})

/** Durable schema for one row in the `environment_snapshots` table. */
export const environmentSnapshotRecordSchema: z.ZodType<EnvironmentSnapshotRecord> = z.object({
  id: snapshotIdSchema,
  environmentId: environmentIdSchema,
  label: nonEmptyString,
  providerSnapshotRef: nonEmptyString,
  createdAt: epochMs,
  createdBy: environmentActorSchema,
})

/** Storage domain specification for `environment`. Version 1. */
export const environmentDomainSpec = defineDomain({
  name: 'environment',
  version: 1,
  tables: {
    environments: domainTable<EnvironmentId, EnvironmentRecord>(environmentRecordSchema),
    environment_leases: domainTable<EnvironmentLeaseId, EnvironmentLeaseRecord>(environmentLeaseRecordSchema),
    environment_snapshots: domainTable<EnvironmentSnapshotId, EnvironmentSnapshotRecord>(environmentSnapshotRecordSchema),
  },
})

/** Opened handle of the `environment` storage domain. */
export type EnvironmentDomain = Domain<typeof environmentDomainSpec>

/**
 * Open the `environment` storage domain.
 * @param facility - mounted storage domain facility (`ctx.storageDomain`).
 * @returns the opened typed domain handle.
 */
export function openEnvironmentDomain(facility: DomainFacility): Promise<EnvironmentDomain> {
  return facility.open(environmentDomainSpec)
}
