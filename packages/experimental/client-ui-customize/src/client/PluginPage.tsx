/* oxlint-disable @stylistic/max-len -- concise JSX rows keep layout readable */
/** Plugin & connector detail page: 48×48 squircle header, contextual "Try asking" prompts, sub-tabs (Overview, Tools, Agents, Settings), and metadata sidebar. */
import type {} from '@moonweaveai/orsus-client-ui-skill/client'
import { useCallback, useContext, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Check, SlidersHorizontal, Sparkles } from 'lucide-react'
import type { ConfigForm } from '@moonweaveai/orsus-client-ui-settings/client'
import type { PropsRenderSlots } from '@moonweaveai/orsus-client-ui-slots'
import type { PluginsSubject } from '@moonweaveai/orsus-client-ui-plugin-manager/client'
import {
  IconDownloadOutlineRegular,
  IconRefreshOutlineRegular, IconWarningTriangleOutlineRegular, kit,
  Tabs, Button, EmptyState,
} from '@moonweaveai/orsus-client-ui-primitives'
import { HookSecret } from './automations/HookSecret.tsx'
import type { AgentRef, CustomizeModel, Outcome, PluginAccessLevel } from './controller.ts'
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

const { AgentAvatar, Badge, I, IconButton, PageFrame, SettingCard, SettingItem, Switch } = kit

const MESSAGES_BUNDLE_ID = '@moonweaveai/orsus-experimental-messages-profile'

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

function originUrl(): string {
  return typeof window !== 'undefined' && window.location.origin !== '' ? window.location.origin : 'http://127.0.0.1:3080'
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
}

