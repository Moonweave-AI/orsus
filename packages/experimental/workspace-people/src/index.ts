/**
 * People kinds of the workspace domain: `person` (members and agents), `team`, `role`, and `space`, with the lab's
 * member, agent, team, role, assignment, and space actions. Each kind reads the service that owns its data, and each
 * action changes it through that service.
 * @module @moonweaveai/orsus-experimental-workspace-people
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { scopedKey, scopedTxTable, type DomainTransactionTable } from '@moonweaveai/orsus-storage-domain'
import { InboxItemId } from '@moonweaveai/orsus-experimental-human-inbox'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident'
import type {} from '@moonweaveai/orsus-experimental-org'
import type {} from '@moonweaveai/orsus-experimental-resident-profile-controller'
import type {} from '@moonweaveai/orsus-experimental-workspace-domain'
import type {} from '@moonweaveai/orsus-space'
import type {} from '@moonweaveai/orsus-member-preferences'
import type {} from '@moonweaveai/orsus-experimental-autonomy'
import type {} from '@moonweaveai/orsus-plugin-manager'
import type {} from '@moonweaveai/orsus-mcp-resources'
import type {} from '@moonweaveai/orsus-skill'
import { registerAutonomy } from './autonomy.ts'
import { backfillLegacyResidentPermissions, type Autonomy } from './charterAutonomy.ts'
import { DEFAULT_TEAM_NAME } from './orgEntities.ts'
import { followInvitations, reconcileSpaceIdentities } from './invitations.ts'
import { personEntity, registerPeople } from './people.ts'
import { registerPurge } from './purge.ts'
import { registerCredentials } from './credentials.ts'
import {
  EXTENSION_CATEGORIES, EXTENSION_DOMAIN_CATEGORIES, classifyExtensionCategory, deriveExtensionTags,
  loadCatalog, normalizeExtensionCategory, registerPlugins,
  type ExtensionCategory, type ExtensionDomainCategory, type PluginCategory,
} from './plugins.ts'
import { LEGACY_LOCAL_SPACE_ID, PEOPLE_DOMAIN_TABLES, peopleDomainMigration, peopleDomainSpec } from './schema.ts'
import {
  SKILL_BODY_MAX, createSkillRegistrar, loadSkillCatalog, registerSkills,
  type SkillRegistrarHandle, type SkillRuntimeMeta,
} from './skills.ts'
import {
  inspectInternetExtension, installUniversalExtension, normalizeSkillMarkdown, parseMcpServersPayload,
  registerExtensionNormalizer, sanitizeServerName,
  type ExtensionHostLifecycle,
  type ExtensionInspectionResult, type InstalledMcpServerReceipt, type InstalledSkillReceipt,
  type NormalizedExtensionTrack, type NormalizedMcpServerPlan, type NormalizedSkillPlan,
  type NormalizerOptions, type UniversalInstallInput, type UniversalInstallResult,
} from './extension-normalizer.ts'
import { registerSpaces } from './spaces.ts'
import {
  bump, HARNESS_ID_PATTERN, normalizeHarnessId, PERSON_KIND, putPatch, ROLE_KIND, SPACE_KIND, TEAM_KIND, THEME_KIND,
  PLUGIN_KIND, SKILL_KIND, CREDENTIAL_KIND, type PeopleDomain, type PeopleEnv,
} from './support.ts'
import { ensureDefaultTeam, registerTeams } from './teams.ts'
import { registerThemes } from './themes.ts'

export * from './schema.ts'
export { DEFAULT_TEAM_NAME, ensureDefaultTeam, reconcileSpaceIdentities }
export { HARNESS_ID_PATTERN, normalizeHarnessId }
export { PERSON_KIND, ROLE_KIND, SPACE_KIND, TEAM_KIND, THEME_KIND, PLUGIN_KIND, SKILL_KIND, CREDENTIAL_KIND }
export {
  EXTENSION_CATEGORIES, EXTENSION_DOMAIN_CATEGORIES, SKILL_BODY_MAX,
  classifyExtensionCategory, deriveExtensionTags, normalizeExtensionCategory,
  inspectInternetExtension, installUniversalExtension, normalizeSkillMarkdown,
  parseMcpServersPayload, registerExtensionNormalizer, sanitizeServerName,
  type ExtensionCategory, type ExtensionDomainCategory, type PluginCategory,
  type SkillRegistrarHandle, type SkillRuntimeMeta,
  type ExtensionInspectionResult, type InstalledMcpServerReceipt, type InstalledSkillReceipt,
  type NormalizedExtensionTrack, type NormalizedMcpServerPlan, type NormalizedSkillPlan,
  type NormalizerOptions, type UniversalInstallInput, type UniversalInstallResult,
}

/** Cordis plugin name. */
export const name = 'workspace-people'

