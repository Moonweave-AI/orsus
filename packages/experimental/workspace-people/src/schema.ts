/**
 * Durable rows of the people kinds: one revision counter per entity whose owner keeps no revision of its own, the
 * invitation of each member invited through `inviteMember`, the profile fields of a person, the expired connectors, and
 * the stored skills and credential inventory, and the purged retired agents.
 * @module @moonweaveai/orsus-experimental-workspace-people/schema
 */

import { z } from 'zod'
import { normalizeAutonomyMode, type AutonomyMode } from '@moonweaveai/orsus-experimental-resident'
import type { KvMigration, KvMutation, KvSnapshot } from '@moonweaveai/orsus-storage'
import { defineDomain, domainTable, scopedKey } from '@moonweaveai/orsus-storage-domain'

const spaceIdSchema = z.string().min(1).max(120)

/** Fallback Space ID assigned to v1 records lacking an explicit `spaceId` until startup re-homes them. */
export const LEGACY_LOCAL_SPACE_ID = 'local'

/** All KV table names declared by {@link peopleDomainSpec}. */
export const PEOPLE_DOMAIN_TABLES = [
  'rev', 'invitation', 'profile', 'setting', 'default_team', 'connector',
  'connector_config', 'skill', 'credential', 'purged', 'removed',
] as const

/**
 * Validated autonomy mode schema that normalizes canonical (`ask` | `auto` | `full`) and legacy persisted strings
 * (`manual`, `supervised`, `l1`, `l2`, `l3`, `guided`, `autonomous`, `full-auto`, `danger-full-access`, etc.).
 */
export const autonomyModeSchema: z.ZodType<AutonomyMode, string> = z.string().transform((value, ctx) => {
  const normalized = normalizeAutonomyMode(value)
  if (normalized === undefined) {
    ctx.addIssue({ code: 'custom', message: `Unsupported autonomy mode '${value}'.` })
    return z.NEVER
  }
  return normalized
})

/** Revision counter of one entity, keyed `${spaceId}\0<kind>:<id>`. It rises by one with every action of this package. */
export const revSchema = z.object({
  spaceId: spaceIdSchema,
  rev: z.number().int().positive(),
})

/** Stored value of {@link revSchema}. */
export type RevRecord = z.infer<typeof revSchema>

/** Invitation of a member the Space registry already holds: invited until the member accepts it. */
export const invitationSchema = z.object({
  spaceId: spaceIdSchema,
  principalId: z.string().min(1),
  email: z.string().min(1),
  state: z.enum(['invited', 'accepted']),
  invitedBy: z.string().min(1),
  invitedAt: z.number().int().nonnegative(),
  acceptedAt: z.number().int().nonnegative().optional(),
  /** Shareable invite token/code for link-based Space joining. */
  inviteToken: z.string().min(1).max(128).optional(),
})

/** Stored value of {@link invitationSchema}. */
export type InvitationRecord = z.infer<typeof invitationSchema>

/**
 * Profile fields no other service stores: what a person says about themselves. A field
 * that equals the empty value is not stored.
 */
export const profileSchema = z.object({
  spaceId: spaceIdSchema,
  about: z.string().max(2000).optional(),
  avatar: z.string().min(1).max(65536).optional(),
  title: z.string().min(1).max(80).optional(),
  email: z.email().optional(),
  handle: z.string().min(1).max(80).optional(),
  providers: z.array(z.enum(['google', 'github', 'apple', 'email'])).optional(),
  /** Written by earlier releases; read so those profiles still open, never shown or written. */
  duties: z.array(z.json()).optional(),
  /** The agent's own autonomy choice; absent means it follows the workspace default. */
  autonomy: autonomyModeSchema.optional(),
  /** The agent's first-class permission level for the `agents` capability. */
  agentsPerm: z.enum(['read', 'ask', 'write']).optional(),
  /** Actor who created the agent. */
  createdBy: z.string().min(1).optional(),
  /** Fallback paused state when the duties service is absent. */
  paused: z.boolean().optional(),
  /** Optional reporting manager person/agent id. */
  reportsTo: z.string().min(1).max(120).optional(),
  /** Optional execution harness identifier (for example `orsus`, `codex`, `claude-code`, `antigravity`, `gemini-cli`, `opencode`). */
  harnessId: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,47}$/u).optional(),
})

/** Stored value of {@link profileSchema}. */
export type ProfileRecord = z.infer<typeof profileSchema>

/** A workspace setting this package owns: the default autonomy of agents without an override of their own. */
export const settingSchema = z.object({
  spaceId: spaceIdSchema,
  autonomy: autonomyModeSchema,
})

/** Stored value of {@link settingSchema}. */
export type SettingRecord = z.infer<typeof settingSchema>

/** Per-Space pointer to the real, renameable default organization team. */
export const defaultTeamSchema = z.object({
  spaceId: spaceIdSchema,
  teamId: z.string().min(1),
})

/** Stored value of {@link defaultTeamSchema}. */
export type DefaultTeamRecord = z.infer<typeof defaultTeamSchema>

/** A connector whose authorization the lab marked expired, with the Inbox alert that asks a member to renew it. */
export const connectorSchema = z.object({
  spaceId: spaceIdSchema,
  note: z.string().max(400).optional(),
  expiredAt: z.number().int().nonnegative(),
  /** Inbox item that asks the Space's owners and admins for the renewal. */
  itemId: z.string().min(1),
})

