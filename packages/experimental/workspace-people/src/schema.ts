/**
 * Durable rows of the people kinds: one revision counter per entity whose owner keeps no revision of its own, and the
 * invitation of each member invited through `inviteMember`.
 * @module @moonweaveai/dsh-experimental-workspace-people/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/dsh-storage-domain'

/** Revision counter of one entity, keyed `<kind>:<id>`. It rises by one with every action of this package. */
export const revSchema = z.object({ rev: z.number().int().positive() })

/** Stored value of {@link revSchema}. */
export type RevRecord = z.infer<typeof revSchema>

/** Invitation of a member the Space registry already holds: invited until the member accepts it. */
export const invitationSchema = z.object({
  principalId: z.string().min(1),
  email: z.string().min(1),
  state: z.enum(['invited', 'accepted']),
  invitedBy: z.string().min(1),
  invitedAt: z.number().int().nonnegative(),
  acceptedAt: z.number().int().nonnegative().optional(),
})

/** Stored value of {@link invitationSchema}. */
export type InvitationRecord = z.infer<typeof invitationSchema>

/** Storage domain of the people kinds. */
export const peopleDomainSpec = defineDomain({
  name: 'workspace_people',
  version: 1,
  tables: {
    rev: domainTable<string, RevRecord>(revSchema),
    invitation: domainTable<string, InvitationRecord>(invitationSchema),
  },
})
