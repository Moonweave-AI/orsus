/** Atomic migrations of the Resident storage domain. */

import { z } from 'zod'
import { SessionId } from '@moonweaveai/cantilune-session'
import { StorageError } from '@moonweaveai/cantilune-storage'
import type { Domain, DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { validateResidentStore } from './integrity.ts'
import { legacyCharterRevisionTableSchema, residentDomainSpec, residentRecordSchema } from './schema.ts'
import { residentThreadRecordSchema } from './threads-schema.ts'
import { ResidentId } from './types.ts'

const residentsSchema = z.record(z.string(), residentRecordSchema)
const threadsSchema = z.record(z.string(), residentThreadRecordSchema)

type Migration = NonNullable<Parameters<DomainFacility['open']>[1]>
type Snapshot = Parameters<Migration['prepare']>[0]
type Mutation = ReturnType<Migration['prepare']>[number]

const revisionsSchema = z.record(z.string(), residentDomainSpec.tables.charter_revisions.valueSchema)

function validatePredecessor(
  snapshot: Snapshot,
  revisions: Parameters<typeof validateResidentStore>[1],
): void {
  const residents = new Map(Object.entries(residentsSchema.parse(snapshot.tables['residents']))
    .map(([key, record]) => [ResidentId(key), record]))
  const threads = new Map(Object.entries(threadsSchema.parse(snapshot.tables['resident_thread']))
    .map(([key, record]) => [SessionId(key), record]))
  validateResidentStore(residents, revisions, threads)
}

/**
 * Move `probation` and `dormant` residents to `active`. A resident with an admission freeze or an
 * offboarding fence keeps its stored state; neither freeze table changes.
 */
function lifecycleMutations(snapshot: Snapshot): Mutation[] {
  const frozen = snapshot.tables['admission_freezes'] ?? {}
  const fenced = snapshot.tables['offboarding_admission_fences'] ?? {}
  return Object.entries(residentsSchema.parse(snapshot.tables['residents']))
    .filter(([key, record]) => (record.state === 'probation' || record.state === 'dormant')
      && !Object.hasOwn(frozen, key) && !Object.hasOwn(fenced, key))
    .map(([key, record]) => ({ operation: 'put', table: 'residents', key, value: { ...record, state: 'active' } }))
}

/** Mark legacy revisions applied while retaining their keys, approval, and recorded timestamps. */
export const residentCharterMigration = {
  fromVersion: 1,
  prepare(snapshot) {
    const revisions = new Map(Object.entries(legacyCharterRevisionTableSchema.parse(snapshot.tables['charter_revisions'])))
    validatePredecessor(snapshot, revisions)
    return [
      ...[...revisions].map(([key, value]): Mutation => ({ operation: 'put', table: 'charter_revisions', key, value })),
      ...lifecycleMutations(snapshot),
    ]
  },
} satisfies Migration

/**
 * Upgrade v2, v3, v4, or v5 storage. Charter revisions stay as stored: an absent `role`, `pluginPermissions`,
 * `environment`, or `heartbeat` keeps its meaning under the current schema. Version 5 exists so that a binary without
 * the charter `environment` section, and version 6 so that a binary without the `heartbeat` section, refuses the store
 * instead of stripping the section on its next amendment.
 */
function lifecycleMigration(fromVersion: 2 | 3 | 4 | 5): Migration {
  return {
    fromVersion,
    prepare(snapshot) {
      const revisions = new Map(Object.entries(revisionsSchema.parse(snapshot.tables['charter_revisions'])))
      validatePredecessor(snapshot, revisions)
      return lifecycleMutations(snapshot)
    },
  }
}

/**
 * Open current Resident storage or upgrade its exact v1, v2, v3, v4, or v5 predecessor.
 * @param facility - configured Resident storage owner.
 * @returns the open current domain, after any migration is committed.
 */
export async function openResidentDomain(facility: DomainFacility): Promise<Domain<typeof residentDomainSpec>> {
  for (const migration of [lifecycleMigration(5), lifecycleMigration(4), lifecycleMigration(3), lifecycleMigration(2)]) {
    try {
      return await facility.open(residentDomainSpec, migration)
    } catch (error) {
      if (!(error instanceof StorageError) || error.code !== 'version-mismatch') throw error
    }
  }
  return facility.open(residentDomainSpec, residentCharterMigration)
}