/** Stored value of {@link connectorSchema}. */
export type ConnectorRecord = z.infer<typeof connectorSchema>

/** Durable workspace configuration of an MCP connector when no live MCP manager owns it. */
export const connectorConfigSchema = z.object({
  spaceId: spaceIdSchema,
  name: z.string().min(1).max(120),
  auth: z.enum(['oauth', 'apikey', 'local']).optional(),
  transport: z.enum(['stdio', 'streamable-http']).optional(),
  target: z.string().max(1000).optional(),
  args: z.array(z.string().max(1000)).max(64).optional(),
  cwd: z.string().max(1000).optional(),
  category: z.string().max(48).optional(),
  enabled: z.boolean(),
  removed: z.boolean().optional(),
  updatedAt: z.number().int().nonnegative(),
})

/** Stored value of {@link connectorConfigSchema}. */
export type ConnectorConfigRecord = z.infer<typeof connectorConfigSchema>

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
  /** Active Resident ids explicitly opted out of this skill when it would otherwise apply. */
  excludedAgents: z.array(z.string().min(1)).optional(),
  /** Canonical skill slug registered in `ctx.skills` and `$ORSUS_HOME/skills/<slug>/SKILL.md`. */
  registrySlug: z.string().min(1).optional(),
  trashed: z.boolean().optional(),
  /** True when backed by a canonical `SKILL.md` manifest; missing manifests fail closed instead of serving `row.body`. */
  requiresManifest: z.boolean().optional(),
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

/** A retired agent or removed member that was purged: the person kind no longer serves it. */
export const purgedSchema = z.object({
  spaceId: spaceIdSchema,
  at: z.number().int().nonnegative(),
  by: z.string().min(1),
})

/** Stored value of {@link purgedSchema}. */
export type PurgedRecord = z.infer<typeof purgedSchema>

/** A removed human member retained with `status: 'removed'` until restored or purged. */
export const removedMemberSchema = z.object({
  spaceId: spaceIdSchema,
  principalId: z.string().min(1),
  name: z.string().min(1),
  email: z.string().min(1).optional(),
  role: z.enum(['owner', 'admin', 'member', 'guest']),
  removedBy: z.string().min(1),
  removedAt: z.number().int().nonnegative(),
})

/** Stored value of {@link removedMemberSchema}. */
export type RemovedMemberRecord = z.infer<typeof removedMemberSchema>

/** Storage domain of the people kinds. */
export const peopleDomainSpec = defineDomain({
  name: 'workspace_people',
  version: 2,
  tables: {
    rev: domainTable<string, RevRecord>(revSchema),
    invitation: domainTable<string, InvitationRecord>(invitationSchema),
    profile: domainTable<string, ProfileRecord>(profileSchema),
    setting: domainTable<string, SettingRecord>(settingSchema),
    default_team: domainTable<string, DefaultTeamRecord>(defaultTeamSchema),
    connector: domainTable<string, ConnectorRecord>(connectorSchema),
    connector_config: domainTable<string, ConnectorConfigRecord>(connectorConfigSchema),
    skill: domainTable<string, SkillRecord>(skillSchema),
    credential: domainTable<string, CredentialRecord>(credentialSchema),
    purged: domainTable<string, PurgedRecord>(purgedSchema),
    removed: domainTable<string, RemovedMemberRecord>(removedMemberSchema),
  },
})

function validSpaceId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.length > 120 || trimmed.includes('\0')) return undefined
  return trimmed
}

function inferDefaultSpaceId(snapshot: KvSnapshot): string {
  for (const table of ['removed', 'skill', 'credential'] as const) {
    const rows = snapshot.tables[table]
    if (rows === undefined) continue
    for (const raw of Object.values(rows)) {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue
      const candidate = validSpaceId((raw as Record<string, unknown>)['spaceId'])
      if (candidate !== undefined) return candidate
    }
  }
  return LEGACY_LOCAL_SPACE_ID
}

/**
 * Atomic v1 -> v2 migration that partitions every table of `workspace_people` by Space ID (`${spaceId}\0${id}`)
 * and populates `spaceId` on every stored row.
 */
export const peopleDomainMigration: KvMigration = {
  fromVersion: 1,
  prepare(snapshot) {
    const defaultSpaceId = inferDefaultSpaceId(snapshot)
    const mutations: KvMutation[] = []
    for (const table of PEOPLE_DOMAIN_TABLES) {
      const rows = snapshot.tables[table]
      if (rows === undefined) continue
      for (const [key, raw] of Object.entries(rows)) {
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue
        const record = raw as Record<string, unknown>
        const existingSpaceId = validSpaceId(record['spaceId'])
        if (!key.includes('\0')) {
          const rowSpaceId = existingSpaceId ?? defaultSpaceId
          mutations.push({ operation: 'delete', table, key })
          mutations.push({
            operation: 'put',
            table,
            key: scopedKey(rowSpaceId, key),
            value: { ...record, spaceId: rowSpaceId },
          })
        } else if (existingSpaceId === undefined) {
          const prefix = validSpaceId(key.slice(0, key.indexOf('\0'))) ?? defaultSpaceId
          mutations.push({
            operation: 'put',
            table,
            key,
            value: { ...record, spaceId: prefix },
          })
        }
      }
    }
    return mutations
  },
}
