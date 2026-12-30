/* oxlint-disable @stylistic/max-len -- concise JSX rows keep layout readable */
/** Plugin & connector detail page: 48×48 squircle header, contextual "Try asking" prompts, sub-tabs (Overview, Tools, Skills, Agents, Settings), and metadata sidebar. */
import type {} from '@moonweaveai/orsus-client-ui-skill/client'
import { useCallback, useContext, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Check, Plus, SlidersHorizontal, Sparkles } from 'lucide-react'
import type { ConfigForm } from '@moonweaveai/orsus-client-ui-settings/client'
import type { PropsRenderSlots } from '@moonweaveai/orsus-client-ui-slots'
import type { PluginsSubject } from '@moonweaveai/orsus-client-ui-plugin-manager/client'
import { ErrorBar,
  IconDownloadOutlineRegular,
  IconRefreshOutlineRegular, MarkdownText, kit,
  Tabs, Button, EmptyState,
} from '@moonweaveai/orsus-client-ui-primitives'
import { BrandAppMark } from './BrandAppMark.tsx'
import { AppExamples } from './directory/AppPage.tsx'
import { plainErrorSentence } from './directory/failure.ts'
import { connectorMark, familyKey, type AppRow } from './directory/model.ts'
import dir from './directory/directory.module.css'
import type { AgentRef, CustomizeModel, PluginAccessLevel } from './controller.ts'
import { DetailBackRow } from './DetailBackRow.tsx'
import { DetailMetaAside } from './DetailMetaAside.tsx'
import { connectorBrandOf, iconToneOf, pluginIcon } from './icons.ts'
import type { CustomizeKey, CustomizeT } from './locales.ts'
import { findConnectorTemplate } from './mcp-templates.ts'
import { SquircleGlyph } from './SquircleGlyph.tsx'
import {
  normalizeExtensionCategory,
  type ConfigPageForm, type ConfigSlotsSnapshot, type ExtensionDomainCategory,
  type PluginEntity, type PluginToolEntry,
} from './types.ts'
import { pluginErrorText } from './plugin-errors.ts'
import css from './Customize.module.css'
import { ViewOnly } from './view-only.ts'

const { AgentAvatar, Badge, IconButton, PageFrame, SelectMenu, SettingCard, SettingItem, Switch } = kit

const FIBER_PHASE_KEYS: Readonly<Record<string, CustomizeKey>> = {
  active: 'fiber.active',
  starting: 'fiber.starting',
  pending: 'fiber.pending',
  stopped: 'fiber.stopped',
  inactive: 'fiber.inactive',
  failed: 'fiber.failed',
  disposing: 'fiber.disposing',
}

