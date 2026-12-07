/** Semantic icons, tones, and curated connector brand resolution for Customize shelves and detail headers. */
import {
  Activity, Atom, BookOpen, Bot, CalendarClock, CircuitBoard, Cloud, Code2, Compass, Container, Cpu, Database, Eye, FileText,
  FlaskConical, GitBranch, GitFork, GitMerge, Globe, HardDrive, HeartHandshake, Languages, Layers, Link2, ListChecks,
  MessageSquare, Mic, Monitor, Package, Palette, Play, Plug, Repeat, Rss, Search, Server, Shield, ShieldAlert,
  ShieldCheck, Sparkles, SquareTerminal, Store, Terminal, TrendingUp, Users, Wrench,
  type LucideIcon,
} from 'lucide-react'
import { matchConnectorBrand, type ConnectorBrand } from './mcp-templates.ts'
import { normalizeExtensionCategory, type ExtensionDomainCategory, type PluginCategory, type PluginEntity } from './types.ts'

/** Semantic color tint token for the unified squircle icon badge. */
export type IconTone =
  | 'brand'
  | 'development'
  | 'research'
  | 'docs'
  | 'browser-desktop'
  | 'data-ops'
  | 'communication'
  | 'custom'
  | 'skill'
  | 'feed'
  | 'connector'
  | ConnectorBrand

const BY_ID: Readonly<Record<string, LucideIcon>> = {
  subagents: GitFork,
  feeds: Rss,
  web: Globe,
  loop: Repeat,
  terminal: SquareTerminal,
  spaces: Layers,
  content: FileText,
  work: ListChecks,
  runtime: Play,
  environments: Container,
  'cua-browser': Monitor,
  docparse: FileText,
  'deep-research': BookOpen,
  'research-loop': GitMerge,
  'verify-render': Eye,
  'autonomy-heartbeat': Activity,
  'capability-catalog': Shield,
}

const BY_CONNECTOR_BRAND: Readonly<Record<ConnectorBrand, LucideIcon>> = {
  github: GitBranch,
  linear: ListChecks,
  notion: FileText,
  slack: MessageSquare,
  figma: Layers,
  postgres: Database,
  sentry: ShieldAlert,
  playwright: Monitor,
  cloudflare: Cloud,
  'google-drive': HardDrive,
}

const BY_SUBSTRING: readonly (readonly [string, LucideIcon])[] = [
  ['pack-ai-research', FlaskConical],
  ['pack-algorithms', Cpu],
  ['pack-build', Compass],
  ['pack-design', Palette],
  ['pack-finance', TrendingUp],
  ['pack-hardware', CircuitBoard],
  ['pack-life', HeartHandshake],
  ['pack-science', Atom],
  ['pack-systems', Server],
  ['message', MessageSquare],
  ['wechat', MessageSquare],
  ['qq', MessageSquare],
  ['market', Store],
  ['schedule', CalendarClock],
  ['subagent', GitFork],
  ['feed', Rss],
  ['rss', Rss],
  ['web', Globe],
  ['search', Search],
  ['loop', Repeat],
  ['terminal', SquareTerminal],
  ['shell', Terminal],
  ['space', Layers],
  ['content', FileText],
  ['doc', FileText],
  ['work', ListChecks],
  ['review', ShieldCheck],
  ['runtime', Play],
  ['team', Users],
  ['voice', Mic],
  ['browser', Monitor],
  ['computer', Monitor],
  ['claude', Bot],
  ['codex', Bot],
  ['git', GitBranch],
  ['translate', Languages],
  ['ralph', Sparkles],
  ['mcp', Plug],
]

/**
 * Resolve a curated brand slug for a connector or plugin entity when recognizable.
 * @param item - plugin or connector identity fields.
 * @returns curated brand slug, or undefined.
 */
export function connectorBrandOf(item: { readonly id: string; readonly name?: string | undefined; readonly kind: PluginEntity['kind'] }): ConnectorBrand | undefined {
  if (item.kind !== 'connector') return undefined
  return matchConnectorBrand(item.id) ?? (item.name === undefined ? undefined : matchConnectorBrand(item.name))
}

/**
 * Resolve a semantic Lucide icon for a plugin or connector.
 * @param item - plugin or connector entity.
 * @returns matching Lucide icon component.
 */
export function pluginIcon(item: { readonly id: string; readonly name?: string | undefined; readonly kind: PluginEntity['kind']; readonly pkg?: string | undefined }): LucideIcon {
  const brand = connectorBrandOf(item)
  if (brand !== undefined) return BY_CONNECTOR_BRAND[brand]
  if (item.kind === 'connector') return Link2
  const exact = BY_ID[item.id]
  if (exact !== undefined) return exact
  const haystack = `${item.id} ${item.pkg ?? ''}`.toLowerCase()
  for (const [needle, icon] of BY_SUBSTRING) {
    if (haystack.includes(needle)) return icon
  }
  return Package
}

const CATEGORY_TONES: Readonly<Record<ExtensionDomainCategory, IconTone>> = {
  development: 'development',
  research: 'research',
  docs: 'docs',
  'browser-desktop': 'browser-desktop',
  'data-ops': 'data-ops',
  communication: 'communication',
  custom: 'custom',
}

const CATEGORY_ICONS: Readonly<Record<ExtensionDomainCategory, LucideIcon>> = {
  development: Code2,
  research: Search,
  docs: FileText,
  'browser-desktop': Monitor,
  'data-ops': Database,
  communication: MessageSquare,
  custom: Wrench,
}

/**
 * Resolve the section header icon for one semantic domain category.
 * @param category - semantic domain category.
 * @returns matching Lucide icon component.
 */
export function categoryIconOf(category: ExtensionDomainCategory): LucideIcon {
  return CATEGORY_ICONS[category]
}

/**
 * Resolve the semantic squircle surface tint for a plugin or connector.
 * @param item - plugin or connector identity fields.
 * @returns tone identifier applied via `data-tone`.
 */
export function iconToneOf(item: {
  readonly id: string
  readonly name?: string | undefined
  readonly kind: PluginEntity['kind']
  readonly category?: PluginCategory | string | undefined
}): IconTone {
  const brand = connectorBrandOf(item)
  if (brand !== undefined) return brand
  if (item.kind === 'connector') return 'connector'
  if (item.id === 'feeds') return 'feed'
  const normalized = normalizeExtensionCategory(item.category)
  if (normalized !== undefined) return CATEGORY_TONES[normalized]
  return 'brand'
}
