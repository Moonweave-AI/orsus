/** Rows of the Apps tab: unified native + MCP product rows, purpose groups, featured showcase, and search/filtering. */

import type { AppView, DirectoryView } from '@moonweaveai/orsus-experimental-integrations'
import type {
  AppCost, AppFamily, CatalogueEntry, ConnectionView, LocalText,
} from '@moonweaveai/orsus-experimental-integrations/types'
import type { McpConnectorTemplate } from '../mcp-templates.ts'
import { resolveBrandMark } from '../BrandAppMark.tsx'
import type { ExtensionDomainCategory, PluginEntity } from '../types.ts'
import { directoryEn, directoryZh, type DirectoryKey } from './locales.ts'

/** Product families in the order of the filter menu. */
export const FAMILIES: readonly AppFamily[] = [
  'code', 'messages', 'tasks', 'pages', 'files', 'office', 'feeds', 'research', 'design', 'monitoring', 'data', 'ai',
  'search', 'business', 'automation', 'identity',
]

/** The 14 purpose groups of the Apps directory, in the exact order of the design brief. */
export type PurposeGroup =
  | 'messaging'
  | 'mail-calendar'
  | 'documents-knowledge'
  | 'projects'
  | 'code-devtools'
  | 'design-media'
  | 'data-research'
  | 'ai-models'
  | 'networks-devices'
  | 'home'
  | 'news-feeds'
  | 'finance'
  | 'notifications'
  | 'automation'

/** Ordered list of all 14 purpose groups. */
export const PURPOSE_GROUPS: readonly PurposeGroup[] = [
  'messaging',
  'mail-calendar',
  'documents-knowledge',
  'projects',
  'code-devtools',
  'design-media',
  'data-research',
  'ai-models',
  'networks-devices',
  'home',
  'news-feeds',
  'finance',
  'notifications',
  'automation',
]

/** The 11 owner-named apps featured at the top of the Apps directory, in exact priority order. */
export const FEATURED_APP_IDS = [
  'qq',
  'wechat',
  'feishu',
  'wecom',
  'slack',
  'notion',
  'obsidian',
  'netbird',
  'tailscale',
  'vscode',
  'github',
] as const

const FEATURED_INDEX: ReadonlyMap<string, number> = new Map(
  FEATURED_APP_IDS.map((id, idx) => [id, idx]),
)

/**
 * Return the featured priority rank (`0..10`) for a row when it is one of the 11 featured apps, or `undefined`.
 * @param row - unified app row.
 * @returns zero-based featured rank, or undefined.
 */
export function featuredRankOf(row: Pick<AppRow, 'id' | 'template'>): number | undefined {
  const direct = FEATURED_INDEX.get(row.id)
  if (direct !== undefined) return direct
  const stripped = row.id.startsWith('mcp:') ? row.id.slice(4) : undefined
  if (stripped !== undefined) {
    const byMcp = FEATURED_INDEX.get(stripped)
    if (byMcp !== undefined) return byMcp
  }
  return row.template === undefined ? undefined : FEATURED_INDEX.get(row.template.slug)
}

/** Connection state of a row. */
export type RowState = 'connected' | 'unverified' | 'signin' | 'unreachable' | 'off' | 'none' | 'unconnectable'

/** Section of the Apps tab. */
export type RowGroup = 'connected' | 'free' | 'account' | 'unconnectable'

/** One entry of the Apps tab. */
export interface AppRow {
  /** Id in the address: app id, `mcp:<server>`, or catalogue entry id. */
  readonly id: string
  /** What the row opens: an app page, an MCP server's page, or an outside project. */
  readonly kind: 'app' | 'mcp' | 'template' | 'catalogue'
  readonly name: string
  /** One line in the member's language. */
  readonly summary: string
  /** Lower-case text searched: name, summary, family, and purpose in both languages. */
  readonly haystack: string
  readonly family: AppFamily
  readonly purpose: PurposeGroup
  readonly cost: AppCost
  /** simple-icons slug or `generic:*` line glyph. */
  readonly mark?: string | undefined
  readonly state: RowState
  readonly group: RowGroup
  /** Project address of a product Orsus cannot connect. */
  readonly upstream?: string | undefined
  readonly app?: AppView | undefined
  readonly connections: readonly ConnectionView[]
  readonly connector?: PluginEntity | undefined
  readonly template?: McpConnectorTemplate | undefined
  /** Further MCP routes for this product, each with its own identity and connection state. */
  readonly servers?: readonly AppRow[] | undefined
}

