/* oxlint-disable @stylistic/max-len -- concise JSX rows keep layout readable */
/** Plugin & connector detail page: 48×48 squircle header, contextual "Try asking" prompts, sub-tabs (Overview, Tools, Agents, Settings), and metadata sidebar. */
import { useCallback, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Check, Copy, Sparkles } from 'lucide-react'
import type { ConfigForm } from '@moonweaveai/dsh-client-ui-settings/client'
import type { PropsRenderSlots } from '@moonweaveai/dsh-client-ui-slots'
import {
  IconChevronLeftOutlineRegular, IconDownloadOutlineRegular, IconPluginPinwheelOutlineRegular,
  IconRefreshOutlineRegular, IconWarningTriangleOutlineRegular, lab,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { AgentRef, CustomizeModel, PluginAccessLevel } from './controller.ts'
import { connectorBrandOf, iconToneOf, pluginIcon } from './icons.ts'
import type { CustomizeKey, CustomizeT } from './locales.ts'
import { findConnectorTemplate } from './mcp-templates.ts'
import { SquircleGlyph } from './SquircleGlyph.tsx'
import type { ConfigPageForm, ConfigSlotsSnapshot, PluginCategory, PluginEntity, PluginToolEntry } from './types.ts'
import css from './Customize.module.css'

const { AgentAvatar, Avatar, Badge, Button, EmptyState, I, PageFrame, Segmented, SettingCard, SettingItem, Switch, Tabs } = lab

const MESSAGES_BUNDLE_ID = '@moonweaveai/dsh-experimental-messages-profile'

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

const CATEGORY_KEYS: Readonly<Record<PluginCategory, CustomizeKey>> = {
  messaging: 'cat.messaging',
  coding: 'cat.coding',
  multimodal: 'cat.multimodal',
  'search-data': 'cat.search-data',
  devtools: 'cat.devtools',
  core: 'cat.core',
}

/**
 * Convert an internal `@moonweaveai/dsh-*` package or module identifier into a human-readable display label.
 * @param raw - package name, module name, or plain label.
 * @returns readable title without raw `@moonweaveai/dsh-*` prefixes.
 */
export function humanizePluginName(raw: string): string {
  if (!raw.startsWith('@moonweaveai/dsh-')) return raw
  const stripped = raw
    .slice('@moonweaveai/dsh-'.length)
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
export type PluginConfigRenderSlot = PropsRenderSlots<'plugins.item' | 'plugins.bundle.activation' | 'plugins.bundle.config' | 'plugins.row.config'>['renderSlot']

/** Lookup for a Host settings form bound to a plugin or row configuration namespace. */
export type ConfigFormGetter = (namespace: string) => ConfigForm<Record<string, unknown>> | undefined

const CORE_KEYS = new Set(['subagents', 'feeds', 'web', 'loop', 'terminal', 'spaces', 'content', 'work', 'runtime'])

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
 * Resolve localized display name and description of a plugin entity for the active locale, ensuring raw `@moonweaveai/dsh-*` identifiers never appear.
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
  readonly perm?: string
}

function normalizeTool(tool: PluginToolEntry): NormalizedTool {
  if (typeof tool === 'string') return { name: tool }
  return {
    name: tool.name,
    ...(tool.desc !== undefined && tool.desc !== '' ? { desc: tool.desc } : {}),
    ...(tool.perm !== undefined && tool.perm !== '' ? { perm: tool.perm } : {}),
  }
}

function permLabel(perm: string, t: CustomizeT): string {
  if (perm === 'read') return t('permRead')
  if (perm === 'write') return t('permWrite')
  if (perm === 'ask') return t('permAsk')
  return perm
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
  const cat = item.category ?? 'core'
  if (cat === 'messaging') return [t('prompt.messaging.1'), t('prompt.messaging.2'), t('prompt.messaging.3')]
  if (cat === 'coding') return [t('prompt.coding.1'), t('prompt.coding.2'), t('prompt.coding.3')]
  if (cat === 'multimodal') return [t('prompt.multimodal.1'), t('prompt.multimodal.2'), t('prompt.multimodal.3')]
  if (cat === 'search-data') return [t('prompt.search-data.1'), t('prompt.search-data.2'), t('prompt.search-data.3')]
  if (cat === 'devtools') return [t('prompt.devtools.1'), t('prompt.devtools.2'), t('prompt.devtools.3')]
  return [
    t('prompt.core.1', { name: displayName }),
    t('prompt.core.2', { name: displayName }),
    t('prompt.core.3', { name: displayName }),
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
  /** Label of the list the page was opened from, shown on the back button. */
  readonly backLabel: string
  readonly onBack: () => void
  readonly onEnable: (id: string, on: boolean) => void
  readonly onInstall: (id: string) => void
  readonly onRemove: (item: PluginEntity) => void
  /** Optional reauthorization handler for connectors needing attention. */
  readonly onReauth?: ((id: string) => void) | undefined
  /** Optional connection probe handler for connected MCP connectors. */
  readonly onTestConnector?: ((id: string) => void) | undefined
  /** Optional per-agent permission mutation handler (`setAccess`). */
  readonly onSetAccess?: ((agentId: string, pluginId: string, level: PluginAccessLevel) => void) | undefined
  /** Slot renderer for mounted `plugins.item`, `plugins.bundle.config`, and `plugins.row.config` contributions. */
  readonly renderSlot?: PluginConfigRenderSlot | undefined
  /** Active registered configuration slot keys. */
  readonly configSlots?: ConfigSlotsSnapshot | undefined
  /** Lookup for Host settings forms backing configuration slots. */
  readonly getConfigForm?: ConfigFormGetter | undefined
}

type DetailTab = 'overview' | 'tools' | 'agents' | 'settings'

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

/**
 * Full detail page of one plugin or MCP connector.
 * @param props - entity, workspace model, slot renderers, and command handlers.
 * @returns detail page layout.
 */
export function PluginPage({
  t, model, item, backLabel, onBack, onEnable, onInstall, onRemove, onReauth, onTestConnector, onSetAccess, renderSlot, configSlots, getConfigForm,
}: PluginPageProps): ReactNode {
  const [tab, setTab] = useState<DetailTab>('overview')
  const [copiedOnebot, setCopiedOnebot] = useState(false)
  const back = <Button v="ghost" size="sm" icon={IconChevronLeftOutlineRegular} onClick={onBack}>{backLabel}</Button>
  if (item === undefined) {
    return <div className={css.main}><PageFrame width="wide" className={css.in} style={{ boxSizing: 'border-box' }}>{back}<EmptyState icon={IconPluginPinwheelOutlineRegular} title={t('pluginNotFound')} desc={t('itMayHaveBeenRemoved')} /></PageFrame></div>
  }
  const copy = localizedPluginCopy(item, t)
  const connector = item.kind === 'connector'
  const core = item.tier === 'core'
  const readOnly = item.readOnly === true
  const isMessagesBundle = item.id === MESSAGES_BUNDLE_ID
  const onebotUrl = `${originUrl()}/api/automations/onebot`
  const knownAgentIds = new Set(model.agents.map(agent => agent.id))
  const agentRows: readonly { readonly id: string; readonly name: string; readonly avatar?: string | undefined; readonly level: PluginAccessLevel }[] = [
    ...model.agents.map(agent => ({ id: agent.id, name: agent.name, avatar: agent.avatar, level: resolveAgentLevel(agent, item) })),
    ...(item.agents ?? []).filter(id => !knownAgentIds.has(id)).map(id => ({ id, name: id, level: 'read' as const })),
  ]
  const names = agentRows.filter(agent => agent.level !== 'off')
  const accessItems: readonly { readonly id: PluginAccessLevel; readonly label: string }[] = [
    { id: 'off', label: t('permOff') },
    { id: 'read', label: t('permRead') },
    { id: 'ask', label: t('permAsk') },
    { id: 'write', label: t('permReadWrite') },
  ]
  const itemSlotKey = itemSlotKeyOf(item)
  const hasItemSlot = itemSlotKey !== undefined && configSlots !== undefined && configSlots.itemIds.includes(itemSlotKey)
  const hasBundleSlot = configSlots !== undefined && configSlots.bundleKeys.includes(item.id)
  const rowKeys = matchingRowConfigKeys(item, configSlots)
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
    <div className={css.main} role="region" aria-label={copy.name}>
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
              <Badge v="outline">{connector ? t('connector') : t('plugin')}</Badge>
              {core && <Badge>{t('builtIn')}</Badge>}
              {item.tier === 'official' && !core && <Badge v="accent">{t('official')}</Badge>}
              {item.exp === true && <Badge v="info">{t('experimental')}</Badge>}
              {item.tier === 'workspace' && <Badge v="outline">{t('space')}</Badge>}
              {item.version !== undefined && <span className={`${css.tnum} ${css.caption}`}>{item.version}</span>}
            </div>
          </div>
          <div className={css.dact}>
            {item.installed ? (
              <>
                {core ? <span className={css.always}>{t('alwaysOn')}</span>
                  : readOnly ? <span className={css.always}>{t('readOnlyRuntime')}</span>
                    : connector && item.on ? (
                      <>
                        {onTestConnector !== undefined && (
                          <Button size="sm" v="ghost" onClick={() => { onTestConnector(item.id) }}>{t('testConnection')}</Button>
                        )}
                        <Button size="sm" v="secondary" onClick={() => { onEnable(item.id, false) }}>{t('disconnect')}</Button>
                      </>
                    ) : connector ? (
                      <Button size="sm" v="primary" onClick={() => { onEnable(item.id, true) }}>{t('connect')}</Button>
                    ) : (
                      <span className={css.dswitch}>
                        <Switch label={t('enabled')} checked={item.on} onChange={(on) => { onEnable(item.id, on) }} />
                        <span>{item.on ? t('enabled') : t('disabled')}</span>
                      </span>
                    )}
                {!core && !readOnly && item.group !== 'runtime' && (
                  <Button size="sm" v="danger" onClick={() => { onRemove(item) }}>{connector ? t('removeAction') : t('uninstall')}</Button>
                )}
              </>
            ) : (
              <Button v="primary" icon={IconDownloadOutlineRegular} onClick={() => { onInstall(item.id) }}>
                {connector ? t('connect') : t('install')}
              </Button>
            )}
          </div>
        </div>
        {attention && (
          <div className={css.banner} data-v={item.conn === 'error' ? 'danger' : undefined} role="alert">
            <I icon={IconWarningTriangleOutlineRegular} size={14} />
            <span className={css.grow}>{item.connNote ?? t('needsSignIn')}</span>
            {onReauth !== undefined && (
              <Button size="xs" icon={item.conn === 'error' ? IconRefreshOutlineRegular : undefined} onClick={() => { onReauth(item.id) }}>
                {item.conn === 'error' ? t('retry') : t('reauthorize')}
              </Button>
            )}
          </div>
        )}
        <Tabs value={activeTab} onChange={(id) => { setTab(id as DetailTab) }} items={tabItems} />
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
                            {tool.perm !== undefined && (
                              <Badge v={tool.perm === 'write' ? 'warning' : tool.perm === 'ask' ? 'info' : 'outline'}>{permLabel(tool.perm, t)}</Badge>
                            )}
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
                          <li key={row.rowId} className={css.allowlistRow}>
                            <div className={css.toolRow}>
                              <span className={css.nm}>{rowTitle}</span>
                              {humanizePluginName(row.rowId) !== rowTitle && <span className={css.ds}>{humanizePluginName(row.rowId)}</span>}
                            </div>
                            <span className={css.grow} />
                            {row.fiberPhase !== undefined && <Badge v={row.fiberPhase === 'failed' ? 'danger' : 'outline'}>{row.fiberPhase}</Badge>}
                            {rowEntryId !== undefined && row.enabled !== undefined && row.readOnly !== true && (
                              <Switch label={t('enable', { name: rowTitle })} checked={row.enabled} onChange={(on) => { onEnable(rowEntryId, on) }} />
                            )}
                          </li>
                        )
                      })}
                    </ul>
                  </section>
                )}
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
                  <p className={css.dlong}>{t('noTools')}</p>
                ) : (
                  <ul className={css.detailList}>
                    {normalizedTools.map(tool => (
                      <li key={tool.name} className={css.toolRow}>
                        <div className={css.toolHead}>
                          <span className={css.mono}>{tool.name}</span>
                          {tool.perm !== undefined && (
                            <Badge v={tool.perm === 'write' ? 'warning' : tool.perm === 'ask' ? 'info' : 'outline'}>{permLabel(tool.perm, t)}</Badge>
                          )}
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
                <p className={css.dlong}>{t('noActiveAgents')}</p>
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
                        control={(
                          <Segmented<PluginAccessLevel>
                            variant="light"
                            aria-label={t('accessForAgent', { name: agent.name })}
                            value={agent.level}
                            onChange={(next) => { onSetAccess?.(agent.id, item.id, next) }}
                            items={accessItems}
                          />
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
                    <div className={css.channelUrl}>
                      <code>{onebotUrl}</code>
                      <Button size="xs" v="ghost" icon={Copy} aria-label={t('copy')} onClick={() => { copyText(onebotUrl, () => { setCopiedOnebot(true) }) }}>
                        {t(copiedOnebot ? 'copied' : 'copy')}
                      </Button>
                    </div>
                    <div className={css.formHint}>{t('channel.onebotHint')}</div>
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
          <aside className={css.dside} aria-label={t('details')}>
            <div className={css.metaCard}>
              <div className={css.props}>
                <div className={css.k}>{t('status')}</div>
                <div className={css.v}>
                  {core ? t('alwaysOn') : item.installed && item.on ? (connector ? t('connected') : t('enabled')) : (connector ? t('notConnected') : t('disabled'))}
                </div>
                <div className={css.k}>{t('source')}</div>
                <div className={css.v}>{item.tier === 'workspace' ? t('space') : core ? t('builtIn') : t('official')}</div>
                {item.category !== undefined && (
                  <>
                    <div className={css.k}>{t('category')}</div>
                    <div className={css.v}>{t(CATEGORY_KEYS[item.category])}</div>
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
                <div className={css.k}>{t('usedBy')}</div>
                <div className={css.v}>
                  {names.length === 0 ? t('noAgentUsesItYet') : (
                    <span className={css.metaAgents}>
                      <span className={css.avstack}>
                        {names.map(agent => <Avatar key={agent.id} kind="agent" name={agent.name} size={20} />)}
                      </span>
                      <span>{names.map(agent => agent.name).join(t('list.sep'))}</span>
                    </span>
                  )}
                </div>
              </div>
            </div>
          </aside>
        </div>
      </PageFrame>
    </div>
  )
}
