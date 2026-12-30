/**
 * The `plugin` kind and the plugin and connector actions. A row is an installable bundle of the plugin manager, an
 * attested capability plugin, a runtime Cordis loader entry, or an MCP server (kind `connector`, id `mcp:<server>`).
 * Catalog rows come from a snapshot that start-up and every plugin action refresh, because the plugin manager and
 * inventory list asynchronously while a kind adapter reads synchronously.
 * @module @moonweaveai/orsus-experimental-workspace-people/plugins
 */

import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { BundleInfo, ChangeResult, PluginInfo, PluginToolInfo, RestartReason } from '@moonweaveai/orsus-plugin-manager'
import type {} from '@moonweaveai/orsus-mcp-resources'
import { MCP_PLUGIN_PREFIX, ResidentId, resolvePluginPermissions, type PluginPermission } from '@moonweaveai/orsus-experimental-resident'
import { CAPABILITY_PLUGIN_MAP } from '@moonweaveai/orsus-experimental-resident-profile-controller'
import type { InboxItemId } from '@moonweaveai/orsus-experimental-human-inbox/types'
import {
  EXTENSION_CATEGORIES, EXTENSION_DOMAIN_CATEGORIES,
  type ExtensionCategory, type ExtensionDomainCategory, type PluginCategory, type PluginGroup,
} from './extension-types.ts'
import { amendWithApproval } from './charterAutonomy.ts'
import {
  EntityId, type EntityPatch, type EntitySummary, type SchemaKit, type SemanticField, type WorkspaceActor,
  type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import { scopedTable, scopedTxTable, unscopeKey } from '@moonweaveai/orsus-storage-domain'
import { lifecycleFor, personEntity } from './people.ts'
import {
  PERSON_KIND, PLUGIN_KIND, bump, dropPatch, entityHref, forbidden, humanTitle, invalid, managesSpace, pageOf, putPatch,
  requireManager, resolveFromEntities, revOf, translate, withInFlightPerson, approverPrincipalFor,
  inResidentPresetScope, type PeopleEnv,
} from './support.ts'
import { carriesHiddenValue, hideArguments, hideSourceSecrets, hideTextSecrets, withoutSecrets } from './secret-input.ts'

/** Prefix identifying an MCP connector entity id (`mcp:<serverName>`). */
export const CONNECTOR_PREFIX = 'mcp:'
/** Cordis module name for MCP client entries in the profile patch. */
export const MCP_CLIENT_PLUGIN = '@moonweaveai/orsus-mcp-client'
/** Validation pattern matching valid `mcp-client` server namespaces. */
export const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/

const BUILTIN_PROFILE_BUNDLES: ReadonlySet<string> = new Set([
  'orsus-base', 'orsus-web-app', 'org-system-profile',
  'orsus-acp-app', 'orsus-headless', 'orsus-sdk-app', 'orsus-sdk-minimal',
  '@moonweaveai/orsus-base', '@moonweaveai/orsus-web-app', '@moonweaveai/org-system-profile',
  '@moonweaveai/orsus-experimental-org-system-profile',
  '@moonweaveai/orsus-acp-app', '@moonweaveai/orsus-headless', '@moonweaveai/orsus-sdk-app', '@moonweaveai/orsus-sdk-minimal',
])

const isInternalLayer = (name: string): boolean =>
  BUILTIN_PROFILE_BUNDLES.has(name) || name.endsWith('-app')

export { EXTENSION_CATEGORIES, EXTENSION_DOMAIN_CATEGORIES }
export type { ExtensionCategory, ExtensionDomainCategory, PluginCategory, PluginGroup }

const LEGACY_CATEGORY_MAP: Readonly<Record<string, ExtensionDomainCategory>> = {
  development: 'development',
  coding: 'development',
  code: 'development',
  engineering: 'development',
  git: 'development',
  research: 'research',
  'search-data': 'research',
  search: 'research',
  scholar: 'research',
  science: 'research',
  docs: 'docs',
  documentation: 'docs',
  productivity: 'docs',
  office: 'docs',
  knowledge: 'docs',
  'browser-desktop': 'browser-desktop',
  multimodal: 'browser-desktop',
  browser: 'browser-desktop',
  desktop: 'browser-desktop',
  cua: 'browser-desktop',
  design: 'browser-desktop',
  'data-ops': 'data-ops',
  devtools: 'data-ops',
  ops: 'data-ops',
  data: 'data-ops',
  database: 'data-ops',
  cloud: 'data-ops',
  infra: 'data-ops',
  communication: 'communication',
  messaging: 'communication',
  chat: 'communication',
  social: 'communication',
  custom: 'custom',
  core: 'custom',
}

/**
 * Normalize a canonical or legacy category identifier into one of the seven semantic domain categories.
 * @param raw - raw category string from metadata, manifests, or filters.
 * @returns normalized domain category, or undefined when unrecognized.
 */
export function normalizeExtensionCategory(raw: string | undefined): ExtensionDomainCategory | undefined {
  if (raw === undefined) return undefined
  const key = raw.trim().toLowerCase()
  if (key === '' || key === 'all') return undefined
  return LEGACY_CATEGORY_MAP[key]
}

/** Signals used to classify any plugin, MCP connector, or skill into a semantic domain category. */
export interface ExtensionCategorySignals {
  readonly id?: string | undefined
  readonly name?: string | undefined
  readonly desc?: string | undefined
  readonly target?: string | undefined
  readonly keywords?: readonly string[] | undefined
  readonly rawCategory?: string | undefined
}

const COMM_KEYWORDS = [
  'wechat', 'qq', 'slack', 'discord', 'feishu', 'lark', 'telegram', 'whatsapp',
  'teams', 'mail', 'email', 'gmail', 'outlook', 'feed', 'feeds', 'rss',
  'message', 'messages', 'messaging', 'chat', 'im', 'onebot', 'webhook',
  '通信', '消息', '订阅',
]
const BROWSER_KEYWORDS = [
  'browser', 'playwright', 'puppeteer', 'selenium', 'chromium', 'cdp',
  'computer', 'desktop', 'cua', 'xvfb', 'vnc', 'figma', 'vision', 'image',
  'screenshot', 'render', 'audio', 'voice', 'video', 'media', 'tts', 'stt',
  'pack-design', '浏览器', '桌面', '视觉', '渲染',
]
const RESEARCH_KEYWORDS = [
  'deep-research', 'research-loop', 'research', 'scholar', 'arxiv', 'pubmed',
  'openalex', 'crossref', 'web_search', 'web-search', 'perplexity', 'tavily',
  'exa', 'brave', 'serp', 'crawl', 'scrape', 'pack-ai-research', 'pack-science',
  '调研', '学术', '检索', '搜索',
]
const DOCS_KEYWORDS = [
  'docparse', 'notion', 'google-drive', 'gdrive', 'confluence', 'obsidian',
  'word', 'excel', 'powerpoint', 'pdf', 'markdown', 'docx', 'xlsx', 'pptx',
  'wiki', 'knowledge', 'notes', 'document', 'docs', 'calendar', 'slides',
  'sheets', 'spaces', 'content', 'work', 'office', '办公', '文档', '知识库', '表格',
]
const DATAOPS_KEYWORDS = [
  'postgres', 'postgresql', 'mysql', 'sqlite', 'mongodb', 'redis', 'clickhouse',
  'snowflake', 'bigquery', 'supabase', 'sentry', 'datadog', 'grafana',
  'prometheus', 'cloudflare', 'docker', 'container', 'kubernetes', 'k8s',
  'aws', 'gcp', 'azure', 'terraform', 'environment', 'environments', 'telemetry',
  'trace', 'profiler', 'benchmark', 'inspector', 'heartbeat', 'capability-catalog',
  'runtime', 'pack-systems', 'pack-finance', 'sql', 'database', 'analytics',
  'monitor', '数据', '运维', '容器', '监控',
]
const DEV_KEYWORDS = [
  'github', 'gitlab', 'bitbucket', 'linear', 'jira', 'shell', 'terminal',
  'bash', 'pwsh', 'code', 'coding', 'lsp', 'git', 'ptc', 'sandbox', 'ssh',
  'repo', 'subagent', 'subagents', 'agent-loop', 'loop', 'debug', 'test',
  'lint', 'build', 'compile', 'ci', 'cd', 'pr', 'pull-request',
  'pack-algorithms', 'pack-hardware', 'pack-build', '开发', '工程', '代码', '终端',
]

function matchesKeywordList(haystack: string, tokens: ReadonlySet<string>, list: readonly string[]): boolean {
  for (const kw of list) {
    if (/[^\x00-\x7f]/.test(kw) || kw.includes('-') || kw.includes('_')) {
      if (haystack.includes(kw)) return true
    } else if (tokens.has(kw)) {
      return true
    }
  }
  return false
}

/**
 * Classify a plugin, MCP server, or skill into one of the seven semantic domain categories
 * using explicit category metadata first and domain keyword heuristics second.
 * @param signals - identity, title, description, target, keywords, and optional raw category.
 * @returns resolved semantic domain category.
 */
export function classifyExtensionCategory(signals: ExtensionCategorySignals): ExtensionDomainCategory {
  const explicit = normalizeExtensionCategory(signals.rawCategory)
  if (explicit !== undefined && explicit !== 'custom') return explicit
  const haystack = [
    signals.id ?? '',
    signals.name ?? '',
    signals.desc ?? '',
    signals.target ?? '',
    ...(signals.keywords ?? []),
  ].join(' ').toLowerCase()
  const tokens = new Set(haystack.split(/[^a-z0-9]+/).filter(Boolean))
  if (matchesKeywordList(haystack, tokens, COMM_KEYWORDS)) return 'communication'
  if (matchesKeywordList(haystack, tokens, BROWSER_KEYWORDS)) return 'browser-desktop'
  if (matchesKeywordList(haystack, tokens, RESEARCH_KEYWORDS)) return 'research'
  if (matchesKeywordList(haystack, tokens, DATAOPS_KEYWORDS)) return 'data-ops'
  if (matchesKeywordList(haystack, tokens, DEV_KEYWORDS)) return 'development'
  if (matchesKeywordList(haystack, tokens, DOCS_KEYWORDS)) return 'docs'
  return explicit ?? 'custom'
}

/**
 * Derive concise, searchable tags for a plugin, MCP connector, or skill.
 * @param signals - category, keywords, transport, group, scope, and source metadata.
 * @returns deduplicated lowercase tag list (up to 10 tags).
 */
export function deriveExtensionTags(signals: {
  readonly id?: string | undefined
  readonly name?: string | undefined
  readonly category: ExtensionDomainCategory
  readonly keywords?: readonly string[] | undefined
  readonly transport?: string | undefined
  readonly group?: string | undefined
  readonly scope?: string | undefined
  readonly from?: string | undefined
}): string[] {
  const tags = new Set<string>([signals.category])
  if (signals.group !== undefined && signals.group !== '') tags.add(signals.group.toLowerCase())
  if (signals.transport !== undefined && signals.transport !== '') tags.add(signals.transport.toLowerCase())
  if (signals.scope !== undefined && signals.scope !== '') tags.add(signals.scope.toLowerCase())
  if (signals.from !== undefined && signals.from !== '') {
    const cleanFrom = signals.from.replace(/^@moonweaveai\/(?:orsus|dsh)-(?:experimental-)?/, '').replace(/-profile$/, '').toLowerCase()
    if (cleanFrom !== '' && cleanFrom.length <= 32) tags.add(cleanFrom)
  }
  for (const kw of signals.keywords ?? []) {
    const clean = kw.trim().toLowerCase()
    if (clean !== '' && clean.length <= 32) tags.add(clean)
  }
  if (signals.id !== undefined) {
    const base = signals.id.replace(/^mcp:/, '').replace(/^@moonweaveai\/(?:orsus|dsh)-(?:experimental-)?/, '').replace(/-profile$/, '')
    for (const part of base.split(/[^a-zA-Z0-9]+/).filter(p => p.length >= 2 && p.length <= 24)) {
      tags.add(part.toLowerCase())
    }
  }
  return [...tags].slice(0, 10)
}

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
    id: EntityId('subagents'), kind: 'plugin', group: 'capability', category: 'development',
    tags: ['development', 'subagents', 'delegation', 'core'],
    tier: 'core', installed: true, on: true, access: true,
    name: 'Subagents', titleLocalized: { en: 'Subagents', zh: '子智能体' }, desc: 'Depth, count and model for delegated agents.',
    tools: [
      { name: 'spawn_agent', desc: 'Start a subagent', perm: 'read' },
      { name: 'wait_agent', desc: 'Wait for a subagent result', perm: 'read' },
    ],
  },
  {
    id: EntityId('feeds'), kind: 'plugin', group: 'capability', category: 'communication',
    tags: ['communication', 'feeds', 'rss', 'subscriptions'],
    slotKey: 'feed', tier: 'core', installed: true, on: true, access: true,
    name: 'Feeds', titleLocalized: { en: 'Feeds', zh: '订阅源' }, desc: 'Browse sources and read collected updates.',
    tools: [
      { name: 'read_feed', desc: 'Read updates from a source', perm: 'read' },
    ],
  },
  {
    id: EntityId('web'), kind: 'plugin', group: 'capability', category: 'research',
    tags: ['research', 'web', 'search', 'fetch'],
    slotKey: 'web-search', tier: 'core', installed: true, on: true, access: true,
    name: 'Web search', titleLocalized: { en: 'Web search', zh: '网页搜索' }, desc: 'Search and page fetching for agents.',
    tools: [
      { name: 'web_search', desc: 'Search the web', perm: 'read' },
      { name: 'web_fetch', desc: 'Fetch and read a page', perm: 'ask' },
    ],
  },
  {
    id: EntityId('loop'), kind: 'plugin', group: 'capability', category: 'development',
    tags: ['development', 'agent-loop', 'tools', 'core'],
    slotKey: 'agent-loop', tier: 'core', installed: true, on: true, access: true,
    name: 'Agent loop', titleLocalized: { en: 'Agent loop', zh: '执行循环' }, desc: 'How agents dispatch tool calls.',
    tools: [],
  },
  {
    id: EntityId('terminal'), kind: 'plugin', group: 'capability', category: 'development',
    tags: ['development', 'terminal', 'shell', 'cli'],
    slotKey: 'shell', tier: 'core', installed: true, on: true, access: true,
    name: 'Terminal', titleLocalized: { en: 'Terminal', zh: '终端' }, desc: 'How long a command may run and how much it may print.',
    tools: [
      { name: 'run_command', desc: 'Run a command in the terminal', perm: 'ask' },
      { name: 'read_terminal', desc: 'Read output of a persistent terminal', perm: 'read' },
    ],
  },
  {
    id: EntityId('spaces'), kind: 'plugin', group: 'capability', category: 'docs',
    tags: ['docs', 'spaces', 'projects', 'workspace'],
    tier: 'core', installed: true, on: true, access: true,
    name: 'Spaces & projects', titleLocalized: { en: 'Spaces & projects', zh: '空间与项目' }, desc: 'Logical spaces, projects and formal project plans.',
    tools: [],
  },
  {
    id: EntityId('content'), kind: 'plugin', group: 'capability', category: 'docs',
    tags: ['docs', 'content', 'files', 'workspace'],
    tier: 'core', installed: true, on: true, access: true,
    name: 'Content', titleLocalized: { en: 'Space content', zh: '空间内容' }, desc: 'Find, read and edit Space content you authorize.',
    tools: [
      { name: 'read_file', desc: 'Read a file', perm: 'read' },
      { name: 'write_file', desc: 'Write a file', perm: 'ask' },
    ],
  },
  {
    id: EntityId('work'), kind: 'plugin', group: 'capability', category: 'docs',
    tags: ['docs', 'tasks', 'review', 'planning'],
    tier: 'core', installed: true, on: true, access: true,
    name: 'Tasks & review', titleLocalized: { en: 'Tasks & review', zh: '任务与评审' }, desc: 'Plan and assign tasks, track status, record independent review.',
    tools: [],
  },
  {
    id: EntityId('runtime'), kind: 'plugin', group: 'capability', category: 'data-ops',
    tags: ['data-ops', 'runtime', 'execution'],
    tier: 'core', installed: true, on: true, access: true,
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
    pluginNames: ['@moonweaveai/orsus-experimental-environment', '@moonweaveai/orsus-experimental-tool-environment', '@moonweaveai/orsus-experimental-environment-images'],
    row: {
      id: EntityId('environments'), kind: 'plugin', group: 'capability', category: 'data-ops',
      tags: ['data-ops', 'docker', 'containers', 'environments'],
      tier: 'core', installed: true, on: true, access: true,
      name: 'Isolated environments', titleLocalized: { en: 'Isolated environments', zh: '隔离环境' }, desc: 'Docker and OCI agent environments, digest-pinned image recipes, and human takeover view.',
      tools: [],
    },
  },
  {
    services: ['computerUse', 'browserEnvironment'],
    pluginNames: [
      '@moonweaveai/orsus-cua',
      '@moonweaveai/orsus-experimental-computer-use-env',
      '@moonweaveai/orsus-experimental-computer-use-cua-driver-native',
      '@moonweaveai/orsus-experimental-browser-use-stagehand-native',
      '@moonweaveai/orsus-experimental-browser-use-env',
    ],
    row: {
      id: EntityId('cua-browser'), kind: 'plugin', group: 'capability', category: 'browser-desktop',
      tags: ['browser-desktop', 'cua', 'browser', 'desktop', 'cdp'],
      tier: 'core', installed: true, on: true, access: true,
      name: 'Computer & browser use (CUA)', titleLocalized: { en: 'Computer & browser use (CUA)', zh: '电脑与浏览器操作 (CUA)' }, desc: 'Isolated Xvfb/VNC desktop control, AT-SPI inspection, managed Chromium CDP, and live human takeover.',
      tools: [],
    },
  },
  {
    services: ['environmentImages'],
    pluginNames: ['@moonweaveai/orsus-experimental-environment-images'],
    row: {
      id: EntityId('docparse'), kind: 'plugin', group: 'capability', category: 'docs',
      tags: ['docs', 'pdf', 'markdown', 'docparse', 'ocr'],
      tier: 'core', installed: true, on: true, access: true,
      name: 'PDF to Markdown (Docparse)', titleLocalized: { en: 'PDF to Markdown (Docparse)', zh: 'PDF 转 Markdown' }, desc: 'Containerized PDF-to-Markdown engines (Docling, MinerU, GROBID, olmOCR) with math, tables, figures, and evidence tracking.',
      tools: [],
    },
  },
  {
    services: ['deepResearch', 'scholar'],
    pluginNames: ['@moonweaveai/orsus-experimental-deep-research', '@moonweaveai/orsus-experimental-scholar'],
    row: {
      id: EntityId('deep-research'), kind: 'plugin', group: 'capability', category: 'research',
      tags: ['research', 'scholar', 'arxiv', 'pubmed', 'openalex'],
      tier: 'core', installed: true, on: true, access: true,
      name: 'Deep research & scholar', titleLocalized: { en: 'Deep research & scholar', zh: '深度研究与学术检索' }, desc: 'Multi-phase deep research workflows and academic literature search across OpenAlex, arXiv, Crossref, and PubMed.',
      tools: [],
    },
  },
  {
    services: ['researchLoop', 'evolve'],
    pluginNames: ['@moonweaveai/orsus-experimental-research-loop', '@moonweaveai/orsus-experimental-evolve'],
    row: {
      id: EntityId('research-loop'), kind: 'plugin', group: 'capability', category: 'research',
      tags: ['research', 'experiments', 'evolution'],
      tier: 'core', installed: true, on: true, access: true,
      name: 'Research loop & evolution', titleLocalized: { en: 'Research loop & evolution', zh: '研究循环与程序演化' }, desc: 'Hypothesis-experiment-manuscript research campaigns and evaluator-guided program evolution.',
      tools: [],
    },
  },
  {
    services: ['verifiers', 'render', 'evidence'],
    pluginNames: ['@moonweaveai/orsus-experimental-verify', '@moonweaveai/orsus-experimental-render', '@moonweaveai/orsus-experimental-evidence'],
    row: {
      id: EntityId('verify-render'), kind: 'plugin', group: 'capability', category: 'browser-desktop',
      tags: ['browser-desktop', 'render', 'visual', 'verification'],
      tier: 'core', installed: true, on: true, access: true,
      name: 'Visual render & verification', titleLocalized: { en: 'Visual render & verification', zh: '视觉渲染与验证' }, desc: 'Deterministic visual rendering feedback loops, claim evidence ledgers, and executable verifiers.',
      tools: [],
    },
  },
  {
    services: ['heartbeat', 'harnessLearning'],
    pluginNames: ['@moonweaveai/orsus-experimental-heartbeat', '@moonweaveai/orsus-experimental-harness-learning'],
    row: {
      id: EntityId('autonomy-heartbeat'), kind: 'plugin', group: 'capability', category: 'data-ops',
      tags: ['data-ops', 'heartbeat', 'autonomy', 'learning'],
      tier: 'core', installed: true, on: true, access: true,
      name: 'Works on its own & skill learning', titleLocalized: { en: 'Works on its own & skill learning', zh: '主动做事与自学习' }, desc: 'Lets agents look after things on a schedule and suggest improvements to their own skills.',
      tools: [],
    },
  },
  {
    services: ['capabilities', 'intervention'],
    pluginNames: ['@moonweaveai/orsus-experimental-capability-catalog', '@moonweaveai/orsus-experimental-taint', '@moonweaveai/orsus-experimental-intervention'],
    row: {
      id: EntityId('capability-catalog'), kind: 'plugin', group: 'capability', category: 'data-ops',
      tags: ['data-ops', 'catalog', 'safety', 'taint'],
      tier: 'core', installed: true, on: true, access: true,
      name: 'Capability catalog & safety', titleLocalized: { en: 'Capability catalog & safety', zh: '能力目录与安全协同' }, desc: 'Ranked capability search and requests, data taint gates, and structured human escalation.',
      tools: [],
    },
  },
  {
    services: ['integrations'],
    pluginNames: ['@moonweaveai/orsus-experimental-integrations'],
    row: {
      id: EntityId('integrations'), kind: 'plugin', group: 'capability', category: 'communication',
      tags: ['communication', 'integrations', 'apps', 'oauth'],
      tier: 'core', installed: true, on: true, access: true,
      name: 'Integrations', titleLocalized: { en: 'Integrations', zh: '集成应用' }, desc: 'Connected workspace apps, OAuth integrations, and third-party automation tools.',
      tools: [],
    },
  },
  {
    services: ['workflowEngine'],
    pluginNames: ['@moonweaveai/orsus-tool-workflow', '@moonweaveai/orsus-workflow-ptc'],
    row: {
      id: EntityId('workflow'), kind: 'plugin', group: 'capability', category: 'development',
      tags: ['development', 'workflow', 'automation', 'ptc'],
      tier: 'core', installed: true, on: true, access: true,
      name: 'Workflows', titleLocalized: { en: 'Workflows', zh: '工作流' }, desc: 'Multi-step deterministic workflows and programmable task orchestration.',
      tools: [],
    },
  },
]