/** Choices of the filter menu and purpose sidebar; an absent choice filters nothing. */
export interface AppFilter {
  readonly purpose?: PurposeGroup | undefined
  readonly family?: AppFamily | undefined
  readonly cost?: AppCost | undefined
  readonly state?: 'connected' | 'none' | 'attention' | undefined
  /** Show only products Orsus cannot connect yet; they appear nowhere else. */
  readonly unconnectable: boolean
}

/** The choices that filter nothing. */
export const NO_FILTER: AppFilter = { unconnectable: false }

/**
 * Text in the member's language.
 * @param text - both languages.
 * @param zh - whether the member reads Chinese.
 * @returns the line.
 */
export const local = (text: LocalText, zh: boolean): string => zh ? text.zh : text.en

const DOMAIN_FAMILY: Readonly<Record<ExtensionDomainCategory, AppFamily>> = {
  development: 'code',
  research: 'research',
  docs: 'pages',
  'browser-desktop': 'automation',
  'data-ops': 'data',
  communication: 'messages',
  custom: 'automation',
}

const FAMILY_OF_BRAND: Readonly<Partial<Record<string, AppFamily>>> = {
  colab: 'ai', figma: 'design', sentry: 'monitoring', 'google-drive': 'files', linear: 'tasks', cloudflare: 'code',
}

const MARK_OF_BRAND: Readonly<Record<string, string>> = {
  colab: 'colab',
  postgres: 'postgresql',
  'google-drive': 'googledrive',
  playwright: 'playwright',
  slack: 'slack',
}

/**
 * Match the directory's icon on detail and setup pages.
 * @param brand - connector brand when recognized.
 * @returns the icon slug.
 */
export function connectorMark(brand: string | undefined): string | undefined {
  return brand === undefined ? undefined : MARK_OF_BRAND[brand] ?? brand
}

const MAIL_CALENDAR_IDS: ReadonlySet<string> = new Set([
  'calendar', 'google-calendar', 'calendly', 'mail', 'gmail', 'outlook', 'jmap', 'contacts',
])
const HOME_IDS: ReadonlySet<string> = new Set([
  'home-assistant', 'open-meteo', 'openstreetmap', 'rail-12306',
])
const NOTIFICATION_IDS: ReadonlySet<string> = new Set([
  'ntfy', 'gotify', 'apprise', 'web-push', 'websub', 'twilio-sms',
])
const NETWORK_DEVICE_IDS: ReadonlySet<string> = new Set([
  'netbird', 'tailscale', 'headscale', 'syncthing', 'rclone', 'nomad', 'kubernetes', 'docker-engine', 'slurm',
])
const FINANCE_IDS: ReadonlySet<string> = new Set([
  'actual-budget', 'fred', 'imf', 'world-bank', 'oecd', 'sec-edgar', 'cninfo', 'hkexnews', 'ecb-data',
])
const DESIGN_MEDIA_IDS: ReadonlySet<string> = new Set([
  'figma', 'mcp:figma', 'penpot', 'kroki', 'pinterest', 'dribbble', 'artstation', 'deviantart', 'awwwards',
  'unsplash', 'pexels', 'openverse', 'wikimedia-commons', 'sketchfab', 'youtube', 'bilibili', 'vimeo',
  'peertube', 'apple-podcasts', 'spotify', 'bangumi', 'anilist', 'myanimelist', 'xigua',
])

/**
 * Classify an app or connector into one of the 14 user-facing purpose groups.
 * @param id - app or connector id.
 * @param family - underlying product family.
 * @returns purpose group key.
 */
