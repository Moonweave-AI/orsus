/**
 * The `plugin` kind and the plugin and connector actions. A row is an installable bundle of the plugin manager, an
 * attested capability plugin, a runtime Cordis loader entry, or an MCP server (kind `connector`, id `mcp:<server>`).
 * Catalog rows come from a snapshot that start-up and every plugin action refresh, because the plugin manager and
 * inventory list asynchronously while a kind adapter reads synchronously.
 * @module @moonweaveai/cantilune-experimental-workspace-people/plugins
 */

import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import type { BundleInfo, ChangeResult, PluginInfo, PluginToolInfo } from '@moonweaveai/cantilune-plugin-manager'
import type {} from '@moonweaveai/cantilune-mcp-resources'
import { resolvePluginPermissions } from '@moonweaveai/cantilune-experimental-resident'
import { CAPABILITY_PLUGIN_MAP } from '@moonweaveai/cantilune-experimental-resident-profile-controller'
import type { InboxItemId } from '@moonweaveai/cantilune-experimental-human-inbox/types'
import {
  EntityId, type EntityPatch, type EntitySummary, type SchemaKit, type SemanticField, type WorkspaceActor,
  type WorkspaceEntity,
} from '@moonweaveai/cantilune-experimental-workspace-domain'
import { scopedTable, scopedTxTable } from '@moonweaveai/cantilune-storage-domain'
import { lifecycleFor, personEntity } from './people.ts'
import {
  PERSON_KIND, PLUGIN_KIND, bump, dropPatch, entityHref, forbidden, humanTitle, invalid, pageOf, putPatch,
  requireManager, resolveFromEntities, revOf, translate, withInFlightPerson, type PeopleEnv,
} from './support.ts'

const CONNECTOR_PREFIX = 'mcp:'
const MCP_CLIENT_PLUGIN = '@moonweaveai/cantilune-mcp-client'
const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/

const BUILTIN_PROFILE_BUNDLES: ReadonlySet<string> = new Set([
  'dsh-base', 'dsh-web-app', 'org-system-profile',
  'dsh-acp-app', 'dsh-headless', 'dsh-sdk-app', 'dsh-sdk-minimal',
  '@moonweaveai/cantilune-base', '@moonweaveai/cantilune-web-app', '@moonweaveai/org-system-profile',
  '@moonweaveai/cantilune-experimental-org-system-profile',
  '@moonweaveai/cantilune-acp-app', '@moonweaveai/cantilune-headless', '@moonweaveai/cantilune-sdk-app', '@moonweaveai/cantilune-sdk-minimal',
])

const isInternalLayer = (name: string): boolean =>
  BUILTIN_PROFILE_BUNDLES.has(name) || name.endsWith('-app')

/** Logical catalog grouping projected on each `plugin` entity. */
export type PluginGroup = 'bundle' | 'capability' | 'runtime' | 'connector'

/** Semantic display category for organizing capabilities and bundles in Customize. */
export type PluginCategory = 'messaging' | 'coding' | 'multimodal' | 'search-data' | 'devtools' | 'core'

/** One tool entry projected on a `plugin` entity. */
export interface PluginTool {
  readonly name: string
  readonly desc: string
  readonly perm: 'read' | 'ask' | 'write'
}

/** Non-off permission level assignable to a grantable plugin or capability. */
export type GrantLevel = 'read' | 'ask' | 'write'

const GRANT_LEVEL_ORDER: readonly GrantLevel[] = ['read', 'ask', 'write']

const CORE_CAPABILITIES: readonly Row[] = [
  {
    id: EntityId('subagents'), kind: 'plugin', group: 'capability', category: 'core', tier: 'core', installed: true, on: true, access: true,
    name: 'Subagents', titleLocalized: { en: 'Subagents', zh: '子智能体' }, desc: 'Depth, count and model for delegated agents.',
    tools: [
      { name: 'spawn_agent', desc: 'Start a subagent', perm: 'read' },
      { name: 'wait_agent', desc: 'Wait for a subagent result', perm: 'read' },
    ],
  },
  {
    id: EntityId('feeds'), kind: 'plugin', group: 'capability', category: 'messaging', slotKey: 'feed', tier: 'core', installed: true, on: true, access: true,
    name: 'Feeds', titleLocalized: { en: 'Feeds', zh: '订阅源' }, desc: 'Browse sources and read collected updates.',
    tools: [
      { name: 'read_feed', desc: 'Read updates from a source', perm: 'read' },
    ],
  },
  {
    id: EntityId('web'), kind: 'plugin', group: 'capability', category: 'search-data', slotKey: 'web-search', tier: 'core', installed: true, on: true, access: true,
    name: 'Web search', titleLocalized: { en: 'Web search', zh: '网页搜索' }, desc: 'Search and page fetching for agents.',
    tools: [
      { name: 'web_search', desc: 'Search the web', perm: 'read' },
      { name: 'web_fetch', desc: 'Fetch and read a page', perm: 'ask' },
    ],
  },
  {
    id: EntityId('loop'), kind: 'plugin', group: 'capability', category: 'core', slotKey: 'agent-loop', tier: 'core', installed: true, on: true, access: true,
    name: 'Agent loop', titleLocalized: { en: 'Agent loop', zh: '执行循环' }, desc: 'How agents dispatch tool calls.',
    tools: [],
  },
  {
    id: EntityId('terminal'), kind: 'plugin', group: 'capability', category: 'coding', slotKey: 'shell', tier: 'core', installed: true, on: true, access: true,
    name: 'Terminal', titleLocalized: { en: 'Terminal', zh: '终端' }, desc: 'How long a command may run and how much it may print.',
    tools: [
      { name: 'run_command', desc: 'Run a command in the terminal', perm: 'ask' },
      { name: 'read_terminal', desc: 'Read output of a persistent terminal', perm: 'read' },
    ],
  },
  {
    id: EntityId('spaces'), kind: 'plugin', group: 'capability', category: 'core', tier: 'core', installed: true, on: true, access: true,
    name: 'Spaces & projects', titleLocalized: { en: 'Spaces & projects', zh: '空间与项目' }, desc: 'Logical spaces, projects and formal project plans.',
    tools: [],
  },
  {
    id: EntityId('content'), kind: 'plugin', group: 'capability', category: 'search-data', tier: 'core', installed: true, on: true, access: true,
    name: 'Content', titleLocalized: { en: 'Space content', zh: '空间内容' }, desc: 'Find, read and edit Space content you authorize.',
    tools: [
      { name: 'read_file', desc: 'Read a file', perm: 'read' },
      { name: 'write_file', desc: 'Write a file', perm: 'ask' },
    ],
  },
  {
    id: EntityId('work'), kind: 'plugin', group: 'capability', category: 'core', tier: 'core', installed: true, on: true, access: true,
    name: 'Tasks & review', titleLocalized: { en: 'Tasks & review', zh: '任务与评审' }, desc: 'Plan and assign tasks, track status, record independent review.',
    tools: [],
  },
  {
    id: EntityId('runtime'), kind: 'plugin', group: 'capability', category: 'devtools', tier: 'core', installed: true, on: true, access: true,
    name: 'Agent runtime', titleLocalized: { en: 'Agent runtime', zh: '运行环境' }, desc: 'Dispatch and observe native attempts, submit candidate artifacts.',
    tools: [],
  },
]

interface LiveStage2Capability {
  readonly services: readonly string[]
  readonly pluginNames: readonly string[]
  readonly row: Row
}

const STAGE2_CORE_CAPABILITIES: readonly LiveStage2Capability[] = [
  {
    services: ['environments', 'environmentImages'],
    pluginNames: ['@moonweaveai/cantilune-experimental-environment', '@moonweaveai/cantilune-experimental-tool-environment', '@moonweaveai/cantilune-experimental-environment-images'],
    row: {
      id: EntityId('environments'), kind: 'plugin', group: 'capability', category: 'devtools', tier: 'core', installed: true, on: true, access: true,
      name: 'Isolated environments', titleLocalized: { en: 'Isolated environments', zh: '隔离环境' }, desc: 'Docker and OCI agent environments, digest-pinned image recipes, and human takeover view.',
      tools: [],
    },
  },
  {
    services: ['computerUse', 'browserEnvironment'],
    pluginNames: [
      '@moonweaveai/cantilune-cua',
      '@moonweaveai/cantilune-experimental-computer-use-env',
      '@moonweaveai/cantilune-experimental-computer-use-cua-driver-native',
      '@moonweaveai/cantilune-experimental-browser-use-stagehand-native',
      '@moonweaveai/cantilune-experimental-browser-use-env',
    ],
    row: {
      id: EntityId('cua-browser'), kind: 'plugin', group: 'capability', category: 'multimodal', tier: 'core', installed: true, on: true, access: true,
      name: 'Computer & browser use (CUA)', titleLocalized: { en: 'Computer & browser use (CUA)', zh: '电脑与浏览器操作 (CUA)' }, desc: 'Isolated Xvfb/VNC desktop control, AT-SPI inspection, managed Chromium CDP, and live human takeover.',
      tools: [],
    },
  },
  {
    services: ['environmentImages'],
    pluginNames: ['@moonweaveai/cantilune-experimental-environment-images'],
    row: {
      id: EntityId('docparse'), kind: 'plugin', group: 'capability', category: 'search-data', tier: 'core', installed: true, on: true, access: true,
      name: 'PDF to Markdown (Docparse)', titleLocalized: { en: 'PDF to Markdown (Docparse)', zh: 'PDF 转 Markdown' }, desc: 'Containerized PDF-to-Markdown engines (Docling, MinerU, GROBID, olmOCR) with math, tables, figures, and evidence tracking.',
      tools: [],
    },
  },
  {
    services: ['deepResearch', 'scholar'],
    pluginNames: ['@moonweaveai/cantilune-experimental-deep-research', '@moonweaveai/cantilune-experimental-scholar'],
    row: {
      id: EntityId('deep-research'), kind: 'plugin', group: 'capability', category: 'search-data', tier: 'core', installed: true, on: true, access: true,
      name: 'Deep research & scholar', titleLocalized: { en: 'Deep research & scholar', zh: '深度研究与学术检索' }, desc: 'Multi-phase deep research workflows and academic literature search across OpenAlex, arXiv, Crossref, and PubMed.',
      tools: [],
    },
  },
  {
    services: ['researchLoop', 'evolve'],
    pluginNames: ['@moonweaveai/cantilune-experimental-research-loop', '@moonweaveai/cantilune-experimental-evolve'],
    row: {
      id: EntityId('research-loop'), kind: 'plugin', group: 'capability', category: 'coding', tier: 'core', installed: true, on: true, access: true,
      name: 'Research loop & evolution', titleLocalized: { en: 'Research loop & evolution', zh: '研究循环与程序演化' }, desc: 'Hypothesis-experiment-manuscript research campaigns and evaluator-guided program evolution.',
      tools: [],
    },
  },
  {
    services: ['verifiers', 'render', 'evidence'],
    pluginNames: ['@moonweaveai/cantilune-experimental-verify', '@moonweaveai/cantilune-experimental-render', '@moonweaveai/cantilune-experimental-evidence'],
    row: {
      id: EntityId('verify-render'), kind: 'plugin', group: 'capability', category: 'multimodal', tier: 'core', installed: true, on: true, access: true,
      name: 'Visual render & verification', titleLocalized: { en: 'Visual render & verification', zh: '视觉渲染与验证' }, desc: 'Deterministic visual rendering feedback loops, claim evidence ledgers, and executable verifiers.',
      tools: [],
    },
  },
  {
    services: ['heartbeat', 'harnessLearning'],
    pluginNames: ['@moonweaveai/cantilune-experimental-heartbeat', '@moonweaveai/cantilune-experimental-harness-learning'],
    row: {
      id: EntityId('autonomy-heartbeat'), kind: 'plugin', group: 'capability', category: 'core', tier: 'core', installed: true, on: true, access: true,
      name: 'Heartbeat & harness learning', titleLocalized: { en: 'Heartbeat & harness learning', zh: '心跳巡检与自学习' }, desc: 'Idle-budget periodic agenda scheduling and safe skill/charter self-improvement loops.',
      tools: [],
    },
  },
  {
    services: ['capabilities', 'intervention'],
    pluginNames: ['@moonweaveai/cantilune-experimental-capability-catalog', '@moonweaveai/cantilune-experimental-taint', '@moonweaveai/cantilune-experimental-intervention'],
    row: {
      id: EntityId('capability-catalog'), kind: 'plugin', group: 'capability', category: 'devtools', tier: 'core', installed: true, on: true, access: true,
      name: 'Capability catalog & safety', titleLocalized: { en: 'Capability catalog & safety', zh: '能力目录与安全协同' }, desc: 'Ranked capability search and requests, data taint gates, and structured human escalation.',
      tools: [],
    },
  },
]

