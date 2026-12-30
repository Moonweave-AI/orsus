/**
 * Entity vocabulary, slot declarations, and navigation types of the Customize and Automations pages.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/client
 */

import type {} from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-plugin-manager/client'
import type { AllowanceEntity } from '@moonweaveai/orsus-experimental-client-ui-people/client'
import type { AutomationEntity, ProjectEntity, RunLogEntry, ScheduleEntity } from '@moonweaveai/orsus-experimental-client-ui-work/client'
import type { EntityBase } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import {
  EXTENSION_CATEGORIES, EXTENSION_DOMAIN_CATEGORIES,
  type ExtensionCategory, type ExtensionDomainCategory, type PluginCategory, type PluginGroup,
} from '@moonweaveai/orsus-experimental-workspace-people/extension-types'

export type { AllowanceEntity, AutomationEntity, ProjectEntity, RunLogEntry, ScheduleEntity }
export type { ConfigPageForm, PluginActivationOwnerProps, PluginConfigViewProps } from '@moonweaveai/orsus-client-ui-plugin-manager/client'

export { EXTENSION_CATEGORIES, EXTENSION_DOMAIN_CATEGORIES }
export type { ExtensionCategory, ExtensionDomainCategory, PluginCategory, PluginGroup }

/** Kind classification carried by remote marketplace entries. */
export type MarketExtensionKind = 'plugin' | 'mcp' | 'skill'

/** Canonical installation track returned by `inspectExtensionSource` and `installExtensionFromSource`. */
export type NormalizedExtensionTrack = 'orsus-bundle' | 'mcp-server' | 'skill' | 'claude-plugin'

/** Preview of a normalized MCP server returned by `inspectExtensionSource`. */
export interface InspectedMcpServerPreview {
  readonly serverName: string
  readonly transport: 'stdio' | 'streamable-http'
  readonly command?: string
  readonly args?: readonly string[]
  readonly env?: Readonly<Record<string, string>>
  readonly cwd?: string
  readonly url?: string
  readonly headers?: Readonly<Record<string, string>>
  readonly auth: 'oauth' | 'apikey' | 'local'
  readonly category: ExtensionDomainCategory
  readonly tags: readonly string[]
}

/** Preview of a normalized skill returned by `inspectExtensionSource`. */
export interface InspectedSkillPreview {
  readonly slug: string
  readonly name: string
  readonly description: string
  readonly body: string
  readonly markdown: string
  readonly category: ExtensionDomainCategory
  readonly tags: readonly string[]
  readonly source: string
  readonly version: string
  readonly digest: string
}

/** Structured preview returned by `inspectExtensionSource`. */
export interface ExtensionInspectionPreview {
  readonly track: NormalizedExtensionTrack
  readonly source: string
  readonly name: string
  readonly description: string
  readonly category: ExtensionDomainCategory
  readonly tags: readonly string[]
  readonly version?: string
  readonly bundleSpec?: string
  readonly mcpServers: readonly InspectedMcpServerPreview[]
  readonly skills: readonly InspectedSkillPreview[]
  readonly warnings: readonly string[]
}

const LEGACY_CATEGORY_ALIASES: Readonly<Record<string, ExtensionDomainCategory>> = {
  development: 'development',
  coding: 'development',
  devtools: 'development',
  engineering: 'development',
  build: 'development',
  algorithms: 'development',
  hardware: 'development',
  research: 'research',
  'search-data': 'research',
  search: 'research',
  scholar: 'research',
  science: 'research',
  'ai-research': 'research',
  docs: 'docs',
  office: 'docs',
  productivity: 'docs',
  writing: 'docs',
  knowledge: 'docs',
  'browser-desktop': 'browser-desktop',
  multimodal: 'browser-desktop',
  browser: 'browser-desktop',
  desktop: 'browser-desktop',
  design: 'browser-desktop',
  media: 'browser-desktop',
  'data-ops': 'data-ops',
  data: 'data-ops',
  ops: 'data-ops',
  devops: 'data-ops',
  systems: 'data-ops',
  finance: 'data-ops',
  database: 'data-ops',
  security: 'data-ops',
  communication: 'communication',
  messaging: 'communication',
  social: 'communication',
  chat: 'communication',
  feeds: 'communication',
  custom: 'custom',
  core: 'custom',
  life: 'custom',
  other: 'custom',
}

