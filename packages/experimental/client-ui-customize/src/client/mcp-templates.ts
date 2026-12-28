/**
 * Curated ready-to-connect MCP connector templates for Marketplace, Connectors, and AddConnectorDialog.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/mcp-templates
 */

import type { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { CustomizeKey, CustomizeT } from './locales.ts'
import type { ExtensionDomainCategory, PluginEntity } from './types.ts'

/** Known brand slug for a curated MCP connector template. */
export type ConnectorBrand =
  | 'colab'
  | 'github'
  | 'linear'
  | 'notion'
  | 'slack'
  | 'figma'
  | 'postgres'
  | 'sentry'
  | 'playwright'
  | 'cloudflare'
  | 'google-drive'

/** Declarative specification of one ready-to-connect MCP server template. */
export interface McpConnectorTemplate {
  readonly slug: ConnectorBrand
  readonly id: string
  readonly name: string
  readonly descKey: CustomizeKey
  readonly category: ExtensionDomainCategory
  readonly tags: readonly string[]
  readonly auth: 'oauth' | 'apikey' | 'local'
  readonly transport: 'streamable-http' | 'stdio'
  readonly target: string
  readonly headerKey?: string
  readonly headerPlaceholder?: string
  readonly envHint?: string
  readonly promptKeys: readonly [CustomizeKey, CustomizeKey, CustomizeKey]
}

/** Curated MCP connectors ready to configure with real transports and endpoints. */
export const MCP_CONNECTOR_TEMPLATES: readonly McpConnectorTemplate[] = [
  {
    slug: 'colab',
    id: 'mcp:colab',
    name: 'Google Colab',
    descKey: 'tpl.colab.desc',
    category: 'research',
    tags: ['ai', 'gpu', 'python', 'notebook', 'colab', 'mcp'],
    auth: 'local',
    transport: 'stdio',
    target: 'uvx --python 3.13 git+https://github.com/googlecolab/colab-mcp@b9ab3899e0f1fa493390b1fd6d54aa2e464ecdf1',
    promptKeys: ['tpl.colab.p1', 'tpl.colab.p2', 'tpl.colab.p3'],
  },
  {
    slug: 'github',
    id: 'mcp:github',
    name: 'GitHub',
    descKey: 'tpl.github.desc',
    category: 'development',
    tags: ['development', 'git', 'code', 'pr', 'mcp'],
    auth: 'oauth',
    transport: 'streamable-http',
    target: 'https://api.githubcopilot.com/mcp/',
    headerKey: 'Authorization',
    headerPlaceholder: 'Bearer ghp_...',
    promptKeys: ['tpl.github.p1', 'tpl.github.p2', 'tpl.github.p3'],
  },
  {
    slug: 'linear',
    id: 'mcp:linear',
    name: 'Linear',
    descKey: 'tpl.linear.desc',
    category: 'development',
    tags: ['development', 'issues', 'sprint', 'mcp'],
    auth: 'oauth',
    transport: 'streamable-http',
    target: 'https://mcp.linear.app/mcp',
    promptKeys: ['tpl.linear.p1', 'tpl.linear.p2', 'tpl.linear.p3'],
  },
  {
    slug: 'notion',
    id: 'mcp:notion',
    name: 'Notion',
    descKey: 'tpl.notion.desc',
    category: 'docs',
    tags: ['docs', 'wiki', 'notes', 'mcp'],
    auth: 'oauth',
    transport: 'streamable-http',
    target: 'https://mcp.notion.com/mcp',
    promptKeys: ['tpl.notion.p1', 'tpl.notion.p2', 'tpl.notion.p3'],
  },
  {
    slug: 'slack',
    id: 'mcp:slack',
    name: 'Slack',
    descKey: 'tpl.slack.desc',
    category: 'communication',
    tags: ['communication', 'chat', 'channels', 'mcp'],
    auth: 'local',
    transport: 'stdio',
    target: 'npx -y @modelcontextprotocol/server-slack',
    envHint: 'SLACK_BOT_TOKEN, SLACK_TEAM_ID',
    promptKeys: ['tpl.slack.p1', 'tpl.slack.p2', 'tpl.slack.p3'],
  },
  {
    slug: 'figma',
    id: 'mcp:figma',
    name: 'Figma',
    descKey: 'tpl.figma.desc',
    category: 'browser-desktop',
    tags: ['browser-desktop', 'design', 'ui', 'mcp'],
    auth: 'oauth',
    transport: 'streamable-http',
    target: 'https://mcp.figma.com/mcp',
    promptKeys: ['tpl.figma.p1', 'tpl.figma.p2', 'tpl.figma.p3'],
  },
  {
    slug: 'postgres',
    id: 'mcp:postgres',
    name: 'Postgres',
    descKey: 'tpl.postgres.desc',
    category: 'data-ops',
    tags: ['data-ops', 'sql', 'database', 'mcp'],
    auth: 'local',
    transport: 'stdio',
    target: 'npx -y @modelcontextprotocol/server-postgres postgresql://localhost:5432/mydb',
    envHint: 'POSTGRES_CONNECTION_STRING',
    promptKeys: ['tpl.postgres.p1', 'tpl.postgres.p2', 'tpl.postgres.p3'],
  },
  {
    slug: 'sentry',
    id: 'mcp:sentry',
    name: 'Sentry',
    descKey: 'tpl.sentry.desc',
    category: 'data-ops',
    tags: ['data-ops', 'monitoring', 'errors', 'mcp'],
    auth: 'oauth',
    transport: 'streamable-http',
    target: 'https://mcp.sentry.dev/mcp',
    promptKeys: ['tpl.sentry.p1', 'tpl.sentry.p2', 'tpl.sentry.p3'],
  },
  {
    slug: 'playwright',
    id: 'mcp:playwright',
    name: 'Playwright',
    descKey: 'tpl.playwright.desc',
    category: 'browser-desktop',
    tags: ['browser-desktop', 'browser', 'testing', 'mcp'],
    auth: 'local',
    transport: 'stdio',
    target: 'npx -y @playwright/mcp@latest',
    promptKeys: ['tpl.playwright.p1', 'tpl.playwright.p2', 'tpl.playwright.p3'],
  },
  {
    slug: 'cloudflare',
    id: 'mcp:cloudflare',
    name: 'Cloudflare',
    descKey: 'tpl.cloudflare.desc',
    category: 'data-ops',
    tags: ['data-ops', 'cloud', 'workers', 'mcp'],
    auth: 'oauth',
    transport: 'streamable-http',
    target: 'https://docs.mcp.cloudflare.com/mcp',
    promptKeys: ['tpl.cloudflare.p1', 'tpl.cloudflare.p2', 'tpl.cloudflare.p3'],
  },
  {
    slug: 'google-drive',
    id: 'mcp:google-drive',
    name: 'Google Drive',
    descKey: 'tpl.google-drive.desc',
    category: 'docs',
    tags: ['docs', 'drive', 'files', 'mcp'],
    auth: 'local',
    transport: 'stdio',
    target: 'npx -y @modelcontextprotocol/server-gdrive',
    envHint: 'GDRIVE_CREDENTIALS_PATH',
    promptKeys: ['tpl.google-drive.p1', 'tpl.google-drive.p2', 'tpl.google-drive.p3'],
  },
]

const ALIAS_MAP: Readonly<Record<string, ConnectorBrand>> = {
  gh: 'github',
  github: 'github',
  linear: 'linear',
  notion: 'notion',
  slack: 'slack',
  figma: 'figma',
  pg: 'postgres',
  postgres: 'postgres',
  postgresql: 'postgres',
  sentry: 'sentry',
  playwright: 'playwright',
  cloudflare: 'cloudflare',
  cf: 'cloudflare',
  gdrive: 'google-drive',
  'google-drive': 'google-drive',
  googledrive: 'google-drive',
  colab: 'colab',
  'google-colab': 'colab',
  googlecolab: 'colab',
}

/**
 * Match a complete connector id or display name to a curated alias. Related products keep their own identities.
 * @param idOrName - connector id (e.g. `mcp:github` or `mcp:gh`) or display name.
 * @returns matching curated brand slug, or undefined.
 */
export function matchConnectorBrand(idOrName: string): ConnectorBrand | undefined {
  const normalized = idOrName.trim().toLowerCase().replace(/^mcp:/, '').replace(/[\s_]+/g, '-')
  return Object.hasOwn(ALIAS_MAP, normalized) ? ALIAS_MAP[normalized] : undefined
}

/**
 * Find the curated MCP connector template matching an id or name.
 * @param idOrName - connector id or name.
 * @returns matching template, or undefined.
 */
export function findConnectorTemplate(idOrName: string): McpConnectorTemplate | undefined {
  const brand = matchConnectorBrand(idOrName)
  return brand === undefined ? undefined : MCP_CONNECTOR_TEMPLATES.find(tpl => tpl.slug === brand)
}

/**
 * Project a curated MCP connector template into a previewable {@link PluginEntity} for detail pages.
 * @param tpl - curated template definition.
 * @param t - locale-bound translator.
 * @returns synthetic uninstalled connector entity.
 */
export function templateToPluginEntity(tpl: McpConnectorTemplate, t: CustomizeT): PluginEntity {
  return {
    id: tpl.id as EntityId,
    rev: 0,
    kind: 'connector',
    group: 'connector',
    category: tpl.category,
    tags: tpl.tags,
    transport: tpl.transport,
    name: tpl.name,
    desc: t(tpl.descKey),
    tier: 'workspace',
    installed: false,
    on: false,
    agents: [],
  }
}