/**
 * Shared Stage 2 infrastructure modules already owned by {@link STAGE2_CORE_CAPABILITIES}.
 * Domain packs that declare these as conditional dependencies do not hijack their grant targets.
 */
const SHARED_STAGE2_INFRA_MODULES: ReadonlySet<string> = new Set([
  '@moonweaveai/cantilune-experimental-evidence',
  '@moonweaveai/cantilune-experimental-render',
  '@moonweaveai/cantilune-experimental-research-loop',
  '@moonweaveai/cantilune-experimental-scholar',
  '@moonweaveai/cantilune-experimental-tool-environment',
  '@moonweaveai/cantilune-experimental-capability-catalog',
  '@moonweaveai/cantilune-experimental-intervention',
])

const OFFICIAL_DOMAIN_PACK_PREFIX = '@moonweaveai/cantilune-experimental-pack-'

function connectorSchemaFields(sk: SchemaKit) {
  const headersField: SemanticField<Record<string, string>> = {
    meta: { type: 'record<string>', required: true, description: 'Extra HTTP headers for a streamable-http MCP connector.' },
    parse(raw, fieldName) {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        return { ok: false, message: `Field '${fieldName}' must be an object.` }
      }
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(raw)) {
        if (k.length < 1 || k.length > 120) {
          return { ok: false, message: `Header name '${k}' must be 1 to 120 characters.` }
        }
        if (typeof v !== 'string' || v.length > 2000) {
          return { ok: false, message: `Header '${k}' must be a string of at most 2000 characters.` }
        }
        out[k] = v
      }
      return { ok: true, value: out }
    },
  }
  return {
    auth: sk.optional(sk.enum(['oauth', 'apikey', 'local'] as const)),
    transport: sk.optional(sk.enum(['stdio', 'streamable-http'] as const)),
    target: sk.optional(sk.string({ max: 1000 })),
    args: sk.optional(sk.array(sk.string({ max: 500 }), { max: 64 })),
    headers: sk.optional(headersField),
  }
}

function summarizePlugin(entity: WorkspaceEntity): EntitySummary {
  const title = humanTitle(entity['name'], String(entity.id), 'Plugin')
  const desc = typeof entity['desc'] === 'string' && entity['desc'].trim() !== '' ? entity['desc'].trim() : undefined
  const kind = typeof entity['kind'] === 'string' ? entity['kind'] : undefined
  const statusTone = entity['on'] === true
    ? 'success'
    : entity['installed'] === true
      ? 'neutral'
      : 'info'
  return {
    title,
    ...(desc === undefined ? {} : { subtitle: desc }),
    ...(kind === undefined ? {} : { badge: kind }),
    icon: 'plugin',
    statusTone,
    href: entityHref(PLUGIN_KIND, String(entity.id)),
  }
}

/** A catalog row before the viewer's agent list and the revision are added. */
type Row = Omit<WorkspaceEntity, 'rev' | 'id'> & { readonly id: EntityId }

/** Localized string pair carried on a plugin row when the package manifest supplies translations. */
type LocalizedRecord = { readonly en: string; readonly zh?: string }

/** Structural view of an optional localized metadata object from package manifests or inventory. */
interface RawMeta {
  readonly title?: string | { readonly en: string; readonly [locale: string]: string }
  readonly description?: string | { readonly en: string; readonly [locale: string]: string }
  readonly icon?: string
}

/** Structural view of a profile entry exposed by `ctx.configEditor`. */
interface ConfigEntryLike {
  readonly options: {
    readonly id: string
    readonly name: string
    readonly disabled?: boolean
    readonly config?: Record<string, unknown>
  }
}

/** Structural view of `ctx.configEditor` when mounted on the Host context. */
interface ConfigEditorLike {
  entries(): readonly ConfigEntryLike[]
  addEntry(row: { readonly id: string; readonly name: string; readonly config?: Record<string, unknown> }): Promise<void>
  removeEntry(id: string): Promise<void>
  describe?(entry: ConfigEntryLike): { readonly profileOwned?: boolean }
}

/** Structural view of `ctx.webServer` for deriving the OAuth callback origin. */
interface WebServerOriginLike {
  getOrigin?(): string
}

const ACRONYMS: Readonly<Record<string, string>> = {
  ai: 'AI',
  api: 'API',
  cli: 'CLI',
  http: 'HTTP',
  json: 'JSON',
  lsp: 'LSP',
  mcp: 'MCP',
  ptc: 'PTC',
  qq: 'QQ',
  rss: 'RSS',
  sdk: 'SDK',
  ssh: 'SSH',
  ui: 'UI',
  url: 'URL',
}

/**
 * Convert an internal `@moonweaveai/cantilune-*` package identifier into a readable display label.
 * @param raw - package name or module identifier.
 * @returns humanized title for internal Cantilune packages, or `raw` unchanged.
 */
export function humanizePackageName(raw: string): string {
  if (!raw.startsWith('@moonweaveai/cantilune-')) return raw
  const stripped = raw
    .slice('@moonweaveai/cantilune-'.length)
    .replace(/^experimental-/, '')
    .replace(/-profile$/, '')
  const words = stripped.split('-').filter(Boolean)
  if (words.length === 0) return raw
  return words.map(word => ACRONYMS[word.toLowerCase()] ?? `${word.charAt(0).toUpperCase()}${word.slice(1)}`).join(' ')
}

/** Display text of a manifest field: the literal, or the English text of a translated field. */
const textOf = (value: string | { readonly en: string } | undefined, fallback: string): string =>
  value === undefined ? fallback : typeof value === 'string' ? value : value.en

/** Structured `{ en, zh? }` translation object when a manifest field carries localized copy. */
function localizedOf(value: string | { readonly en: string; readonly [locale: string]: string } | undefined): LocalizedRecord | undefined {
  if (value === undefined || typeof value === 'string') return undefined
  const zh = typeof value['zh'] === 'string' ? value['zh'] : undefined
  return zh === undefined ? { en: value.en } : { en: value.en, zh }
}

/** Meta fields projected onto a plugin entity: localized titles/descriptions and optional SVG/data-URL icon. */
function metaFieldsOf(meta: RawMeta | undefined): Record<string, JsonValue> {
  if (meta === undefined) return {}
  const titleLocalized = localizedOf(meta.title)
  const descLocalized = localizedOf(meta.description)
  const out: Record<string, JsonValue> = {}
  if (titleLocalized !== undefined) out['titleLocalized'] = titleLocalized
  if (descLocalized !== undefined) out['descLocalized'] = descLocalized
  if (typeof meta.icon === 'string' && meta.icon !== '') out['icon'] = meta.icon
  return out
}

/** Human-readable permission summary tags from a bundle's declared permissions manifest. */
function permsOf(permissions: BundleInfo['permissions']): string[] {
  if (permissions === undefined) return []
  const list: string[] = [permissions.effect]
  if (permissions.secrets) list.push('secrets')
  for (const domain of permissions.domains) list.push(`domain:${domain}`)
  for (const dest of permissions.dataDestinations) list.push(`dest:${dest}`)
  return list
}

/** The note a connector row carries: the expiry note of the lab, else what the failed connection last said. */
function connNoteOf(
  expiry: string | undefined, state: { readonly status: string; readonly lastError?: string } | undefined,
): { connNote?: string } {
  if (expiry !== undefined) return { connNote: expiry }
  return state?.status === 'failed' && state.lastError !== undefined ? { connNote: state.lastError } : {}
}

function toolPermOf(effect: PluginToolInfo['effect']): 'read' | 'ask' | 'write' {
  return effect === 'read' ? 'read' : effect === 'write' ? 'write' : 'ask'
}

function toPluginTool(tool: PluginToolInfo): JsonValue {
  return { name: tool.name, desc: tool.description, perm: toolPermOf(tool.effect) }
}

