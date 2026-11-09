/** Atomic migration of the resident domain to independently keyed charter proposals. */

import { z } from 'zod'
import { SessionId } from '@moonweaveai/dsh-session'
import type { DomainFacility } from '@moonweaveai/dsh-storage-domain'
import { validateResidentStore } from './integrity.ts'
import { legacyCharterRevisionTableSchema, residentRecordSchema } from './schema.ts'
import { residentThreadRecordSchema } from './threads-schema.ts'
import { ResidentId } from './types.ts'

const residentsSchema = z.record(z.string(), residentRecordSchema)
const threadsSchema = z.record(z.string(), residentThreadRecordSchema)

/** Mark legacy revisions applied while retaining their keys, approval, and recorded timestamps. */
export const residentCharterMigration = {
  fromVersion: 1,
  prepare(snapshot) {
    const residents = new Map(Object.entries(residentsSchema.parse(snapshot.tables['residents']))
      .map(([key, record]) => [ResidentId(key), record]))
    const revisions = new Map(Object.entries(legacyCharterRevisionTableSchema.parse(snapshot.tables['charter_revisions'])))
    const threads = new Map(Object.entries(threadsSchema.parse(snapshot.tables['resident_thread']))
      .map(([key, record]) => [SessionId(key), record]))
    validateResidentStore(residents, revisions, threads)
    return [...revisions].map(([key, value]) => ({ operation: 'put', table: 'charter_revisions', key, value }))
  },
} satisfies NonNullable<Parameters<DomainFacility['open']>[1]>
