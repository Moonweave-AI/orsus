/**
 * Entity vocabulary, slot declarations, and navigation types of the Customize and Automations pages.
 * @module @moonweaveai/cantilune-experimental-client-ui-customize/client
 */

import type {} from '@moonweaveai/cantilune-client-ui-slots'
import type {} from '@moonweaveai/cantilune-client-ui-plugin-manager/client'
import type { AllowanceEntity } from '@moonweaveai/cantilune-experimental-client-ui-people/client'
import type { AutomationEntity, ProjectEntity, RunLogEntry, ScheduleEntity } from '@moonweaveai/cantilune-experimental-client-ui-work/client'
import type { EntityBase } from '@moonweaveai/cantilune-experimental-client-workspace-store/client'

export type { AllowanceEntity, AutomationEntity, ProjectEntity, RunLogEntry, ScheduleEntity }
export type { ConfigPageForm, PluginActivationOwnerProps, PluginConfigViewProps } from '@moonweaveai/cantilune-client-ui-plugin-manager/client'

/** Logical catalog grouping of a plugin or connector row. */
export type PluginGroup = 'bundle' | 'capability' | 'runtime' | 'connector'

/** Semantic display category of a capability or bundle. */
export type PluginCategory = 'messaging' | 'coding' | 'multimodal' | 'search-data' | 'devtools' | 'core'

/** Localized English/Chinese text pair carried from package metadata. */
export interface LocalizedPair {
  readonly en: string
  readonly zh?: string
}

/** One tool entry on a plugin entity, either a bare tool name or structured metadata. */
export type PluginToolEntry = string | {
  readonly name: string
  readonly desc?: string
  readonly perm?: string
}

/** One declared row inside a bundle patch, enriched with joined runtime inventory health. */
export interface PluginRowMeta {
  readonly rowId: string
  readonly moduleName: string
  readonly entryId?: string
  readonly enabled?: boolean
  readonly fiberPhase?: string
  readonly readOnly?: boolean
}

/** An installable bundle, capability (`kind: 'plugin'`), or MCP server (`kind: 'connector'`, id `mcp:<server>`). */
export interface PluginEntity extends EntityBase {
  readonly kind: 'plugin' | 'connector'
  readonly group?: PluginGroup
  readonly category?: PluginCategory
  readonly slotKey?: string
  readonly transport?: 'stdio' | 'streamable-http'
  readonly name: string
  readonly desc: string
  readonly titleLocalized?: LocalizedPair
  readonly descLocalized?: LocalizedPair
  readonly icon?: string
  readonly tier: 'core' | 'official' | 'workspace'
  readonly installed: boolean
  readonly on: boolean
  readonly version?: string
  /** Ids of the active agents that hold a grant for it. */
  readonly agents?: readonly string[]
  readonly conn?: 'ok' | 'signin' | 'error'
  readonly connNote?: string
  readonly exp?: boolean
  readonly pkg?: string
  readonly entryId?: string
  readonly readOnly?: boolean
  readonly error?: string
  readonly rows?: readonly PluginRowMeta[]
  readonly tools?: readonly PluginToolEntry[]
  readonly perms?: readonly string[]
}

/** A Space projected from the workspace store, including durable default autonomy. */
export interface SpaceEntity extends EntityBase {
  readonly name: string
  readonly status: 'active' | 'trashed'
  readonly archived?: boolean
  readonly members: number
  readonly defaultAutonomy: 'ask' | 'auto' | 'full'
}

/** A written instruction an agent can load; `name` and `desc` are `[中文, English]`. */
export interface SkillEntity extends EntityBase {
  readonly name: readonly [string, string]
  readonly desc: readonly [string, string]
  readonly body: string
  readonly scope: 'space' | 'personal' | 'plugin'
  readonly on: boolean
  readonly agents: readonly string[]
  readonly updatedAt: number
  readonly by: string
  readonly from?: string
  readonly draft?: boolean
  readonly trashed?: boolean
}

/** A credential reference: the name agents and plugins hold, never the secret. */
export interface CredentialEntity extends EntityBase {
  readonly name: string
  readonly provider: string
  /** Ids of the plugins that reference it. */
  readonly usedBy: readonly string[]
  readonly rotatedAt: number
  readonly by: string
}

/** Selectable model option from `remote.session.modelCatalog()`. */
export interface ModelOption {
  readonly id: string
  readonly label: string
  readonly provider: string
}

/** Primary capability tabs on the Customize page. */
export type CustomizeTab = 'channels' | 'plugins' | 'connectors' | 'skills' | 'marketplace'

/** Reactive deep-link navigation target driven by `pluginNavigation.openBundle` / `openTab`. */
export interface CustomizeNavTarget {
  readonly seq: number
  readonly tab?: CustomizeTab
  readonly bundle?: string
}

/** Live registry snapshot of plugin configuration and activation slots currently registered in `ctx.slots`. */
export interface ConfigSlotsSnapshot {
  readonly itemIds: readonly string[]
  readonly bundleKeys: readonly string[]
  readonly rowKeys: readonly string[]
  readonly activationKeys: readonly string[]
}

/** One plugin entry returned from a configured remote plugin market registry. */
export interface MarketSearchEntry {
  readonly id: string
  readonly name: string
  readonly desc: string
  readonly titleLocalized?: LocalizedPair
  readonly descLocalized?: LocalizedPair
  readonly version?: string
  readonly spec?: string
  readonly installed: boolean
  readonly official: boolean
  readonly indexTitle?: string
}

/** Optional marketplace reader backed by `ctx.get('remote.pluginMarket')`. */
export interface MarketClient {
  /**
   * Search configured marketplace indexes for plugins matching `query`.
   * @param query - optional user search query.
   * @returns matching marketplace entries across configured indexes.
   */
  search(query: string): Promise<readonly MarketSearchEntry[]>
}

/** How an agent obtains its environment; mirrors the charter `environment` section modes. */
export type EnvironmentMode = 'own' | 'project' | 'host' | 'ephemeral'

/** Network posture of an environment. */
export type EnvironmentPosture = 'balanced' | 'strict' | 'disabled'

/** The charter `environment` section as the Host projects it on an agent. */
export type EnvironmentSection = {
  readonly mode: EnvironmentMode
  readonly request?: {
    readonly provider?: string
    readonly image?: string
    readonly resources?: { readonly cpus?: number; readonly memoryMiB?: number; readonly gpus?: number }
    readonly network?: { readonly posture: EnvironmentPosture }
    readonly idleSuspendMinutes?: number
    readonly destroyAfterDays?: number
  }
}

declare module '@moonweaveai/cantilune-experimental-client-workspace-store/client' {
  interface WorkspaceKinds {
    /** Credential references. */
    credential: CredentialEntity
    /** Plugins and connectors. */
    plugin: PluginEntity
    /** Skills. */
    skill: SkillEntity
    /** Spaces. */
    space: SpaceEntity
  }
}