function localizedFiberPhase(phase: string, t: CustomizeT): string {
  const key = FIBER_PHASE_KEYS[phase.toLowerCase()]
  return key === undefined ? humanizePluginName(phase) : t(key)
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

const CATEGORY_KEYS: Readonly<Record<ExtensionDomainCategory, CustomizeKey>> = {
  development: 'cat.development',
  research: 'cat.research',
  docs: 'cat.docs',
  'browser-desktop': 'cat.browser-desktop',
  'data-ops': 'cat.data-ops',
  communication: 'cat.communication',
  custom: 'cat.custom',
}

/**
 * Map a canonical or legacy category identifier to its localized label key.
 * @param category - raw or normalized category value.
 * @returns localized dictionary key, or undefined if unset.
 */
export function categoryLabelKey(category: string | undefined): CustomizeKey | undefined {
  const normalized = normalizeExtensionCategory(category)
  return normalized === undefined ? undefined : CATEGORY_KEYS[normalized]
}

/**
 * Convert an internal `@moonweaveai/orsus-*` package or module identifier into a human-readable display label.
 * @param raw - package name, module name, or plain label.
 * @returns readable title without raw `@moonweaveai/orsus-*` prefixes.
 */
export function humanizePluginName(raw: string): string {
  if (!raw.startsWith('@moonweaveai/orsus-')) return raw
  const stripped = raw
    .slice('@moonweaveai/orsus-'.length)
    .replace(/^experimental-/, '')
    .replace(/-profile$/, '')
  const words = stripped.split('-').filter(Boolean)
  if (words.length === 0) return raw
  return words.map(word => ACRONYMS[word.toLowerCase()] ?? `${word.charAt(0).toUpperCase()}${word.slice(1)}`).join(' ')
}

/** Slot renderer subset passed down from the Customize panel for capability, bundle, activation, and row configuration pages. */
export type PluginConfigRenderSlot = PropsRenderSlots<'plugins.item' | 'plugins.bundle.activation' | 'plugins.bundle.config' | 'plugins.row.config'
  | 'plugins.add.actions' | 'plugins.detail.actions' | 'plugins.detail.badge' | 'plugins.detail.section' | 'skills.folders'>['renderSlot']

/** Lookup for a Host settings form bound to a plugin or row configuration namespace. */
export type ConfigFormGetter = (namespace: string) => ConfigForm<Record<string, unknown>> | undefined

const CORE_KEYS = new Set([
  'subagents', 'feeds', 'web', 'loop', 'terminal', 'spaces', 'content', 'work', 'runtime',
  'environments', 'cua-browser', 'docparse', 'deep-research', 'research-loop', 'verify-render', 'autonomy-heartbeat', 'capability-catalog',
])

const CORE_ITEM_SLOT_MAP: Readonly<Record<string, string>> = {
  feeds: 'feed',
  terminal: 'shell',
  loop: 'agent-loop',
  web: 'web-search',
}

/**
 * Resolve the `plugins.item` slot entry key associated with a capability or plugin entity, when one exists.
 * @param item - plugin or capability entity.
 * @returns matching `plugins.item` entry id, or undefined.
 */
export function itemSlotKeyOf(item: PluginEntity): string | undefined {
  return item.slotKey ?? CORE_ITEM_SLOT_MAP[item.id]
}

/**
 * Resolve localized display name and description of a plugin entity for the active locale, ensuring raw `@moonweaveai/orsus-*` identifiers never appear.
 * @param item - plugin or connector entity.
 * @param t - locale-bound translator.
 * @returns localized `{ name, desc }` pair.
 */
export function localizedPluginCopy(item: PluginEntity, t: CustomizeT): { readonly name: string; readonly desc: string } {
  if (item.tier === 'core' && CORE_KEYS.has(item.id)) {
    return {
      name: t(`core.${item.id}.name` as Parameters<CustomizeT>[0]),
      desc: t(`core.${item.id}.desc` as Parameters<CustomizeT>[0]),
    }
  }
  const zh = t('locale.code') === 'zh'
  const rawName = zh ? (item.titleLocalized?.zh ?? item.titleLocalized?.en ?? item.name) : (item.titleLocalized?.en ?? item.name)
  const desc = zh ? (item.descLocalized?.zh ?? item.descLocalized?.en ?? item.desc) : (item.descLocalized?.en ?? item.desc)
  return { name: humanizePluginName(rawName), desc }
}

/**
 * Collect the ordered `plugins.row.config` entry keys that belong to a bundle.
 * @param item - plugin entity.
 * @param configSlots - active slot keys registered in `ctx.slots`.
 * @returns matching `<bundle>#<rowId>` keys.
 */
export function matchingRowConfigKeys(item: PluginEntity, configSlots: ConfigSlotsSnapshot | undefined): readonly string[] {
  if (configSlots === undefined) return []
  const prefix = `${item.id}#`
  const registered = new Set(configSlots.rowKeys)
  const ordered: string[] = []
  for (const row of item.rows ?? []) {
    const key = `${prefix}${row.rowId}`
    if (registered.has(key) && !ordered.includes(key)) ordered.push(key)
  }
  for (const key of configSlots.rowKeys) {
    if (key.startsWith(prefix) && !ordered.includes(key)) ordered.push(key)
  }
  return ordered
}

/**
 * Whether a plugin entity has any registered `plugins.item`, `plugins.bundle.config`, or `plugins.row.config` slot.
 * @param item - plugin entity.
 * @param configSlots - active slot keys registered in `ctx.slots`.
 * @returns true when at least one configuration slot matches this plugin.
 */
export function hasPluginConfigSlot(item: PluginEntity, configSlots: ConfigSlotsSnapshot | undefined): boolean {
  if (configSlots === undefined) return false
  const itemKey = itemSlotKeyOf(item)
  if (itemKey !== undefined && configSlots.itemIds.includes(itemKey)) return true
  return configSlots.bundleKeys.includes(item.id) || matchingRowConfigKeys(item, configSlots).length > 0
}

/**
 * Render one Host-backed configuration slot (`plugins.item`, `plugins.bundle.config`, or `plugins.row.config`).
 * @param props - slot coordinates, renderer, and optional `configForms` lookup.
 * @returns rendered slot container.
 */
export function ConfigSlotMount({
  slotName, entryKey, formNamespace, renderSlot, getConfigForm, bare = false,
}: {
  readonly slotName: 'plugins.item' | 'plugins.bundle.config' | 'plugins.row.config'
  readonly entryKey: string
  readonly formNamespace: string
  readonly renderSlot: PluginConfigRenderSlot
  readonly getConfigForm?: ConfigFormGetter | undefined
  /** Omit outer card chrome when mounting full-page plugins such as Feeds directly inside a tab. */
  readonly bare?: boolean | undefined
}): ReactNode {
  const formRef = getConfigForm?.(formNamespace)
  const subscribe = useCallback((listener: () => void) => formRef?.subscribe(listener) ?? (() => undefined), [formRef])
  const getSnapshot = useCallback(() => formRef?.getSnapshot(), [formRef])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot)
  const form: ConfigPageForm | undefined = formRef !== undefined && snapshot !== undefined
    ? { state: snapshot, mutate: formRef.mutate.bind(formRef) }
    : undefined
  return (
    <div className={bare ? css.feedEmbed : css.configSlot} data-plugin-config="">
      {renderSlot(slotName, { view: 'page', form }, { entryKey })}
    </div>
  )
}

