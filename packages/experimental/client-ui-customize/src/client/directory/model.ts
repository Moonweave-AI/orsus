/** Rows of the Apps tab: connectable apps, MCP servers and templates, and catalogue products, with grouping and search. */

import type { AppView, DirectoryView } from '@moonweaveai/orsus-experimental-integrations'
import type {
  AppCost, AppFamily, CatalogueEntry, ConnectionView, LocalText,
} from '@moonweaveai/orsus-experimental-integrations/types'
import type { McpConnectorTemplate } from '../mcp-templates.ts'
import type { ExtensionDomainCategory, PluginEntity } from '../types.ts'
import { directoryEn, directoryZh, type DirectoryKey } from './locales.ts'

/** Product families in the order of the filter menu. */
export const FAMILIES: readonly AppFamily[] = [
  'code', 'messages', 'tasks', 'pages', 'files', 'office', 'feeds', 'research', 'design', 'monitoring', 'data', 'ai',
  'search', 'business', 'automation', 'identity',
]

/** Connection state of a row. */
export type RowState = 'connected' | 'signin' | 'unreachable' | 'off' | 'none' | 'unconnectable'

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
  /** Lower-case text searched: name, summary, and family in both languages. */
  readonly haystack: string
  readonly family: AppFamily
  readonly cost: AppCost
  /** simple-icons slug. */
  readonly mark?: string | undefined
  readonly state: RowState
  readonly group: RowGroup
  /** Project address of a product Orsus cannot connect. */
  readonly upstream?: string | undefined
  readonly app?: AppView | undefined
  readonly connections: readonly ConnectionView[]
  readonly connector?: PluginEntity | undefined
  readonly template?: McpConnectorTemplate | undefined
}

/** Choices of the filter menu; an absent choice filters nothing. */
export interface AppFilter {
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
  figma: 'design', sentry: 'monitoring', 'google-drive': 'files', linear: 'tasks', cloudflare: 'automation',
}

const MARK_OF_BRAND: Readonly<Record<string, string>> = { postgres: 'postgresql', 'google-drive': 'googledrive' }

/** Templates whose server is free software that runs on the member's own machine. */
const FREE_TEMPLATES: ReadonlySet<string> = new Set(['postgres', 'playwright'])

/**
 * Message key of a family name.
 * @param family - product family.
 * @returns the key.
 */
export const familyKey = (family: AppFamily): DirectoryKey => `family.${family}`

function familyText(family: AppFamily): string {
  return `${directoryEn[familyKey(family)]} ${directoryZh[familyKey(family)]}`
}

const haystack = (family: AppFamily, ...texts: readonly (string | undefined)[]): string =>
  `${texts.filter(text => text !== undefined).join(' ')} ${familyText(family)}`.toLowerCase()

/** State of an app from its connections: one working account is enough to call it connected. */
function stateOf(connections: readonly ConnectionView[]): RowState {
  if (connections.length === 0) return 'none'
  if (connections.some(connection => connection.status === 'signed-out')) return 'signin'
  if (connections.every(connection => connection.status === 'unreachable')) return 'unreachable'
  return 'connected'
}

const groupOf = (state: RowState, cost: AppCost): RowGroup =>
  state !== 'none' ? 'connected' : cost === 'free' ? 'free' : 'account'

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
 * Build every row of the Apps tab. A product with an app definition appears once, under the app; the other catalogue
 * products of the same app only widen its search text.
 * @param input - directory, MCP servers, templates, and language.
 * @returns rows in name order within no particular group.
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
  for (const app of directory?.apps ?? []) {
    const entries = entriesByApp.get(app.id) ?? []
    const own = connections.get(app.id) ?? []
    const state = stateOf(own)
    rows.push({
      id: app.id,
      kind: 'app',
      name: app.name,
      summary: local(app.summary, zh),
      haystack: haystack(app.family, app.name, app.summary.en, app.summary.zh, ...entries.map(entry => entry.name)),
      family: app.family,
      cost: app.cost,
      mark: app.mark ?? entries.find(entry => entry.mark !== undefined)?.mark,
      state,
      group: groupOf(state, app.cost),
      app,
      connections: own,
    })
  }
  const installed = new Set<string>()
  for (const connector of connectors) {
    const brand = input.brandOf(connector.id) ?? input.brandOf(connector.name)
    const template = templates.find(item => item.slug === brand)
    if (brand !== undefined && connector.installed) installed.add(brand)
    const family = template === undefined
      ? DOMAIN_FAMILY[connector.category ?? 'custom']
      : FAMILY_OF_BRAND[template.slug] ?? DOMAIN_FAMILY[template.category]
    const cost: AppCost = template === undefined || FREE_TEMPLATES.has(template.slug) ? 'free' : 'own-account'
    const state: RowState = !connector.installed ? 'none'
      : !connector.on ? 'off'
        : connector.conn === 'signin' ? 'signin'
          : connector.conn === 'error' ? 'unreachable' : 'connected'
    rows.push({
      id: connector.id,
      kind: 'mcp',
      name: connector.name,
      summary: connector.desc,
      haystack: haystack(family, connector.name, connector.desc, connector.id, 'mcp'),
      family,
      cost,
      mark: brand === undefined ? undefined : MARK_OF_BRAND[brand] ?? brand,
      state,
      group: groupOf(state, cost),
      connections: [],
      connector,
    })
  }
  for (const template of templates) {
    if (installed.has(template.slug) || rows.some(row => row.id === template.id)) continue
    const family = FAMILY_OF_BRAND[template.slug] ?? DOMAIN_FAMILY[template.category]
    const cost: AppCost = FREE_TEMPLATES.has(template.slug) ? 'free' : 'own-account'
    const text = input.templateText(template)
    rows.push({
      id: template.id,
      kind: 'template',
      name: template.name,
      summary: local(text, zh),
      haystack: haystack(family, template.name, text.en, text.zh, template.slug, 'mcp'),
      family,
      cost,
      mark: MARK_OF_BRAND[template.slug] ?? template.slug,
      state: 'none',
      group: groupOf('none', cost),
      connections: [],
      template,
    })
  }
  for (const entry of catalogue) {
    if (entry.app !== undefined) continue
    rows.push({
      id: entry.id,
      kind: 'catalogue',
      name: entry.name,
      summary: local(entry.summary, zh),
      haystack: haystack(entry.family, entry.name, entry.summary.en, entry.summary.zh),
      family: entry.family,
      cost: entry.cost,
      mark: entry.mark,
      state: 'unconnectable',
      group: 'unconnectable',
      upstream: entry.upstream,
      connections: [],
    })
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name))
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
 * Apply the filter menu. Unconnectable products appear only when asked for, and then alone.
 * @param rows - all rows.
 * @param filter - menu choices.
 * @returns the rows to search.
 */
export function filterRows(rows: readonly AppRow[], filter: AppFilter): readonly AppRow[] {
  return rows.filter((row) => {
    if (filter.unconnectable !== (row.state === 'unconnectable')) return false
    if (filter.family !== undefined && row.family !== filter.family) return false
    if (filter.cost !== undefined && row.cost !== filter.cost) return false
    if (filter.state === 'connected') return row.group === 'connected'
    if (filter.state === 'none') return row.state === 'none'
    if (filter.state === 'attention') return row.state === 'signin' || row.state === 'unreachable'
    return true
  })
}
