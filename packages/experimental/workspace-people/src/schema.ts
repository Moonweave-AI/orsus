/**
 * Durable rows of the people kinds: one revision counter per entity whose owner keeps no revision of its own, the
 * invitation of each member invited through `inviteMember`, and the profile fields of a person.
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

/** One standing duty of a person: what it is, how often it runs, and whether it is switched on. */
export const dutySchema = z.object({
  id: z.string().min(1).max(64),
  text: z.string().trim().min(1).max(400),
  cadence: z.string().trim().min(1).max(80),
  on: z.boolean(),
})

/** Stored value of {@link dutySchema}. */
export type DutyRecord = z.infer<typeof dutySchema>

/**
 * Profile fields no other service stores: what a person says about themselves and the duties the lab shows. A field
 * that equals the empty value is not stored.
 */
export const profileSchema = z.object({
  about: z.string().max(2000).optional(),
  avatar: z.string().min(1).max(32).optional(),
  title: z.string().min(1).max(80).optional(),
  email: z.email().optional(),
  duties: z.array(dutySchema).max(50).optional(),
  /** The agent's own autonomy choice; absent means it follows the workspace default. */
  autonomy: z.enum(['ask', 'full']).optional(),
})

/** Stored value of {@link profileSchema}. */
export type ProfileRecord = z.infer<typeof profileSchema>

/** A workspace setting this package owns: the default autonomy of agents without an override of their own. */
export const settingSchema = z.object({ autonomy: z.enum(['ask', 'full']) })

/** Stored value of {@link settingSchema}. */
export type SettingRecord = z.infer<typeof settingSchema>

/** Storage domain of the people kinds. */
export const peopleDomainSpec = defineDomain({
  name: 'workspace_people',
  version: 1,
  tables: {
    rev: domainTable<string, RevRecord>(revSchema),
    invitation: domainTable<string, InvitationRecord>(invitationSchema),
    profile: domainTable<string, ProfileRecord>(profileSchema),
    setting: domainTable<string, SettingRecord>(settingSchema),
  },
})