export function purposeOfRow(id: string, family: AppFamily): PurposeGroup {
  const clean = id.replace(/^mcp:/, '')
  if (MAIL_CALENDAR_IDS.has(id) || MAIL_CALENDAR_IDS.has(clean)) return 'mail-calendar'
  if (HOME_IDS.has(id) || HOME_IDS.has(clean)) return 'home'
  if (NOTIFICATION_IDS.has(id) || NOTIFICATION_IDS.has(clean)) return 'notifications'
  if (NETWORK_DEVICE_IDS.has(id) || NETWORK_DEVICE_IDS.has(clean)) return 'networks-devices'
  if (FINANCE_IDS.has(id) || FINANCE_IDS.has(clean)) return 'finance'
  if (DESIGN_MEDIA_IDS.has(id) || DESIGN_MEDIA_IDS.has(clean)) return 'design-media'
  switch (family) {
    case 'messages': return 'messaging'
    case 'pages':
    case 'office':
    case 'files': return 'documents-knowledge'
    case 'tasks': return 'projects'
    case 'code': return 'code-devtools'
    case 'design': return 'design-media'
    case 'data':
    case 'research':
    case 'search': return 'data-research'
    case 'ai': return 'ai-models'
    case 'monitoring': return 'networks-devices'
    case 'feeds': return 'news-feeds'
    case 'business': return 'finance'
    case 'automation':
    case 'identity': return 'automation'
  }
}

/** Templates whose server is free software that runs on the member's own machine. */
const FREE_TEMPLATES: ReadonlySet<string> = new Set(['postgres', 'playwright'])

/**
 * Message key of a family name.
 * @param family - product family.
 * @returns the key.
 */
export const familyKey = (family: AppFamily): DirectoryKey => `family.${family}`

/**
 * Message key of a purpose group name.
 * @param purpose - purpose group.
 * @returns the key.
 */
export const purposeKey = (purpose: PurposeGroup): DirectoryKey => `purpose.${purpose}`

function familyText(family: AppFamily, purpose: PurposeGroup): string {
  return `${directoryEn[familyKey(family)]} ${directoryZh[familyKey(family)]} ${directoryEn[purposeKey(purpose)]} ${directoryZh[purposeKey(purpose)]}`
}

const haystack = (family: AppFamily, purpose: PurposeGroup, ...texts: readonly (string | undefined)[]): string =>
  `${texts.filter(text => text !== undefined).join(' ')} ${familyText(family, purpose)}`.toLowerCase()

/**
 * Whether a native connection has a verified successful call or health check without an active error.
 * A stored credential alone never counts as verified connected.
 * @param connection - native connection snapshot.
 * @returns true only when status is ready, no problem is recorded, and a check or call timestamp exists.
 */
export function isConnectionVerified(connection: ConnectionView): boolean {
  return connection.status === 'ready'
    && connection.problem === undefined
    && (connection.checkedAt !== undefined || connection.lastUsedAt !== undefined)
}

/**
 * Whether a native connection has expired or rejected credentials and needs sign-in again.
 * @param connection - native connection snapshot.
 * @returns true when sign-in expired or was rejected.
 */
export function isConnectionSignedOut(connection: ConnectionView): boolean {
  return connection.status === 'signed-out' || connection.problem === 'signed-out'
}

/**
 * Whether a native connection is signed in but currently failing reachability or server checks.
 * @param connection - native connection snapshot.
 * @returns true when signed in yet unreachable or reporting a non-auth problem.
 */
export function isConnectionUnreachable(connection: ConnectionView): boolean {
  return connection.status === 'unreachable'
    || (connection.status === 'ready' && connection.problem !== undefined && connection.problem !== 'signed-out')
}

/**
 * Latest verified call or health-check timestamp (Unix ms) across all verified accounts of a row, or `undefined`.
 * @param row - unified product row.
 * @returns latest successful timestamp in Unix milliseconds, or undefined.
 */
export function lastSuccessAtOf(row: Pick<AppRow, 'connections'>): number | undefined {
  let latest: number | undefined
  for (const connection of row.connections) {
    if (!isConnectionVerified(connection)) continue
    const at = connection.checkedAt ?? connection.lastUsedAt
    if (at !== undefined && (latest === undefined || at > latest)) latest = at
  }
  return latest
}

/** State of an app from its connections: never green on a stored token alone; errors beat healthy accounts. */
function stateOf(connections: readonly ConnectionView[]): RowState {
  if (connections.length === 0) return 'none'
  if (connections.some(isConnectionSignedOut)) return 'signin'
  if (connections.some(isConnectionUnreachable)) return 'unreachable'
  if (connections.some(isConnectionVerified)) return 'connected'
  return 'unverified'
}

const groupOf = (state: RowState, cost: AppCost): RowGroup =>
  state !== 'none' ? 'connected' : cost === 'free' ? 'free' : 'account'

/**
 * Effective connection state of a merged product row across its native accounts and attached MCP servers.
 * Problems (`signin`, `unreachable`) always take precedence over green `connected`.
 * @param row - merged product row.
 * @returns combined honest visual state.
 */
