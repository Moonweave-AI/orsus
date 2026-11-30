/**
 * Durable rows of the people kinds: one revision counter per entity whose owner keeps no revision of its own.
 * @module @moonweaveai/dsh-experimental-workspace-people/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/dsh-storage-domain'

/** Revision counter of one entity, keyed `<kind>:<id>`. It rises by one with every action of this package. */
export const revSchema = z.object({ rev: z.number().int().positive() })

/** Stored value of {@link revSchema}. */
export type RevRecord = z.infer<typeof revSchema>

/** Storage domain of the people kinds. */
export const peopleDomainSpec = defineDomain({
  name: 'workspace_people',
  version: 1,
  tables: {
    rev: domainTable<string, RevRecord>(revSchema),
  },
})
