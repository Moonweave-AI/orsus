/** Atomic migrations of the Resident storage domain. */

import { z } from 'zod'
import { SessionId } from '@moonweaveai/dsh-session'
import { StorageError } from '@moonweaveai/dsh-storage'
import type { Domain, DomainFacility } from '@moonweaveai/dsh-storage-domain'
import { validateResidentStore } from './integrity.ts'
import { legacyCharterRevisionTableSchema, residentDomainSpec, residentRecordSchema } from './schema.ts'
import { residentThreadRecordSchema } from './threads-schema.ts'
import { ResidentId } from './types.ts'

const residentsSchema = z.record(z.string(), residentRecordSchema)
const threadsSchema = z.record(z.string(), residentThreadRecordSchema)

type Migration = NonNullable<Parameters<DomainFacility['open']>[1]>

const revisionsSchema = z.record(z.string(), residentDomainSpec.tables.charter_revisions.valueSchema)

function validatePredecessor(
  snapshot: Parameters<Migration['prepare']>[0],
  revisions: Parameters<typeof validateResidentStore>[1],
): void {
  const residents = new Map(Object.entries(residentsSchema.parse(snapshot.tables['residents']))
    .map(([key, record]) => [ResidentId(key), record]))
  const threads = new Map(Object.entries(threadsSchema.parse(snapshot.tables['resident_thread']))
    .map(([key, record]) => [SessionId(key), record]))
  validateResidentStore(residents, revisions, threads)
}

/** Mark legacy revisions applied while retaining their keys, approval, and recorded timestamps. */
export const residentCharterMigration = {
  fromVersion: 1,
  prepare(snapshot) {
    const revisions = new Map(Object.entries(legacyCharterRevisionTableSchema.parse(snapshot.tables['charter_revisions'])))
    validatePredecessor(snapshot, revisions)
    return [...revisions].map(([key, value]) => ({ operation: 'put', table: 'charter_revisions', key, value }))
  },
} satisfies Migration

const admissionFenceMigration = {
  fromVersion: 2,
  prepare(snapshot) {
    const revisions = new Map(Object.entries(revisionsSchema.parse(snapshot.tables['charter_revisions'])))
    validatePredecessor(snapshot, revisions)
    return []
  },
} satisfies Migration

/**
 * Open current Resident storage or upgrade its exact v1 or v2 predecessor.
 * @param facility - configured Resident storage owner.
 * @returns the open current domain, after any migration is committed.
 */
export async function openResidentDomain(facility: DomainFacility): Promise<Domain<typeof residentDomainSpec>> {
  try {
    return await facility.open(residentDomainSpec, admissionFenceMigration)
  } catch (error) {
    if (!(error instanceof StorageError) || error.code !== 'version-mismatch') throw error
    return facility.open(residentDomainSpec, residentCharterMigration)
  }
}