export function effectiveRowState(row: AppRow): RowState {
  const routes = [row, ...(row.servers ?? [])]
  if (routes.some(route => route.state === 'signin')) return 'signin'
  if (routes.some(route => route.state === 'unreachable')) return 'unreachable'
  if (routes.some(route => route.state === 'connected')) return 'connected'
  if (routes.some(route => route.state === 'unverified')) return 'unverified'
  if (routes.some(route => route.state === 'off')) return 'off'
  return row.state
}

/** Inputs of {@link appRows}. */
export interface AppRowsInput {
  readonly directory: DirectoryView | undefined
  /** MCP servers of the workspace. */
  readonly connectors: readonly PluginEntity[]
  readonly templates: readonly McpConnectorTemplate[]
  /** Brand of an installed MCP server, when it is one of the templates. */
  readonly brandOf: (idOrName: string) => string | undefined
  readonly templateText: (template: McpConnectorTemplate) => LocalText
  readonly zh: boolean
}

/**
 * Build every row of the Apps tab. A product with both a native app definition and MCP templates/servers appears once;
 * attached MCP routes live under `row.servers` so one detail page and one connect dialog serve the product.
 * @param input - directory, MCP servers, templates, and language.
 * @returns rows sorted by name.
 */
export function appRows(input: AppRowsInput): readonly AppRow[] {
  const { directory, connectors, templates, zh } = input
  const catalogue = directory?.catalogue ?? []
  const entriesByApp = new Map<string, CatalogueEntry[]>()
  for (const entry of catalogue) {
    if (entry.app === undefined) continue
    const list = entriesByApp.get(entry.app) ?? []
    list.push(entry)
    entriesByApp.set(entry.app, list)
  }
  const connections = new Map<string, ConnectionView[]>()
  for (const connection of directory?.connections ?? []) {
    const list = connections.get(connection.app) ?? []
    list.push(connection)
    connections.set(connection.app, list)
  }
  const rows: AppRow[] = []
  const products = new Map<string, AppRow>()
  const productOf = (value: string): string => input.brandOf(value) ?? value.trim().toLowerCase()
  const servers = new Map<AppRow, AppRow[]>()
  const addServer = (product: string, row: AppRow): void => {
    const primary = products.get(product)
    if (primary === undefined) {
      products.set(product, row)
      rows.push(row)
      return
    }
    const extra = servers.get(primary) ?? []
    extra.push(row)
    servers.set(primary, extra)
  }
  for (const app of directory?.apps ?? []) {
    const entries = entriesByApp.get(app.id) ?? []
    const own = connections.get(app.id) ?? []
    const state = stateOf(own)
    const purpose = purposeOfRow(app.id, app.family)
    const row: AppRow = {
      id: app.id,
      kind: 'app',
      name: app.name,
      summary: local(app.summary, zh),
      haystack: haystack(app.family, purpose, app.name, app.summary.en, app.summary.zh, ...entries.map(entry => entry.name)),
      family: app.family,
      purpose,
      cost: app.cost,
      mark: resolveBrandMark(app.id, app.mark ?? entries.find(entry => entry.mark !== undefined)?.mark),
      state,
      group: groupOf(state, app.cost),
      app,
      connections: own,
    }
    rows.push(row)
    products.set(productOf(app.id), row)
    products.set(productOf(app.name), row)
  }
  const installed = new Set<string>()
  for (const connector of connectors) {
    const target = connector.transport === 'stdio' && connector.command !== undefined
      ? [connector.command, ...(connector.args ?? [])].join(' ') : connector.url
    const alias = input.brandOf(connector.id) ?? input.brandOf(connector.name)
    const template = templates.find(item => item.transport === connector.transport && item.target === target)
      ?? templates.find(item => item.slug === alias)
    const brand = template?.slug
    if (brand !== undefined && connector.installed) installed.add(brand)
    const family = template === undefined
      ? DOMAIN_FAMILY[connector.category ?? 'custom']
      : FAMILY_OF_BRAND[template.slug] ?? DOMAIN_FAMILY[template.category]
    const purpose = purposeOfRow(brand ?? connector.id, family)
    const cost: AppCost = template === undefined || FREE_TEMPLATES.has(template.slug) ? 'free' : 'own-account'
    const state: RowState = !connector.installed ? 'none'
      : !connector.on ? 'off'
        : connector.conn === 'signin' ? 'signin'
          : connector.conn === 'error' ? 'unreachable'
            : connector.conn === 'ok' ? 'connected' : 'unverified'
    const serverName = productOf(connector.id.replace(/^mcp:/, ''))
    const product = brand ?? (products.has(serverName) ? serverName : productOf(connector.name))
    const serverSummary = connector.desc.trim() !== ''
      ? connector.desc
      : (zh ? directoryZh['dir.mcpServer'] : directoryEn['dir.mcpServer'])
    addServer(product, {
      id: connector.id,
      kind: 'mcp',
      name: connector.name,
      summary: serverSummary,
      haystack: haystack(family, purpose, connector.name, connector.desc, connector.id, template?.name, 'mcp'),
      family,
      purpose,
      cost,
      mark: connectorMark(brand) ?? 'generic:workflow',
      state,
      group: groupOf(state, cost),
      connections: [],
      connector,
      ...(template === undefined ? {} : { template }),
    })
  }
  for (const template of templates) {
    if (installed.has(template.slug) || connectors.some(connector => connector.id === template.id)) continue
    const family = FAMILY_OF_BRAND[template.slug] ?? DOMAIN_FAMILY[template.category]
    const purpose = purposeOfRow(template.slug, family)
    const cost: AppCost = FREE_TEMPLATES.has(template.slug) ? 'free' : 'own-account'
    const text = input.templateText(template)
    addServer(template.slug, {
      id: template.id,
      kind: 'template',
      name: template.name,
      summary: local(text, zh),
      haystack: haystack(family, purpose, template.name, text.en, text.zh, template.slug, 'mcp'),
      family,
      purpose,
      cost,
      mark: connectorMark(template.slug),
      state: 'none',
      group: groupOf('none', cost),
      connections: [],
      template,
    })
  }
  for (const entry of catalogue) {
    if (entry.app !== undefined) continue
    const purpose = purposeOfRow(entry.id, entry.family)
    rows.push({
      id: entry.id,
      kind: 'catalogue',
      name: entry.name,
      summary: local(entry.summary, zh),
      haystack: haystack(entry.family, purpose, entry.name, entry.summary.en, entry.summary.zh),
      family: entry.family,
      purpose,
      cost: entry.cost,
      mark: resolveBrandMark(entry.id, entry.mark),
      state: 'unconnectable',
      group: 'unconnectable',
      upstream: entry.upstream,
      connections: [],
    })
  }
  return rows.map((row) => {
    const extra = servers.get(row)
    if (extra === undefined) return row
    const firstTemplate = row.template ?? extra.find(item => item.template !== undefined)?.template
    return {
      ...row,
      ...(firstTemplate === undefined ? {} : { template: firstTemplate }),
      servers: extra,
      haystack: [row.haystack, ...extra.map(server => server.haystack)].join(' '),
    }
  }).sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Whether a row matches the search box; every word must occur.
 * @param row - the row.
 * @param query - typed text.
 * @returns the match.
 */
export function matchesQuery(row: AppRow, query: string): boolean {
  return query.toLowerCase().split(/\s+/).every(word => word === '' || row.haystack.includes(word))
}

/**
 * Apply the filter menu and purpose selection. Unconnectable products appear only when asked for, and then alone.
 * @param rows - all rows.
 * @param filter - menu choices.
 * @returns the rows to search.
 */
export function filterRows(rows: readonly AppRow[], filter: AppFilter): readonly AppRow[] {
  return rows.filter((row) => {
    if (filter.unconnectable !== (row.state === 'unconnectable')) return false
    if (filter.purpose !== undefined && row.purpose !== filter.purpose) return false
    if (filter.family !== undefined && row.family !== filter.family) return false
    const routes = [row, ...(row.servers ?? [])]
    if (filter.state === 'none' && routes.some(route => route.state !== 'none' && route.state !== 'unconnectable')) return false
    return routes.some((route) => {
      if (filter.cost !== undefined && route.cost !== filter.cost) return false
      if (filter.state === 'connected') return route.state === 'connected'
      if (filter.state === 'none') return route.state === 'none'
      if (filter.state === 'attention') {
        return route.state === 'signin' || route.state === 'unreachable'
          || route.connections.some(connection => connection.status !== 'ready' || connection.problem !== undefined)
      }
      return true
    })
  })
}