/**
 * Shared Stage 2 infrastructure modules already owned by {@link STAGE2_CORE_CAPABILITIES}.
 * Domain packs that declare these as conditional dependencies do not hijack their grant targets.
 */
const SHARED_STAGE2_INFRA_MODULES: ReadonlySet<string> = new Set([
  '@moonweaveai/orsus-experimental-evidence',
  '@moonweaveai/orsus-experimental-render',
  '@moonweaveai/orsus-experimental-research-loop',
  '@moonweaveai/orsus-experimental-scholar',
  '@moonweaveai/orsus-experimental-tool-environment',
  '@moonweaveai/orsus-experimental-capability-catalog',
  '@moonweaveai/orsus-experimental-intervention',
])

const OFFICIAL_DOMAIN_PACK_PREFIX = '@moonweaveai/orsus-experimental-pack-'

/**
 * Validate a flat string-to-string record field (HTTP headers or environment variables) for schemaKit actions.
 * @param description - schema description for the record field.
 * @param label - human-readable entry label used in validation errors.
 * @param maxValueLength - maximum length of each string value.
 * @returns semantic field validating flat string records.
 */
export function stringRecordField(
  description: string,
  label: string,
  maxValueLength = 2000,
): SemanticField<Record<string, string>> {
  return {
    meta: { type: 'record<string>', required: true, description },
    parse(raw, fieldName) {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        return { ok: false, message: `Field '${fieldName}' must be an object.` }
      }
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(raw)) {
        if (k.length < 1 || k.length > 120) {
          return { ok: false, message: `${label} name '${k}' must be 1 to 120 characters.` }
        }
        if (typeof v !== 'string' || v.length > maxValueLength) {
          return { ok: false, message: `${label} '${k}' must be a string of at most ${maxValueLength} characters.` }
        }
        out[k] = v
      }
      return { ok: true, value: out }
    },
  }
}

