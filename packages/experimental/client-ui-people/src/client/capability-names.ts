/**
 * Names of what an agent may use, for permission chips, allowances, and the change log. A permission is stored under a
 * plugin id or a capability alias, and several plugins can serve one capability.
 */
import type { OrgPluginOption } from './controller.ts'
import type { PeopleKey, PeopleT } from './locales.ts'

const MCP_PREFIX = 'mcp:'

/** Capability name of each built-in plugin and alias, keyed by the id without its package prefix. */
const CAPABILITY_KEYS: Readonly<Record<string, PeopleKey>> = {
  'fs': 'cap.files', 'fs-search': 'cap.files', 'str-replace-editor': 'cap.files', 'working-directory': 'cap.files', 'files': 'cap.files',
  'workspace-domain': 'cap.content', 'api-space-controller': 'cap.content', 'workspace-knowledge': 'cap.content',
  'content': 'cap.content', 'spaces': 'cap.content', 'work': 'cap.content',
  'bash': 'cap.shell', 'bash-persistent': 'cap.shell', 'pwsh': 'cap.shell', 'pwsh-persistent': 'cap.shell', 'jobs': 'cap.shell',
  'shell': 'cap.shell', 'terminal': 'cap.shell',
  'web': 'cap.web', 'feed-collector': 'cap.feeds', 'feeds': 'cap.feeds',
  'subagent': 'cap.subagents', 'subagent-control': 'cap.subagents', 'subagents': 'cap.subagents',
  'agent-team': 'cap.agents', 'agent-bus': 'cap.agents', 'agents': 'cap.agents',
  'cua': 'cap.browser', 'computer-use-env': 'cap.browser', 'computer-use-cua-driver-native': 'cap.browser', 'browser-use': 'cap.browser',
  'browser-use-env': 'cap.browser', 'browser-use-playwright-mcp': 'cap.browser', 'browser-use-chrome-devtools-mcp': 'cap.browser',
  'browser-use-stagehand-native': 'cap.browser', 'browser': 'cap.browser', 'cua-browser': 'cap.browser',
  'environment': 'cap.computers', 'environments': 'cap.computers',
  'schedule': 'cap.calendar', 'calendar': 'cap.calendar', 'memory': 'cap.memory',
  'todo': 'cap.tasks', 'tasks': 'cap.tasks', 'goal': 'cap.goals', 'goals': 'cap.goals', 'skill': 'cap.skills', 'skills': 'cap.skills',
  'workflow': 'cap.workflows', 'workflows': 'cap.workflows', 'lsp': 'cap.lsp', 'worktree': 'cap.worktree',
  'deep-research': 'cap.research', 'scholar': 'cap.research', 'research-loop': 'cap.experiments', 'evolve': 'cap.experiments',
  'verify': 'cap.verify', 'render': 'cap.verify', 'evidence': 'cap.verify', 'verify-render': 'cap.verify',
  'capability-catalog': 'cap.catalog', 'intervention': 'cap.catalog', 'present': 'cap.present',
  'mcp': 'cap.mcpResources', 'mcp-resources': 'cap.mcpResources', 'github': 'cap.github',
}

/**
 * Name one permission in the reader's language.
 * @param t - translator.
 * @param id - plugin id, `mcp:<server>` connector id, or capability alias.
 * @param plugins - installed plugins, whose own titles name what the built-in names do not cover.
 * @param locale - active BCP 47 locale, which picks the language of a plugin title.
 * @returns the name.
 */
export function capabilityName(t: PeopleT, id: string, plugins: readonly OrgPluginOption[] = [], locale?: string): string {
  if (id.startsWith(MCP_PREFIX) && id !== 'mcp:github') return t('cap.mcp', { name: id.slice(MCP_PREFIX.length) })
  const short = id.replace(/^(?:mcp:|@moonweaveai\/orsus-(?:experimental-)?)/u, '').replace(/^tool-/u, '')
  const key = CAPABILITY_KEYS[short]
  if (key !== undefined) return t(key)
  const plugin = plugins.find(item => item.id === id)
  if (plugin === undefined) return short.replace(/[-_]+/gu, ' ')
  const title = plugin.titleLocalized
  return (locale?.startsWith('zh') === true ? title?.zh ?? title?.en : title?.en) ?? plugin.name
}

const LEVELS = ['read', 'ask', 'write'] as const

/**
 * Group an agent's permissions by the name the reader sees.
 * @param t - translator.
 * @param perms - permission level per plugin id or alias.
 * @param plugins - installed plugins.
 * @param locale - active BCP 47 locale.
 * @returns one entry per name with every level granted under it; a permission that is off is left out.
 */
export function grantedCapabilities(
  t: PeopleT, perms: Readonly<Record<string, string>>, plugins: readonly OrgPluginOption[] = [], locale?: string,
): readonly { readonly name: string; readonly levels: readonly (typeof LEVELS)[number][] }[] {
  const byName = new Map<string, Set<string>>()
  for (const [id, level] of Object.entries(perms)) {
    if (level === 'off') continue
    const name = capabilityName(t, id, plugins, locale)
    byName.set(name, (byName.get(name) ?? new Set()).add(level))
  }
  return [...byName].map(([name, levels]) => ({ name, levels: LEVELS.filter(level => levels.has(level)) }))
}
