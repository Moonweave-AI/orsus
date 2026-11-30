/**
 * Durable rows of the people kinds: one revision counter per entity whose owner keeps no revision of its own, the
 * invitation of each member invited through `inviteMember`, the profile fields of a person, the expired connectors, and
 * the stored skills and credential inventory, and the purged retired agents.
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

/** A connector whose authorization the lab marked expired, with the Inbox alert that asks a member to renew it. */
export const connectorSchema = z.object({
  note: z.string().max(400).optional(),
  expiredAt: z.number().int().nonnegative(),
  /** Inbox item that asks the Space's owners and admins for the renewal. */
  itemId: z.string().min(1),
})

/** Stored value of {@link connectorSchema}. */
export type ConnectorRecord = z.infer<typeof connectorSchema>

/** A bilingual text as the lab stores it: Chinese first, English second. */
const bilingual = z.tuple([z.string().max(200), z.string().max(200)])

/** A skill of the workspace: its instruction text, who may use it, and the agents it is assigned to. */
export const skillSchema = z.object({
  spaceId: z.string().min(1),
  name: bilingual,
  desc: bilingual,
  body: z.string().max(20000),
  scope: z.enum(['space', 'personal', 'plugin']),
  /** Plugin a plugin-scoped skill ships with. */
  from: z.string().min(1).optional(),
  on: z.boolean(),
  draft: z.boolean().optional(),
  agents: z.array(z.string().min(1)),
  trashed: z.boolean().optional(),
  updatedAt: z.number().int().nonnegative(),
  by: z.string().min(1),
})

/** Stored value of {@link skillSchema}. */
export type SkillRecord = z.infer<typeof skillSchema>

/** Inventory row of a stored secret: where it is used, never its value. */
export const credentialSchema = z.object({
  spaceId: z.string().min(1),
  name: z.string().trim().min(1).max(80),
  provider: z.string().trim().min(1).max(80),
  /** Plugin ids that rely on the secret. */
  usedBy: z.array(z.string().min(1)),
  rotatedAt: z.number().int().nonnegative(),
  by: z.string().min(1),
})

/** Stored value of {@link credentialSchema}. */
export type CredentialRecord = z.infer<typeof credentialSchema>

/** A retired agent that was purged: the person kind no longer serves it, while its journal stays with the resident. */
export const purgedSchema = z.object({ at: z.number().int().nonnegative(), by: z.string().min(1) })

/** Stored value of {@link purgedSchema}. */
export type PurgedRecord = z.infer<typeof purgedSchema>

/** Storage domain of the people kinds. */
export const peopleDomainSpec = defineDomain({
  name: 'workspace_people',
  version: 1,
  tables: {
    rev: domainTable<string, RevRecord>(revSchema),
    invitation: domainTable<string, InvitationRecord>(invitationSchema),
    profile: domainTable<string, ProfileRecord>(profileSchema),
    setting: domainTable<string, SettingRecord>(settingSchema),
    connector: domainTable<string, ConnectorRecord>(connectorSchema),
    skill: domainTable<string, SkillRecord>(skillSchema),
    credential: domainTable<string, CredentialRecord>(credentialSchema),
    purged: domainTable<string, PurgedRecord>(purgedSchema),
  },
})