function readConfigEditor(ctx: PeopleEnv['ctx']): ConfigEditorLike | undefined {
  const raw: unknown = ctx.get('configEditor' as string)
  if (typeof raw !== 'object' || raw === null) return undefined
  if (!('entries' in raw) || typeof raw.entries !== 'function') return undefined
  if (!('addEntry' in raw) || typeof raw.addEntry !== 'function') return undefined
  if (!('removeEntry' in raw) || typeof raw.removeEntry !== 'function') return undefined
  return raw as ConfigEditorLike
}

function mcpEntryId(server: string): string {
  return `mcp-${server}`
}

function findMcpEntry(editor: ConfigEditorLike, server: string): ConfigEntryLike | undefined {
  return editor.entries().find((entry) => {
    const cfg = entry.options.config
    return cfg !== undefined && cfg['serverName'] === server
  }) ?? editor.entries().find(entry => entry.options.id === mcpEntryId(server))
}

function oauthCallbackUrl(ctx: PeopleEnv['ctx']): string {
  const web: unknown = ctx.get('webServer' as string)
  if (typeof web === 'object' && web !== null && 'getOrigin' in web) {
    const origin = web as WebServerOriginLike
    if (typeof origin.getOrigin === 'function') {
      try {
        return `${origin.getOrigin()}/api/mcp.oauth-callback`
      } catch (_error) {
        // Fall back to default loopback origin before webserver binds a port.
      }
    }
  }
  return 'http://127.0.0.1:3080/api/mcp.oauth-callback'
}

function splitCommand(commandLine: string): { readonly command: string; readonly args: string[] } {
  const parts = commandLine.trim().match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? []
  const cleaned = parts.map(part =>
    (part.startsWith('"') && part.endsWith('"')) || (part.startsWith("'") && part.endsWith("'"))
      ? part.slice(1, -1)
      : part,
  )
  return { command: cleaned[0] ?? '', args: cleaned.slice(1) }
}