/** Cordis injected services. */
export const inject = ['workspaceDomain', 'storageDomain', 'spaceRegistry', 'org', 'residents', 'agentManagement', 'humanInbox', 'memberPreferences', 'autonomyAllowances']

/** Configuration of the people kinds. */
export interface Config {
  /** Model route (`provider/model`) of an agent created without one. Empty requires every creation to name a model. */
  readonly defaultAgentModel: string
  /** Autonomy of agents without an override until `setDefaultAutonomy` stores another: `ask`, `auto`, or `full`. */
  readonly defaultAutonomy: Autonomy
}

/** Config input as written in cordis.yml. */
export type ConfigInput = Partial<Config>

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  defaultAgentModel: z.string().default(''),
  defaultAutonomy: z.union([z.const('ask'), z.const('auto'), z.const('full')]).default('auto'),
})

function rehomeTable<Row extends { readonly spaceId: string }>(
  table: DomainTransactionTable<string, Row>,
  targetSpaceId: string,
): void {
  const legacyTable = scopedTxTable(table, LEGACY_LOCAL_SPACE_ID)
  const targetTable = scopedTxTable(table, targetSpaceId)
  for (const [id, row] of [...legacyTable.entries()]) {
    legacyTable.delete(id)
    if (targetTable.get(id) === undefined) {
      targetTable.put(id, { ...row, spaceId: targetSpaceId })
    }
  }
}

/** Re-home any v1 migration fallback rows (`local\0...`) onto the first active Space ID once Spaces exist. */
async function rehomeLegacyLocalRows(ctx: Context, domain: PeopleDomain): Promise<void> {
  const spaces = ctx.spaceRegistry.listSpaces()
  const targetSpaceId = spaces.find(space => space.deleted == null)?.id ?? spaces[0]?.id
  if (targetSpaceId === undefined || targetSpaceId === LEGACY_LOCAL_SPACE_ID) return
  const hasLegacy = PEOPLE_DOMAIN_TABLES.some(table =>
    [...domain.table(table).keys()].some(key => key.startsWith(`${LEGACY_LOCAL_SPACE_ID}\0`)),
  )
  if (!hasLegacy) return
  await domain.transaction((tx) => {
    for (const table of PEOPLE_DOMAIN_TABLES) {
      rehomeTable(tx.table(table), targetSpaceId)
    }
  })
}

