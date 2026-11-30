/**
 * People kinds of the workspace domain: `person` (members and agents), `team`, `role`, and `space`, with the lab's
 * member, agent, team, role, assignment, and space actions. Each kind reads the service that owns its data, and each
 * action changes it through that service.
 * @module @moonweaveai/dsh-experimental-workspace-people
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type {} from '@moonweaveai/dsh-storage-domain'
import type {} from '@moonweaveai/dsh-experimental-org'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-experimental-resident-profile-controller'
import type {} from '@moonweaveai/dsh-experimental-workspace-domain'
import type {} from '@moonweaveai/dsh-space'
import type {} from '@moonweaveai/dsh-member-preferences'
import type {} from '@moonweaveai/dsh-experimental-autonomy'
import type {} from '@moonweaveai/dsh-experimental-human-inbox'
import type {} from '@moonweaveai/dsh-plugin-manager'
import type {} from '@moonweaveai/dsh-mcp-resources'
import type {} from '@moonweaveai/dsh-skill'
import { registerAutonomy } from './autonomy.ts'
import type { Autonomy } from './charterAutonomy.ts'
import { registerPeople } from './people.ts'
import { registerPurge } from './purge.ts'
import { registerCredentials } from './credentials.ts'
import { loadCatalog, registerPlugins } from './plugins.ts'
import { peopleDomainSpec } from './schema.ts'
import { registerSkills } from './skills.ts'
import { registerSpaces } from './spaces.ts'
import { PERSON_KIND, ROLE_KIND, SPACE_KIND, TEAM_KIND, THEME_KIND, ALLOWANCE_KIND, PLUGIN_KIND, SKILL_KIND, CREDENTIAL_KIND } from './support.ts'
import { registerTeams } from './teams.ts'
import { registerThemes } from './themes.ts'
import { registerAllowances } from './allowances.ts'

export * from './schema.ts'
export { PERSON_KIND, ROLE_KIND, SPACE_KIND, TEAM_KIND, THEME_KIND, ALLOWANCE_KIND, PLUGIN_KIND, SKILL_KIND, CREDENTIAL_KIND }

/** Cordis plugin name. */
export const name = 'workspace-people'

/** Cordis injected services. */
export const inject = ['workspaceDomain', 'storageDomain', 'spaceRegistry', 'org', 'residents', 'agentManagement', 'humanInbox', 'memberPreferences', 'autonomyAllowances']

/** Configuration of the people kinds. */
export interface Config {
  /** Model route (`provider/model`) of an agent created without one. Empty requires every creation to name a model. */
  readonly defaultAgentModel: string
  /** Autonomy of agents without an override until `setDefaultAutonomy` stores another: `ask` or `full`. */
  readonly defaultAutonomy: Autonomy
}

/** Config input as written in cordis.yml. */
export type ConfigInput = Partial<Config>

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  defaultAgentModel: z.string().default(''),
  defaultAutonomy: z.union([z.const('ask'), z.const('full')]).default('ask'),
})

/**
 * Open the people storage domain and register the kinds and actions with the workspace domain.
 * @param ctx - Host context.
 * @param config - validated settings.
 * @returns after the domain opened and the registrations are in place.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const domain = await ctx.storageDomain.open(peopleDomainSpec)
  const plugins = await loadCatalog({ ctx, domain })
  ctx.effect(function* () {
    yield () => domain.close()
    yield registerPeople(ctx, domain, config)
    yield registerAutonomy(ctx, domain, config.defaultAutonomy)
    yield registerTeams({ ctx, domain })
    yield registerSpaces({ ctx, domain })
    yield registerThemes({ ctx, domain })
    yield registerAllowances({ ctx, domain })
    yield registerPlugins({ ctx, domain }, plugins)
    yield registerSkills({ ctx, domain })
    yield registerPurge({ ctx, domain })
    yield registerCredentials({ ctx, domain }, plugins)
  }, 'workspace-people')
}