/**
 * Map a canonical or legacy category string to one of the seven semantic domain categories.
 * @param raw - raw category name from workspace metadata or marketplace index.
 * @returns canonical {@link ExtensionDomainCategory}, or undefined when empty or unknown.
 */
export function normalizeExtensionCategory(raw: string | undefined): ExtensionDomainCategory | undefined {
  if (raw === undefined) return undefined
  const key = raw.trim().toLowerCase().replace(/[\s_]+/g, '-')
  if (key === '') return undefined
  return LEGACY_CATEGORY_ALIASES[key]
}

const COMM_WORDS = [
  'wechat', 'qq', 'slack', 'discord', 'feishu', 'lark', 'telegram', 'whatsapp',
  'teams', 'mail', 'email', 'gmail', 'feed', 'feeds', 'rss', 'message',
  'messages', 'messaging', 'chat', 'onebot', 'webhook',
]
const BROWSER_WORDS = [
  'browser', 'playwright', 'puppeteer', 'selenium', 'chromium', 'cdp',
  'computer', 'desktop', 'cua', 'xvfb', 'vnc', 'figma', 'vision', 'image',
  'render', 'voice', 'video', 'design',
]
const RESEARCH_WORDS = [
  'deep-research', 'research-loop', 'research', 'scholar', 'arxiv', 'pubmed',
  'openalex', 'crossref', 'web-search', 'web_search', 'perplexity', 'tavily',
  'exa', 'brave', 'serp',
]
const DOCS_WORDS = [
  'docparse', 'notion', 'google-drive', 'gdrive', 'confluence', 'obsidian',
  'pdf', 'markdown', 'docx', 'xlsx', 'pptx', 'wiki', 'knowledge', 'notes',
  'document', 'docs', 'office', 'spaces', 'content', 'work',
]
const DATAOPS_WORDS = [
  'postgres', 'postgresql', 'mysql', 'sqlite', 'mongodb', 'redis', 'sentry',
  'datadog', 'grafana', 'cloudflare', 'docker', 'container', 'kubernetes', 'k8s',
  'aws', 'gcp', 'azure', 'terraform', 'environment', 'environments', 'telemetry',
  'inspector', 'heartbeat', 'capability-catalog', 'runtime', 'systems', 'finance',
  'sql', 'database', 'analytics',
]
const DEV_WORDS = [
  'github', 'gitlab', 'bitbucket', 'linear', 'jira', 'shell', 'terminal',
  'code', 'coding', 'lsp', 'git', 'ptc', 'sandbox', 'ssh', 'repo', 'subagent',
  'subagents', 'agent-loop', 'loop', 'debug', 'test', 'lint', 'build',
  'algorithms', 'hardware',
]

function hasKeywordMatch(haystack: string, tokens: ReadonlySet<string>, words: readonly string[]): boolean {
  for (const word of words) {
    if (word.includes('-') || word.includes('_')) {
      if (haystack.includes(word)) return true
    } else if (tokens.has(word)) {
      return true
    }
  }
  return false
}

/**
 * Resolve a concrete semantic domain category for any plugin, connector, skill, or marketplace entry.
 * @param signals - raw category plus searchable identity and keyword fields.
 * @returns canonical {@link ExtensionDomainCategory}.
 */