function connectorSchemaFields(sk: SchemaKit) {
  const headersField = stringRecordField('Extra HTTP headers for a streamable-http MCP connector.', 'Header', 2000)
  const envField = stringRecordField('Extra environment variables for a stdio MCP connector.', 'Environment variable', 4000)
  return {
    auth: sk.optional(sk.enum(['oauth', 'apikey', 'local'] as const)),
    transport: sk.optional(sk.enum(['stdio', 'streamable-http'] as const)),
    target: sk.optional(sk.string({ max: 1000 })),
    args: sk.optional(sk.array(sk.string({ max: 500 }), { max: 64 })),
    headers: sk.optional(headersField),
    env: sk.optional(envField),
    cwd: sk.optional(sk.string({ max: 1000 })),
    category: sk.optional(sk.enum(EXTENSION_DOMAIN_CATEGORIES)),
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
export interface ConfigEditorLike {
  entries(): readonly ConfigEntryLike[]
  addEntry(row: {
    readonly id: string
    readonly name: string
    readonly disabled?: boolean
    readonly config?: Record<string, unknown>
  }): Promise<void>
  edit?(
    entry: ConfigEntryLike,
    change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>,
  ): Promise<void>
  removeEntry(id: string): Promise<void>
  profileOwnedEntryIds?(): ReadonlySet<string>
  describe?(entry: ConfigEntryLike): { readonly profileOwned?: boolean }
}

/**
 * Type guard verifying that a {@link ConfigEditorLike} exposes an in-place `edit()` method.
 * @param editor - config editor handle to inspect.
 * @returns true when `editor.edit` is callable.
 */
export function hasConfigEditorEdit(
  editor: ConfigEditorLike,
): editor is ConfigEditorLike & Required<Pick<ConfigEditorLike, 'edit'>> {
  return typeof editor.edit === 'function'
}

/** Persisted MCP connector secret payload stored in `ctx.credentials` when mounted. */
export interface ConnectorSecretPayload {
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly env?: Readonly<Record<string, string>> | undefined
}

interface ConnectorCredentialsPort {
  readRecord(key: string): Promise<{ readonly kind?: string; readonly payload?: unknown } | undefined>
  modifyRecord(
    key: string,
    mutate: (current: unknown) => Promise<{ readonly kind: 'grant'; readonly payload: unknown } | undefined>,
  ): Promise<unknown>
  deleteRecord(key: string): Promise<void>
}

function connectorCredentialsOf(ctx: PeopleEnv['ctx']): ConnectorCredentialsPort | undefined {
  const service: unknown = ctx.get('credentials' as string)
  if (typeof service !== 'object' || service === null) return undefined
  if (!('readRecord' in service) || typeof service.readRecord !== 'function') return undefined
  if (!('modifyRecord' in service) || typeof service.modifyRecord !== 'function') return undefined
  if (!('deleteRecord' in service) || typeof service.deleteRecord !== 'function') return undefined
  return service as ConnectorCredentialsPort
}

function credentialKeySlug(raw: string, maxLen: number): string {
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, maxLen).replace(/-+$/g, '')
  return cleaned || 'x'
}

/**
 * Derive a deterministic two-segment credential record key (`mcp-connector/s-...`) valid under `parseCredentialKey`.
 * @param spaceId - Space owning the connector.
 * @param server - MCP server namespace.
 * @returns valid `<scope>/<id>` key for `ctx.credentials` record storage.
 */
export function connectorSecretKey(spaceId: string, server: string): string {
  const digest = createHash('sha256').update(`${spaceId}\0${server}`, 'utf8').digest('hex').slice(0, 12)
  return `mcp-connector/s-${credentialKeySlug(spaceId, 20)}-${credentialKeySlug(server, 24)}-${digest}`
}

function parseStringRecord(raw: unknown): Record<string, string> | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (key !== '' && typeof value === 'string') out[key] = value
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * Persist optional MCP connector `headers`/`env` secrets in `ctx.credentials` when mounted.
 * Deletes the record when neither `headers` nor `env` has entries.
 * @param ctx - Host context.
 * @param spaceId - Space owning the connector.
 * @param server - MCP server namespace.
 * @param secrets - optional `headers` and `env` maps.
 */
export async function saveConnectorSecrets(
  ctx: PeopleEnv['ctx'],
  spaceId: string,
  server: string,
  secrets: ConnectorSecretPayload,
): Promise<void> {
  const creds = connectorCredentialsOf(ctx)
  if (creds === undefined) return
  const headers = secrets.headers !== undefined && Object.keys(secrets.headers).length > 0 ? { ...secrets.headers } : undefined
  const env = secrets.env !== undefined && Object.keys(secrets.env).length > 0 ? { ...secrets.env } : undefined
  const key = connectorSecretKey(spaceId, server)
  if (headers === undefined && env === undefined) {
    await creds.deleteRecord(key)
    return
  }
  const payload: Record<string, Record<string, string>> = {
    ...(headers === undefined ? {} : { headers }),
    ...(env === undefined ? {} : { env }),
  }
  await creds.modifyRecord(key, () => Promise.resolve({ kind: 'grant' as const, payload }))
}

/**
 * Read persisted MCP connector `headers`/`env` secrets from `ctx.credentials` when mounted.
 * @param ctx - Host context.
 * @param spaceId - Space owning the connector.
 * @param server - MCP server namespace.
 * @returns persisted secrets, or undefined when unavailable or empty.
 */
export async function readConnectorSecrets(
  ctx: PeopleEnv['ctx'],
  spaceId: string,
  server: string,
): Promise<ConnectorSecretPayload | undefined> {
  const creds = connectorCredentialsOf(ctx)
  if (creds === undefined) return undefined
  try {
    const record = await creds.readRecord(connectorSecretKey(spaceId, server))
    if (record?.kind !== 'grant' || typeof record.payload !== 'object' || record.payload === null || Array.isArray(record.payload)) {
      return undefined
    }
    const payload = record.payload as Record<string, unknown>
    const headers = parseStringRecord(payload['headers'])
    const env = parseStringRecord(payload['env'])
    if (headers === undefined && env === undefined) return undefined
    return {
      ...(headers === undefined ? {} : { headers }),
      ...(env === undefined ? {} : { env }),
    }
  } catch (_error: unknown) {
    return undefined
  }
}

/**
 * Remove persisted MCP connector secrets from `ctx.credentials` when mounted.
 * @param ctx - Host context.
 * @param spaceId - Space owning the connector.
 * @param server - MCP server namespace.
 */
export async function deleteConnectorSecrets(
  ctx: PeopleEnv['ctx'],
  spaceId: string,
  server: string,
): Promise<void> {
  const creds = connectorCredentialsOf(ctx)
  if (creds === undefined) return
  await creds.deleteRecord(connectorSecretKey(spaceId, server))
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
 * Convert an internal `@moonweaveai/orsus-*` package identifier into a readable display label.
 * @param raw - package name or module identifier.
 * @returns humanized title for internal Orsus packages, or `raw` unchanged.
 */
export function humanizePackageName(raw: string): string {
  if (!raw.startsWith('@moonweaveai/orsus-')) return raw
  const stripped = raw
    .slice('@moonweaveai/orsus-'.length)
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
  return state?.status === 'failed' && state.lastError !== undefined ? { connNote: hideTextSecrets(state.lastError) } : {}
}

function toolPermOf(effect: PluginToolInfo['effect']): 'read' | 'ask' | 'write' {
  return effect === 'read' ? 'read' : effect === 'write' ? 'write' : 'ask'
}

function toPluginTool(tool: PluginToolInfo): JsonValue {
  return { name: tool.name, desc: tool.description, perm: toolPermOf(tool.effect) }
}

/**
 * Read the optional `configEditor` service from the Host context when mounted.
 * @param ctx - Host context.
 * @returns config editor handle, or undefined when unavailable.
 */
export function readConfigEditor(ctx: PeopleEnv['ctx']): ConfigEditorLike | undefined {
  const raw: unknown = ctx.get('configEditor' as string)
  if (typeof raw !== 'object' || raw === null) return undefined
  if (!('entries' in raw) || typeof raw.entries !== 'function') return undefined
  if (!('addEntry' in raw) || typeof raw.addEntry !== 'function') return undefined
  if (!('removeEntry' in raw) || typeof raw.removeEntry !== 'function') return undefined
  return raw as ConfigEditorLike
}

/**
 * Canonical profile patch entry id for one MCP server namespace.
 * @param server - MCP server name.
 * @returns patch entry id (`mcp-<server>`).
 */
export function mcpEntryId(server: string): string {
  return `mcp-${server}`
}

/**
 * Find an existing MCP client entry in `configEditor` by `serverName` or canonical id.
 * @param editor - Host config editor.
 * @param server - MCP server name.
 * @returns matching config entry, or undefined.
 */
export function findMcpEntry(editor: ConfigEditorLike, server: string): ConfigEntryLike | undefined {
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

/** Options accepted when synthesizing a canonical `@moonweaveai/orsus-mcp-client` config. */
export interface BuildMcpClientConfigOptions {
  readonly auth?: 'oauth' | 'apikey' | 'local' | undefined
  readonly transport?: 'stdio' | 'streamable-http' | undefined
  readonly target?: string | undefined
  readonly args?: readonly string[] | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly env?: Readonly<Record<string, string>> | undefined
  readonly cwd?: string | undefined
}

/**
 * Build a canonical `@moonweaveai/orsus-mcp-client` configuration object for stdio or Streamable HTTP servers.
 * @param ctx - Host context (used to derive OAuth callback origin when `auth` is `'oauth'`).
 * @param server - validated MCP server namespace.
 * @param options - transport, command/URL target, args, headers, env, and cwd options.
 * @returns JSON-serializable `mcp-client` configuration ready for `configEditor` or `mcpResources.test`.
 */
export function buildMcpClientConfig(
  ctx: PeopleEnv['ctx'],
  server: string,
  options: BuildMcpClientConfigOptions,
): Record<string, JsonValue> {
  const target = (options.target ?? '').trim()
  const transport = options.transport
    ?? (options.auth === 'local' || (target !== '' && !/^https?:\/\//i.test(target)) ? 'stdio' : 'streamable-http')
  if (transport === 'stdio') {
    const parsed = options.args !== undefined
      ? { command: target, args: [...options.args] }
      : splitCommand(target)
    const config: Record<string, JsonValue> = {
      transport: 'stdio',
      serverName: server,
      command: parsed.command,
      args: parsed.args,
      failOnStartupError: false,
    }
    if (options.env !== undefined && Object.keys(options.env).length > 0) {
      config['env'] = { ...options.env }
    }
    if (options.cwd !== undefined && options.cwd.trim() !== '') {
      config['cwd'] = options.cwd.trim()
    }
    return config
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

/** Server namespace of a configured MCP client entry: its `serverName`, else the id after `mcp-`, else empty. */
function configuredServerName(config: Readonly<Record<string, unknown>>, entryId: string): string {
  if (typeof config['serverName'] === 'string' && config['serverName'] !== '') return config['serverName']
  return entryId.startsWith('mcp-') ? entryId.slice(4) : ''
}

function extractMcpPluginIdFromToolName(toolName: string): string | undefined {
  if (!toolName.startsWith('mcp__')) return undefined
  const rest = toolName.slice('mcp__'.length)
  const sep = rest.indexOf('__')
  if (sep <= 0) return undefined
  return `${CONNECTOR_PREFIX}${rest.slice(0, sep)}`
}

interface ToolScan {
  readonly schemas: readonly { readonly name: string; readonly description: string }[]
  readonly attested: readonly PluginToolInfo[]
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
      if (getTool === undefined || attestedEffect === undefined) {
        const inferredMcp = extractMcpPluginIdFromToolName(name)
        if (inferredMcp !== undefined) {
          const key = `${inferredMcp}\0${name}`
          if (!seenAttested.has(key)) {
            seenAttested.add(key)
            attested.push({ plugin: inferredMcp, name, description, effect: 'write' })
          }
        }
        continue
      }
      const def: unknown = getTool(name, scopeKey)
      if (def === undefined) continue
      const att: unknown = attestedEffect(def)
      if (typeof att === 'object' && att !== null && 'intrinsic' in att && att.intrinsic === true) continue
      const attestedPlugin = typeof att === 'object' && att !== null && 'plugin' in att && typeof att.plugin === 'string'
        ? att.plugin
        : undefined
      const defMcpServer = typeof def === 'object' && def !== null && 'mcpServer' in def && typeof def.mcpServer === 'string' && def.mcpServer !== ''
        ? `${CONNECTOR_PREFIX}${def.mcpServer}`
        : undefined
      const plugin = attestedPlugin ?? defMcpServer ?? extractMcpPluginIdFromToolName(name)
      const effect = typeof att === 'object' && att !== null && 'effect' in att
        && (att.effect === 'read' || att.effect === 'write' || att.effect === 'varies')
        ? att.effect
        : (defMcpServer !== undefined || extractMcpPluginIdFromToolName(name) !== undefined ? 'write' : 'unattested')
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

  await inResidentPresetScope(ctx, (scopeKey) => { scanScope(scopeKey) })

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
  // A selected bundle whose package cannot be found stays manageable, so a person can switch it off or remove it.
  const installed = bundle.installed || bundle.availability === 'installation' || bundle.enabled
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
  const official = bundle.official || bundle.name.startsWith(OFFICIAL_DOMAIN_PACK_PREFIX)
  const displayName = textOf(bundle.meta?.title, humanizePackageName(bundle.name))
  const displayDesc = textOf(bundle.meta?.description, bundle.description ?? '')
  const category = classifyExtensionCategory({
    id: bundle.name,
    name: displayName,
    desc: displayDesc,
    keywords: bundle.rows.map(row => row.moduleName),
  })
  const tags = deriveExtensionTags({
    id: bundle.name,
    name: displayName,
    category,
    group: 'bundle',
    keywords: bundle.rows.map(row => row.rowId),
  })
  return {
    grantTargets,
    grantLevels,
    row: {
      id: EntityId(bundle.name),
      kind: 'plugin',
      group: 'bundle',
      category,
      tags,
      pkg: bundle.name,
      name: displayName,
      desc: displayDesc,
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
      ...bundle.error === undefined ? {} : {
        error: bundle.error.code,
        ...bundle.error.diagnostic === undefined || bundle.error.diagnostic === '' ? {} : { errorDetail: bundle.error.diagnostic },
      },
    },
  }
}

/** One grantable catalog entry with its concrete runtime plugin or MCP targets and supported levels. */
export interface GrantableCatalogEntry {
  readonly id: string
  readonly targets: readonly string[]
  readonly levels: readonly GrantLevel[]
}

/** Supplementary non-schema runtime metadata recorded for an MCP connector in one Space. */
export interface ConnectorRuntimeMeta {
  readonly category?: ExtensionDomainCategory | undefined
  readonly tags?: readonly string[] | undefined
  readonly env?: Readonly<Record<string, string>> | undefined
  readonly cwd?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
}

/** Catalog snapshot of the plugin kind. */
export interface Catalog {
  /** Reads the plugin manager, inventory, and tool registry to replace the plugin snapshot. */
  refresh(): Promise<void>
  /**
   * Whether the registered tools or MCP servers differ from those of the last refresh. A Session registers its tools
   * when it opens, and most of those registrations add nothing to the catalog.
   */
  toolsChanged(): Promise<boolean>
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
  /** Record supplementary category, tags, env, cwd, or headers metadata for a Space's MCP connector. */
  setConnectorMeta(spaceId: string, serverName: string, meta: ConnectorRuntimeMeta): void
  /** Read supplementary runtime metadata stored for a Space's MCP connector, when present. */
  getConnectorMeta(spaceId: string, serverName: string): ConnectorRuntimeMeta | undefined
  /** Delete supplementary runtime metadata stored for a Space's MCP connector. */
  clearConnectorMeta(spaceId: string, serverName: string): void
  /**
   * Command line or address of a connector with its secrets, as last read by {@link Catalog.rows}. Rows hide
   * those secrets, so a connection test reads this instead.
   * @param spaceId - Space of the rows.
   * @param serverName - MCP server namespace.
   * @returns the text, or undefined when the connector has none.
   */
  connectorTarget(spaceId: string, serverName: string): string | undefined
  /**
   * Dynamically mount `@moonweaveai/orsus-mcp-client` on `ctx.root` when `configEditor` is absent.
   * Disposes any prior dynamic fiber for `serverName` before mounting.
   * @param serverName - validated MCP server namespace.
   * @param mcpConfig - canonical `mcp-client` configuration.
   * @returns true when mounted on a live tool registry, false when skipped in minimal hosts.
   */
  mountDynamicMcp(serverName: string, mcpConfig: Readonly<Record<string, unknown>>): Promise<boolean>
  /**
   * Stop and dispose any dynamically mounted `@moonweaveai/orsus-mcp-client` fiber for `serverName`.
   * @param serverName - MCP server namespace.
   */
  unmountDynamicMcp(serverName: string): Promise<void>
  /** Whether a dynamically mounted `@moonweaveai/orsus-mcp-client` fiber is currently active for `serverName`. */
  hasDynamicMcp(serverName: string): boolean
  /** Ephemerally stash removed connector secrets in memory for same-session undo (never persisted). */
  stashUndoConnectorSecrets(spaceId: string, serverName: string, secrets: ConnectorSecretPayload | undefined): void
  /** Pop ephemerally stashed connector secrets for same-session undo. */
  takeUndoConnectorSecrets(spaceId: string, serverName: string): ConnectorSecretPayload | undefined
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
  const runtimeEntriesBySuffix = new Map<string, PluginInfo | 'ambiguous'>()
  const grantTargetsMap = new Map<string, readonly string[]>()
  const grantLevelsMap = new Map<string, readonly GrantLevel[]>()
  const connectorMetaMap = new Map<string, ConnectorRuntimeMeta>()
  const undoSecrets = new Map<string, ConnectorSecretPayload>()
  const dynamicMcpFibers = new Map<string, { dispose(): void | Promise<void> }>()
  const dynamicMcpConfigs = new Map<string, Readonly<Record<string, unknown>>>()
  const connectorMetaKey = (spaceId: string, serverName: string): string => `${spaceId}\0${serverName}`
  const connectorTargets = new Map<string, string>()

  const unmountDynamicMcp = async (serverName: string): Promise<void> => {
    const existing = dynamicMcpFibers.get(serverName)
    dynamicMcpFibers.delete(serverName)
    dynamicMcpConfigs.delete(serverName)
    if (existing !== undefined) {
      try {
        await existing.dispose()
      } catch (error: unknown) {
        ctx.logger.warn(`workspace-people: failed to dispose dynamic MCP client "${serverName}": ${String(error)}`)
      }
    }
  }

  const mountDynamicMcp = async (serverName: string, mcpConfig: Readonly<Record<string, unknown>>): Promise<boolean> => {
    await unmountDynamicMcp(serverName)
    const root = ctx.root
    const rawTools: unknown = root.get('tools' as string)
    if (
      typeof rawTools !== 'object'
      || rawTools === null
      || !('register' in rawTools)
      || typeof rawTools.register !== 'function'
      || typeof root.plugin !== 'function'
    ) {
      return false
    }
    const spec: string = MCP_CLIENT_PLUGIN
    const mod: unknown = await import(spec)
    const fork = await root.plugin(mod as never, mcpConfig as never)
    dynamicMcpFibers.set(serverName, { dispose: () => fork.dispose() })
    dynamicMcpConfigs.set(serverName, structuredClone(mcpConfig))
    return true
  }

  // Hydrate persisted connector metadata and secrets across host restarts.
  for (const [physicalKey, cfg] of domain.table('connector_config').entries()) {
    if (cfg.removed === true) continue
    const serverName = unscopeKey(cfg.spaceId, physicalKey) ?? physicalKey
    const persistedCategory = normalizeExtensionCategory(cfg.category)
    const persistedSecrets = await readConnectorSecrets(ctx, cfg.spaceId, serverName)
    if (
      persistedCategory !== undefined
      || cfg.cwd !== undefined
      || persistedSecrets?.headers !== undefined
      || persistedSecrets?.env !== undefined
    ) {
      connectorMetaMap.set(connectorMetaKey(cfg.spaceId, serverName), {
        ...(persistedCategory === undefined ? {} : { category: persistedCategory }),
        ...(cfg.cwd === undefined ? {} : { cwd: cfg.cwd }),
        ...(persistedSecrets?.headers === undefined ? {} : { headers: persistedSecrets.headers }),
        ...(persistedSecrets?.env === undefined ? {} : { env: persistedSecrets.env }),
      })
    }
  }

  const connectors = (spaceId?: string): Row[] => {
    const live = new Map<string, {
      readonly name: string
      readonly oauth: boolean
      readonly hasRuntime: boolean
      readonly hasActiveEntry: boolean
      readonly state?: { readonly status: string; readonly lastError?: string; readonly protocolVersion?: string }
      readonly target?: string
      readonly transport?: 'stdio' | 'streamable-http'
      readonly command?: string
      readonly args?: readonly string[]
      readonly url?: string
      readonly enabled?: boolean
      readonly entryId?: string
      readonly removable?: boolean
      readonly cwd?: string
      readonly envKeys?: readonly string[]
      readonly headerKeys?: readonly string[]
    }>()
    for (const server of ctx.get('mcpResources')?.list() ?? []) {
      live.set(server.name, {
        name: server.name,
        oauth: server.oauth,
        hasRuntime: true,
        hasActiveEntry: true,
        ...server.state === undefined ? {} : { state: server.state },
      })
    }
    const editor = readConfigEditor(ctx)
    const runtimeMcp = readRuntimeMcpStatus(ctx)
    let profileOwned: ReadonlySet<string> | undefined
    for (const entry of editor?.entries() ?? []) {
      if (entry.options.name !== MCP_CLIENT_PLUGIN) continue
      const cfg = entry.options.config ?? {}
      const serverName = configuredServerName(cfg, entry.options.id)
      if (serverName === '') continue
      const transport = cfg['transport'] === 'stdio' ? 'stdio' : 'streamable-http'
      const command = transport === 'stdio' && typeof cfg['command'] === 'string' && cfg['command'].trim() !== ''
        ? cfg['command'].trim()
        : undefined
      const args = transport === 'stdio' && Array.isArray(cfg['args'])
        ? cfg['args'].filter((a): a is string => typeof a === 'string')
        : undefined
      const url = transport === 'streamable-http' && typeof cfg['url'] === 'string' && cfg['url'].trim() !== ''
        ? cfg['url'].trim()
        : undefined
      const target = transport === 'stdio'
        ? [command ?? '', ...(args ?? [])].filter(Boolean).join(' ')
        : (url ?? '')
      const oauth = typeof cfg['oauth'] === 'object' && cfg['oauth'] !== null
      const cwd = typeof cfg['cwd'] === 'string' && cfg['cwd'].trim() !== '' ? cfg['cwd'].trim() : undefined
      const envObj = typeof cfg['env'] === 'object' && cfg['env'] !== null && !Array.isArray(cfg['env'])
        ? cfg['env'] as Record<string, unknown>
        : undefined
      const envKeys = envObj === undefined ? undefined : Object.keys(envObj).filter(Boolean)
      const headersObj = typeof cfg['headers'] === 'object' && cfg['headers'] !== null && !Array.isArray(cfg['headers'])
        ? cfg['headers'] as Record<string, unknown>
        : undefined
      const headerKeys = headersObj === undefined ? undefined : Object.keys(headersObj).filter(Boolean)
      const prev = live.get(serverName)
      profileOwned ??= editor?.profileOwnedEntryIds?.()
      const removable = profileOwned?.has(entry.options.id)
        ?? editor?.describe?.(entry).profileOwned ?? entry.options.id.startsWith('mcp-')
      const colon = entry.options.id.lastIndexOf(':')
      const idSuffix = colon >= 0 ? entry.options.id.slice(colon + 1) : ''
      const runtimeDisabled = prev === undefined && (
        runtimeMcp.disabledIds.has(entry.options.id)
        || (idSuffix !== '' && runtimeMcp.disabledIds.has(idSuffix))
        || (runtimeMcp.hasLoader && !runtimeMcp.enabledServers.has(serverName))
      )
      const entryActive = entry.options.disabled !== true && !runtimeDisabled
      live.set(serverName, {
        name: serverName,
        oauth: prev?.oauth ?? oauth,
        hasRuntime: prev?.hasRuntime ?? false,
        hasActiveEntry: (prev?.hasActiveEntry ?? false) || entryActive,
        ...(prev?.state === undefined ? {} : { state: prev.state }),
        target,
        transport,
        ...(command === undefined ? {} : { command }),
        ...(args === undefined ? {} : { args }),
        ...(url === undefined ? {} : { url }),
        enabled: entryActive,
        entryId: entry.options.id,
        removable,
        ...(cwd === undefined ? {} : { cwd }),
        ...(envKeys === undefined || envKeys.length === 0 ? {} : { envKeys }),
        ...(headerKeys === undefined || headerKeys.length === 0 ? {} : { headerKeys }),
      })
    }
    for (const [serverName, dynCfg] of dynamicMcpConfigs.entries()) {
      const prev = live.get(serverName)
      const transport = dynCfg['transport'] === 'stdio' ? 'stdio' : 'streamable-http'
      const command = transport === 'stdio' && typeof dynCfg['command'] === 'string' && dynCfg['command'].trim() !== ''
        ? dynCfg['command'].trim()
        : undefined
      const args = transport === 'stdio' && Array.isArray(dynCfg['args'])
        ? dynCfg['args'].filter((a): a is string => typeof a === 'string')
        : undefined
      const url = transport === 'streamable-http' && typeof dynCfg['url'] === 'string' && dynCfg['url'].trim() !== ''
        ? dynCfg['url'].trim()
        : undefined
      const target = transport === 'stdio'
        ? [command ?? '', ...(args ?? [])].filter(Boolean).join(' ')
        : (url ?? '')
      const effectiveCommand = prev?.command ?? command
      const effectiveArgs = prev?.args ?? args
      const effectiveUrl = prev?.url ?? url
      live.set(serverName, {
        name: serverName,
        oauth: prev?.oauth ?? (typeof dynCfg['oauth'] === 'object' && dynCfg['oauth'] !== null),
        hasRuntime: prev?.hasRuntime ?? false,
        hasActiveEntry: true,
        ...(prev?.state === undefined ? {} : { state: prev.state }),
        target: prev?.target ?? target,
        transport: prev?.transport ?? transport,
        ...(effectiveCommand === undefined ? {} : { command: effectiveCommand }),
        ...(effectiveArgs === undefined ? {} : { args: effectiveArgs }),
        ...(effectiveUrl === undefined ? {} : { url: effectiveUrl }),
        enabled: true,
        ...(prev?.entryId === undefined ? {} : { entryId: prev.entryId }),
        removable: true,
        ...(prev?.cwd === undefined ? {} : { cwd: prev.cwd }),
        ...(prev?.envKeys === undefined ? {} : { envKeys: prev.envKeys }),
        ...(prev?.headerKeys === undefined ? {} : { headerKeys: prev.headerKeys }),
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
      const id = EntityId(`${CONNECTOR_PREFIX}${name}`)
      const directTools = toolsMap.get(id) ?? []
      const prefix = `mcp__${name}__`
      const prefixTools = scannedSchemas
        .filter(schema => schema.name.startsWith(prefix))
        .map(schema => ({ name: schema.name.slice(prefix.length), desc: schema.description, perm: 'ask' }))
      const mergedTools = directTools.length > 0 ? directTools : prefixTools
      const transport = server?.transport ?? cfg?.transport ?? (cfg?.auth === 'local' ? 'stdio' : 'streamable-http')
      const on = cfg !== undefined ? cfg.enabled : (server?.enabled ?? true)
      const meta = spaceId === undefined ? undefined : connectorMetaMap.get(connectorMetaKey(spaceId, name))
      const targetDesc = cfg?.target ?? server?.target ?? ''
      const toolKeywords = mergedTools.flatMap((tool) => {
        if (typeof tool === 'object' && tool !== null && 'name' in tool && typeof tool.name === 'string') {
          return [tool.name]
        }
        return []
      })
      const persistedCategory = normalizeExtensionCategory(cfg?.category)
      const category = meta?.category ?? persistedCategory ?? classifyExtensionCategory({
        id: name,
        name: cfg?.name ?? name,
        desc: targetDesc,
        target: targetDesc,
        keywords: toolKeywords,
      })
      const tags = meta?.tags !== undefined && meta.tags.length > 0
        ? [...meta.tags]
        : deriveExtensionTags({
          id: name,
          name: cfg?.name ?? name,
          category,
          group: 'connector',
          transport,
          keywords: ['mcp', ...toolKeywords.slice(0, 4)],
        })
      const cwd = server?.cwd ?? meta?.cwd ?? cfg?.cwd
      const envKeys = server?.envKeys ?? (meta?.env === undefined ? undefined : Object.keys(meta.env).filter(Boolean))
      const headerKeys = server?.headerKeys ?? (meta?.headers === undefined ? undefined : Object.keys(meta.headers).filter(Boolean))
      const parsedStdio = transport === 'stdio' && server?.command === undefined && targetDesc !== ''
        ? (cfg?.args !== undefined ? { command: targetDesc, args: [...cfg.args] } : splitCommand(targetDesc))
        : undefined
      const command = server?.command ?? (parsedStdio?.command ? parsedStdio.command : undefined)
      const args = server?.args ?? cfg?.args ?? (parsedStdio !== undefined && parsedStdio.command !== '' ? parsedStdio.args : undefined)
      const url = server?.url ?? (transport === 'streamable-http' && /^https?:\/\//i.test(targetDesc) ? targetDesc : undefined)
      if (targetDesc !== '') connectorTargets.set(connectorMetaKey(spaceId ?? '', name), targetDesc)
      // Every member and agent reads rows, so they carry no secret value. A command line joined from the
      // configured arguments is rebuilt from the hidden list, which keeps each flag beside its own value.
      const shownArgs = args === undefined ? undefined : hideArguments(args)
      const shownCommand = command === undefined ? undefined : hideSourceSecrets(command)
      const shownDesc = (cfg === undefined || cfg.target === undefined || cfg.args !== undefined)
        && shownCommand !== undefined && shownArgs !== undefined
        ? [shownCommand, ...shownArgs].join(' ')
        : hideSourceSecrets(targetDesc)
      const status = server?.state?.status
      const hasRuntime = server?.hasRuntime === true
      const hasActiveEntry = server?.hasActiveEntry === true || dynamicMcpFibers.has(name)
      const isConnecting = status === 'connecting' || status === 'reconnecting'
      const failed = status === 'failed'
      const inactiveRuntime = on && !hasRuntime && !hasActiveEntry
      const conn: 'ok' | 'signin' | 'error' = expired !== undefined
        ? 'signin'
        : (failed || isConnecting || inactiveRuntime)
          ? 'error'
          : 'ok'
      const note = expired !== undefined
        ? connNoteOf(expired.note, undefined)
        : failed
          ? connNoteOf(undefined, server?.state)
          : isConnecting
            ? {
              connNote: server?.state?.lastError !== undefined
                ? hideTextSecrets(server.state.lastError)
                : (status === 'reconnecting' ? 'Reconnecting to MCP server...' : 'Connecting to MCP server...'),
            }
            : inactiveRuntime
              ? { connNote: 'MCP server runtime is not active.' }
              : {}
      rows.push({
        id,
        kind: 'connector',
        group: 'connector',
        category,
        tags,
        name: cfg?.name ?? name,
        desc: shownDesc,
        transport,
        ...(shownCommand === undefined ? {} : { command: shownCommand }),
        ...(shownArgs === undefined ? {} : { args: shownArgs }),
        ...(url === undefined ? {} : { url: hideSourceSecrets(url) }),
        tier: 'workspace',
        installed: true,
        on,
        access: true,
        grantable: on,
        ...on ? { grantLevels: [...GRANT_LEVEL_ORDER], grantTargets: [id] } : {},
        conn,
        oauth: server?.oauth ?? (cfg?.auth === 'oauth'),
        tools: mergedTools,
        ...(cwd === undefined || cwd === '' ? {} : { cwd }),
        ...(envKeys === undefined || envKeys.length === 0 ? {} : { envKeys: [...envKeys] }),
        ...(headerKeys === undefined || headerKeys.length === 0 ? {} : { headerKeys: [...headerKeys] }),
        ...(server?.entryId === undefined ? {} : { entryId: server.entryId }),
        ...(server?.state?.protocolVersion === undefined ? {} : { mcpRevision: server.state.protocolVersion }),
        ...note,
      })
    }
    return rows
  }

  const readTools = async () => {
    const managed = await Promise.resolve(ctx.get('pluginManager')?.listPluginTools() ?? [])
    const scanned = await readToolsFromRegistry(ctx)
    const mcp = readRuntimeMcpStatus(ctx)
    const servers = (ctx.get('mcpResources')?.list() ?? []).map(server => server.name)
    return { managed, scanned, print: JSON.stringify([managed, scanned, servers, [...mcp.enabledServers], [...mcp.disabledIds]]) }
  }
  let toolsPrint: string | undefined

  const catalog: Catalog = {
    toolsChanged: async () => (await readTools()).print !== toolsPrint,
    async refresh() {
      const pm = ctx.get('pluginManager')
      const listed = (await pm?.listBundles() ?? []).filter(bundle => !isInternalLayer(bundle.name))
      const { managed: pmTools, scanned, print } = await readTools()
      toolsPrint = print
      scannedSchemas = scanned.schemas
      const toolsByPlugin = new Map<string, JsonValue[]>()
      const seenTools = new Map<string, Set<string>>()
      const attestedFlags = new Map<string, { hasRead: boolean; hasWrite: boolean }>()
      const recordAttested = (pluginId: string, effect: PluginToolInfo['effect']): void => {
        const flags = attestedFlags.get(pluginId) ?? { hasRead: false, hasWrite: false }
        if (effect === 'unattested' || effect === 'varies') {
          // Unattested third-party and MCP tools stay grantable under safe conservative defaults.
          flags.hasRead = true
          flags.hasWrite = true
        } else {
          if (effect !== 'write') flags.hasRead = true
          if (effect !== 'read') flags.hasWrite = true
        }
        attestedFlags.set(pluginId, flags)
      }
      const addTool = (info: PluginToolInfo): void => {
        const pluginId = info.plugin ?? extractMcpPluginIdFromToolName(info.name)
        if (pluginId === undefined) return
        recordAttested(pluginId, info.effect)
        const names = seenTools.get(pluginId) ?? new Set<string>()
        if (names.has(info.name)) return
        names.add(info.name)
        seenTools.set(pluginId, names)
        const bucket = toolsByPlugin.get(pluginId) ?? []
        bucket.push(toPluginTool(info))
        toolsByPlugin.set(pluginId, bucket)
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
        const serverName = configuredServerName(cfg, entry.options.id)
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
      runtimeEntriesBySuffix.clear()
      for (const entry of inventory) {
        inventoryById.set(entry.entryId, entry)
        const colon = entry.entryId.lastIndexOf(':')
        if (colon >= 0) {
          const suffix = entry.entryId.slice(colon + 1)
          if (!inventoryBySuffix.has(suffix)) inventoryBySuffix.set(suffix, entry)
          if (runtimeEntriesBySuffix.has(suffix)) runtimeEntriesBySuffix.set(suffix, 'ambiguous')
          else runtimeEntriesBySuffix.set(suffix, entry)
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
    pluginEntryOf: (id) => {
      const direct = runtimeEntries.get(id)
      if (direct !== undefined) return direct
      const included = runtimeEntries.get(`include:${id}`)
      if (included !== undefined) return included
      const bySuffix = runtimeEntriesBySuffix.get(id)
      return bySuffix === 'ambiguous' ? undefined : bySuffix
    },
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
    setConnectorMeta: (spaceId, serverName, meta) => {
      const key = connectorMetaKey(spaceId, serverName)
      const prev = connectorMetaMap.get(key)
      connectorMetaMap.set(key, { ...prev, ...meta })
    },
    getConnectorMeta: (spaceId, serverName) => connectorMetaMap.get(connectorMetaKey(spaceId, serverName)),
    clearConnectorMeta: (spaceId, serverName) => { connectorMetaMap.delete(connectorMetaKey(spaceId, serverName)) },
    connectorTarget: (spaceId, serverName) => connectorTargets.get(connectorMetaKey(spaceId, serverName)),
    mountDynamicMcp,
    unmountDynamicMcp,
    hasDynamicMcp: serverName => dynamicMcpFibers.has(serverName),
    stashUndoConnectorSecrets: (spaceId, serverName, secrets) => {
      const key = connectorMetaKey(spaceId, serverName)
      if (secrets === undefined || (secrets.headers === undefined && secrets.env === undefined)) {
        undoSecrets.delete(key)
      } else {
        undoSecrets.set(key, {
          ...(secrets.headers === undefined ? {} : { headers: { ...secrets.headers } }),
          ...(secrets.env === undefined ? {} : { env: { ...secrets.env } }),
        })
      }
    },
    takeUndoConnectorSecrets: (spaceId, serverName) => {
      const key = connectorMetaKey(spaceId, serverName)
      const found = undoSecrets.get(key)
      undoSecrets.delete(key)
      return found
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
        return () => {
          undoSecrets.clear()
          const handles = [...dynamicMcpFibers.values()]
          dynamicMcpFibers.clear()
          dynamicMcpConfigs.clear()
          return Promise.allSettled(handles.map(handle => Promise.resolve(handle.dispose()))).then(() => undefined)
        }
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

function isRootHomeDir(home: string): boolean {
  return home.length <= 1 || /^\/+$/u.test(home) || /^[A-Za-z]:[\\/]*$/u.test(home)
}

function escapeRegExpText(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

/**
 * Redact credentials and replace `home` with `~` in a plugin manager diagnostic string across POSIX and Windows path styles.
 * @param detail - raw diagnostic text.
 * @param home - home directory path (`homedir()` by default).
 * @param platform - target host platform (`process.platform` by default).
 * @returns redacted diagnostic string.
 */
export function shownDetail(detail: string, home = homedir(), platform: NodeJS.Platform = process.platform): string {
  // A root home directory (`/` or `C:\`) would rewrite every root path.
  if (isRootHomeDir(home)) return hideTextSecrets(detail)
  const cleanHome = home.replace(/[\\/]+$/u, '')
  if (isRootHomeDir(cleanHome)) return hideTextSecrets(detail)
  const isWinHome = platform === 'win32' || /^[A-Za-z]:[\\/]/u.test(cleanHome) || cleanHome.includes('\\')
  if (isWinHome) {
    // Match Windows home paths case-insensitively with either `\` or `/` separators (including `file:///c:/...`).
    const pattern = cleanHome
      .split(/[\\/]+/u)
      .map(escapeRegExpText)
      .join('[\\\\/]+')
    const re = new RegExp(`${pattern}(?=[\\\\/'"\\s):,;]|$)`, 'giu')
    return hideTextSecrets(detail.replace(re, '~'))
  }
  const re = new RegExp(`${escapeRegExpText(cleanHome)}(?=[/'"\\s):,;]|$)`, 'gu')
  return hideTextSecrets(detail.replace(re, '~'))
}

/** A connection test's result with the text of a failure as {@link shownDetail} gives it. */
function shownTestResult(result: JsonValue): JsonValue {
  if (typeof result !== 'object' || result === null || Array.isArray(result) || typeof result['error'] !== 'string') return result
  return { ...result, error: shownDetail(result['error']) }
}

/**
 * The plugin entity of a row. The report behind a load error names Host paths and registry addresses, so only a
 * `viewer` who manages the Space receives it; an entity for a patch, which every member and agent of the Space
 * receives, names no viewer.
 */
function entityOf(env: PeopleEnv, actor: WorkspaceActor, row: Row, catalog?: Catalog, viewer?: WorkspaceActor): WorkspaceEntity {
  const { bundle: _bundle, errorDetail, ...fields } = row
  return {
    ...fields,
    ...typeof errorDetail === 'string' && viewer !== undefined && managesSpace(env.ctx, viewer)
      ? { errorDetail: shownDetail(errorDetail) }
      : {},
    rev: revOf(env.domain, actor.spaceId, PLUGIN_KIND, row.id) + 1,
    agents: holdersOf(env, actor, row.id, catalog).map(agent => agent.id),
  }
}

/** Package entries listed on a plugin row, with `entryId` and `enabled` for each loaded entry; a connector lists none. */
function componentsOf(row: Row): readonly { readonly [field: string]: JsonValue }[] {
  return (row['rows'] ?? []) as { readonly [field: string]: JsonValue }[]
}

/**
 * Refuse a plugin change that failed.
 * @param result - what the plugin manager reported.
 * @param target - plugin or connector id named in the refusal.
 * @returns why the saved change waits for the next start, or undefined when it applies now.
 * @throws WorkspaceActionInvalid when the change failed or was cancelled.
 */
export function settled(result: ChangeResult, target: string): RestartReason | undefined {
  if (result.application === 'failed' || result.application === 'cancelled' || result.error !== undefined) {
    throw invalid('plugin.change-failed', { target, detail: result.error?.code ?? result.application })
  }
  return result.application === 'restart-required' ? result.restartReason ?? 'no-hmr' : undefined
}

function manager(env: PeopleEnv) {
  const found = env.ctx.get('pluginManager')
  if (found === undefined) throw invalid('plugin.manager-absent')
  return found
}

/**
 * Raise the revision, refresh the plugin snapshot, and report the plugin row as put or dropped.
 * @param env - Host services and storage domain.
 * @param actor - actor triggering the update.
 * @param catalog - live plugin catalog snapshot.
 * @param id - entity id of the plugin or connector.
 * @param restart - why the change waits for the next start, when it does.
 * @returns the corresponding put or drop patch, and the entity id as the value; a change that waits for the next start
 * answers `{ id, restart }` instead.
 */
export async function pluginOutcome(
  env: PeopleEnv, actor: WorkspaceActor, catalog: Catalog, id: string, restart?: RestartReason,
): Promise<{ value: string | { id: string; restart: RestartReason }; patches: EntityPatch[] }> {
  const rev = await bump(env.domain, actor.spaceId, PLUGIN_KIND, id)
  await catalog.refresh()
  const row = catalog.rows(actor.spaceId).find(item => item.id === id)
  const patch = row === undefined ? dropPatch(PLUGIN_KIND, id, rev + 1) : putPatch(PLUGIN_KIND, entityOf(env, actor, row, catalog))
  return { value: restart === undefined ? id : { id, restart }, patches: [patch] }
}

const outcome = pluginOutcome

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

/**
 * Grant an enabled MCP server to every active Resident in the actor's Space at an autonomy-appropriate level
 * (`'write'` for Full autonomy, `'ask'` otherwise), symmetrically for both human-initiated and agent-initiated installs.
 * @param env - Host services and storage domain.
 * @param actor - human or agent actor triggering the MCP server installation.
 * @param serverName - validated MCP server namespace (without `mcp:` prefix).
 * @param catalog - live plugin catalog used to project updated person entities.
 * @param onAmended - optional callback receiving an undo thunk for each resident charter amended.
 * @returns workspace entity patches for each amended Resident.
 */
export async function grantMcpServerToActiveResidents(
  env: PeopleEnv,
  actor: WorkspaceActor,
  serverName: string,
  catalog: Catalog,
  onAmended?: (residentId: string, undo: () => Promise<void>) => void,
): Promise<EntityPatch[]> {
  const { ctx, domain, inFlightPersons } = env
  if (typeof ctx.residents.amendCharter !== 'function') return []
  const approverId = approverPrincipalFor(env, actor)
  if (approverId === undefined) return []
  const pluginKey = `${MCP_PLUGIN_PREFIX}${serverName}`
  const patches: EntityPatch[] = []
  for (const resident of ctx.residents.list()) {
    if (resident.state !== 'active' || resident.charter.personaPage.spaceId !== actor.spaceId) continue
    const caps = resident.charter.capabilities
    if (caps === undefined) continue
    await withInFlightPerson(inFlightPersons, actor.spaceId, resident.id, async () => {
      const current = ctx.residents.get(ResidentId(resident.id))
      if (current === undefined || current.state !== 'active' || current.charter.capabilities === undefined) return
      const currentCaps = current.charter.capabilities
      const currentPerms = resolvePluginPermissions(currentCaps)
      if (currentCaps.mcpServers.includes(serverName) && currentPerms[pluginKey] !== undefined) return
      const hadMcpServer = currentCaps.mcpServers.includes(serverName)
      const hadExplicitPerm = currentCaps.pluginPermissions !== undefined
        && Object.hasOwn(currentCaps.pluginPermissions, pluginKey)
      const priorExplicitPerm = hadExplicitPerm ? currentCaps.pluginPermissions[pluginKey] : undefined
      const level: PluginPermission = current.charter.autonomy['workforce'] >= 3 ? 'write' : 'ask'
      const nextMcpServers = [...new Set([...currentCaps.mcpServers, serverName])]
      const nextPluginPermissions: Record<string, PluginPermission> = { ...currentPerms, [pluginKey]: level }
      await amendWithApproval(ctx, current, actor, {
        capabilities: {
          ...currentCaps,
          mcpServers: nextMcpServers,
          pluginPermissions: nextPluginPermissions,
        },
      }, approverId)
      const targetResidentId = current.id
      if (onAmended !== undefined) {
        // Register undo immediately after amendCharter commits so a failing bump() still reverts the charter grant.
        onAmended(targetResidentId, async () => {
          await withInFlightPerson(inFlightPersons, actor.spaceId, targetResidentId, async () => {
            const latest = ctx.residents.get(ResidentId(targetResidentId))
            if (latest === undefined || latest.state === 'archived' || latest.charter.personaPage.spaceId !== actor.spaceId) {
              return
            }
            const latestCaps = latest.charter.capabilities
            if (latestCaps === undefined) return
            const revertedMcpServers = hadMcpServer
              ? [...latestCaps.mcpServers]
              : latestCaps.mcpServers.filter(item => item !== serverName)
            const revertedPerms: Record<string, PluginPermission> = { ...resolvePluginPermissions(latestCaps) }
            let nextPerms: Record<string, PluginPermission> = revertedPerms
            let permsChanged = false
            if (hadExplicitPerm && priorExplicitPerm !== undefined) {
              if (revertedPerms[pluginKey] !== priorExplicitPerm) {
                nextPerms = { ...revertedPerms, [pluginKey]: priorExplicitPerm }
                permsChanged = true
              }
            } else if (pluginKey in revertedPerms) {
              nextPerms = Object.fromEntries(
                Object.entries(revertedPerms).filter(([key]) => key !== pluginKey),
              )
              permsChanged = true
            }
            const mcpChanged = revertedMcpServers.length !== latestCaps.mcpServers.length
              || revertedMcpServers.some((item, index) => item !== latestCaps.mcpServers[index])
            if (!mcpChanged && !permsChanged) return
            await amendWithApproval(ctx, latest, actor, {
              capabilities: {
                ...latestCaps,
                mcpServers: revertedMcpServers,
                pluginPermissions: nextPerms,
              },
            }, approverId)
            await bump(domain, actor.spaceId, PERSON_KIND, latest.id)
          })
        })
      }
      await bump(domain, actor.spaceId, PERSON_KIND, current.id)
      const updated = personEntity(ctx, domain, current.id, actor.spaceId, catalog)
      if (updated !== undefined) patches.push(putPatch(PERSON_KIND, updated))
    })
  }
  return patches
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
      managerDecides: true,
      authority: 'sensitive', actionClass: 'workforce', area: 'people', kind: PLUGIN_KIND,
      summary: 'Install a plugin bundle or configure an MCP connector.',
      input: pluginInput,
      withoutSecrets,
      async plan(input, actor) {
        requireManager(ctx, actor)
        if (carriesHiddenValue(input)) throw invalid('extension.hidden-value')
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
              const pm = ctx.get('pluginManager')
              const existingStored = scopedTable(domain.table('connector_config'), actor.spaceId).get(server)
              const stashedSecrets = catalog.takeUndoConnectorSecrets(actor.spaceId, server)
              const persistedSecrets = stashedSecrets ?? await readConnectorSecrets(ctx, actor.spaceId, server)
              const existingMeta = catalog.getConnectorMeta(actor.spaceId, server)
              const effectiveAuth = input.auth ?? existingStored?.auth
              const effectiveTransport = input.transport ?? existingStored?.transport
              const effectiveTarget = targetUrl ?? existingStored?.target
              const effectiveArgs = input.args ?? (targetUrl === undefined ? existingStored?.args : undefined)
              const effectiveCwd = input.cwd ?? existingStored?.cwd ?? existingMeta?.cwd
              const effectiveCategory = input.category ?? normalizeExtensionCategory(existingStored?.category) ?? existingMeta?.category
              const effectiveHeaders = input.headers ?? persistedSecrets?.headers ?? existingMeta?.headers
              const effectiveEnv = input.env ?? persistedSecrets?.env ?? existingMeta?.env
              const mcpConfig = effectiveTarget !== undefined && effectiveTarget.trim() !== ''
                ? buildMcpClientConfig(ctx, server, {
                  auth: effectiveAuth,
                  transport: effectiveTransport,
                  target: effectiveTarget,
                  args: effectiveArgs,
                  headers: effectiveHeaders,
                  env: effectiveEnv,
                  cwd: effectiveCwd,
                })
                : undefined
              if (editor !== undefined) {
                const existingEntry = findMcpEntry(editor, server)
                if (existingEntry === undefined) {
                  if (mcpConfig !== undefined) {
                    await translate(() => editor.addEntry({ id: mcpEntryId(server), name: MCP_CLIENT_PLUGIN, config: mcpConfig }))
                  }
                } else {
                  const liveEntry = catalog.pluginEntryOf(existingEntry.options.id) ?? catalog.pluginEntryOf(mcpEntryId(server))
                  let enabledViaManager = false
                  if (
                    liveEntry !== undefined
                    && (!liveEntry.enabled || existingEntry.options.disabled === true)
                    && liveEntry.readOnlyReason === undefined
                    && pm !== undefined
                    && typeof pm.setPluginEnabled === 'function'
                  ) {
                    const res = await translate(() => pm.setPluginEnabled(liveEntry.entryId, true))
                    settled(res, input.id)
                    enabledViaManager = true
                  }
                  if (mcpConfig !== undefined) {
                    const currentEntry = findMcpEntry(editor, server) ?? existingEntry
                    if (hasConfigEditorEdit(editor)) {
                      try {
                        await translate(() => editor.edit(currentEntry, () => mcpConfig))
                      } catch (editError: unknown) {
                        const owned = editor.describe?.(currentEntry).profileOwned ?? true
                        if (!owned) throw editError
                        await translate(() => editor.removeEntry(currentEntry.options.id))
                        await translate(() => editor.addEntry({ id: currentEntry.options.id, name: MCP_CLIENT_PLUGIN, config: mcpConfig }))
                      }
                    } else if (editor.describe?.(currentEntry).profileOwned ?? true) {
                      await translate(() => editor.removeEntry(currentEntry.options.id))
                      await translate(() => editor.addEntry({ id: currentEntry.options.id, name: MCP_CLIENT_PLUGIN, config: mcpConfig }))
                    }
                  }
                  if (
                    !enabledViaManager
                    && liveEntry !== undefined
                    && liveEntry.readOnlyReason === undefined
                    && pm !== undefined
                    && typeof pm.setPluginEnabled === 'function'
                  ) {
                    const res = await translate(() => pm.setPluginEnabled(liveEntry.entryId, true))
                    settled(res, input.id)
                  }
                }
              } else if (mcpConfig !== undefined) {
                await catalog.mountDynamicMcp(server, mcpConfig)
              }
              await saveConnectorSecrets(ctx, actor.spaceId, server, {
                headers: effectiveHeaders,
                env: effectiveEnv,
              })
              if (
                effectiveCategory !== undefined || effectiveEnv !== undefined
                || effectiveCwd !== undefined || effectiveHeaders !== undefined
              ) {
                catalog.setConnectorMeta(actor.spaceId, server, {
                  ...(effectiveCategory === undefined ? {} : { category: effectiveCategory }),
                  ...(effectiveEnv === undefined ? {} : { env: effectiveEnv }),
                  ...(effectiveCwd === undefined ? {} : { cwd: effectiveCwd }),
                  ...(effectiveHeaders === undefined ? {} : { headers: effectiveHeaders }),
                })
              }
              await domain.transaction((tx) => {
                scopedTxTable(tx.table('connector_config'), actor.spaceId).put(server, {
                  spaceId: actor.spaceId,
                  name: server,
                  ...effectiveAuth === undefined ? {} : { auth: effectiveAuth },
                  ...effectiveTransport === undefined ? {} : { transport: effectiveTransport },
                  ...effectiveTarget === undefined ? {} : { target: effectiveTarget },
                  ...effectiveArgs === undefined ? {} : { args: [...effectiveArgs] },
                  ...effectiveCwd === undefined ? {} : { cwd: effectiveCwd },
                  ...effectiveCategory === undefined ? {} : { category: effectiveCategory },
                  enabled: true,
                  updatedAt: Date.now(),
                })
              })
              const residentPatches = await grantMcpServerToActiveResidents(env, actor, server, catalog)
              const res = await outcome(env, actor, catalog, input.id)
              return { value: res.value, patches: [...residentPatches, ...res.patches] }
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
            const restart = settled(result, resolvedId)
            const finalId = result.bundle ?? resolvedId
            return await outcome(env, actor, catalog, finalId, restart)
          },
          inverse: () => ({ action: 'removePlugin', input: { id: resolvedId } }),
        }
      },
    }),
    workspace.registerAction('removePlugin', {
      managerDecides: true,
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
          const priorMeta = catalog.getConnectorMeta(actor.spaceId, server)
          const priorCategory = normalizeExtensionCategory(priorConfig?.category) ?? priorMeta?.category
          const holders = holdersOf(env, actor, input.id, catalog)
          return {
            ...removalFace(row, holders.length),
            async apply() {
              const stripped = await stripGrants(env, actor, input.id, catalog)
              await catalog.unmountDynamicMcp(server)
              const storedSecrets = await readConnectorSecrets(ctx, actor.spaceId, server)
              const stashedHeaders = priorMeta?.headers ?? storedSecrets?.headers
              const stashedEnv = priorMeta?.env ?? storedSecrets?.env
              const undoSecretPayload: ConnectorSecretPayload = {
                ...(stashedHeaders === undefined ? {} : { headers: stashedHeaders }),
                ...(stashedEnv === undefined ? {} : { env: stashedEnv }),
              }
              catalog.stashUndoConnectorSecrets(actor.spaceId, server, undoSecretPayload)
              await deleteConnectorSecrets(ctx, actor.spaceId, server)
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
                    ...priorConfig?.transport === undefined ? {} : { transport: priorConfig.transport },
                    ...priorConfig?.target === undefined ? {} : { target: priorConfig.target },
                    ...priorConfig?.args === undefined ? {} : { args: [...priorConfig.args] },
                    ...priorConfig?.cwd === undefined ? {} : { cwd: priorConfig.cwd },
                    ...priorConfig?.category === undefined ? {} : { category: priorConfig.category },
                    enabled: false,
                    removed: true,
                    updatedAt: Date.now(),
                  })
                } else {
                  cfgTable.delete(server)
                }
              })
              catalog.clearConnectorMeta(actor.spaceId, server)
              const result = await outcome(env, actor, catalog, input.id)
              return { ...result, patches: [...result.patches, ...stripped] }
            },
            inverse: () => ({
              action: 'installPlugin',
              input: {
                id: input.id,
                ...priorConfig?.auth === undefined ? {} : { auth: priorConfig.auth },
                ...priorConfig?.transport === undefined ? {} : { transport: priorConfig.transport },
                ...priorConfig?.target === undefined ? {} : { target: priorConfig.target },
                ...priorConfig?.args === undefined ? {} : { args: [...priorConfig.args] },
                ...priorConfig?.cwd === undefined ? {} : { cwd: priorConfig.cwd },
                ...priorCategory === undefined ? {} : { category: priorCategory },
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
            const restart = settled(await translate(() => manager(env).removeBundle(input.id)), input.id)
            const result = await outcome(env, actor, catalog, input.id, restart)
            return { ...result, patches: [...result.patches, ...stripped] }
          },
          inverse: () => ({ action: 'installPlugin', input: { id: input.id, spec: bundle.source ?? bundle.installTarget?.spec ?? input.id } }),
        }
      },
    }),
    workspace.registerAction('setPluginEnabled', {
      managerDecides: true,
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
              const restart = settled(result, input.id)
              const bundles = catalog.rows(actor.spaceId).filter(row => componentsOf(row).some(item => item['entryId'] === entry.entryId))
              if (bundles.length === 0) await catalog.refresh()
              const patches: EntityPatch[] = []
              for (const row of bundles) patches.push(...(await outcome(env, actor, catalog, row.id)).patches)
              return { value: restart === undefined ? input.id : { id: input.id, restart }, patches }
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
              const existing = scopedTable(domain.table('connector_config'), actor.spaceId).get(server)
              const liveEntry = (entry === undefined ? undefined : catalog.pluginEntryOf(entry.options.id))
                ?? catalog.pluginEntryOf(mcpEntryId(server))
              let restart: RestartReason | undefined
              if (liveEntry !== undefined && pm !== undefined && typeof pm.setPluginEnabled === 'function') {
                if (liveEntry.readOnlyReason === undefined) {
                  const res = await translate(() => pm.setPluginEnabled(liveEntry.entryId, input.on))
                  restart = settled(res, input.id)
                }
              } else if (input.on) {
                const meta = catalog.getConnectorMeta(actor.spaceId, server)
                const secrets = await readConnectorSecrets(ctx, actor.spaceId, server)
                const targetText = existing?.target ?? catalog.connectorTarget(actor.spaceId, server) ?? ''
                if (targetText.trim() !== '') {
                  const mcpConfig = buildMcpClientConfig(ctx, server, {
                    auth: existing?.auth,
                    transport: existing?.transport,
                    target: targetText,
                    args: existing?.args,
                    headers: secrets?.headers ?? meta?.headers,
                    env: secrets?.env ?? meta?.env,
                    cwd: existing?.cwd ?? meta?.cwd,
                  })
                  if (editor !== undefined) {
                    if (entry === undefined) {
                      await translate(() => editor.addEntry({ id: mcpEntryId(server), name: MCP_CLIENT_PLUGIN, config: mcpConfig }))
                    }
                  } else {
                    await catalog.mountDynamicMcp(server, mcpConfig)
                  }
                }
              }
              if (!input.on) {
                await catalog.unmountDynamicMcp(server)
              }
              await domain.transaction((tx) => {
                scopedTxTable(tx.table('connector_config'), actor.spaceId).put(server, {
                  spaceId: actor.spaceId,
                  name: existing?.name ?? server,
                  ...existing?.auth === undefined ? {} : { auth: existing.auth },
                  ...existing?.transport === undefined ? {} : { transport: existing.transport },
                  ...existing?.target === undefined ? {} : { target: existing.target },
                  ...existing?.args === undefined ? {} : { args: [...existing.args] },
                  ...existing?.cwd === undefined ? {} : { cwd: existing.cwd },
                  ...existing?.category === undefined ? {} : { category: existing.category },
                  enabled: input.on,
                  updatedAt: Date.now(),
                })
              })
              return await outcome(env, actor, catalog, input.id, restart)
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
            const restart = settled(result, input.id)
            return await outcome(env, actor, catalog, input.id, restart)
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
      managerDecides: true,
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: PLUGIN_KIND,
      summary: 'Test connectivity and configuration for an MCP connector.',
      input: testConnectorInput,
      withoutSecrets,
      plan(input, actor) {
        requireManager(ctx, actor)
        if (carriesHiddenValue(input)) throw invalid('extension.hidden-value')
        const server = (input.id.startsWith(CONNECTOR_PREFIX) ? input.id.slice(CONNECTOR_PREFIX.length) : input.id).trim()
        if (server === '' || !SERVER_NAME_PATTERN.test(server)) throw invalid('connector.not-connected', { id: input.id })
        const row = catalog.rows(actor.spaceId).find(item => item.id === `${CONNECTOR_PREFIX}${server}`)
        const stored = scopedTable(domain.table('connector_config'), actor.spaceId).get(server)
        const meta = catalog.getConnectorMeta(actor.spaceId, server)
        // The row's description hides secrets, so the unchanged command line comes from the catalog.
        const targetText = input.target ?? stored?.target
          ?? (row === undefined ? undefined : catalog.connectorTarget(actor.spaceId, server))
        const config = buildMcpClientConfig(ctx, server, {
          auth: input.auth ?? stored?.auth,
          transport: input.transport ?? stored?.transport,
          target: targetText,
          args: input.args ?? (input.target === undefined ? stored?.args : undefined),
          headers: input.headers ?? meta?.headers,
          env: input.env ?? meta?.env,
          cwd: input.cwd ?? stored?.cwd ?? meta?.cwd,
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
            return { value: shownTestResult(result), patches: [] }
          },
        }
      },
    }),
    workspace.registerAction('expireConnectorAuth', {
      managerDecides: true,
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
    .map(row => `${row.id}:${row['on'] === true ? '1' : '0'}:${row['grantable'] === true ? '1' : '0'}:${JSON.stringify(row['grantLevels'] ?? [])}:${JSON.stringify(componentsOf(row))}`)
    .join('|')
  lastSnapshotKey = snapshotKey()
  let bundlesStale = false
  const scheduleRefresh = (): void => {
    if (refreshQueued || isDisposed()) return
    refreshQueued = true
    queueMicrotask(() => {
      refreshQueued = false
      if (isDisposed()) return
      const readBundles = bundlesStale
      bundlesStale = false
      void (async () => {
        if (!readBundles && !await catalog.toolsChanged()) return
        await catalog.refresh()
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
          const actor: WorkspaceActor = { kind: 'agent', id: 'system', spaceId: space.id }
          const patches = rows.map(row => putPatch(PLUGIN_KIND, entityOf(env, actor, row, catalog)))
          if (patches.length > 0) env.ctx.workspaceDomain.announce(space.id, patches)
        }
      })().catch((error: unknown) => {
        env.ctx.logger.warn(`workspace-people: plugin rows were not refreshed: ${String(error)}`)
      })
    })
  }
  const disposers = [
    () => { disposed = true },
    env.ctx.on('plugin-manager/changed', () => {
      bundlesStale = true
      scheduleRefresh()
    }),
    env.ctx.on('tools/change', scheduleRefresh),
    env.ctx.workspaceDomain.registerKind(PLUGIN_KIND, {
      descriptor: {
        summary: 'Workspace plugin bundle, capability, runtime module, or MCP connector.',
        searchableFields: ['name', 'desc', 'kind', 'category', 'tags'],
        summarize: summarizePlugin,
        resolveRef(query, actor) {
          const entities = catalog.rows(actor.spaceId).map(row => entityOf(env, actor, row, catalog, actor))
          return resolveFromEntities(PLUGIN_KIND, entities, summarizePlugin, query)
        },
      },
      list: (filter, actor) => {
        const wanted = filter.where?.['kind']
        return pageOf(catalog.rows(actor.spaceId).filter(row => wanted === undefined || row['kind'] === wanted).map(row => entityOf(env, actor, row, catalog, actor)), filter)
      },
      get: (id, actor) => {
        const row = catalog.rows(actor.spaceId).find(item => item.id === id)
        return row === undefined ? undefined : entityOf(env, actor, row, catalog, actor)
      },
    }),
    ...registerBundleActions(env, catalog),
    ...registerConnectorActions(env, catalog),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