function normalizeTool(tool: PluginToolEntry): NormalizedTool {
  if (typeof tool === 'string') return { name: tool }
  return {
    name: tool.name,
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
  /** Create or replace the secret with which outside programs start this Space's automations. */
  readonly onHookSecret: (renew: boolean) => Promise<Outcome>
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
export type DetailTab = 'overview' | 'tools' | 'agents' | 'settings'

function resolveAgentLevel(agent: AgentRef, item: PluginEntity): PluginAccessLevel {
  const perms = agent.perms
  const direct = perms?.[item.id]
  if (direct !== undefined) return direct
  const byPkg = item.pkg === undefined ? undefined : perms?.[item.pkg]
  if (byPkg !== undefined) return byPkg
  const bySlot = item.slotKey === undefined ? undefined : perms?.[item.slotKey]
  if (bySlot !== undefined) return bySlot
  return (item.agents ?? []).includes(agent.id) ? 'read' : 'off'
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
  t, model, item, initialTab, backLabel, onBack, onEnable, onInstall, onRemove, onReauth, onTestConnector, renderSlot, configSlots, getConfigForm,
  onHookSecret,
}: PluginPageProps): ReactNode {
  const [tab, setTab] = useState<DetailTab>(initialTab ?? 'overview')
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
  const viewOnly = useContext(ViewOnly)
  const readOnly = item.readOnly === true
  const isMessagesBundle = item.id === MESSAGES_BUNDLE_ID
  const onebotUrl = `${originUrl()}/api/automations/onebot`
  const knownAgentIds = new Set(model.agents.map(agent => agent.id))
  const agentRows: readonly { readonly id: string; readonly name: string; readonly avatar?: string | undefined; readonly level: PluginAccessLevel }[] = [
    ...model.agents.map(agent => ({ id: agent.id, name: agent.name, avatar: agent.avatar, level: resolveAgentLevel(agent, item) })),
    ...(item.agents ?? []).filter(id => !knownAgentIds.has(id)).map(id => ({ id, name: id, level: 'read' as const })),
  ]
  const names = agentRows.filter(agent => agent.level !== 'off')
  const itemSlotKey = itemSlotKeyOf(item)
  const hasItemSlot = itemSlotKey !== undefined && configSlots !== undefined && configSlots.itemIds.includes(itemSlotKey)
  const hasBundleSlot = configSlots !== undefined && configSlots.bundleKeys.includes(item.id)
  const rowKeys = matchingRowConfigKeys(item, configSlots)
  const subject = subjectOf(item, itemSlotKey)
  const hasConfig = renderSlot !== undefined && (hasItemSlot || hasBundleSlot || rowKeys.length > 0)
  const hasSettingsTab = hasConfig || isMessagesBundle
  const normalizedTools = (item.tools ?? []).map(normalizeTool)
  const prompts = examplePromptsFor(item, copy.name, t)
  const attention = connector && item.installed && item.on && (item.conn === 'error' || item.conn === 'signin')
  const tabItems = [
    { id: 'overview', label: t('overview') },
    { id: 'tools', label: t('tools'), count: normalizedTools.length },
    { id: 'agents', label: t('agents'), count: names.length },
    ...(hasSettingsTab ? [{ id: 'settings', label: t('settings') }] : []),
  ]
  const activeTab: DetailTab = tab === 'settings' && !hasSettingsTab ? 'overview' : tab
  return (
    <div className={css.main} data-plugin-page="" role="region" aria-label={copy.name}>
      <PageFrame width="wide" className={css.in} style={{ boxSizing: 'border-box' }}>
        {back}
        <div className={css.dh}>
          <SquircleGlyph
            icon={pluginIcon(item)}
            src={item.icon}
            brand={connectorBrandOf(item)}
            tone={iconToneOf(item)}
            size="lg"
          />
          <div className={css.grow}>
            <h1 className={css.dTitle}>{copy.name}</h1>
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
          <div className={css.dact}>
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
              <Button size="sm" variant="primary" icon={<IconDownloadOutlineRegular size={16} />} onClick={() => { onInstall(item.id) }} disabled={viewOnly !== undefined} title={viewOnly}>
                {connector ? t('connect') : t('install')}
              </Button>
            )}
          </div>
        </div>
        {item.error !== undefined && item.error !== '' && (
          <div className={css.banner} data-v="danger" role="alert">
            <I icon={IconWarningTriangleOutlineRegular} size={14} />
            <span className={css.grow}>{pluginErrorText(item.error, t)}</span>
            <span className={css.errorDetail}>{t('pluginErrorCode', { code: item.error })}{item.errorDetail === undefined ? null : ` · ${item.errorDetail}`}</span>
          </div>
        )}
        {attention && (
          <div className={css.banner} data-v={item.conn === 'error' ? 'danger' : undefined} role="alert">
            <I icon={IconWarningTriangleOutlineRegular} size={14} />
            <span className={css.grow}>{item.connNote ?? t('needsSignIn')}</span>
            {onReauth !== undefined && (
              <Button variant="secondary" size="xs" icon={item.conn === 'error' ? <IconRefreshOutlineRegular size={14} /> : undefined} onClick={() => { onReauth(item.id) }} disabled={viewOnly !== undefined} title={viewOnly}>
                {item.conn === 'error' ? t('retry') : t('reauthorize')}
              </Button>
            )}
          </div>
        )}
        <Tabs ariaLabel={copy.name} value={activeTab} onChange={(id) => { setTab(id as DetailTab) }} tabs={tabItems} />
        <div className={css.dgrid} data-has-config={activeTab === 'settings' ? 'true' : undefined}>
          <div className={css.dmain}>
            {activeTab === 'overview' && (
              <>
                {copy.desc !== '' && <p className={css.dlong}>{copy.desc}</p>}
                <PromptCards t={t} prompts={prompts} />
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
                              {row.fiberPhase !== undefined && <Badge {...(row.fiberPhase === 'failed' ? { dot: 'danger' as const } : {})}>{row.fiberPhase}</Badge>}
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
                  <EmptyState compact illustration="code" title={t('pluginToolsEmpty')} body={t('pluginToolsEmptyBody')} />
                ) : (
                  <ul className={css.detailList}>
                    {normalizedTools.map(tool => (
                      <li key={tool.name} className={css.toolRow}>
                        <div className={css.toolHead}>
                          <span className={css.mono}>{tool.name}</span>
                        </div>
                        {tool.desc !== undefined && <span className={css.ds}>{tool.desc}</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
            {activeTab === 'agents' && (
              agentRows.length === 0 ? (
                <EmptyState compact illustration="agents" title={t('pluginAgentsEmpty')} body={t('pluginAgentsEmptyBody')} />
              ) : (
                <div className={css.form}>
                  <p className={css.formHint}>{t('pluginAgentAccessDesc')}</p>
                  <SettingCard>
                    {agentRows.map(agent => (
                      <SettingItem
                        key={agent.id}
                        label={(
                          <span className={css.agentLabel}>
                            <AgentAvatar live={false} agentId={agent.id} name={agent.name} avatar={agent.avatar} size={24} presence={false} />
                            <span>{agent.name}</span>
                          </span>
                        )}
                      />
                    ))}
                  </SettingCard>
                </div>
              )
            )}
            {activeTab === 'settings' && hasSettingsTab && (
              <>
                {isMessagesBundle && (
                  <section className={css.onebotBox} aria-label={t('channel.onebotEndpoint')}>
                    <div className={css.fieldLabel}>{t('channel.onebotEndpoint')}</div>
                    <HookSecret t={t} address={onebotUrl} hint={t('channel.onebotHint')} disabled={viewOnly !== undefined} onCreate={onHookSecret} />
                  </section>
                )}
                {hasConfig && (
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
              </>
            )}
          </div>
          <DetailMetaAside t={t} agents={names}>
            <div className={css.k}>{t('status')}</div>
            <div className={css.v}>
              {core ? t('alwaysOn') : item.installed && item.on ? (connector ? t('connected') : t('enabled')) : (connector ? t('notConnected') : t('disabled'))}
            </div>
            <div className={css.k}>{t('source')}</div>
            <div className={css.v}>{item.tier === 'workspace' ? t('space') : core ? t('builtIn') : t('official')}</div>
            {categoryLabelKey(item.category) !== undefined && (
              <>
                <div className={css.k}>{t('category')}</div>
                <div className={css.v}>{t(categoryLabelKey(item.category) ?? 'cat.custom')}</div>
              </>
            )}
            {item.version !== undefined && (
              <>
                <div className={css.k}>{t('version')}</div>
                <div className={`${css.v} ${css.tnum}`}>{item.version}</div>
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