function buildMcpClientConfig(
  ctx: PeopleEnv['ctx'],
  server: string,
  options: {
    readonly auth?: 'oauth' | 'apikey' | 'local' | undefined
    readonly transport?: 'stdio' | 'streamable-http' | undefined
    readonly target?: string | undefined
    readonly args?: readonly string[] | undefined
    readonly headers?: Readonly<Record<string, string>> | undefined
  },
): Record<string, JsonValue> {
  const target = (options.target ?? '').trim()
  const transport = options.transport ?? (options.auth === 'local' || (target !== '' && !/^https?:\/\//i.test(target)) ? 'stdio' : 'streamable-http')
  if (transport === 'stdio') {
    const parsed = options.args !== undefined
      ? { command: target, args: [...options.args] }
      : splitCommand(target)
    return {
      transport: 'stdio',
      serverName: server,
      command: parsed.command,
      args: parsed.args,
      failOnStartupError: false,
    }
  }
  const config: Record<string, JsonValue> = {
    transport: 'streamable-http',
    serverName: server,
    url: target,
    failOnStartupError: false,
  }
  if (options.headers !== undefined && Object.keys(options.headers).length > 0) {
    config['headers'] = { ...options.headers }
  }
  if (options.auth === 'oauth') {
    config['oauth'] = { redirectUrl: oauthCallbackUrl(ctx) }
  }
  return config
}

function categoryOfBundle(name: string): PluginCategory {
  const lower = name.toLowerCase()
  if (/(?:messages|wechat|qq|feed|chat|slack|discord|feishu|telegram|whatsapp|mail|email)/.test(lower)) return 'messaging'
  if (/(?:shell|terminal|code|lsp|git|ptc|sandbox|ssh|repo|pack-algorithms|pack-hardware|pack-build)/.test(lower)) return 'coding'
  if (/(?:browser|computer|vision|image|audio|voice|video|media|ocr|tts|stt|pack-design)/.test(lower)) return 'multimodal'
  if (/(?:search|web|data|memory|rag|knowledge|wiki|docs|arxiv|fetch|pack-ai-research|pack-science|pack-finance)/.test(lower)) return 'search-data'
  if (/(?:inspector|debug|eval|telemetry|trace|team|dev|profiler|benchmark|pack-systems)/.test(lower)) return 'devtools'
  return 'core'
}

interface ToolScan {
  readonly schemas: readonly { readonly name: string; readonly description: string }[]
  readonly attested: readonly PluginToolInfo[]
}

const RESIDENT_PROFILE_CONTROLLER_MODULE = '@moonweaveai/cantilune-experimental-resident-profile-controller'
const DEFAULT_RESIDENT_PRESET_ID = 'resident'

function configuredPresetId(ctx: PeopleEnv['ctx']): string {
  const rawLoader: unknown = ctx.get('loader' as string)
  if (typeof rawLoader !== 'object' || rawLoader === null || !('entries' in rawLoader)) return DEFAULT_RESIDENT_PRESET_ID
  const entriesFn = rawLoader.entries
  if (typeof entriesFn !== 'function') return DEFAULT_RESIDENT_PRESET_ID
  const entries = Reflect.apply(entriesFn, rawLoader, []) as Iterable<{
    readonly disabled?: unknown
    readonly options?: { readonly name?: unknown; readonly config?: unknown }
  }>
  for (const entry of entries) {
    if (entry.disabled === true || entry.options?.name !== RESIDENT_PROFILE_CONTROLLER_MODULE) continue
    const config: unknown = entry.options.config
    if (typeof config !== 'object' || config === null || !('agentDefaults' in config)) continue
    const defaults: unknown = config.agentDefaults
    if (typeof defaults !== 'object' || defaults === null || !('presetId' in defaults)) continue
    if (typeof defaults.presetId === 'string' && defaults.presetId.trim() !== '') {
      return defaults.presetId.trim()
    }
  }
  return DEFAULT_RESIDENT_PRESET_ID
}

async function readToolsFromRegistry(ctx: PeopleEnv['ctx']): Promise<ToolScan> {
  const registry: unknown = ctx.get('tools' as string)
  if (typeof registry !== 'object' || registry === null || !('schemas' in registry) || typeof registry.schemas !== 'function') {
    return { schemas: [], attested: [] }
  }
  const schemasFn = registry.schemas
  const getFn = 'get' in registry ? registry.get : undefined
  const getTool: ((name: string, scopeKey?: unknown) => unknown) | undefined = typeof getFn === 'function'
    ? (name: string, scopeKey?: unknown): unknown =>
      Reflect.apply(getFn, registry, scopeKey === undefined ? [name] : [name, scopeKey])
    : undefined
  const attestedFn = 'attestedEffect' in registry ? registry.attestedEffect : undefined
  const attestedEffect: ((def: unknown) => unknown) | undefined = typeof attestedFn === 'function'
    ? (def: unknown): unknown => Reflect.apply(attestedFn, registry, [def]) : undefined

  const schemas: { readonly name: string; readonly description: string }[] = []
  const seenSchemas = new Set<string>()
  const attested: PluginToolInfo[] = []
  const seenAttested = new Set<string>()

  const scanScope = (scopeKey?: unknown): void => {
    const rawSchemas: unknown = Reflect.apply(schemasFn, registry, scopeKey === undefined ? [] : [scopeKey])
    if (!Array.isArray(rawSchemas)) return
    const rawEntries: readonly unknown[] = rawSchemas
    for (const entry of rawEntries) {
      if (typeof entry !== 'object' || entry === null) continue
      const name = 'name' in entry && typeof entry.name === 'string' ? entry.name : undefined
      const description = 'description' in entry && typeof entry.description === 'string' ? entry.description : ''
      if (name === undefined) continue
      if (!seenSchemas.has(name)) {
        seenSchemas.add(name)
        schemas.push({ name, description })
      }
      if (getTool === undefined || attestedEffect === undefined) continue
      const def: unknown = getTool(name, scopeKey)
      if (def === undefined) continue
      const att: unknown = attestedEffect(def)
      if (typeof att !== 'object' || att === null) continue
      if ('intrinsic' in att && att.intrinsic === true) continue
      const plugin = 'plugin' in att && typeof att.plugin === 'string' ? att.plugin : undefined
      const effect = 'effect' in att && (att.effect === 'read' || att.effect === 'write' || att.effect === 'varies')
        ? att.effect : 'unattested'
      if (plugin !== undefined) {
        const key = `${plugin}\0${name}`
        if (!seenAttested.has(key)) {
          seenAttested.add(key)
          attested.push({ plugin, name, description, effect })
        }
      }
    }
  }

  scanScope()

  const rawPresets: unknown = ctx.get('agentPresets' as string)
  if (
    typeof rawPresets === 'object' && rawPresets !== null
    && 'compositionInventory' in rawPresets && typeof rawPresets.compositionInventory === 'function'
    && 'acquireScope' in rawPresets && typeof rawPresets.acquireScope === 'function'
  ) {
    try {
      const presetId = configuredPresetId(ctx)
      type PresetEntry = { readonly id?: unknown; readonly broken?: unknown }
      const inventory = await (
        Reflect.apply(rawPresets.compositionInventory, rawPresets, []) as Promise<readonly PresetEntry[]>
      )
      const preset = inventory.find(entry => entry.id === presetId)
      if (preset !== undefined && preset.broken === undefined) {
        type AcquiredScope = { readonly key: unknown } & AsyncDisposable
        const scope = await (Reflect.apply(rawPresets.acquireScope, rawPresets, [presetId]) as Promise<AcquiredScope>)
        try {
          scanScope(scope.key)
        } finally {
          await scope[Symbol.asyncDispose]()
        }
      }
    } catch (_error) {
      // Preset scope may not be ready during early startup; global tools still load.
    }
  }

  return { schemas, attested }
}

async function readInventoryEntries(ctx: PeopleEnv['ctx']): Promise<readonly PluginInfo[]> {
  const pm = ctx.get('pluginManager')
  if (pm !== undefined && typeof pm.listPlugins === 'function') {
    return await pm.listPlugins()
  }
  const inv: unknown = ctx.get('pluginInventory' as string)
  if (typeof inv !== 'object' || inv === null || !('list' in inv) || typeof inv.list !== 'function') return []
  const snap: unknown = await Reflect.apply(inv.list, inv, [])
  if (typeof snap !== 'object' || snap === null || !('entries' in snap) || !Array.isArray(snap.entries)) return []
  const out: PluginInfo[] = []
  const rawItems: readonly unknown[] = snap.entries
  for (const item of rawItems) {
    if (typeof item !== 'object' || item === null) continue
    if (!('entryId' in item) || typeof item.entryId !== 'string') continue
    if (!('moduleName' in item) || typeof item.moduleName !== 'string') continue
    const enabled = 'enabled' in item && typeof item.enabled === 'boolean' ? item.enabled : true
    const fiberPhase = 'fiberPhase' in item ? item.fiberPhase : null
    const meta = 'meta' in item && typeof item.meta === 'object' && item.meta !== null ? item.meta : undefined
    out.push({
      entryId: item.entryId,
      moduleName: item.moduleName,
      enabled,
      fiberPhase,
      ...(meta === undefined ? {} : { meta }),
      readOnlyReason: 'management-required',
    } as PluginInfo)
  }
  return out
}

function collectBundleTools(bundle: BundleInfo, toolsByPlugin: ReadonlyMap<string, JsonValue[]>): JsonValue[] {
  const seen = new Set<string>()
  const collected: JsonValue[] = []
  const addFrom = (pluginId: string): void => {
    for (const tool of toolsByPlugin.get(pluginId) ?? []) {
      const key = typeof tool === 'object' && tool !== null && 'name' in tool && typeof tool.name === 'string' ? tool.name : JSON.stringify(tool)
      if (seen.has(key)) continue
      seen.add(key)
      collected.push(tool)
    }
  }
  addFrom(bundle.name)
  for (const row of bundle.rows) addFrom(row.moduleName)
  return collected
}

function levelsFromTargets(
  targets: readonly string[],
  attestedLevels: ReadonlyMap<string, readonly GrantLevel[]>,
): GrantLevel[] {
  const present = new Set<GrantLevel>()
  for (const target of targets) {
    if (target.startsWith(CONNECTOR_PREFIX)) {
      for (const level of GRANT_LEVEL_ORDER) present.add(level)
      continue
    }
    for (const level of attestedLevels.get(target) ?? []) present.add(level)
  }
  return GRANT_LEVEL_ORDER.filter(level => present.has(level))
}

function collectBundleGrantTargets(
  bundle: BundleInfo,
  attestedLevels: ReadonlyMap<string, readonly GrantLevel[]>,
  enabledMcpByEntryId: ReadonlyMap<string, string>,
): string[] {
  const targets = new Set<string>()
  if (attestedLevels.has(bundle.name)) targets.add(bundle.name)
  for (const row of bundle.rows) {
    if (row.moduleName === MCP_CLIENT_PLUGIN) {
      const server = enabledMcpByEntryId.get(row.rowId)
      if (server !== undefined) targets.add(`${CONNECTOR_PREFIX}${server}`)
      continue
    }
    if (!attestedLevels.has(row.moduleName)) continue
    if (row.moduleName !== bundle.name && SHARED_STAGE2_INFRA_MODULES.has(row.moduleName)) continue
    targets.add(row.moduleName)
  }
  return [...targets]
}

function readRuntimeMcpStatus(ctx: PeopleEnv['ctx']): {
  readonly hasLoader: boolean
  readonly enabledServers: ReadonlySet<string>
  readonly disabledIds: ReadonlySet<string>
} {
  const enabledServers = new Set<string>()
  const disabledIds = new Set<string>()
  const rawLoader: unknown = ctx.get('loader' as string)
  if (typeof rawLoader !== 'object' || rawLoader === null || !('entries' in rawLoader) || typeof rawLoader.entries !== 'function') {
    return { hasLoader: false, enabledServers, disabledIds }
  }
  const entries = Reflect.apply(rawLoader.entries, rawLoader, []) as Iterable<{
    readonly id?: unknown
    readonly disabled?: unknown
    readonly options?: { readonly id?: unknown; readonly name?: unknown; readonly config?: unknown }
  }>
  for (const entry of entries) {
    if (entry.options?.name !== MCP_CLIENT_PLUGIN) continue
    const entryId = typeof entry.id === 'string' && entry.id !== ''
      ? entry.id
      : typeof entry.options.id === 'string' ? entry.options.id : ''
    const cfg = typeof entry.options.config === 'object' && entry.options.config !== null
      ? entry.options.config as Record<string, unknown>
      : undefined
    const serverName = typeof cfg?.['serverName'] === 'string' && cfg['serverName'] !== ''
      ? cfg['serverName']
      : entryId.startsWith('mcp-') ? entryId.slice(4) : ''
    if (entry.disabled === true) {
      if (entryId !== '') {
        disabledIds.add(entryId)
        const colon = entryId.lastIndexOf(':')
        if (colon >= 0) disabledIds.add(entryId.slice(colon + 1))
      }
      continue
    }
    if (serverName !== '') enabledServers.add(serverName)
  }
  return { hasLoader: true, enabledServers, disabledIds }
}

function bundleRow(
  bundle: BundleInfo,
  toolsByPlugin: ReadonlyMap<string, JsonValue[]>,
  inventoryById: ReadonlyMap<string, PluginInfo>,
  inventoryBySuffix: ReadonlyMap<string, PluginInfo>,
  inventoryByModule: ReadonlyMap<string, PluginInfo>,
  attestedLevels: ReadonlyMap<string, readonly GrantLevel[]>,
  enabledMcpByEntryId: ReadonlyMap<string, string>,
): { readonly row: Row; readonly grantTargets: readonly string[]; readonly grantLevels: readonly GrantLevel[] } {
  const installed = bundle.installed || bundle.availability === 'installation'
  const market = !installed && bundle.installTarget !== undefined
  const exp = bundle.name.includes('experimental')
  const tools = collectBundleTools(bundle, toolsByPlugin)
  const grantTargets = installed && bundle.enabled
    ? collectBundleGrantTargets(bundle, attestedLevels, enabledMcpByEntryId)
    : []
  const grantLevels = levelsFromTargets(grantTargets, attestedLevels)
  const grantable = grantTargets.length > 0 && grantLevels.length > 0
  const access = bundle.permissions !== undefined || tools.length > 0 || grantable
  const perms = permsOf(bundle.permissions)
  const rows = bundle.rows.map((row) => {
    const entry = inventoryById.get(row.rowId) ?? inventoryBySuffix.get(row.rowId) ?? inventoryByModule.get(row.moduleName)
    return {
      rowId: row.rowId,
      moduleName: row.moduleName,
      ...(entry === undefined ? {} : {
        entryId: entry.entryId,
        enabled: entry.enabled,
        ...(entry.fiberPhase === null ? {} : { fiberPhase: entry.fiberPhase }),
        ...(entry.readOnlyReason === undefined ? {} : { readOnly: true }),
      }),
    }
  })
  const errText = bundle.error === undefined ? undefined : (bundle.error.diagnostic ?? bundle.error.code)
  const official = bundle.official || bundle.name.startsWith(OFFICIAL_DOMAIN_PACK_PREFIX)
  return {
    grantTargets,
    grantLevels,
    row: {
      id: EntityId(bundle.name),
      kind: 'plugin',
      group: 'bundle',
      category: categoryOfBundle(bundle.name),
      pkg: bundle.name,
      name: textOf(bundle.meta?.title, humanizePackageName(bundle.name)),
      desc: textOf(bundle.meta?.description, bundle.description ?? ''),
      ...metaFieldsOf(bundle.meta),
      tier: official ? 'official' : 'workspace',
      installed,
      on: installed && bundle.enabled,
      tools,
      grantable,
      ...grantLevels.length === 0 ? {} : { grantLevels },
      ...grantTargets.length === 0 ? {} : { grantTargets },
      ...rows.length === 0 ? {} : { rows },
      ...perms.length === 0 ? {} : { perms },
      ...exp ? { exp: true } : {},
      ...access ? { access: true } : {},
      ...market ? { market: true } : {},
      ...bundle.version === undefined ? {} : { version: bundle.version },
      ...errText === undefined ? {} : { error: errText },
    },
  }
}

/** One grantable catalog entry with its concrete runtime plugin or MCP targets and supported levels. */
export interface GrantableCatalogEntry {
  readonly id: string
  readonly targets: readonly string[]
  readonly levels: readonly GrantLevel[]
}

/** Catalog snapshot of the plugin kind. */
export interface Catalog {
  /** Reads the plugin manager, inventory, and tool registry to replace the plugin snapshot. */
  refresh(): Promise<void>
  /** Curated core capabilities, user-facing bundles, and MCP connectors as of the last refresh and live MCP state. */
  rows(spaceId?: string): readonly Row[]
  /** The plugin manager's record of a bundle row, as of the last refresh. */
  bundleOf(id: string): BundleInfo | undefined
  /** The runtime loader entry record of a plugin row, as of the last refresh. */
  pluginEntryOf(id: string): PluginInfo | undefined
  /** Concrete attested plugin ids and/or `mcp:<server>` ids controlled by `id`. */
  grantTargetsOf(id: string): readonly string[]
  /** Supported non-off grant levels for `id` when grantable, or empty when non-grantable. */
  grantLevelsOf(id: string): readonly GrantLevel[]
  /** All currently grantable catalog entries (capabilities, bundles, and connectors). */
  grantableEntries(spaceId?: string): readonly GrantableCatalogEntry[]
}

/**
 * Read the plugin catalog once and keep it for the kind to serve.
 * @param env - services and revision counters.
 * @returns the catalog, merging curated core capabilities, user-facing bundles, and live/configured MCP connectors.
 */
export async function loadCatalog({ ctx, domain }: PeopleEnv): Promise<Catalog> {
  let bundles: Row[] = []
  let toolsMap = new Map<string, JsonValue[]>()
  let scannedSchemas: readonly { readonly name: string; readonly description: string }[] = []
  const records = new Map<string, BundleInfo>()
  const runtimeEntries = new Map<string, PluginInfo>()
  const grantTargetsMap = new Map<string, readonly string[]>()
  const grantLevelsMap = new Map<string, readonly GrantLevel[]>()

  const connectors = (spaceId?: string): Row[] => {
    const live = new Map<string, {
      readonly name: string
      readonly oauth: boolean
      readonly state?: { readonly status: string; readonly lastError?: string }
      readonly target?: string
      readonly transport?: 'stdio' | 'streamable-http'
      readonly enabled?: boolean
      readonly entryId?: string
      readonly removable?: boolean
    }>()
    for (const server of ctx.get('mcpResources')?.list() ?? []) {
      live.set(server.name, { name: server.name, oauth: server.oauth, ...server.state === undefined ? {} : { state: server.state } })
    }
    const editor = readConfigEditor(ctx)
    const runtimeMcp = readRuntimeMcpStatus(ctx)
    for (const entry of editor?.entries() ?? []) {
      if (entry.options.name !== MCP_CLIENT_PLUGIN) continue
      const cfg = entry.options.config ?? {}
      const serverName = typeof cfg['serverName'] === 'string' && cfg['serverName'] !== ''
        ? cfg['serverName']
        : entry.options.id.startsWith('mcp-') ? entry.options.id.slice(4) : ''
      if (serverName === '') continue
      const transport = cfg['transport'] === 'stdio' ? 'stdio' : 'streamable-http'
      const target = transport === 'stdio'
        ? [typeof cfg['command'] === 'string' ? cfg['command'] : '', ...(Array.isArray(cfg['args']) ? cfg['args'].filter((a): a is string => typeof a === 'string') : [])].filter(Boolean).join(' ')
        : typeof cfg['url'] === 'string' ? cfg['url'] : ''
      const oauth = typeof cfg['oauth'] === 'object' && cfg['oauth'] !== null
      const prev = live.get(serverName)
      const removable = editor?.describe?.(entry).profileOwned ?? entry.options.id.startsWith('mcp-')
      const colon = entry.options.id.lastIndexOf(':')
      const idSuffix = colon >= 0 ? entry.options.id.slice(colon + 1) : ''
      const runtimeDisabled = prev === undefined && (
        runtimeMcp.disabledIds.has(entry.options.id)
        || (idSuffix !== '' && runtimeMcp.disabledIds.has(idSuffix))
        || (runtimeMcp.hasLoader && !runtimeMcp.enabledServers.has(serverName))
      )
      live.set(serverName, {
        name: serverName,
        oauth: prev?.oauth ?? oauth,
        ...(prev?.state === undefined ? {} : { state: prev.state }),
        target,
        transport,
        enabled: entry.options.disabled !== true && !runtimeDisabled,
        entryId: entry.options.id,
        removable,
      })
    }
    const configTable = spaceId === undefined ? undefined : scopedTable(domain.table('connector_config'), spaceId)
    const expiredTable = spaceId === undefined ? undefined : scopedTable(domain.table('connector'), spaceId)
    const configs = new Map(
      configTable !== undefined
        ? configTable.entries()
        : [...domain.table('connector_config').entries()].map(([rawKey, val]) => {
          const sep = rawKey.indexOf('\0')
          return [sep >= 0 ? rawKey.slice(sep + 1) : rawKey, val] as const
        }),
    )
    const expiredMap = expiredTable === undefined
      ? new Map([...domain.table('connector').entries()].map(([rawKey, val]) => {
        const sep = rawKey.indexOf('\0')
        return [sep >= 0 ? rawKey.slice(sep + 1) : rawKey, val] as const
      }))
      : undefined
    const names = [...new Set([...live.keys(), ...configs.keys()])].sort()
    const rows: Row[] = []
    for (const name of names) {
      const cfg = configs.get(name)
      if (cfg?.removed === true) continue
      const server = live.get(name)
      const expired = expiredTable !== undefined ? expiredTable.get(name) : expiredMap?.get(name)
      const failed = server?.state?.status === 'failed'
      const id = EntityId(`${CONNECTOR_PREFIX}${name}`)
      const directTools = toolsMap.get(id) ?? []
      const prefix = `mcp__${name}__`
      const prefixTools = scannedSchemas
        .filter(schema => schema.name.startsWith(prefix))
        .map(schema => ({ name: schema.name.slice(prefix.length), desc: schema.description, perm: 'ask' }))
      const mergedTools = directTools.length > 0 ? directTools : prefixTools
      const transport = server?.transport ?? (cfg?.auth === 'local' ? 'stdio' : 'streamable-http')
      const on = cfg !== undefined ? cfg.enabled : (server?.enabled ?? true)
      rows.push({
        id,
        kind: 'connector',
        group: 'connector',
        category: 'devtools',
        name: cfg?.name ?? name,
        desc: cfg?.target ?? server?.target ?? '',
        transport,
        tier: 'workspace',
        installed: true,
        on,
        access: true,
        grantable: on,
        ...on ? { grantLevels: [...GRANT_LEVEL_ORDER], grantTargets: [id] } : {},
        conn: expired !== undefined ? 'signin' : failed ? 'error' : 'ok',
        oauth: server?.oauth ?? (cfg?.auth === 'oauth'),
        tools: mergedTools,
        ...(server?.entryId === undefined ? {} : { entryId: server.entryId }),
        ...connNoteOf(expired?.note, server?.state),
      })
    }
    return rows
  }

  const catalog: Catalog = {
    async refresh() {
      const pm = ctx.get('pluginManager')
      const listed = (await pm?.listBundles() ?? []).filter(bundle => !isInternalLayer(bundle.name))
      const pmTools = await Promise.resolve(pm?.listPluginTools() ?? [])
      const scanned = await readToolsFromRegistry(ctx)
      scannedSchemas = scanned.schemas
      const toolsByPlugin = new Map<string, JsonValue[]>()
      const seenTools = new Map<string, Set<string>>()
      const attestedFlags = new Map<string, { hasRead: boolean; hasWrite: boolean }>()
      const recordAttested = (info: PluginToolInfo): void => {
        if (info.plugin === undefined || info.effect === 'unattested') return
        const flags = attestedFlags.get(info.plugin) ?? { hasRead: false, hasWrite: false }
        if (info.effect !== 'write') flags.hasRead = true
        if (info.effect !== 'read') flags.hasWrite = true
        attestedFlags.set(info.plugin, flags)
      }
      const addTool = (info: PluginToolInfo): void => {
        if (info.plugin === undefined) return
        recordAttested(info)
        const names = seenTools.get(info.plugin) ?? new Set<string>()
        if (names.has(info.name)) return
        names.add(info.name)
        seenTools.set(info.plugin, names)
        const bucket = toolsByPlugin.get(info.plugin) ?? []
        bucket.push(toPluginTool(info))
        toolsByPlugin.set(info.plugin, bucket)
      }
      for (const info of pmTools) addTool(info)
      for (const info of scanned.attested) addTool(info)
      toolsMap = toolsByPlugin

      const attestedLevels = new Map<string, readonly GrantLevel[]>()
      for (const [pluginId, flags] of attestedFlags) {
        const levels: GrantLevel[] = [
          ...flags.hasRead ? ['read' as const] : [],
          ...flags.hasWrite ? ['ask' as const, 'write' as const] : [],
        ]
        if (levels.length > 0) attestedLevels.set(pluginId, levels)
      }

      const enabledMcpByEntryId = new Map<string, string>()
      const enabledMcpServers = new Set<string>()
      for (const server of ctx.get('mcpResources')?.list() ?? []) {
        enabledMcpServers.add(server.name)
      }
      const editor = readConfigEditor(ctx)
      const runtimeMcp = readRuntimeMcpStatus(ctx)
      for (const entry of editor?.entries() ?? []) {
        if (entry.options.name !== MCP_CLIENT_PLUGIN || entry.options.disabled === true) continue
        const cfg = entry.options.config ?? {}
        const serverName = typeof cfg['serverName'] === 'string' && cfg['serverName'] !== ''
          ? cfg['serverName']
          : entry.options.id.startsWith('mcp-') ? entry.options.id.slice(4) : ''
        if (serverName === '') continue
        const colon = entry.options.id.lastIndexOf(':')
        const idSuffix = colon >= 0 ? entry.options.id.slice(colon + 1) : ''
        const runtimeDisabled = !enabledMcpServers.has(serverName) && (
          runtimeMcp.disabledIds.has(entry.options.id)
          || (idSuffix !== '' && runtimeMcp.disabledIds.has(idSuffix))
          || (runtimeMcp.hasLoader && !runtimeMcp.enabledServers.has(serverName))
        )
        if (runtimeDisabled) continue
        enabledMcpServers.add(serverName)
        enabledMcpByEntryId.set(entry.options.id, serverName)
        if (idSuffix !== '') enabledMcpByEntryId.set(idSuffix, serverName)
      }

      // Join runtime inventory strictly onto bundle rows (never as top-level catalog noise).
      const inventory = await readInventoryEntries(ctx)
      const inventoryById = new Map<string, PluginInfo>()
      const inventoryBySuffix = new Map<string, PluginInfo>()
      const inventoryByModule = new Map<string, PluginInfo>()
      runtimeEntries.clear()
      for (const entry of inventory) {
        inventoryById.set(entry.entryId, entry)
        const colon = entry.entryId.lastIndexOf(':')
        if (colon >= 0) {
          const suffix = entry.entryId.slice(colon + 1)
          if (!inventoryBySuffix.has(suffix)) inventoryBySuffix.set(suffix, entry)
        }
        if (!inventoryByModule.has(entry.moduleName)) inventoryByModule.set(entry.moduleName, entry)
        runtimeEntries.set(entry.entryId, entry)
      }

      const nextRows: Row[] = []
      records.clear()
      grantTargetsMap.clear()
      grantLevelsMap.clear()

      const resolveCapabilityGrant = (id: string, extraCandidates: readonly string[] = []): {
        readonly grantTargets: readonly string[]
        readonly grantLevels: readonly GrantLevel[]
        readonly grantable: boolean
      } => {
        const mapped: readonly string[] = Object.hasOwn(CAPABILITY_PLUGIN_MAP, id) ? (CAPABILITY_PLUGIN_MAP[id] ?? []) : []
        const candidates: string[] = [...new Set([...mapped, ...extraCandidates])]
        const targets = candidates.filter(target =>
          target.startsWith(CONNECTOR_PREFIX)
            ? enabledMcpServers.has(target.slice(CONNECTOR_PREFIX.length))
            : attestedLevels.has(target),
        )
        const levels = levelsFromTargets(targets, attestedLevels)
        return { grantTargets: targets, grantLevels: levels, grantable: targets.length > 0 && levels.length > 0 }
      }

      const bundleIds = new Set(listed.map(bundle => bundle.name))
      for (const core of CORE_CAPABILITIES) {
        if (bundleIds.has(core.id)) continue
        const matched = toolsByPlugin.get(core.id) ?? []
        const fallback = scanned.schemas
          .filter(schema => schema.name.startsWith(`${core.id}_`) || schema.name.startsWith(`${core.id}.`))
          .map(schema => ({ name: schema.name, desc: schema.description, perm: 'ask' }))
        const grant = resolveCapabilityGrant(core.id)
        if (grant.grantable) {
          grantTargetsMap.set(core.id, grant.grantTargets)
          grantLevelsMap.set(core.id, grant.grantLevels)
        }
        nextRows.push({
          ...core,
          grantable: grant.grantable,
          ...grant.grantLevels.length === 0 ? {} : { grantLevels: [...grant.grantLevels] },
          ...grant.grantTargets.length === 0 ? {} : { grantTargets: [...grant.grantTargets] },
          ...(matched.length === 0 && fallback.length === 0
            ? {}
            : { tools: [...(core['tools'] as JsonValue[]), ...matched, ...fallback] }),
        })
      }

      // Also track built-in UI capability aliases (`files`, `browser`, etc.) that are not top-level CORE_CAPABILITIES rows.
      for (const alias of ['files', 'browser', 'shell', 'skills', 'mcp', 'calendar'] as const) {
        const grant = resolveCapabilityGrant(alias)
        if (grant.grantable) {
          grantTargetsMap.set(alias, grant.grantTargets)
          grantLevelsMap.set(alias, grant.grantLevels)
        }
      }

      for (const capability of STAGE2_CORE_CAPABILITIES) {
        if (bundleIds.has(capability.row.id)) continue
        const live = capability.services.some(service => ctx.get(service) !== undefined)
        if (!live) continue
        const collected: JsonValue[] = []
        const seenNames = new Set<string>()
        for (const pluginName of capability.pluginNames) {
          for (const tool of toolsByPlugin.get(pluginName) ?? []) {
            const key = typeof tool === 'object' && tool !== null && 'name' in tool && typeof tool.name === 'string' ? tool.name : JSON.stringify(tool)
            if (seenNames.has(key)) continue
            seenNames.add(key)
            collected.push(tool)
          }
        }
        const grant = resolveCapabilityGrant(capability.row.id, capability.pluginNames)
        if (grant.grantable) {
          grantTargetsMap.set(capability.row.id, grant.grantTargets)
          grantLevelsMap.set(capability.row.id, grant.grantLevels)
        }
        nextRows.push({
          ...capability.row,
          grantable: grant.grantable,
          ...grant.grantLevels.length === 0 ? {} : { grantLevels: [...grant.grantLevels] },
          ...grant.grantTargets.length === 0 ? {} : { grantTargets: [...grant.grantTargets] },
          ...(collected.length === 0 ? {} : { tools: collected }),
        })
      }

      for (const bundle of listed) {
        records.set(bundle.name, bundle)
        const built = bundleRow(
          bundle, toolsByPlugin, inventoryById, inventoryBySuffix, inventoryByModule, attestedLevels, enabledMcpByEntryId,
        )
        if (built.grantTargets.length > 0 && built.grantLevels.length > 0) {
          grantTargetsMap.set(bundle.name, built.grantTargets)
          grantLevelsMap.set(bundle.name, built.grantLevels)
        }
        nextRows.push(built.row)
      }

      bundles = nextRows
    },
    rows: (spaceId?: string) => [...bundles, ...connectors(spaceId)],
    bundleOf: id => records.get(id),
    pluginEntryOf: id => runtimeEntries.get(id),
    grantTargetsOf: (id) => {
      if (id.startsWith(CONNECTOR_PREFIX)) return [id]
      return grantTargetsMap.get(id) ?? []
    },
    grantLevelsOf: (id) => {
      if (id.startsWith(CONNECTOR_PREFIX)) return GRANT_LEVEL_ORDER
      return grantLevelsMap.get(id) ?? []
    },
    grantableEntries: (spaceId?: string) => {
      const entries: GrantableCatalogEntry[] = []
      for (const [id, targets] of grantTargetsMap) {
        const levels = grantLevelsMap.get(id) ?? []
        if (targets.length > 0 && levels.length > 0) entries.push({ id, targets, levels })
      }
      for (const conn of connectors(spaceId)) {
        if (conn['on'] === true) {
          entries.push({ id: conn.id, targets: [conn.id], levels: GRANT_LEVEL_ORDER })
        }
      }
      return entries
    },
  }
  const enabledConnectorNames = (): ReadonlySet<string> => {
    const names = new Set<string>()
    for (const row of connectors()) {
      if (row['on'] === true && row.id.startsWith(CONNECTOR_PREFIX)) {
        names.add(row.id.slice(CONNECTOR_PREFIX.length))
      }
    }
    return names
  }
  const hostEffect: unknown = Reflect.get(ctx, 'effect')
  const hostProvide: unknown = Reflect.get(ctx, 'provide')
  if (typeof hostEffect === 'function' && typeof hostProvide === 'function') {
    Reflect.apply(hostEffect, ctx, [
      () => {
        Reflect.apply(hostProvide, ctx, ['workspacePeopleConnectors', enabledConnectorNames])
        return undefined
      },
      'workspace-people.connectors-lookup',
    ])
  }
  await catalog.refresh()
  return catalog
}

/** Active agents of the actor's Space that hold a grant for the plugin (directly or through any of its grant targets). */
function holdersOf({ ctx }: PeopleEnv, actor: WorkspaceActor, plugin: string, catalog?: Catalog) {
  const targets = catalog?.grantTargetsOf(plugin) ?? []
  const keys = targets.length > 0 ? [plugin, ...targets] : [plugin]
  return ctx.residents.list().filter((agent) => {
    if (agent.charter.personaPage.spaceId !== actor.spaceId || agent.state !== 'active') return false
    if (agent.charter.capabilities === undefined) return false
    const held = resolvePluginPermissions(agent.charter.capabilities)
    return keys.some(key => key in held)
  })
}

function entityOf(env: PeopleEnv, actor: WorkspaceActor, row: Row, catalog?: Catalog): WorkspaceEntity {
  const { bundle: _bundle, ...fields } = row
  return {
    ...fields,
    rev: revOf(env.domain, actor.spaceId, PLUGIN_KIND, row.id) + 1,
    agents: holdersOf(env, actor, row.id, catalog).map(agent => agent.id),
  }
}

function settled(result: ChangeResult, target: string): void {
  if (result.application === 'failed' || result.application === 'cancelled' || result.error !== undefined) {
    throw invalid('plugin.change-failed', { target, detail: result.error?.code ?? result.application })
  }
}

function manager(env: PeopleEnv) {
  const found = env.ctx.get('pluginManager')
  if (found === undefined) throw invalid('plugin.manager-absent')
  return found
}

/** Raise the revision, refresh the snapshot, and report the plugin row as put, or dropped once it is gone. */
async function outcome(
  env: PeopleEnv, actor: WorkspaceActor, catalog: Catalog, id: string,
): Promise<{ value: string; patches: EntityPatch[] }> {
  const rev = await bump(env.domain, actor.spaceId, PLUGIN_KIND, id)
  await catalog.refresh()
  const row = catalog.rows(actor.spaceId).find(item => item.id === id)
  const patch = row === undefined ? dropPatch(PLUGIN_KIND, id, rev + 1) : putPatch(PLUGIN_KIND, entityOf(env, actor, row, catalog))
  return { value: id, patches: [patch] }
}

/**
 * Switch a bundle or runtime plugin off as part of another action's cascade. A connector, a plugin that is already off,
 * and an id the plugin manager no longer lists are left alone.
 * @param env - services and revision counters.
 * @param actor - who acts.
 * @param catalog - the plugin catalog.
 * @param id - plugin id.
 * @returns the patches of the plugin row, empty when nothing changed.
 * @throws WorkspaceActionInvalid when the plugin manager fails to switch it off.
 */
export async function disableBundle(env: PeopleEnv, actor: WorkspaceActor, catalog: Catalog, id: string): Promise<EntityPatch[]> {
  const row = catalog.rows(actor.spaceId).find(item => item.id === id)
  if (row?.['kind'] !== 'plugin' || row['on'] !== true) return []
  const entry = catalog.pluginEntryOf(id)
  const result = catalog.bundleOf(id) === undefined && entry !== undefined
    ? await translate(() => manager(env).setPluginEnabled(entry.entryId, false))
    : await translate(() => manager(env).setBundleEnabled(id, false))
  settled(result, id)
  return (await outcome(env, actor, catalog, id)).patches
}

/** Strip the plugin's grant (and any catalog grant targets) from every active agent that holds it. */
async function stripGrants(env: PeopleEnv, actor: WorkspaceActor, plugin: string, catalog?: Catalog): Promise<EntityPatch[]> {
  const holders = holdersOf(env, actor, plugin, catalog)
  const targets = new Set<string>([plugin, ...(catalog?.grantTargetsOf(plugin) ?? [])])
  const patches: EntityPatch[] = []
  for (const agent of holders) {
    await withInFlightPerson(env.inFlightPersons, actor.spaceId, agent.id, async () => {
      const held = resolvePluginPermissions(agent.charter.capabilities as NonNullable<typeof agent.charter.capabilities>)
      const rest = Object.fromEntries(Object.entries(held).filter(([key]) => !targets.has(key)))
      await translate(() => lifecycleFor(env.ctx, actor).update({
        residentId: agent.id, expectedRevision: agent.charterRevision, pluginPermissions: rest,
      }))
      await bump(env.domain, actor.spaceId, PERSON_KIND, agent.id)
      patches.push(putPatch(PERSON_KIND, personEntity(env.ctx, env.domain, agent.id, actor.spaceId, catalog) as WorkspaceEntity))
    })
  }
  return patches
}

/** Principals of the Space's owners and admins: the members an authorization alert addresses. */
function approversOf({ ctx }: PeopleEnv, actor: WorkspaceActor) {
  return ctx.spaceRegistry.listMembers(actor.spaceId)
    .filter(row => row.status === 'active' && (row.role === 'owner' || row.role === 'admin')).map(row => row.principalId)
}

function registerBundleActions(env: PeopleEnv, catalog: Catalog): Array<() => void> {
  const { ctx, domain } = env
  const workspace = ctx.workspaceDomain
  const sk = workspace.schemaKit
  const pluginIdField = sk.entityRef(PLUGIN_KIND, { aliases: ['plugin', 'pluginId', 'connectorId'] })
  const pluginInput = sk.object({
    id: pluginIdField,
    spec: sk.optional(sk.string({ min: 1 })),
    approvedBuilds: sk.optional(sk.array(sk.string({ min: 1 }))),
    ...connectorSchemaFields(sk),
  })
  const refInput = sk.object({ id: pluginIdField })
  const enableInput = sk.object({
    id: pluginIdField,
    on: sk.boolean({ aliases: ['enabled'] }),
  })
  const rowOf = (id: string, spaceId: string): Row => {
    const row = catalog.rows(spaceId).find(item => item.id === id)
    if (row === undefined) throw invalid('plugin.not-found', { id })
    return row
  }
  const target = (row: Row) => ({ kind: PLUGIN_KIND, id: row.id, label: row['name'] as string })
  const removalFace = (row: Row, holderCount: number) => ({
    target: target(row),
    text: { key: 'people.plugin-removed', params: { name: row['name'] as string } },
    ask: { key: 'people.plugin-remove-ask', params: { name: row['name'] as string } },
    consequence: { key: 'people.plugin-remove-consequence', params: { agents: holderCount } },
  })
  return [
    workspace.registerAction('installPlugin', {
      authority: 'sensitive', actionClass: 'workforce', area: 'people', kind: PLUGIN_KIND,
      summary: 'Install a plugin bundle or configure an MCP connector.',
      input: pluginInput,
      async plan(input, actor) {
        requireManager(ctx, actor)
        if (input.id.startsWith(CONNECTOR_PREFIX)) {
          const server = input.id.slice(CONNECTOR_PREFIX.length).trim()
          if (server === '' || !SERVER_NAME_PATTERN.test(server)) throw invalid('plugin.not-found', { id: input.id })
          const listed = catalog.rows(actor.spaceId).find(item => item.id === input.id)
          if (listed?.['installed'] === true && listed['on'] === true) throw invalid('plugin.installed', { id: input.id })
          const label = listed === undefined ? server : listed['name'] as string
          const targetUrl = input.target ?? input.spec
          return {
            target: { kind: PLUGIN_KIND, id: EntityId(input.id), label },
            text: { key: 'people.plugin-installed', params: { name: label } },
            ask: { key: 'people.plugin-install-ask', params: { name: label } },
            async apply() {
              const editor = readConfigEditor(ctx)
              if (editor !== undefined && targetUrl !== undefined && targetUrl.trim() !== '') {
                const existingEntry = findMcpEntry(editor, server)
                if (existingEntry === undefined) {
                  const mcpConfig = buildMcpClientConfig(ctx, server, {
                    auth: input.auth,
                    transport: input.transport,
                    target: targetUrl,
                    args: input.args,
                    headers: input.headers,
                  })
                  await translate(() => editor.addEntry({ id: mcpEntryId(server), name: MCP_CLIENT_PLUGIN, config: mcpConfig }))
                }
              }
              await domain.transaction((tx) => {
                scopedTxTable(tx.table('connector_config'), actor.spaceId).put(server, {
                  spaceId: actor.spaceId,
                  name: server,
                  ...input.auth === undefined ? {} : { auth: input.auth },
                  ...targetUrl === undefined ? {} : { target: targetUrl },
                  enabled: true,
                  updatedAt: Date.now(),
                })
              })
              return await outcome(env, actor, catalog, input.id)
            },
            inverse: () => ({ action: 'removePlugin', input: { id: input.id } }),
          }
        }
        const listed = input.spec === undefined
          ? rowOf(input.id, actor.spaceId)
          : catalog.rows(actor.spaceId).find(item => item.id === input.id)
        if (listed?.['installed'] === true) throw invalid('plugin.installed', { id: input.id })
        const bundle = catalog.bundleOf(input.id)
        const spec = input.spec ?? bundle?.installTarget?.spec ?? bundle?.source ?? input.id
        const label = listed === undefined ? input.id : listed['name'] as string
        const inspection = await manager(env).inspect(spec)
        if (inspection.status === 'refused') throw invalid(`plugin.${inspection.problem}`, { reason: inspection.reason })
        const resolvedId = listed === undefined && inspection.name !== undefined ? inspection.name : input.id
        return {
          target: { kind: PLUGIN_KIND, id: EntityId(resolvedId), label },
          text: { key: 'people.plugin-installed', params: { name: label } },
          ask: { key: 'people.plugin-install-ask', params: { name: label } },
          async apply() {
            const options = input.approvedBuilds === undefined ? undefined : { approvedBuilds: input.approvedBuilds }
            const result = await translate(() => manager(env).installBundle(spec, options))
            if (result.pendingBuilds !== undefined && result.pendingBuilds.length > 0) {
              throw invalid('plugin.builds-pending', { target: resolvedId, builds: result.pendingBuilds.join(',') })
            }
            settled(result, resolvedId)
            const finalId = result.bundle ?? resolvedId
            return await outcome(env, actor, catalog, finalId)
          },
          inverse: () => ({ action: 'removePlugin', input: { id: resolvedId } }),
        }
      },
    }),
    workspace.registerAction('removePlugin', {
      authority: 'sensitive', actionClass: 'workforce', area: 'people', kind: PLUGIN_KIND,
      summary: 'Remove an installed plugin bundle or MCP connector and revoke its agent grants.',
      input: refInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const row = rowOf(input.id, actor.spaceId)
        if (row['installed'] !== true) throw invalid('plugin.not-installed', { id: input.id })
        if (row['kind'] === 'connector') {
          const server = input.id.slice(CONNECTOR_PREFIX.length)
          const priorConfig = scopedTable(domain.table('connector_config'), actor.spaceId).get(server)
          const holders = holdersOf(env, actor, input.id, catalog)
          return {
            ...removalFace(row, holders.length),
            async apply() {
              const stripped = await stripGrants(env, actor, input.id, catalog)
              const editor = readConfigEditor(ctx)
              if (editor !== undefined) {
                const entry = findMcpEntry(editor, server)
                const removable = entry !== undefined && (editor.describe?.(entry).profileOwned ?? true)
                if (removable) {
                  await translate(() => editor.removeEntry(entry.options.id))
                }
              }
              const stillLive = (ctx.get('mcpResources')?.list() ?? []).some(item => item.name === server)
                || (editor !== undefined && findMcpEntry(editor, server) !== undefined)
              await domain.transaction((tx) => {
                scopedTxTable(tx.table('connector'), actor.spaceId).delete(server)
                const cfgTable = scopedTxTable(tx.table('connector_config'), actor.spaceId)
                if (stillLive) {
                  cfgTable.put(server, {
                    spaceId: actor.spaceId,
                    name: priorConfig?.name ?? server,
                    ...priorConfig?.auth === undefined ? {} : { auth: priorConfig.auth },
                    ...priorConfig?.target === undefined ? {} : { target: priorConfig.target },
                    enabled: false,
                    removed: true,
                    updatedAt: Date.now(),
                  })
                } else {
                  cfgTable.delete(server)
                }
              })
              const result = await outcome(env, actor, catalog, input.id)
              return { ...result, patches: [...result.patches, ...stripped] }
            },
            inverse: () => ({
              action: 'installPlugin',
              input: {
                id: input.id,
                ...priorConfig?.auth === undefined ? {} : { auth: priorConfig.auth },
                ...priorConfig?.target === undefined ? {} : { target: priorConfig.target },
              },
            }),
          }
        }
        const bundle = catalog.bundleOf(row.id)
        // A core capability, runtime entry, or protected bundle stays; `setPluginEnabled` switches it off.
        if (bundle === undefined || !bundle.removable || bundle.readOnlyReason !== undefined) throw invalid('plugin.protected', { id: input.id })
        const holders = holdersOf(env, actor, input.id, catalog)
        return {
          ...removalFace(row, holders.length),
          async apply() {
            const stripped = await stripGrants(env, actor, input.id, catalog)
            settled(await translate(() => manager(env).removeBundle(input.id)), input.id)
            const result = await outcome(env, actor, catalog, input.id)
            return { ...result, patches: [...result.patches, ...stripped] }
          },
          inverse: () => ({ action: 'installPlugin', input: { id: input.id, spec: bundle.source ?? bundle.installTarget?.spec ?? input.id } }),
        }
      },
    }),
    workspace.registerAction('setPluginEnabled', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: PLUGIN_KIND,
      summary: 'Enable or disable an installed plugin bundle, runtime entry, or MCP connector.',
      input: enableInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const listed = catalog.rows(actor.spaceId).find(item => item.id === input.id)
        if (listed === undefined) {
          const entry = catalog.pluginEntryOf(input.id)
          if (entry === undefined) throw invalid('plugin.not-found', { id: input.id })
          if (entry.readOnlyReason !== undefined) throw invalid('plugin.protected', { id: input.id })
          const priorEntry = entry.enabled
          const entryLabel = textOf(entry.meta?.title, humanizePackageName(entry.moduleName))
          return {
            target: { kind: PLUGIN_KIND, id: EntityId(input.id), label: entryLabel },
            text: { key: 'people.plugin-enabled', params: { name: entryLabel, on: input.on } },
            async apply() {
              const result = await translate(() => manager(env).setPluginEnabled(entry.entryId, input.on))
              settled(result, input.id)
              await catalog.refresh()
              return { value: input.id, patches: [] }
            },
            inverse: () => ({ action: 'setPluginEnabled', input: { id: input.id, on: priorEntry } }),
          }
        }
        const row = listed
        if (row['installed'] !== true) throw invalid('plugin.not-installed', { id: input.id })
        const prior = row['on'] === true
        if (row['kind'] === 'connector') {
          const server = input.id.slice(CONNECTOR_PREFIX.length)
          return {
            target: target(row),
            text: { key: 'people.plugin-enabled', params: { name: row['name'] as string, on: input.on } },
            async apply() {
              const editor = readConfigEditor(ctx)
              const pm = ctx.get('pluginManager')
              const entry = editor === undefined ? undefined : findMcpEntry(editor, server)
              if (entry !== undefined && pm !== undefined && typeof pm.setPluginEnabled === 'function') {
                const liveEntry = catalog.pluginEntryOf(entry.options.id)
                if (liveEntry !== undefined && liveEntry.readOnlyReason === undefined) {
                  const res = await translate(() => pm.setPluginEnabled(liveEntry.entryId, input.on))
                  settled(res, input.id)
                }
              }
              const existing = scopedTable(domain.table('connector_config'), actor.spaceId).get(server)
              await domain.transaction((tx) => {
                scopedTxTable(tx.table('connector_config'), actor.spaceId).put(server, {
                  spaceId: actor.spaceId,
                  name: existing?.name ?? server,
                  ...existing?.auth === undefined ? {} : { auth: existing.auth },
                  ...existing?.target === undefined ? {} : { target: existing.target },
                  enabled: input.on,
                  updatedAt: Date.now(),
                })
              })
              return await outcome(env, actor, catalog, input.id)
            },
            inverse: () => ({ action: 'setPluginEnabled', input: { id: input.id, on: prior } }),
          }
        }
        const bundle = catalog.bundleOf(input.id)
        const runtime = bundle === undefined ? catalog.pluginEntryOf(input.id) : undefined
        if (runtime !== undefined && runtime.readOnlyReason !== undefined) {
          throw invalid('plugin.protected', { id: input.id })
        }
        if (bundle === undefined && runtime === undefined) {
          throw invalid('plugin.protected', { id: input.id })
        }
        return {
          target: target(row),
          text: { key: 'people.plugin-enabled', params: { name: row['name'] as string, on: input.on } },
          async apply() {
            const result = runtime !== undefined
              ? await translate(() => manager(env).setPluginEnabled(runtime.entryId, input.on))
              : await translate(() => manager(env).setBundleEnabled(input.id, input.on))
            settled(result, input.id)
            return await outcome(env, actor, catalog, input.id)
          },
          inverse: () => ({ action: 'setPluginEnabled', input: { id: input.id, on: prior } }),
        }
      },
    }),
  ]
}