interface NormalizedTool {
  readonly name: string
  readonly desc?: string
  readonly permission?: CustomizeKey
}

function normalizeTool(tool: PluginToolEntry): NormalizedTool {
  if (typeof tool === 'string') return { name: tool }
  return {
    name: tool.name,
    ...(tool.perm === 'read' ? { permission: 'permRead' }
      : tool.perm === 'ask' ? { permission: 'permAsk' }
        : tool.perm === 'write' ? { permission: 'permWrite' } : {}),
    ...(tool.desc !== undefined && tool.desc !== '' ? { desc: tool.desc } : {}),
  }
}

function examplePromptsFor(item: PluginEntity, displayName: string, t: CustomizeT): readonly [string, string, string] {
  if (item.kind === 'connector') {
    const template = findConnectorTemplate(item.id) ?? findConnectorTemplate(item.name)
    if (template !== undefined) {
      return [t(template.promptKeys[0]), t(template.promptKeys[1]), t(template.promptKeys[2])]
    }
    return [
      t('prompt.connector.1', { name: displayName }),
      t('prompt.connector.2', { name: displayName }),
      t('prompt.connector.3', { name: displayName }),
    ]
  }
  const cat = normalizeExtensionCategory(item.category) ?? 'custom'
  if (cat === 'communication') return [t('prompt.communication.1'), t('prompt.communication.2'), t('prompt.communication.3')]
  if (cat === 'development') return [t('prompt.development.1'), t('prompt.development.2'), t('prompt.development.3')]
  if (cat === 'browser-desktop') return [t('prompt.browser-desktop.1'), t('prompt.browser-desktop.2'), t('prompt.browser-desktop.3')]
  if (cat === 'research') return [t('prompt.research.1'), t('prompt.research.2'), t('prompt.research.3')]
  if (cat === 'docs') return [t('prompt.docs.1'), t('prompt.docs.2'), t('prompt.docs.3')]
  if (cat === 'data-ops') return [t('prompt.data-ops.1'), t('prompt.data-ops.2'), t('prompt.data-ops.3')]
  return [
    t('prompt.custom.1', { name: displayName }),
    t('prompt.custom.2', { name: displayName }),
    t('prompt.custom.3', { name: displayName }),
  ]
}

function copyText(text: string, onDone: () => void): void {
  const clip = typeof navigator !== 'undefined' ? (navigator as { readonly clipboard?: Clipboard }).clipboard : undefined
  if (clip !== undefined) {
    void clip.writeText(text).then(onDone, onDone)
  } else {
    onDone()
  }
}

/**
 * Three contextual "Try asking" prompt cards with click-to-copy feedback.
 * @param props - translator and three localized example prompts.
 * @returns prompt cards section.
 */
export function PromptCards({ t, prompts }: { readonly t: CustomizeT; readonly prompts: readonly [string, string, string] }): ReactNode {
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null)
  return (
    <section className={css.promptSection} aria-label={t('tryAsking')}>
      <div className={css.sectionHead}>
        <span className={css.sectionLabel}>{t('tryAsking')}</span>
        <span className={css.caption}>{t('tryAskingHint')}</span>
      </div>
      <div className={css.promptGrid}>
        {prompts.map((prompt, index) => {
          const copied = copiedIdx === index
          return (
            <button
              key={prompt}
              type="button"
              className={css.promptCard}
              onClick={() => { copyText(prompt, () => { setCopiedIdx(index) }) }}
            >
              <span className={css.promptText}>{prompt}</span>
              <span className={css.promptMeta}>
                {copied ? <><Check size={12} aria-hidden="true" /><span>{t('promptCopied')}</span></> : <><Sparkles size={12} aria-hidden="true" /><span>{t('copy')}</span></>}
              </span>
            </button>
          )
        })}
      </div>
    </section>
  )
}

/** Props of {@link PluginPage}. */
export interface PluginPageProps {
  readonly indexTitle?: string | undefined
  readonly family?: AppRow['family'] | undefined
  readonly onTry?: ((title: string, text: string) => void) | undefined
  readonly t: CustomizeT
  readonly model: CustomizeModel
  /** The plugin or connector, absent when it no longer exists. */
  readonly item: PluginEntity | undefined
  /** Tab shown first; the overview when absent. */
  readonly initialTab?: DetailTab | undefined
  /** Label of the list the page was opened from, shown on the back button. */
  readonly backLabel: string
  readonly onBack: () => void
  readonly onEnable: (id: string, on: boolean) => void
  readonly onInstall: (id: string) => void
  readonly onRemove: (item: PluginEntity) => void
  /** Optional per-agent access level mutation handler for grantable plugins and MCP connectors. */
  readonly onSetAccess?: ((agentId: string, pluginId: string, level: PluginAccessLevel) => void) | undefined
  /** Optional reauthorization handler for connectors needing attention. */
  readonly onReauth?: ((id: string) => void) | undefined
  /** Optional connection probe handler for connected MCP connectors. */
  readonly onTestConnector?: ((id: string) => void) | undefined
  /** Slot renderer for mounted `plugins.item`, `plugins.bundle.config`, and `plugins.row.config` contributions. */
  readonly renderSlot?: PluginConfigRenderSlot | undefined
  /** Active registered configuration slot keys. */
  readonly configSlots?: ConfigSlotsSnapshot | undefined
  /** Lookup for Host settings forms backing configuration slots. */
  readonly getConfigForm?: ConfigFormGetter | undefined
}