/**
 * Open the people storage domain and register the kinds and actions with the workspace domain.
 * @param ctx - Host context.
 * @param config - validated settings.
 * @returns after the domain opened and the registrations are in place.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const domain = await ctx.storageDomain.open(peopleDomainSpec, peopleDomainMigration)
  await rehomeLegacyLocalRows(ctx, domain)
  const inFlightPersons = new Set<string>()
  const env: PeopleEnv = { ctx, domain, inFlightPersons }
  const plugins = await loadCatalog(env)
  const skills = await loadSkillCatalog(env)
  const skillRegistrar = createSkillRegistrar(env)
  await backfillLegacyResidentPermissions(ctx)
  ctx.effect(function* () {
    let closed = false
    const isClosed = (): boolean => closed
    const lastAnnouncedRev = new Map<string, number>()
    const pendingInboxAgents = new Set<string>()
    let inboxFlushScheduled = false
    let inboxSyncChain: Promise<void> = Promise.resolve()
    const INBOX_SYNC_TYPES = new Set([
      'posted', 'decided', 'answered', 'expired', 'reopened', 'deferred', 'restored',
    ])
    const scheduleResidentWaitingRefresh = (residentId: string): void => {
      if (closed) return
      pendingInboxAgents.add(residentId)
      if (inboxFlushScheduled) return
      inboxFlushScheduled = true
      queueMicrotask(() => {
        inboxFlushScheduled = false
        if (closed || pendingInboxAgents.size === 0) return
        const ids = [...pendingInboxAgents]
        pendingInboxAgents.clear()
        inboxSyncChain = inboxSyncChain.then(async () => {
          for (const id of ids) {
            if (closed) return
            const resident = ctx.residents.get(ResidentId(id))
            if (resident === undefined) continue
            const spaceId = resident.charter.personaPage.spaceId
            const flightKey = scopedKey(spaceId, resident.id)
            if (inFlightPersons.has(flightKey)) continue
            await bump(domain, spaceId, PERSON_KIND, resident.id)
            if (isClosed()) return
            const updated = personEntity(ctx, domain, resident.id, spaceId, plugins)
            if (updated !== undefined) {
              lastAnnouncedRev.set(updated.id, updated.rev)
              ctx.workspaceDomain.announce(spaceId, [putPatch(PERSON_KIND, updated)])
            }
          }
        }).catch((error: unknown) => {
          if (!isClosed()) ctx.logger.warn('Failed to announce agent waiting update after inbox change', { error })
        })
      })
    }
    const extensionLifecycle: ExtensionHostLifecycle = {
      activeInstalls: new Set(),
      disposed: false,
    }
    yield () => {
      closed = true
      extensionLifecycle.disposed = true
      pendingInboxAgents.clear()
      const drainExtensions = async (): Promise<void> => {
        while (extensionLifecycle.activeInstalls.size > 0) {
          await Promise.allSettled([...extensionLifecycle.activeInstalls])
        }
      }
      return Promise.allSettled([inboxSyncChain, drainExtensions()]).then(() => domain.close())
    }
    yield registerPeople(ctx, domain, config, plugins, inFlightPersons)
    yield registerAutonomy(ctx, domain, config.defaultAutonomy, plugins, inFlightPersons)
    yield registerTeams(env, isClosed)
    yield registerSpaces(env, config.defaultAutonomy)
    yield registerThemes(env)
    yield registerPlugins(env, plugins)
    yield registerSkills(env, skills, skillRegistrar)
    yield registerExtensionNormalizer(env, plugins, skillRegistrar, skills, {}, extensionLifecycle)
    yield registerPurge(env)
    yield registerCredentials(env, plugins)
    yield followInvitations(ctx, domain)
    const inboxItemAgentId = (
      item: { readonly from: { readonly kind: string; readonly resident?: string }; readonly agentId?: unknown },
    ): string | undefined => {
      if (item.from.kind === 'agent' && typeof item.from.resident === 'string' && item.from.resident !== '') {
        return item.from.resident
      }
      if (typeof item.agentId === 'string' && item.agentId.trim() !== '') {
        return item.agentId.trim()
      }
      return undefined
    }
    if (typeof ctx.humanInbox.onChange === 'function') {
      yield ctx.humanInbox.onChange((change) => {
        if (closed) return
        if (!INBOX_SYNC_TYPES.has(change.type)) return
        const targetAgent = inboxItemAgentId(change.item)
        if (targetAgent !== undefined) {
          scheduleResidentWaitingRefresh(targetAgent)
        }
      })
    }
    if (typeof ctx.workspaceDomain.watch === 'function') {
      yield ctx.workspaceDomain.watch((change) => {
        if (closed) return
        for (const patch of change.patches) {
          if (patch.kind !== 'inbox') continue
          const item = ctx.humanInbox.get(InboxItemId(patch.id))
          if (item !== undefined) {
            const targetAgent = inboxItemAgentId(item)
            if (targetAgent !== undefined) scheduleResidentWaitingRefresh(targetAgent)
          }
        }
      })
    }
    if (typeof ctx.residents.onChange === 'function') {
      const stopResidents = ctx.residents.onChange(async (change) => {
        if (closed) return
        switch (change.kind) {
          case 'provisioned':
          case 'activated':
          case 'charter-amended':
          case 'archived':
          case 'reactivated': {
            const spaceId = change.resident.charter.personaPage.spaceId
            const flightKey = scopedKey(spaceId, change.resident.id)
            if (inFlightPersons.has(flightKey)) return
            if ((change.kind === 'provisioned' || change.kind === 'activated')
              && [...inFlightPersons].some(key => key.startsWith(`${spaceId}\0__creating__:`))) {
              return
            }
            const current = personEntity(ctx, domain, change.resident.id, spaceId, plugins)
            if (current === undefined) return
            if (change.kind === 'charter-amended' && (lastAnnouncedRev.get(current.id) ?? -1) < current.rev) {
              lastAnnouncedRev.set(current.id, current.rev)
              ctx.workspaceDomain.announce(spaceId, [putPatch(PERSON_KIND, current)])
              return
            }
            try {
              await bump(domain, spaceId, PERSON_KIND, change.resident.id)
              if (isClosed()) return
              const updated = personEntity(ctx, domain, change.resident.id, spaceId, plugins)
              if (updated !== undefined) {
                lastAnnouncedRev.set(updated.id, updated.rev)
                ctx.workspaceDomain.announce(spaceId, [putPatch(PERSON_KIND, updated)])
              }
            } catch (error: unknown) {
              if (!isClosed()) ctx.logger.warn('Failed to announce resident person update', { residentId: change.resident.id, error })
            }
            return
          }
        }
      })
      yield () => {
        closed = true
        stopResidents()
      }
    }
  }, 'workspace-people')
}