/** Value of `reauthConnector` when the member must finish signing in at the authorization server. */
const redirect = (authorizationUrl: string): JsonValue => ({ status: 'redirect', authorizationUrl })

function registerConnectorActions(env: PeopleEnv, catalog: Catalog): Array<() => void> {
  const { ctx, domain } = env
  const workspace = ctx.workspaceDomain
  const sk = workspace.schemaKit
  const connectorIdField = sk.entityRef(PLUGIN_KIND, { aliases: ['plugin', 'pluginId', 'connectorId'] })
  const testConnectorInput = sk.object({
    id: connectorIdField,
    ...connectorSchemaFields(sk),
  })
  const expireInput = sk.object({
    id: connectorIdField,
    note: sk.optional(sk.string({ max: 400 })),
  })
  const refInput = sk.object({ id: connectorIdField })
  const connectorOf = (id: string, spaceId: string): { row: Row; server: string } => {
    const row = catalog.rows(spaceId).find(item => item.id === id)
    if (row === undefined || row['kind'] !== 'connector') throw invalid('connector.not-connected', { id })
    return { row, server: id.slice(CONNECTOR_PREFIX.length) }
  }
  const put = async (actor: WorkspaceActor, id: string) => {
    await bump(domain, actor.spaceId, PLUGIN_KIND, id)
    return putPatch(PLUGIN_KIND, entityOf(env, actor, connectorOf(id, actor.spaceId).row, catalog))
  }
  const settleAlert = async (actor: WorkspaceActor, itemId: string): Promise<void> => {
    const item = ctx.humanInbox.get(itemId as InboxItemId)
    if (item?.state !== 'open') return
    await ctx.humanInbox.decide(item.id, 'done', { kind: 'human', principal: actor.id }, 'reauthorized')
  }
  return [
    workspace.registerAction('testConnector', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: PLUGIN_KIND,
      summary: 'Test connectivity and configuration for an MCP connector.',
      input: testConnectorInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const server = (input.id.startsWith(CONNECTOR_PREFIX) ? input.id.slice(CONNECTOR_PREFIX.length) : input.id).trim()
        if (server === '' || !SERVER_NAME_PATTERN.test(server)) throw invalid('connector.not-connected', { id: input.id })
        const row = catalog.rows(actor.spaceId).find(item => item.id === `${CONNECTOR_PREFIX}${server}`)
        const stored = scopedTable(domain.table('connector_config'), actor.spaceId).get(server)
        const targetText = input.target ?? stored?.target ?? (typeof row?.['desc'] === 'string' ? row['desc'] : undefined)
        const config = buildMcpClientConfig(ctx, server, {
          auth: input.auth ?? stored?.auth,
          transport: input.transport,
          target: targetText,
          args: input.args,
          headers: input.headers,
        })
        return {
          silent: true,
          target: { kind: PLUGIN_KIND, id: EntityId(`${CONNECTOR_PREFIX}${server}`), label: server },
          text: { key: 'people.connector-tested', params: { name: server } },
          async apply() {
            const runtime = ctx.get('mcpResources')
            if (runtime === undefined || typeof runtime.test !== 'function') {
              throw invalid('connector.runtime-absent')
            }
            const result = await translate(() => runtime.test(config))
            return { value: result, patches: [] }
          },
        }
      },
    }),
    workspace.registerAction('expireConnectorAuth', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: PLUGIN_KIND,
      summary: 'Mark an MCP connector authorization as expired and alert Space managers.',
      input: expireInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const { row, server } = connectorOf(input.id, actor.spaceId)
        if (row['conn'] === 'signin') throw invalid('connector.already-expired', { id: input.id })
        return {
          target: { kind: PLUGIN_KIND, id: row.id, label: row['name'] as string },
          text: { key: 'people.connector-expired', params: { name: row['name'] as string } },
          async apply() {
            const at = Date.now()
            const alert = await ctx.humanInbox.postSystemAlert({
              source: 'workspace-people', incidentId: `connector-${server}-${at}`, to: approversOf(env, actor),
              title: `Reauthorize ${server}`,
              body: input.note ?? 'Authorization expired. Agents that use this connector cannot read data until it is renewed.',
              basis: { trigger: `connector:${server}` },
            })
            await domain.transaction((tx) => {
              scopedTxTable(tx.table('connector'), actor.spaceId).put(server, {
                spaceId: actor.spaceId, expiredAt: at, itemId: alert.item.id, ...input.note === undefined ? {} : { note: input.note },
              })
            })
            return { value: alert.item.id, patches: [await put(actor, input.id)] }
          },
          inverse: () => ({ action: 'reauthConnector', input: { id: input.id } }),
        }
      },
    }),
    workspace.registerAction('reauthConnector', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: PLUGIN_KIND,
      summary: 'Reconnect or begin OAuth reauthorization for an MCP connector.',
      input: refInput,
      plan(input, actor) {
        // A member signs in; an agent cannot approve its own access.
        if (actor.kind === 'agent') throw forbidden('approve.own', { kind: PLUGIN_KIND, id: EntityId(input.id) })
        requireManager(ctx, actor)
        const { row, server } = connectorOf(input.id, actor.spaceId)
        if (row['conn'] !== 'signin' && row['conn'] !== 'error') throw invalid('connector.no-reauth', { id: input.id })
        return {
          target: { kind: PLUGIN_KIND, id: row.id, label: row['name'] as string },
          text: { key: 'people.connector-reauthorized', params: { name: row['name'] as string } },
          async apply() {
            const runtime = ctx.mcpResources
            const sign = row['oauth'] === true ? await translate(() => runtime.oauth(server).begin()) : undefined
            if (sign?.status === 'redirect') return { value: redirect(sign.authorizationUrl), patches: [] }
            if (sign === undefined) await translate(() => runtime.reconnect(server))
            const expired = scopedTable(domain.table('connector'), actor.spaceId).get(server)
            await domain.transaction((tx) => { scopedTxTable(tx.table('connector'), actor.spaceId).delete(server) })
            if (expired !== undefined) await settleAlert(actor, expired.itemId)
            return { value: { status: 'authorized' } as JsonValue, patches: [await put(actor, input.id)] }
          },
        }
      },
    }),
  ]
}