/** Tabs of the plugin detail page. */
export type DetailTab = 'overview' | 'tools' | 'skills' | 'agents' | 'settings'

const ACCESS_RANK: Readonly<Record<PluginAccessLevel, number>> = { off: 0, read: 1, ask: 2, write: 3 }
const ALL_GRANT_LEVELS: readonly ('read' | 'ask' | 'write')[] = ['read', 'ask', 'write']
const ACCESS_LEVEL_KEYS: Readonly<Record<PluginAccessLevel, CustomizeKey>> = {
  off: 'permOff',
  read: 'permRead',
  ask: 'permAsk',
  write: 'permWrite',
}

function defaultGrantedLevel(item: PluginEntity): PluginAccessLevel {
  const levels = item.grantLevels
  if (levels === undefined || levels.length === 0 || levels.includes('write')) return 'write'
  return levels[levels.length - 1] ?? 'write'
}

function resolveAgentLevel(agent: AgentRef, item: PluginEntity): PluginAccessLevel {
  const perms = agent.perms
  const direct = perms?.[item.id]
  if (direct !== undefined) return direct
  const byPkg = item.pkg === undefined ? undefined : perms?.[item.pkg]
  if (byPkg !== undefined) return byPkg
  const bySlot = item.slotKey === undefined ? undefined : perms?.[item.slotKey]
  if (bySlot !== undefined) return bySlot
  if (perms !== undefined && item.grantTargets !== undefined && item.grantTargets.length > 0) {
    let best: PluginAccessLevel | undefined
    for (const target of item.grantTargets) {
      const level = perms[target]
      if (level !== undefined && (best === undefined || ACCESS_RANK[level] > ACCESS_RANK[best])) {
        best = level
      }
    }
    if (best !== undefined) return best
  }
  return (item.agents ?? []).includes(agent.id) ? defaultGrantedLevel(item) : 'off'
}

/** What contributed controls, tags and sections of this page are about; an MCP server has none. */
function subjectOf(item: PluginEntity, itemSlotKey: string | undefined): PluginsSubject | undefined {
  if (item.kind === 'connector') return undefined
  if (item.rows === undefined) return itemSlotKey === undefined ? undefined : { kind: 'item', id: itemSlotKey }
  return {
    kind: 'bundle',
    pkg: {
      name: item.id,
      ...(item.version === undefined ? {} : { version: item.version }),
      installed: item.installed,
      availability: item.error === undefined ? 'profile' : 'missing',
      official: item.tier !== 'workspace',
      enabled: item.on,
      rows: item.rows.map(row => ({ rowId: row.rowId, moduleName: row.moduleName, enabled: row.enabled ?? false })),
    },
  }
}

/**
 * Full detail page of one plugin or MCP connector.
 * @param props - entity, workspace model, slot renderers, and command handlers.
 * @returns detail page layout.
 */