export function resolveExtensionCategory(signals: {
  readonly rawCategory?: string | undefined
  readonly id?: string | undefined
  readonly name?: string | undefined
  readonly desc?: string | undefined
  readonly keywords?: readonly string[] | undefined
}): ExtensionDomainCategory {
  const explicit = normalizeExtensionCategory(signals.rawCategory)
  if (explicit !== undefined && explicit !== 'custom') return explicit
  const haystack = [
    signals.id ?? '',
    signals.name ?? '',
    signals.desc ?? '',
    ...(signals.keywords ?? []),
  ].join(' ').toLowerCase()
  const tokens = new Set(haystack.split(/[^a-z0-9]+/).filter(Boolean))
  if (hasKeywordMatch(haystack, tokens, COMM_WORDS)) return 'communication'
  if (hasKeywordMatch(haystack, tokens, BROWSER_WORDS)) return 'browser-desktop'
  if (hasKeywordMatch(haystack, tokens, RESEARCH_WORDS)) return 'research'
  if (hasKeywordMatch(haystack, tokens, DATAOPS_WORDS)) return 'data-ops'
  if (hasKeywordMatch(haystack, tokens, DEV_WORDS)) return 'development'
  if (hasKeywordMatch(haystack, tokens, DOCS_WORDS)) return 'docs'
  return explicit ?? 'custom'
}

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
  readonly tags?: readonly string[]
  readonly slotKey?: string
  readonly transport?: 'stdio' | 'streamable-http'
  readonly command?: string
  readonly args?: readonly string[]
  readonly url?: string
  readonly cwd?: string
  readonly envKeys?: readonly string[]
  readonly headerKeys?: readonly string[]
  /** MCP specification revision a connected server negotiated. */
  readonly mcpRevision?: string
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
  /** Refusal code of a plugin that failed to load. */
  readonly error?: string
  /** What the Host or the plugin reported with {@link error}. */
  readonly errorDetail?: string
  readonly rows?: readonly PluginRowMeta[]
  readonly tools?: readonly PluginToolEntry[]
  readonly perms?: readonly string[]
  /** Whether agents can be granted per-agent access on this plugin or connector. */
  readonly grantable?: boolean
  /** Supported non-off access levels when grantable. */
  readonly grantLevels?: readonly ('read' | 'ask' | 'write')[]
  /** Attested underlying plugin or connector target ids governed by this row. */
  readonly grantTargets?: readonly string[]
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
  /** Loader module of a bundled skill in the current catalog. */
  readonly providerModule?: string
  readonly name: readonly [string, string]
  readonly desc: readonly [string, string]
  readonly body: string
  /** Files inside the skill directory (`SKILL.md` first, plus any companion files). */
  readonly files?: readonly { readonly path: string; readonly size: number }[]
  readonly scope: 'space' | 'personal' | 'plugin'
  readonly on: boolean
  readonly agents: readonly string[]
  readonly updatedAt: number
  readonly by: string
  readonly from?: string
  readonly category?: ExtensionDomainCategory
  readonly tags?: readonly string[]
  readonly digest?: string
  readonly source?: string
  readonly version?: string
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

/** Metadata carried alongside a remote marketplace entry. */
export interface MarketEntryMetadata {
  readonly category?: string
  readonly keywords?: readonly string[]
  readonly labels?: readonly string[]
}

/** One plugin, MCP server, or skill entry returned from a configured remote plugin market registry. */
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
  readonly kind?: MarketExtensionKind
  readonly category?: ExtensionDomainCategory
  readonly keywords?: readonly string[]
  readonly metadata?: MarketEntryMetadata
}

/** Input passed when registering an external plugin/skill/MCP marketplace catalog. */
export interface MarketplaceCatalogRegistrationInput {
  readonly source: string
  readonly branch?: string | undefined
  readonly subpath?: string | undefined
}

/** Result returned after attempting to register an external marketplace catalog. */
export type MarketplaceCatalogRegistrationResult =
  | {
    readonly ok: true
    readonly url: string
    readonly title?: string | undefined
    readonly entriesCount?: number | undefined
    readonly alreadyRegistered?: boolean | undefined
  }
  | {
    readonly ok: false
    readonly message?: string | undefined
  }

/** Optional marketplace reader backed by `ctx.get('remote.pluginMarket')`. */
export interface MarketClient {
  /**
   * Search configured marketplace indexes for plugins matching `query`.
   * @param query - optional user search query.
   * @returns matching marketplace entries across configured indexes.
   */
  search(query: string): Promise<readonly MarketSearchEntry[]>
  /**
   * Register an external marketplace catalog (GitHub `owner/repo`, Git URL, optional branch/subpath, or catalog JSON URL).
   * @param input - marketplace repository or catalog JSON parameters.
   * @returns registration receipt or failure detail.
   */
  registerCatalog?(input: MarketplaceCatalogRegistrationInput): Promise<MarketplaceCatalogRegistrationResult>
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

declare module '@moonweaveai/orsus-experimental-client-workspace-store/client' {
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