/**
 * Register the `plugin` kind with `installPlugin`, `removePlugin`, `setPluginEnabled`, `expireConnectorAuth`, and
 * `reauthConnector`.
 * @param env - services and revision counters.
 * @param catalog - the snapshot the kind serves, from {@link loadCatalog}.
 * @returns one disposer that removes the registrations.
 */
export function registerPlugins(env: PeopleEnv, catalog: Catalog): () => void {
  let refreshQueued = false
  let disposed = false
  const isDisposed = (): boolean => disposed
  let lastSnapshotKey = ''
  const snapshotKey = (): string => catalog.rows()
    .map(row => `${row.id}:${row['on'] === true ? '1' : '0'}:${row['grantable'] === true ? '1' : '0'}:${JSON.stringify(row['grantLevels'] ?? [])}`)
    .join('|')
  lastSnapshotKey = snapshotKey()
  const scheduleRefresh = (): void => {
    if (refreshQueued || isDisposed()) return
    refreshQueued = true
    queueMicrotask(() => {
      refreshQueued = false
      if (isDisposed()) return
      void catalog.refresh().then(async () => {
        if (isDisposed()) return
        const nextKey = snapshotKey()
        if (nextKey === lastSnapshotKey) return
        lastSnapshotKey = nextKey
        const spaces = env.ctx.spaceRegistry.listSpaces()
        for (const space of spaces) {
          if (isDisposed()) return
          const rows = catalog.rows(space.id)
          for (const row of rows) {
            if (isDisposed()) return
            await bump(env.domain, space.id, PLUGIN_KIND, row.id)
          }
          if (isDisposed()) return
          const actor: WorkspaceActor = { kind: 'human', id: 'system', spaceId: space.id }
          const patches = rows.map(row => putPatch(PLUGIN_KIND, entityOf(env, actor, row, catalog)))
          if (patches.length > 0) env.ctx.workspaceDomain.announce(space.id, patches)
        }
      }).catch(() => undefined)
    })
  }
  const disposers = [
    () => { disposed = true },
    env.ctx.on('plugin-manager/changed', scheduleRefresh),
    env.ctx.on('tools/change', scheduleRefresh),
    env.ctx.workspaceDomain.registerKind(PLUGIN_KIND, {
      descriptor: {
        summary: 'Workspace plugin bundle, capability, runtime module, or MCP connector.',
        searchableFields: ['name', 'desc', 'kind', 'category'],
        summarize: summarizePlugin,
        resolveRef(query, actor) {
          const entities = catalog.rows(actor.spaceId).map(row => entityOf(env, actor, row, catalog))
          return resolveFromEntities(PLUGIN_KIND, entities, summarizePlugin, query)
        },
      },
      list: (filter, actor) => {
        const wanted = filter.where?.['kind']
        return pageOf(catalog.rows(actor.spaceId).filter(row => wanted === undefined || row['kind'] === wanted).map(row => entityOf(env, actor, row, catalog)), filter)
      },
      get: (id, actor) => {
        const row = catalog.rows(actor.spaceId).find(item => item.id === id)
        return row === undefined ? undefined : entityOf(env, actor, row, catalog)
      },
    }),
    ...registerBundleActions(env, catalog),
    ...registerConnectorActions(env, catalog),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