export function PluginPage({
  t, model, item, initialTab, backLabel, onBack, onEnable, onInstall, onRemove, onSetAccess, onReauth, onTestConnector, renderSlot, configSlots, getConfigForm,
  onTry, family, indexTitle,
}: PluginPageProps): ReactNode {
  const [tab, setTab] = useState<DetailTab>(initialTab ?? 'overview')
  const viewOnly = useContext(ViewOnly)
  const skillTrigger = useRef<HTMLButtonElement>(null)
  const [openSkill, setOpenSkill] = useState<string>()
  const [openRow, setOpenRow] = useState<string>()
  const back = <DetailBackRow label={backLabel} onBack={onBack} />
  if (item === undefined) {
    return (
      <div className={css.main}>
        <PageFrame width="wide" className={css.in} style={{ boxSizing: 'border-box' }}>
          {back}
          <EmptyState illustration="missing" title={t('pluginNotFound')} body={t('itMayHaveBeenRemoved')} />
        </PageFrame>
      </div>
    )
  }
  const copy = localizedPluginCopy(item, t)
  const connector = item.kind === 'connector'
  const core = item.tier === 'core'
  const readOnly = item.readOnly === true
  const grantable = item.grantable === true || (connector && item.grantable !== false)
  const canEditAccess = grantable && item.installed && onSetAccess !== undefined && viewOnly === undefined
  const allowedGrantLevels = item.grantLevels !== undefined && item.grantLevels.length > 0
    ? item.grantLevels
    : ALL_GRANT_LEVELS
  const knownAgentIds = new Set(model.agents.map(agent => agent.id))
  const agentRows: readonly { readonly id: string; readonly name: string; readonly avatar?: string | undefined; readonly level: PluginAccessLevel }[] = [
    ...model.agents.map(agent => ({ id: agent.id, name: agent.name, avatar: agent.avatar, level: resolveAgentLevel(agent, item) })),
    ...(item.agents ?? []).filter(id => !knownAgentIds.has(id)).map(id => ({ id, name: id, level: defaultGrantedLevel(item) })),
  ]
  const names = agentRows.filter(agent => agent.level !== 'off')
  const itemSlotKey = itemSlotKeyOf(item)
  const hasItemSlot = itemSlotKey !== undefined && configSlots !== undefined && configSlots.itemIds.includes(itemSlotKey)
  const hasBundleSlot = configSlots !== undefined && configSlots.bundleKeys.includes(item.id)
  const rowKeys = matchingRowConfigKeys(item, configSlots)
  const subject = subjectOf(item, itemSlotKey)
  const hasConfig = renderSlot !== undefined && (hasItemSlot || hasBundleSlot || rowKeys.length > 0)
  const hasSettingsTab = hasConfig
  const normalizedTools = [...new Map((item.tools ?? []).map((tool) => {
    const normalized = normalizeTool(tool)
    return [normalized.name, normalized] as const
  })).values()]
  const prompts = examplePromptsFor(item, copy.name, t)
  const attention = connector && item.installed && item.on && (item.conn === 'error' || item.conn === 'signin')
  const categoryKey = family === undefined ? categoryLabelKey(item.category) : familyKey(family)
  const pendingTools = normalizedTools.length === 0 && (!item.installed || !item.on || attention)
  const toolsHint = pendingTools ? t(connector ? 'toolsAfterConnect' : 'toolsAfterInstall') : t('pluginToolsEmptyBody')
  const showSkills = item.installed && !connector
  const modules = new Set([item.id, item.pkg, ...(item.rows ?? []).map(row => row.moduleName)])
  const skills = showSkills ? model.skills.filter(skill => skill.scope === 'plugin' && !skill.trashed
    && skill.providerModule !== undefined && modules.has(skill.providerModule)) : []
  const language = t('locale.code') === 'zh' ? 0 : 1
  const tabItems = [
    { id: 'overview', label: t('overview') },
    { id: 'tools', label: t('tools'), ...(normalizedTools.length > 0 ? { count: normalizedTools.length } : {}) },
    ...(showSkills ? [{ id: 'skills', label: t('skills'), ...(skills.length > 0 ? { count: skills.length } : {}) }] : []),
    { id: 'agents', label: t('agents'), ...(names.length > 0 ? { count: names.length } : {}) },
    ...(hasSettingsTab ? [{ id: 'settings', label: t('settings') }] : []),
  ]
  const activeTab: DetailTab = tabItems.some(entry => entry.id === tab) ? tab : 'overview'
  return (
    <div className={css.main} data-plugin-page="" data-page-scroll="" role="region" aria-label={copy.name}>
      <PageFrame width="wide" className={css.in}>
        {back}
        <div className={dir.appHead}>
          {connector ? <BrandAppMark name={copy.name} mark={connectorMark(connectorBrandOf(item))} size={56} className={dir.appHeadMark} /> : (
            <SquircleGlyph
              icon={pluginIcon(item)}
              src={item.icon}
              brand={connectorBrandOf(item)}
              tone={iconToneOf(item)}
              size="lg"
            />
          )}
          <div className={dir.appHeadText}>
            <h1 className={dir.title}>{copy.name}</h1>
            {connector && <div className={dir.meta}>{copy.desc}</div>}
            <div className={css.badges}>
              <Badge>{connector ? t('connector') : t('plugin')}</Badge>
              {core && <Badge>{t('builtIn')}</Badge>}
              {item.tier === 'official' && !core && <Badge>{t('official')}</Badge>}
              {item.exp === true && <Badge dot="info">{t('experimental')}</Badge>}
              {item.tier === 'workspace' && <Badge>{t('space')}</Badge>}
              {item.version !== undefined && <span className={`${css.tnum} ${css.caption}`}>{item.version}</span>}
              {subject !== undefined && renderSlot?.('plugins.detail.badge', { subject })}
            </div>
          </div>
          <div className={dir.actions}>
            {subject !== undefined && renderSlot?.('plugins.detail.actions', { subject })}
            {item.installed ? (
              <>
                {core ? <span className={css.always}>{t('alwaysOn')}</span>
                  : readOnly ? <span className={css.always}>{t('readOnlyRuntime')}</span>
                    : connector && item.on ? (
                      <>
                        {onTestConnector !== undefined && (
                          <Button size="sm" variant="ghost" onClick={() => { onTestConnector(item.id) }} disabled={viewOnly !== undefined} title={viewOnly}>{t('testConnection')}</Button>
                        )}
                        <Button size="sm" variant="secondary" onClick={() => { onEnable(item.id, false) }} disabled={viewOnly !== undefined} title={viewOnly}>{t('disconnect')}</Button>
                      </>
                    ) : connector ? (
                      <Button size="sm" variant="primary" onClick={() => { onEnable(item.id, true) }} disabled={viewOnly !== undefined} title={viewOnly}>{t('connect')}</Button>
                    ) : (
                      <span className={css.dswitch}>
                        <Switch label={t('enabled')} checked={item.on} onChange={(on) => { onEnable(item.id, on) }} disabled={viewOnly !== undefined} />
                        <span>{item.on ? t('enabled') : t('disabled')}</span>
                      </span>
                    )}
                {!core && !readOnly && item.group !== 'runtime' && (
                  <Button size="sm" variant="danger" onClick={() => { onRemove(item) }} disabled={viewOnly !== undefined} title={viewOnly}>{connector ? t('removeAction') : t('uninstall')}</Button>
                )}
              </>
            ) : (
              <Button size="sm" variant="primary" icon={connector ? <Plus size={14} /> : <IconDownloadOutlineRegular size={16} />} onClick={() => { onInstall(item.id) }} disabled={viewOnly !== undefined} title={viewOnly}>
                {connector ? t('connect') : t('install')}
              </Button>
            )}
          </div>
        </div>
        {item.error !== undefined && item.error !== '' ? (
          <ErrorBar>
            <span className={css.grow}>{pluginErrorText(item.error, t)}</span>
            <span className={css.errorDetail}>
              {t('pluginErrorCode', { code: item.error })}
              {item.errorDetail === undefined ? null : ` · ${plainErrorSentence(t, item.errorDetail, 'fail.generic')}`}
            </span>
          </ErrorBar>
        ) : attention ? (
          <ErrorBar tone={item.conn === 'error' ? 'danger' : 'warning'}>
            <span className={css.grow}>
              {t(item.conn === 'error' ? 'connState.unreachable' : 'connState.expired')}
              {item.connNote !== undefined && item.connNote.trim() !== ''
                ? ` · ${plainErrorSentence(t, item.connNote, item.conn === 'error' ? 'fail.unreachable' : 'fail.signed-out')}`
                : ` · ${t(item.conn === 'error' ? 'connFailed' : 'needsSignIn')}`}
            </span>
            {onReauth !== undefined && (
              <Button variant="secondary" size="xs" icon={item.conn === 'error' ? <IconRefreshOutlineRegular size={14} /> : undefined} onClick={() => { onReauth(item.id) }} disabled={viewOnly !== undefined} title={viewOnly}>
                {item.conn === 'error' ? t('retry') : t('reauthorize')}
              </Button>
            )}
          </ErrorBar>
        ) : null}
        {connector && onTry !== undefined && (
          <div className={dir.app}>
            <AppExamples t={t} name={copy.name} mark={connectorMark(connectorBrandOf(item))} examples={prompts} onTry={(text) => { onTry(copy.name, text) }} />
          </div>
        )}
        <Tabs ariaLabel={copy.name} value={activeTab} onChange={(id) => { setOpenSkill(undefined); setTab(id as DetailTab) }} tabs={tabItems} />
        <div className={css.dgrid} data-has-config={activeTab === 'settings' ? 'true' : undefined}>
          <div className={css.dmain}>
            {activeTab === 'overview' && (
              <>
                {!connector && copy.desc !== '' && <p className={css.dlong}>{copy.desc}</p>}
                {(!connector || onTry === undefined) && <PromptCards t={t} prompts={prompts} />}
                {pendingTools && <p className={dir.meta}>{toolsHint}</p>}
                {normalizedTools.length > 0 && (
                  <section aria-label={t('tools')}>
                    <div className={css.sectionHead}>
                      <span className={css.sectionLabel}>{t('tools')}</span>
                    </div>
                    <ul className={css.detailList}>
                      {normalizedTools.slice(0, 6).map(tool => (
                        <li key={tool.name} className={css.toolRow}>
                          <div className={css.toolHead}>
                            <span className={css.mono}>{tool.name}</span>
                            {tool.permission !== undefined && <Badge v="outline">{t(tool.permission)}</Badge>}
                          </div>
                          {tool.desc !== undefined && <span className={css.ds}>{tool.desc}</span>}
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
                {item.rows !== undefined && item.rows.length > 0 && (
                  <section aria-label={t('bundleRows')}>
                    <div className={css.sectionHead}>
                      <span className={css.sectionLabel}>{t('bundleRows')}</span>
                    </div>
                    <ul className={css.detailList}>
                      {item.rows.map((row) => {
                        const rowTitle = humanizePluginName(row.moduleName)
                        const rowEntryId = row.entryId
                        return (
                          <li key={row.rowId}>
                            <div className={css.allowlistRow}>
                              <div className={css.toolRow}>
                                <span className={css.nm}>{rowTitle}</span>
                                {humanizePluginName(row.rowId) !== rowTitle && <span className={css.ds}>{humanizePluginName(row.rowId)}</span>}
                              </div>
                              <span className={css.grow} />
                              {row.fiberPhase !== undefined && (
                                <Badge {...(row.fiberPhase === 'failed' ? { dot: 'danger' as const } : {})}>
                                  {localizedFiberPhase(row.fiberPhase, t)}
                                </Badge>
                              )}
                              {subject?.kind === 'bundle' && renderSlot !== undefined && row.enabled === true && row.readOnly !== true && (
                                <IconButton
                                  icon={SlidersHorizontal}
                                  label={t('rowSettings', { name: rowTitle })}
                                  aria-expanded={openRow === row.rowId}
                                  onClick={() => { setOpenRow(open => open === row.rowId ? undefined : row.rowId) }}
                                />
                              )}
                              {rowEntryId !== undefined && row.enabled !== undefined && row.readOnly !== true && (
                                <Switch label={t('enable', { name: rowTitle })} checked={row.enabled} onChange={(on) => { onEnable(rowEntryId, on) }} disabled={viewOnly !== undefined} />
                              )}
                            </div>
                            {openRow === row.rowId && subject?.kind === 'bundle' && (
                              <div className={css.rowSettings} data-empty={t('rowSettingsEmpty')}>
                                {renderSlot?.('plugins.detail.section', {
                                  subject: { kind: 'row', pkg: subject.pkg, row: { rowId: row.rowId, moduleName: row.moduleName, enabled: row.enabled ?? false } },
                                })}
                              </div>
                            )}
                          </li>
                        )
                      })}
                    </ul>
                  </section>
                )}
                {subject !== undefined && renderSlot?.('plugins.detail.section', { subject })}
                {item.perms !== undefined && (
                  <section aria-label={t('permissions')}>
                    <div className={css.sectionHead}>
                      <span className={css.sectionLabel}>{t('permissions')}</span>
                    </div>
                    {item.perms.length === 0 ? <p className={css.body}>{t('noPermissions')}</p> : (
                      <ul className={css.detailList}>{item.perms.map(perm => <li key={perm}>{perm}</li>)}</ul>
                    )}
                  </section>
                )}
              </>
            )}
            {activeTab === 'tools' && (
              <section aria-label={t('tools')}>
                {normalizedTools.length === 0 ? (
                  <EmptyState compact illustration="code" title={t('pluginToolsEmpty')} body={toolsHint} />
                ) : (
                  <ul className={css.detailList}>
                    {normalizedTools.map(tool => (
                      <li key={tool.name} className={css.toolRow}>
                        <div className={css.toolHead}>
                          <span className={css.mono}>{tool.name}</span>
                          {tool.permission !== undefined && <Badge v="outline">{t(tool.permission)}</Badge>}
                        </div>
                        {tool.desc !== undefined && <span className={css.ds}>{tool.desc}</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
            {activeTab === 'skills' && (
              skills.length === 0
                ? <EmptyState compact illustration="code" title={t('pluginSkillsEmpty')} />
                : (
                  <ul className={css.detailList} aria-label={t('skills')}>
                    {skills.map((skill) => {
                      const expanded = openSkill === skill.id
                      const title = skill.name[language]
                      return (
                        <li key={skill.id}>
                          <Button variant="ghost" size="sm" ref={expanded ? skillTrigger : undefined} aria-expanded={expanded} onClick={() => { setOpenSkill(expanded ? undefined : skill.id) }}>
                            {title}
                          </Button>
                          <span className={css.ds}>{skill.desc[language]}</span>
                          {expanded && (
                            <section aria-label={title}>
                              {skill.body.trim() === ''
                                ? <p role="status">{t('skillBodyUnavailable')}</p>
                                : (
                                  <div className={dir.markdownBody}>
                                    <MarkdownText
                                      text={skill.body}
                                      labels={{ code: { copyLabel: t('copy'), copiedLabel: t('copied') }, footnotes: t('skill.footnotes') }}
                                    />
                                  </div>
                                )}
                              <Button variant="secondary" size="sm" onClick={() => { skillTrigger.current?.focus(); setOpenSkill(undefined) }}>{t('close')}</Button>
                            </section>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                )
            )}
            {activeTab === 'agents' && (
              agentRows.length === 0 ? (
                <EmptyState compact illustration="agents" title={t('pluginAgentsEmpty')} body={t('pluginAgentsEmptyBody')} />
              ) : (
                <div className={css.form}>
                  <p className={css.formHint}>{t(canEditAccess ? 'pluginAgentAccessEditableDesc' : 'pluginAgentAccessDesc')}</p>
                  <SettingCard>
                    {agentRows.map((agent) => {
                      const isActiveAgent = knownAgentIds.has(agent.id)
                      let control: ReactNode
                      if (canEditAccess && isActiveAgent) {
                        if (allowedGrantLevels.length === 1) {
                          const soleLevel = allowedGrantLevels[0] ?? 'read'
                          control = (
                            <Switch
                              label={t('accessForAgent', { name: agent.name })}
                              checked={agent.level !== 'off'}
                              onChange={(on) => { onSetAccess(agent.id, item.id, on ? soleLevel : 'off') }}
                            />
                          )
                        } else {
                          const optionLevels: readonly PluginAccessLevel[] = agent.level !== 'off' && !allowedGrantLevels.includes(agent.level)
                            ? ['off', ...allowedGrantLevels, agent.level]
                            : ['off', ...allowedGrantLevels]
                          control = (
                            <SelectMenu<PluginAccessLevel>
                              size="sm"
                              ariaLabel={t('accessForAgent', { name: agent.name })}
                              value={agent.level}
                              options={optionLevels.map(level => ({ id: level, label: t(ACCESS_LEVEL_KEYS[level]) }))}
                              onChange={(nextLevel) => {
                                if (nextLevel !== agent.level) onSetAccess(agent.id, item.id, nextLevel)
                              }}
                            />
                          )
                        }
                      } else if (grantable && item.installed) {
                        control = <Badge v="outline">{t(ACCESS_LEVEL_KEYS[agent.level])}</Badge>
                      }
                      return (
                        <SettingItem
                          key={agent.id}
                          label={(
                            <span className={css.agentLabel}>
                              <AgentAvatar live={false} agentId={agent.id} name={agent.name} avatar={agent.avatar} size={24} presence={false} />
                              <span>{agent.name}</span>
                            </span>
                          )}
                          control={control}
                        />
                      )
                    })}
                  </SettingCard>
                </div>
              )
            )}
            {activeTab === 'settings' && hasSettingsTab && (
              <section className={css.configSection} aria-label={t('configuration')}>
                <div className={css.sectionLabel}>{t('configuration')}</div>
                {itemSlotKey !== undefined && hasItemSlot && (
                  <ConfigSlotMount
                    slotName="plugins.item"
                    entryKey={itemSlotKey}
                    formNamespace={itemSlotKey}
                    renderSlot={renderSlot}
                    getConfigForm={getConfigForm}
                  />
                )}
                {hasBundleSlot && (
                  <ConfigSlotMount
                    slotName="plugins.bundle.config"
                    entryKey={item.id}
                    formNamespace={item.id}
                    renderSlot={renderSlot}
                    getConfigForm={getConfigForm}
                  />
                )}
                {rowKeys.map(rowKey => (
                  <ConfigSlotMount
                    key={rowKey}
                    slotName="plugins.row.config"
                    entryKey={rowKey}
                    formNamespace={rowKey.slice(item.id.length + 1)}
                    renderSlot={renderSlot}
                    getConfigForm={getConfigForm}
                  />
                ))}
              </section>
            )}
          </div>
          <DetailMetaAside t={t} agents={names}>
            <div className={css.k}>{t('status')}</div>
            <div className={css.v}>
              {core ? t('alwaysOn')
                : connector ? t(!item.installed || !item.on ? 'notConnected' : item.conn === 'signin' ? 'connState.expired' : item.conn === 'error' ? 'connState.unreachable' : item.conn === 'ok' ? 'connected' : 'connState.unverified')
                  : t(!item.installed ? 'notInstalled' : item.on ? 'enabled' : 'disabled')}
            </div>
            <div className={css.k}>{t('source')}</div>
            <div className={css.v}>{item.tier === 'workspace' ? t('space') : core ? t('builtIn') : t('official')}</div>
            {indexTitle !== undefined && indexTitle !== '' && (
              <>
                <div className={css.k}>{t('marketplace')}</div>
                <div className={css.v}>{indexTitle}</div>
              </>
            )}
            {categoryKey !== undefined && (
              <>
                <div className={css.k}>{t('category')}</div>
                <div className={css.v}>{t(categoryKey)}</div>
              </>
            )}
            {item.version !== undefined && (
              <>
                <div className={css.k}>{t('version')}</div>
                <div className={`${css.v} ${css.tnum}`}>{item.version}</div>
              </>
            )}
            {item.tags !== undefined && item.tags.length > 0 && (
              <>
                <div className={css.k}>{t('tagsLabel')}</div>
                <div className={css.v}>{item.tags.map(tag => <Badge key={tag} v="outline">{tag}</Badge>)}</div>
              </>
            )}
            {connector && item.transport !== undefined && (
              <>
                <div className={css.k}>{t('transport')}</div>
                <div className={css.v}>{item.transport === 'stdio' ? t('connectorTransportStdio') : t('connectorTransportHttp')}</div>
              </>
            )}
            {connector && item.mcpRevision !== undefined && (
              <>
                <div className={css.k}>{t('mcpRevision')}</div>
                <div className={`${css.v} ${css.tnum}`}>{item.mcpRevision}</div>
              </>
            )}
            {connector && item.cwd !== undefined && item.cwd !== '' && (
              <>
                <div className={css.k}>{t('workingDirLabel')}</div>
                <div className={`${css.v} ${css.mono}`}>{item.cwd}</div>
              </>
            )}
            {connector && item.envKeys !== undefined && item.envKeys.length > 0 && (
              <>
                <div className={css.k}>{t('envVarsLabel')}</div>
                <div className={css.v}>{item.envKeys.map(key => <Badge key={key} v="outline">{key}</Badge>)}</div>
              </>
            )}
          </DetailMetaAside>
        </div>
      </PageFrame>
    </div>
  )
}
