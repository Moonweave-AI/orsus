/* oxlint-disable @stylistic/max-len -- concise JSX rows keep layout readable */
/** Customize hub: unified Installed / Marketplace views, category filter pills, 2-column shelf cards, curated MCP templates, and direct full detail pages. */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  CheckCircle2, ChevronDown, ChevronRight, Download, Globe, MoreHorizontal, Plug, Plus, Rss, Sparkles, Store, Upload,
} from 'lucide-react'
import {
  Dialog, IconChecklistOutlineRegular, IconCloseOutlineRegular, IconDownloadOutlineRegular,
  IconPlusOutlineRegular, IconRefreshOutlineRegular, IconSearchOutlineRegular, IconSparkleRegular,
  IconWarningTriangleOutlineRegular, Toast, kit,
  PageHeader, Skeleton, Button, EmptyState,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type {
  CustomizeController, CustomizeModel, InstallPluginOptions, Outcome, PluginAccessLevel, SkillDraft,
} from './controller.ts'
import { categoryIconOf, connectorBrandOf, iconToneOf, pluginIcon } from './icons.ts'
import {
  AddFromInternetDialog, AddMarketplaceDialog, EnvVarsEditor, buildExportedMcpJson, envRowsToRecord,
  parseMcpServersPreview, seedEnvRowsFromHint, type EnvRow,
} from './InternetInstallDialog.tsx'
import type { CustomizeKey, CustomizeT } from './locales.ts'
import {
  MCP_CONNECTOR_TEMPLATES, matchConnectorBrand, templateToPluginEntity, type McpConnectorTemplate,
} from './mcp-templates.ts'
import { useOutcomeNotice, type OutcomeNotice } from './outcome-notice.ts'
import {
  ConfigSlotMount, categoryLabelKey, humanizePluginName, localizedPluginCopy, PluginPage,
  type ConfigFormGetter, type PluginConfigRenderSlot,
} from './PluginPage.tsx'
import { SkillDetailPage } from './SkillDetailPage.tsx'
import { SquircleGlyph } from './SquircleGlyph.tsx'
import {
  EXTENSION_DOMAIN_CATEGORIES, normalizeExtensionCategory, resolveExtensionCategory,
  type ConfigSlotsSnapshot, type CustomizeNavTarget, type ExtensionCategory, type ExtensionDomainCategory,
  type MarketClient, type MarketExtensionKind, type MarketSearchEntry, type PluginEntity, type SkillEntity,
} from './types.ts'
import css from './Customize.module.css'

const {
  Badge, Chip, ErrorState, I, Menu, PageFrame,
  Segmented, Switch,
} = kit

const isDedicatedFeedItem = (item: PluginEntity): boolean => item.id === 'feeds'

const DOMAIN_KEYS: Readonly<Record<ExtensionDomainCategory, CustomizeKey>> = {
  development: 'cat.development',
  research: 'cat.research',
  docs: 'cat.docs',
  'browser-desktop': 'cat.browser-desktop',
  'data-ops': 'cat.data-ops',
  communication: 'cat.communication',
  custom: 'cat.custom',
}

const MARKET_KIND_KEYS: Readonly<Record<MarketExtensionKind, CustomizeKey>> = {
  plugin: 'marketKind.plugin',
  mcp: 'marketKind.mcp',
  skill: 'marketKind.skill',
}

/** Services the registration injects into {@link Customize}. */
export interface CustomizeInjected {
  readonly commands: CustomizeController
  readonly market?: MarketClient | undefined
  readonly getConfigForm?: ConfigFormGetter | undefined
  readonly openAutomations?: (() => void) | undefined
  readonly openInbox?: ((draftId?: string) => void) | undefined
}

/** Props of the page; hooks are bound by the slot renderer. */
export interface CustomizeProps extends CustomizeInjected {
  readonly t: CustomizeT
  readonly useModel: SnapshotSelectorHook<CustomizeModel>
  readonly useNav?: SnapshotSelectorHook<CustomizeNavTarget> | undefined
  readonly useConfigSlots?: SnapshotSelectorHook<ConfigSlotsSnapshot> | undefined
  readonly renderSlot?: PluginConfigRenderSlot | undefined
}

type HubView = 'installed' | 'marketplace'
type InstalledFilter = 'all' | 'plugins' | 'connectors' | 'skills' | 'feeds'
type MarketFilter = 'all' | 'plugins' | 'connectors' | 'skills'

type OpenPage =
  | { readonly kind: 'plugin'; readonly id: string; readonly template?: McpConnectorTemplate; readonly marketEntry?: MarketSearchEntry }
  | { readonly kind: 'skill'; readonly id: string }

type Dlg =
  | { readonly kind: 'internet' }
  | { readonly kind: 'marketplace' }
  | { readonly kind: 'skill'; readonly skill?: SkillEntity }
  | { readonly kind: 'remove'; readonly item: PluginEntity }
  | { readonly kind: 'delete'; readonly skill: SkillEntity }
  | { readonly kind: 'addConnector'; readonly template?: McpConnectorTemplate }
  | { readonly kind: 'exchange'; readonly mode: 'export-plugins' | 'import-plugins' | 'export-mcp' | 'import-mcp'; readonly initial: string }

const matches = (query: string, ...texts: readonly (string | undefined)[]): boolean =>
  query.trim() === '' || texts.some(text => text !== undefined && text.toLowerCase().includes(query.trim().toLowerCase()))

function domainOfPlugin(item: PluginEntity): ExtensionDomainCategory {
  return resolveExtensionCategory({
    rawCategory: item.category,
    id: item.id,
    name: item.name,
    desc: item.desc,
    keywords: item.tags,
  })
}

function domainOfSkill(skill: SkillEntity): ExtensionDomainCategory {
  return resolveExtensionCategory({
    rawCategory: skill.category,
    id: skill.id,
    name: `${skill.name[0]} ${skill.name[1]}`,
    desc: `${skill.desc[0]} ${skill.desc[1]}`,
    keywords: skill.tags,
  })
}

function domainOfMarketEntry(entry: MarketSearchEntry): ExtensionDomainCategory {
  return entry.category ?? resolveExtensionCategory({
    rawCategory: entry.metadata?.category,
    id: entry.id,
    name: entry.name,
    desc: entry.desc,
    keywords: [...(entry.keywords ?? []), ...(entry.metadata?.keywords ?? []), ...(entry.metadata?.labels ?? [])],
  })
}

function matchesWithTaxonomy(
  query: string,
  texts: readonly (string | undefined)[],
  domain: ExtensionDomainCategory,
  tags: readonly string[] | undefined,
  t: CustomizeT,
): boolean {
  return matches(query, ...texts, domain, t(DOMAIN_KEYS[domain]), ...(tags ?? []))
}

function groupByDomain<T>(
  items: readonly T[],
  domainOf: (item: T) => ExtensionDomainCategory,
): readonly { readonly domain: ExtensionDomainCategory; readonly items: readonly T[] }[] {
  const buckets = new Map<ExtensionDomainCategory, T[]>()
  for (const item of items) {
    const domain = domainOf(item)
    const list = buckets.get(domain) ?? []
    list.push(item)
    buckets.set(domain, list)
  }
  const ordered: { readonly domain: ExtensionDomainCategory; readonly items: readonly T[] }[] = []
  for (const domain of EXTENSION_DOMAIN_CATEGORIES) {
    const list = buckets.get(domain)
    if (list !== undefined && list.length > 0) ordered.push({ domain, items: list })
  }
  return ordered
}

function countByDomain(domains: readonly ExtensionDomainCategory[]): Readonly<Record<ExtensionDomainCategory, number>> {
  const counts: Record<ExtensionDomainCategory, number> = {
    development: 0,
    research: 0,
    docs: 0,
    'browser-desktop': 0,
    'data-ops': 0,
    communication: 0,
    custom: 0,
  }
  for (const domain of domains) counts[domain] += 1
  return counts
}

function DomainShelf({
  t, domain, count, collapsed, onToggle, children,
}: {
  readonly t: CustomizeT
  readonly domain: ExtensionDomainCategory
  readonly count: number
  readonly collapsed: boolean
  readonly onToggle: () => void
  readonly children: ReactNode
}): ReactNode {
  const title = t(DOMAIN_KEYS[domain])
  return (
    <section className={css.shelfSection} aria-label={title}>
      <button
        type="button"
        className={css.shelfToggle}
        aria-expanded={!collapsed}
        aria-label={t(collapsed ? 'expandSection' : 'collapseSection', { name: title })}
        onClick={onToggle}
      >
        {collapsed ? <ChevronRight size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
        <I icon={categoryIconOf(domain)} size={14} />
        <span>{title}</span>
        <span className={css.shelfCount}>{count}</span>
      </button>
      {!collapsed && <div className={css.shelfGrid}>{children}</div>}
    </section>
  )
}

const needsAttention = (item: PluginEntity): boolean =>
  (item.error !== undefined && item.error !== '') || item.conn === 'error' || item.conn === 'signin'

const scopeLabel = (t: CustomizeT, scope: SkillEntity['scope']): string =>
  scope === 'space' ? t('space') : scope === 'personal' ? t('personal') : t('fromPlugin')

function marketCopy(entry: MarketSearchEntry, t: CustomizeT): { readonly name: string; readonly desc: string } {
  const zh = t('locale.code') === 'zh'
  const rawName = zh ? (entry.titleLocalized?.zh ?? entry.titleLocalized?.en ?? entry.name) : (entry.titleLocalized?.en ?? entry.name)
  return {
    name: humanizePluginName(rawName),
    desc: zh ? (entry.descLocalized?.zh ?? entry.descLocalized?.en ?? entry.desc) : (entry.descLocalized?.en ?? entry.desc),
  }
}

function marketEntryToEntity(entry: MarketSearchEntry, t: CustomizeT): PluginEntity {
  const copy = marketCopy(entry, t)
  const domain = domainOfMarketEntry(entry)
  const kind = entry.kind === 'mcp' ? 'connector' : 'plugin'
  return {
    id: entry.id as EntityId,
    rev: 0,
    kind,
    group: kind === 'connector' ? 'connector' : 'bundle',
    category: domain,
    ...(entry.keywords === undefined ? {} : { tags: entry.keywords }),
    name: copy.name,
    desc: copy.desc,
    tier: entry.official ? 'official' : 'workspace',
    installed: entry.installed,
    on: entry.installed,
    ...(entry.version === undefined ? {} : { version: entry.version }),
    agents: [],
  }
}

function ShelfSkeleton({ label }: { readonly label: string }): ReactNode {
  return (
    <div className={css.shelfGrid} aria-busy="true" aria-label={label}>
      {[0, 1, 2, 3, 4, 5].map(card => (
        <div key={card} className={css.shelfCard}>
          <Skeleton height={40} width={40} radius={10} />
          <div className={css.skText}>
            <Skeleton height={14} width={130 + (card % 3) * 24} />
            <Skeleton height={11} width={210 + (card % 2) * 30} />
          </div>
        </div>
      ))}
    </div>
  )
}

function GroupHead({ label, n }: { readonly label: string; readonly n: number }): ReactNode {
  return <div className={css.gh}><span>{label}</span><span className={css.n}>{n}</span></div>
}

function FeedsSection({
  t, configSlots, renderSlot, getConfigForm, searchQuery,
}: {
  readonly t: CustomizeT
  readonly configSlots: ConfigSlotsSnapshot
  readonly renderSlot?: PluginConfigRenderSlot | undefined
  readonly getConfigForm?: ConfigFormGetter | undefined
  readonly searchQuery: string
}): ReactNode {
  useEffect(() => {
    if (typeof window === 'undefined') return
    window.dispatchEvent(new CustomEvent('dsh:feed-query-sync', { detail: { query: searchQuery, submit: false } }))
  }, [searchQuery])

  if (renderSlot === undefined || !configSlots.itemIds.includes('feed')) {
    return <EmptyState icon={<Rss size={20} />} title={t('channelsFeeds')} body={t('channel.feedUnavailable')} />
  }
  return (
    <div data-feed-query={searchQuery}>
      <ConfigSlotMount
        bare
        slotName="plugins.item"
        entryKey="feed"
        formNamespace="feed"
        renderSlot={renderSlot}
        getConfigForm={getConfigForm}
      />
    </div>
  )
}

function ShelfCardHit({
  title,
  glyph,
  onOpen,
  children,
}: {
  readonly title: string
  readonly glyph: ReactNode
  readonly onOpen: () => void
  readonly children: ReactNode
}): ReactNode {
  return (
    <button type="button" className={css.shelfHit} aria-label={title} onClick={onOpen}>
      {glyph}
      <span className={css.shelfBody}>
        <span className={css.shelfTop}>
          <span className={`${css.shelfTitle} ${css.trunc}`}>{title}</span>
        </span>
        {children}
      </span>
    </button>
  )
}

function MarketPluginCard({
  title,
  desc,
  glyph,
  pills,
  installed,
  t,
  onOpen,
  onInstall,
}: {
  readonly title: string
  readonly desc: string
  readonly glyph: ReactNode
  readonly pills: ReactNode
  readonly installed: boolean
  readonly t: CustomizeT
  readonly onOpen: () => void
  readonly onInstall: () => void
}): ReactNode {
  return (
    <div className={css.shelfCard}>
      <ShelfCardHit title={title} onOpen={onOpen} glyph={glyph}>
        <span className={css.cardDs}>{desc}</span>
      </ShelfCardHit>
      <div className={css.shelfFooter}>
        <span className={css.shelfPills}>{pills}</span>
        <div className={css.shelfAct}>
          {installed
            ? <span className={css.state} data-v="muted">{t('installed')}</span>
            : <Button variant="secondary" size="sm" icon={<IconDownloadOutlineRegular size={16} />} onClick={onInstall}>{t('install')}</Button>}
        </div>
      </div>
    </div>
  )
}

function PluginShelfCard({
  t, item, onOpen, onEnable,
}: {
  readonly t: CustomizeT
  readonly item: PluginEntity
  readonly onOpen: () => void
  readonly onEnable: (id: string, on: boolean) => void
}): ReactNode {
  const copy = localizedPluginCopy(item, t)
  const locked = item.tier === 'core' || item.readOnly === true
  const sourcePill = item.tier === 'core' ? t('builtIn') : item.tier === 'workspace' ? t('space') : t('official')
  return (
    <div className={css.shelfCard} data-dim={item.installed && !item.on ? 'true' : undefined}>
      <ShelfCardHit
        title={copy.name}
        onOpen={onOpen}
        glyph={(
          <SquircleGlyph
            icon={pluginIcon(item)}
            src={item.icon}
            brand={connectorBrandOf(item)}
            tone={iconToneOf(item)}
            size="md"
          />
        )}
      >
        {item.error !== undefined && item.error !== ''
          ? <span className={css.rs} data-v="danger"><I icon={IconWarningTriangleOutlineRegular} size={12} /><span className={css.trunc}>{item.error}</span></span>
          : copy.desc !== '' && <span className={css.cardDs}>{copy.desc}</span>}
      </ShelfCardHit>
      <div className={css.shelfFooter}>
        <span className={css.shelfPills}>
          <Badge v={item.tier === 'official' ? 'accent' : 'outline'}>{sourcePill}</Badge>
          {categoryLabelKey(item.category) !== undefined && (
            <Badge v="outline">{t(categoryLabelKey(item.category) ?? 'cat.custom')}</Badge>
          )}
          {item.exp === true && <Badge v="info">{t('experimental')}</Badge>}
        </span>
        <div className={css.shelfAct}>
          {item.tier === 'core' ? (
            <span className={css.always}>{t('alwaysOn')}</span>
          ) : locked ? (
            <span className={css.always}>{t('readOnlyRuntime')}</span>
          ) : (
            <Switch label={t('enable', { name: copy.name })} checked={item.on} onChange={(on) => { onEnable(item.id, on) }} />
          )}
        </div>
      </div>
    </div>
  )
}

function ConnectorShelfCard({
  t, item, onOpen, onEnable, onInstall, onReauth,
}: {
  readonly t: CustomizeT
  readonly item: PluginEntity
  readonly onOpen: () => void
  readonly onEnable: (id: string, on: boolean) => void
  readonly onInstall: (id: string) => void
  readonly onReauth: (id: string) => void
}): ReactNode {
  const off = !item.installed || !item.on
  const toolCount = item.tools?.length ?? 0
  return (
    <div className={css.shelfCard} data-dim={off ? 'true' : undefined}>
      <ShelfCardHit
        title={item.name}
        onOpen={onOpen}
        glyph={(
          <SquircleGlyph
            icon={pluginIcon(item)}
            src={item.icon}
            brand={connectorBrandOf(item)}
            tone={iconToneOf(item)}
            size="md"
          />
        )}
      >
        {!off && needsAttention(item) ? (
          <span className={css.rs} data-v={item.conn === 'error' ? 'danger' : undefined}>
            <I icon={IconWarningTriangleOutlineRegular} size={12} />
            <span className={css.trunc}>{item.connNote ?? t('needsSignIn')}</span>
          </span>
        ) : (
          <span className={css.cardDs}>{item.desc || t('connector')}</span>
        )}
      </ShelfCardHit>
      <div className={css.shelfFooter}>
        <span className={css.shelfPills}>
          <Badge v="outline">{item.transport === 'stdio' ? t('connectorTransportStdio') : t('connectorTransportHttp')}</Badge>
          <Badge v="outline">{t(DOMAIN_KEYS[domainOfPlugin(item)])}</Badge>
          {toolCount > 0 && <Badge v="outline">{t('connectorToolsCount', { n: toolCount })}</Badge>}
          {!off && item.conn === 'ok' && (
            <span className={css.state} data-v="success"><span className={css.dot} data-v="success" />{t('connected')}</span>
          )}
        </span>
        <div className={css.shelfAct}>
          {!off && item.conn === 'signin' && <Button variant="secondary" size="sm" onClick={() => { onReauth(item.id) }}>{t('reauthorize')}</Button>}
          {!off && item.conn === 'error' && <Button variant="secondary" size="sm" icon={<IconRefreshOutlineRegular size={16} />} onClick={() => { onReauth(item.id) }}>{t('retry')}</Button>}
          {!off && item.conn === 'ok' && <Switch label={t('enable', { name: item.name })} checked onChange={(on) => { onEnable(item.id, on) }} />}
          {off && (
            <Button variant="secondary" size="sm" onClick={() => { if (item.installed) onEnable(item.id, true); else onInstall(item.id) }}>
              {t('connect')}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

function TemplateConnectorCard({
  t, tpl, connected, onOpen, onConnect,
}: {
  readonly t: CustomizeT
  readonly tpl: McpConnectorTemplate
  readonly connected: boolean
  readonly onOpen: () => void
  readonly onConnect: () => void
}): ReactNode {
  return (
    <div className={css.shelfCard}>
      <button type="button" className={css.shelfHit} aria-label={tpl.name} onClick={onOpen}>
        <SquircleGlyph icon={Plug} brand={tpl.slug} tone={tpl.slug} size="md" />
        <span className={css.shelfBody}>
          <span className={css.shelfTop}>
            <span className={`${css.shelfTitle} ${css.trunc}`}>{tpl.name}</span>
          </span>
          <span className={css.cardDs}>{t(tpl.descKey)}</span>
        </span>
      </button>
      <div className={css.shelfFooter}>
        <span className={css.shelfPills}>
          <Badge v="outline">{tpl.transport === 'stdio' ? t('connectorTransportStdio') : t('connectorTransportHttp')}</Badge>
          <Badge v="outline">{t(DOMAIN_KEYS[tpl.category])}</Badge>
          <Badge v="outline">{t('connector')}</Badge>
        </span>
        <div className={css.shelfAct}>
          {connected
            ? <span className={css.state} data-v="success"><span className={css.dot} data-v="success" />{t('connected')}</span>
            : <Button variant="secondary" size="sm" onClick={onConnect}>{t('connect')}</Button>}
        </div>
      </div>
    </div>
  )
}

function SkillShelfCard({
  t, skill, onOpen, onToggle,
}: {
  readonly t: CustomizeT
  readonly skill: SkillEntity
  readonly onOpen: () => void
  readonly onToggle: (id: string, on: boolean) => void
}): ReactNode {
  const zh = t('locale.code') === 'zh'
  const displayName = zh ? (skill.name[0] || skill.name[1]) : (skill.name[1] || skill.name[0])
  const displayDesc = zh ? (skill.desc[0] || skill.desc[1]) : (skill.desc[1] || skill.desc[0])
  return (
    <div className={css.shelfCard} data-dim={!skill.on ? 'true' : undefined}>
      <button type="button" className={css.shelfHit} aria-label={displayName} onClick={onOpen}>
        <SquircleGlyph icon={IconSparkleRegular} tone="skill" size="md" />
        <span className={css.shelfBody}>
          <span className={css.shelfTop}>
            <span className={`${css.shelfTitle} ${css.mono} ${css.trunc}`}>{displayName}</span>
          </span>
          <span className={css.cardDs}>{displayDesc}</span>
        </span>
      </button>
      <div className={css.shelfFooter}>
        <span className={css.shelfPills}>
          <Badge v="outline">{scopeLabel(t, skill.scope)}</Badge>
          <Badge v="outline">{t(DOMAIN_KEYS[domainOfSkill(skill)])}</Badge>
          {skill.draft === true && <Badge v="warning">{t('draft')}</Badge>}
        </span>
        <div className={css.shelfAct}>
          <Switch label={t('enable', { name: displayName })} checked={skill.on} onChange={(on) => { onToggle(skill.id, on) }} />
        </div>
      </div>
    </div>
  )
}

function HttpAllowlistSection({
  t, getConfigForm, onSaved,
}: {
  readonly t: CustomizeT
  readonly getConfigForm?: ConfigFormGetter | undefined
  readonly onSaved: () => void
}): ReactNode {
  const formRef = getConfigForm?.('automations')
  const subscribe = useCallback((listener: () => void) => formRef?.subscribe(listener) ?? (() => undefined), [formRef])
  const getSnapshot = useCallback(() => formRef?.getSnapshot(), [formRef])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot)
  const rawHosts = snapshot?.value?.['httpAllowedHosts']
  const hosts = useMemo(() => (Array.isArray(rawHosts) ? rawHosts.filter((h): h is string => typeof h === 'string') : []), [rawHosts])
  const [hostInput, setHostInput] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const allowAll = hosts.includes('*')

  const commit = async (nextHosts: readonly string[]): Promise<void> => {
    if (formRef === undefined || snapshot === undefined) return
    setSaving(true)
    setError(null)
    try {
      const accepted = await formRef.set('httpAllowedHosts', [...nextHosts])
      if (accepted) onSaved()
      else setError(t('reason.generic'))
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('reason.generic'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className={css.allowlistBox} aria-label={t('httpAllowlistTitle')}>
      <div className={css.nm}>{t('httpAllowlistTitle')}</div>
      <div className={css.ds}>{t('httpAllowlistDesc')}</div>
      {formRef === undefined ? (
        <div className={css.caption}>{t('httpAllowlistUnavailable')}</div>
      ) : (
        <>
          <div className={css.allowlistRow}>
            <Switch
              label={t('httpAllowlistAllowAll')}
              checked={allowAll}
              disabled={saving}
              onChange={(checked) => {
                const rest = hosts.filter(h => h !== '*')
                void commit(checked ? ['*', ...rest] : rest)
              }}
            />
            <span className={css.ds}>{t('httpAllowlistAllowAll')}</span>
          </div>
          <div className={css.allowlistRow}>
            <kit.Input
              aria-label={t('httpAllowlistTitle')}
              value={hostInput}
              onChange={(event) => { setHostInput(event.target.value) }}
              placeholder={t('httpAllowlistPlaceholder')}
            />
            <Button variant="secondary"
              size="sm"
              disabled={saving || hostInput.trim() === ''}
              onClick={() => {
                const candidate = hostInput.trim()
                if (candidate === '' || hosts.includes(candidate)) { setHostInput(''); return }
                setHostInput('')
                void commit([...hosts, candidate])
              }}
            >{t('httpAllowlistAdd')}</Button>
          </div>
          {error !== null && <div className={css.banner} data-v="danger" role="alert">{error}</div>}
          {hosts.length === 0 ? (
            <div className={css.caption}>{t('httpAllowlistEmpty')}</div>
          ) : (
            <div className={css.chips}>
              {hosts.map(host => (
                <Chip key={host} on onClick={() => { void commit(hosts.filter(h => h !== host)) }}>{`${host} ×`}</Chip>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  )
}

const NAME = /^[a-z0-9][a-z0-9-]{0,47}$/
const BODY_MAX = 65_536

function readFirstInspectedSkill(value: unknown): {
  readonly slug?: string
  readonly description?: string
  readonly body?: string
  readonly category?: ExtensionDomainCategory
} | undefined {
  if (typeof value !== 'object' || value === null || !('skills' in value)) return undefined
  const skills = (value as { readonly skills?: unknown }).skills
  if (!Array.isArray(skills) || skills.length === 0) return undefined
  const first: unknown = skills[0]
  if (typeof first !== 'object' || first === null) return undefined
  const rec = first as Record<string, unknown>
  const category = normalizeExtensionCategory(typeof rec['category'] === 'string' ? rec['category'] : undefined)
  return {
    ...(typeof rec['slug'] === 'string' ? { slug: rec['slug'] } : {}),
    ...(typeof rec['description'] === 'string' ? { description: rec['description'] } : {}),
    ...(typeof rec['body'] === 'string' ? { body: rec['body'] } : {}),
    ...(category === undefined ? {} : { category }),
  }
}

function SkillEditor({
  t, model, skill, onClose, onSave, onInspectSource,
}: {
  readonly t: CustomizeT
  readonly model: CustomizeModel
  readonly skill: SkillEntity | undefined
  readonly onClose: () => void
  readonly onSave: (draft: SkillDraft) => Promise<Outcome>
  readonly onInspectSource?: ((source: string) => Promise<Outcome>) | undefined
}): ReactNode {
  const [name, setName] = useState(skill?.name[1] ?? '')
  const [desc, setDesc] = useState(skill?.desc[1] ?? '')
  const [body, setBody] = useState(skill?.body ?? '')
  const [scope, setScope] = useState<'space' | 'personal'>(skill?.scope === 'personal' ? 'personal' : 'space')
  const [skillCategory, setSkillCategory] = useState<ExtensionDomainCategory | 'auto'>(skill?.category ?? 'auto')
  const [agents, setAgents] = useState<string[]>([...skill?.agents ?? []])
  const [importUrl, setImportUrl] = useState('')
  const [importing, setImporting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const clash = model.skills.some(other => other.id !== skill?.id && other.name[1] === name)
  const nameError = name === '' ? undefined : !NAME.test(name) ? t('lowercaseLettersDigitsAndHyphens') : clash ? t('aSkillWithThisName') : undefined
  const over = body.length > BODY_MAX
  const ok = name !== '' && nameError === undefined && desc.trim() !== '' && body.trim() !== '' && !over && !busy
  const fetchFromUrl = (): void => {
    const trimmed = importUrl.trim()
    if (trimmed === '' || onInspectSource === undefined || importing || busy) return
    setImporting(true)
    setSubmitError(null)
    void onInspectSource(trimmed).then((outcome) => {
      setImporting(false)
      if (!outcome.ok) {
        setSubmitError(t(outcome.key))
        return
      }
      const parsed = readFirstInspectedSkill(outcome.value)
      if (parsed === undefined) {
        setSubmitError(t('importSkillUrlNoSkill'))
        return
      }
      if (parsed.slug !== undefined && parsed.slug !== '') setName(parsed.slug)
      if (parsed.description !== undefined && parsed.description !== '') setDesc(parsed.description)
      if (parsed.body !== undefined && parsed.body !== '') setBody(parsed.body)
      if (parsed.category !== undefined) setSkillCategory(parsed.category)
    })
  }
  const save = (): void => {
    if (!ok) return
    setBusy(true)
    setSubmitError(null)
    const draft: SkillDraft = {
      name,
      desc,
      body,
      scope,
      agents,
      ...(skillCategory === 'auto' ? {} : { category: skillCategory }),
    }
    void onSave(draft).then((outcome) => {
      setBusy(false)
      if (outcome.ok) onClose()
      else setSubmitError(t(outcome.key))
    })
  }
  const discard = { title: t('discardUnsavedChanges'), body: t('yourEditsToThisSkill'), confirm: t('discard'), cancel: t('keepEditing') }
  return (
    <Dialog title={skill === undefined ? t('newSkill') : t('editSkill')} description={t('aSkillIsWrittenInstructions')} size="md" closeLabel={t('close')} onClose={onClose} onSubmit={save}
      dirty={name !== '' || desc !== '' || body !== ''} discard={discard}
      footer={<><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button><Button variant="primary" kbd="⌘↵" aria-label={skill === undefined ? t('create') : t('save')} disabled={!ok} onClick={save}>{skill === undefined ? t('create') : t('save')}</Button></>}>
      <div className={css.form}>
        {submitError !== null && <div className={css.banner} data-v="danger" role="alert"><I icon={IconWarningTriangleOutlineRegular} size={14} /><span>{submitError}</span></div>}
        {skill === undefined && onInspectSource !== undefined && (
          <kit.Field label={t('importSkillUrlLabel')}>
            <div className={css.inlineRow}>
              <kit.Input
                aria-label={t('importSkillUrlLabel')}
                value={importUrl}
                onChange={(event) => { setImportUrl(event.target.value) }}
                placeholder={t('importSkillUrlPlaceholder')}
              />
              <Button size="sm" variant="secondary" disabled={importUrl.trim() === '' || importing || busy} onClick={fetchFromUrl}>
                {importing ? t('importingSkillUrl') : t('importSkillUrlAction')}
              </Button>
            </div>
          </kit.Field>
        )}
        <kit.Field label={t('name')} {...nameError === undefined ? { hint: t('agentsUseThisNameTo2') } : { error: nameError }}><kit.Input value={name} onChange={(event) => { setName(event.target.value) }} placeholder={t('skillNamePlaceholder')} /></kit.Field>
        <kit.Field label={t('description')} hint={t('oneSentenceWhenShouldThis')}><kit.Input value={desc} onChange={(event) => { setDesc(event.target.value) }} /></kit.Field>
        <div className={css.fieldGroup}>
          <div className={css.fieldLabel}>{t('scope')}</div>
          <div className={css.chips} role="group" aria-label={t('scope')}>
            <Chip on={scope === 'space'} onClick={() => { setScope('space') }}>{t('spaceAllMembersAndAgents')}</Chip>
            <Chip on={scope === 'personal'} onClick={() => { setScope('personal') }}>{t('personalOnlyMe')}</Chip>
          </div>
        </div>
        <div className={css.fieldGroup}>
          <div className={css.fieldLabel}>{t('category')}</div>
          <div className={css.chips} role="group" aria-label={t('category')}>
            <Chip on={skillCategory === 'auto'} onClick={() => { setSkillCategory('auto') }}>{t('categoryAuto')}</Chip>
            {EXTENSION_DOMAIN_CATEGORIES.map(domain => (
              <Chip key={domain} on={skillCategory === domain} onClick={() => { setSkillCategory(domain) }}>
                {t(DOMAIN_KEYS[domain])}
              </Chip>
            ))}
          </div>
        </div>
        <kit.Field label={t('skillFileLabel')} {...over ? { error: t('charactersOver', { n: body.length - BODY_MAX }) } : { hint: `${body.length} / ${BODY_MAX}` }}><textarea className={css.area} rows={8} value={body} onChange={(event) => { setBody(event.target.value) }} aria-label={t('skillFileLabel')} /></kit.Field>
        {model.agents.length > 0 && (
          <div className={css.fieldGroup}>
            <div className={css.fieldLabel}>{t('whichAgentsCanUseIt')}</div>
            <div className={css.chips} role="group" aria-label={t('whichAgentsCanUseIt')}>{model.agents.map(agent => <Chip key={agent.id} on={agents.includes(agent.id)} onClick={() => { setAgents(agents.includes(agent.id) ? agents.filter(id => id !== agent.id) : [...agents, agent.id]) }}>{agent.name}</Chip>)}</div>
          </div>
        )}
      </div>
    </Dialog>
  )
}

type TestState =
  | { readonly status: 'idle' }
  | { readonly status: 'testing' }
  | { readonly status: 'ok'; readonly message: string }
  | { readonly status: 'error'; readonly message: string }

function AddConnectorDialog({
  t, initialTemplate, onClose, onAdd, onTest,
}: {
  readonly t: CustomizeT
  readonly initialTemplate?: McpConnectorTemplate | undefined
  readonly onClose: () => void
  readonly onAdd: (id: string, options: InstallPluginOptions) => Promise<Outcome>
  readonly onTest: (id: string, options: InstallPluginOptions) => Promise<Outcome>
}): ReactNode {
  const [selectedSlug, setSelectedSlug] = useState<string | null>(initialTemplate?.slug ?? null)
  const [auth, setAuth] = useState<'oauth' | 'apikey' | 'local'>(initialTemplate?.auth ?? 'oauth')
  const [name, setName] = useState(initialTemplate?.slug ?? '')
  const [target, setTarget] = useState(initialTemplate?.target ?? '')
  const [headerKey, setHeaderKey] = useState(initialTemplate?.headerKey ?? '')
  const [headerValue, setHeaderValue] = useState('')
  const [cwd, setCwd] = useState('')
  const [envRows, setEnvRows] = useState<readonly EnvRow[]>(() => seedEnvRowsFromHint(initialTemplate?.envHint))
  const [envHint, setEnvHint] = useState<string | undefined>(initialTemplate?.envHint)
  const [busy, setBusy] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [testState, setTestState] = useState<TestState>({ status: 'idle' })

  const applyTemplate = (tpl: McpConnectorTemplate): void => {
    setSelectedSlug(tpl.slug)
    setAuth(tpl.auth)
    setName(tpl.slug)
    setTarget(tpl.target)
    setHeaderKey(tpl.headerKey ?? '')
    setHeaderValue('')
    setCwd('')
    setEnvRows(seedEnvRowsFromHint(tpl.envHint))
    setEnvHint(tpl.envHint)
    setSubmitError(null)
    setTestState({ status: 'idle' })
  }

  const buildOptions = (): InstallPluginOptions => {
    const transport = auth === 'local' ? 'stdio' as const : 'streamable-http' as const
    const trimmedKey = headerKey.trim()
    const trimmedVal = headerValue.trim()
    const headers = transport === 'streamable-http' && trimmedKey !== '' && trimmedVal !== ''
      ? { [trimmedKey]: trimmedVal }
      : undefined
    const env = transport === 'stdio' ? envRowsToRecord(envRows) : undefined
    const trimmedCwd = transport === 'stdio' ? cwd.trim() : ''
    return {
      auth,
      transport,
      target: target.trim(),
      ...(headers === undefined ? {} : { headers }),
      ...(env === undefined ? {} : { env }),
      ...(trimmedCwd === '' ? {} : { cwd: trimmedCwd }),
    }
  }

  const valid = name.trim() !== '' && target.trim() !== '' && !busy

  const runTest = (): void => {
    const trimmedTarget = target.trim()
    const trimmedName = name.trim()
    if (trimmedName === '' || trimmedTarget === '') return
    if (auth !== 'local' && !/^https?:\/\/\S+/i.test(trimmedTarget)) {
      setTestState({ status: 'error', message: t('connectorTestInvalidUrl') })
      return
    }
    if (auth === 'local' && trimmedTarget.split(/\s+/).filter(Boolean).length === 0) {
      setTestState({ status: 'error', message: t('connectorTestInvalidCmd') })
      return
    }
    setTestState({ status: 'testing' })
    const opts = buildOptions()
    void onTest(`mcp:${trimmedName}`, opts).then((outcome) => {
      if (!outcome.ok) {
        setTestState({ status: 'error', message: t(outcome.key) })
        return
      }
      const val = outcome.value
      if (typeof val === 'object' && val !== null && 'ok' in val && val.ok === true && 'tools' in val && Array.isArray(val.tools)) {
        setTestState({ status: 'ok', message: t('connectorTestOk', { n: val.tools.length }) })
      } else {
        setTestState({ status: 'error', message: t('connectorTestFailed') })
      }
    })
  }

  const submit = (): void => {
    if (!valid) return
    setBusy(true)
    setSubmitError(null)
    void onAdd(`mcp:${name.trim()}`, buildOptions()).then((outcome) => {
      setBusy(false)
      if (outcome.ok) onClose()
      else setSubmitError(t(outcome.key))
    })
  }

  return (
    <Dialog
      title={t('addConnector')}
      size="md"
      closeLabel={t('close')}
      onClose={onClose}
      onSubmit={submit}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
          <Button variant="secondary" disabled={!valid || testState.status === 'testing'} onClick={runTest}>
            {testState.status === 'testing' ? t('testingConnection') : t('testConnection')}
          </Button>
          <Button variant="primary" kbd="⌘↵" aria-label={t('connect')} disabled={!valid} onClick={submit}>{t('connect')}</Button>
        </>
      )}
    >
      <div className={css.form}>
        {submitError !== null && <div className={css.banner} data-v="danger" role="alert"><I icon={IconWarningTriangleOutlineRegular} size={14} /><span>{submitError}</span></div>}
        <div className={css.fieldGroup}>
          <div className={css.fieldLabel}>{t('quickTemplates')}</div>
          <div className={css.tplPicker} role="group" aria-label={t('quickTemplates')}>
            {MCP_CONNECTOR_TEMPLATES.map(tpl => (
              <button
                key={tpl.slug}
                type="button"
                className={css.tplChip}
                aria-pressed={selectedSlug === tpl.slug}
                onClick={() => { applyTemplate(tpl) }}
              >
                <SquircleGlyph icon={Plug} brand={tpl.slug} tone={tpl.slug} size="sm" />
                <span>{tpl.name}</span>
              </button>
            ))}
          </div>
        </div>
        <div className={css.fieldGroup}>
          <div className={css.fieldLabel}>{t('connectorAuth')}</div>
          <Segmented variant="light" aria-label={t('connectorAuth')} value={auth} onChange={(next) => { setAuth(next); setTestState({ status: 'idle' }) }} items={[
            { id: 'oauth', label: t('connectorOauth') },
            { id: 'apikey', label: t('connectorApiKey') },
            { id: 'local', label: t('connectorLocal') },
          ]} />
        </div>
        <kit.Field label={t('name')}>
          <kit.Input value={name} onChange={(event) => { setName(event.target.value); setTestState({ status: 'idle' }) }} placeholder={t('connectorNamePlaceholder')} />
        </kit.Field>
        <kit.Field
          label={auth === 'local' ? t('connectorCommand') : t('connectorUrl')}
          {...(envHint !== undefined && auth === 'local' ? { hint: t('connectorEnvHint', { vars: envHint }) } : {})}
        >
          <kit.Input
            value={target}
            onChange={(event) => { setTarget(event.target.value); setTestState({ status: 'idle' }) }}
            placeholder={auth === 'local' ? t('connectorCommandPlaceholder') : t('connectorUrlPlaceholder')}
          />
        </kit.Field>
        {auth !== 'local' && (
          <div className={css.headerFields}>
            <kit.Field label={t('connectorHeaderName')}>
              <kit.Input value={headerKey} onChange={(event) => { setHeaderKey(event.target.value) }} placeholder={t('connectorHeaderNamePlaceholder')} />
            </kit.Field>
            <kit.Field label={t('connectorHeaderValue')}>
              <kit.Input value={headerValue} onChange={(event) => { setHeaderValue(event.target.value) }} placeholder={initialTemplate?.headerPlaceholder ?? t('connectorHeaderValuePlaceholder')} />
            </kit.Field>
          </div>
        )}
        {auth === 'local' && (
          <>
            <kit.Field label={t('workingDirLabel')}>
              <kit.Input
                value={cwd}
                onChange={(event) => { setCwd(event.target.value); setTestState({ status: 'idle' }) }}
                placeholder={t('workingDirPlaceholder')}
              />
            </kit.Field>
            <EnvVarsEditor t={t} rows={envRows} onChange={(next) => { setEnvRows(next); setTestState({ status: 'idle' }) }} />
          </>
        )}
        {testState.status === 'ok' && (
          <div className={css.banner} data-v="success" role="status">
            <CheckCircle2 size={14} aria-hidden="true" />
            <span>{testState.message}</span>
          </div>
        )}
        {testState.status === 'error' && (
          <div className={css.banner} data-v="danger" role="alert">
            <I icon={IconWarningTriangleOutlineRegular} size={14} />
            <span>{testState.message}</span>
          </div>
        )}
      </div>
    </Dialog>
  )
}

function ExchangeDialog({
  t, mode, initial, onClose, onImportPlugins, onImportMcpJson,
}: {
  readonly t: CustomizeT
  readonly mode: 'export-plugins' | 'import-plugins' | 'export-mcp' | 'import-mcp'
  readonly initial: string
  readonly onClose: () => void
  readonly onImportPlugins: (ids: readonly string[]) => Promise<Outcome>
  readonly onImportMcpJson: (json: string) => Promise<Outcome>
}): ReactNode {
  const isExport = mode === 'export-plugins' || mode === 'export-mcp'
  const isMcpImport = mode === 'import-mcp'
  const [text, setText] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const title = mode === 'export-plugins' ? t('exportPluginSet') : mode === 'import-plugins' ? t('importPluginSet') : mode === 'export-mcp' ? t('exportMcpJson') : t('importMcpJson')
  const mcpPreview = useMemo(() => (isMcpImport ? parseMcpServersPreview(text) : null), [isMcpImport, text])
  const parsedPluginIds = useMemo(() => {
    if (isExport || isMcpImport || text.trim() === '') return null
    try {
      const parsed: unknown = JSON.parse(text)
      if (Array.isArray(parsed)) return parsed.filter((x): x is string => typeof x === 'string')
      if (parsed !== null && typeof parsed === 'object') return Object.keys(parsed)
      return null
    } catch (_error) {
      // Invalid JSON is surfaced inline to the user.
      return null
    }
  }, [isExport, isMcpImport, text])

  const canSubmit = !busy && (
    isMcpImport
      ? mcpPreview !== null && mcpPreview.valid && mcpPreview.serverNames.length > 0
      : parsedPluginIds !== null && parsedPluginIds.length > 0
  )

  const fieldError = (() => {
    if (isExport || text.trim() === '') return undefined
    if (isMcpImport) {
      if (mcpPreview === null || !mcpPreview.valid) return t('invalidJson')
      if (mcpPreview.serverNames.length === 0) return t('mcpImportEmpty')
      return undefined
    }
    return parsedPluginIds === null ? t('invalidJson') : undefined
  })()

  const submit = (): void => {
    if (!canSubmit) return
    setBusy(true)
    setSubmitError(null)
    const runAction = isMcpImport ? onImportMcpJson(text) : onImportPlugins(parsedPluginIds ?? [])
    void runAction.then((outcome) => {
      setBusy(false)
      if (outcome.ok) onClose()
      else setSubmitError(t(outcome.key))
    })
  }
  return (
    <Dialog title={title} size="md" closeLabel={t('close')} onClose={onClose} {...(isExport ? {} : { onSubmit: submit })}
      footer={<>
        <Button variant="ghost" onClick={onClose}>{t('close')}</Button>
        {!isExport && <Button variant="primary" kbd="⌘↵" aria-label={t('install')} disabled={!canSubmit} onClick={submit}>{t('install')}</Button>}
      </>}>
      <div className={css.form}>
        {submitError !== null && <div className={css.banner} data-v="danger" role="alert"><I icon={IconWarningTriangleOutlineRegular} size={14} /><span>{submitError}</span></div>}
        <kit.Field
          label={t('importJsonLabel')}
          {...(fieldError !== undefined ? { error: fieldError } : isMcpImport ? { hint: t('mcpImportHint') } : {})}
        >
          <textarea className={css.area} rows={8} readOnly={isExport} value={text} onChange={(event) => { if (!isExport) setText(event.target.value) }} aria-label={t('importJsonLabel')} />
        </kit.Field>
        {isMcpImport && mcpPreview !== null && mcpPreview.valid && mcpPreview.serverNames.length > 0 && (
          <div className={css.banner} data-v="success" role="status">
            <CheckCircle2 size={14} aria-hidden="true" />
            <span>{t('mcpImportPreviewCount', { n: mcpPreview.serverNames.length, names: mcpPreview.serverNames.join(t('list.sep')) })}</span>
          </div>
        )}
      </div>
    </Dialog>
  )
}

function Confirm({ t, title, lines, confirm, onConfirm, onClose }: { readonly t: CustomizeT; readonly title: string; readonly lines: readonly string[]; readonly confirm: string; readonly onConfirm: () => void; readonly onClose: () => void }): ReactNode {
  return (
    <Dialog title={title} size="sm" closeLabel={t('close')} onClose={onClose}
      footer={<><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button><Button variant="danger" onClick={onConfirm}>{confirm}</Button></>}>
      <ul className={css.cons}>{lines.map(line => <li key={line}>{line}</li>)}</ul>
    </Dialog>
  )
}

const EMPTY_NAV: CustomizeNavTarget = { seq: 0 }
const EMPTY_SLOTS: ConfigSlotsSnapshot = { itemIds: [], bundleKeys: [], rowKeys: [], activationKeys: [] }

/**
 * Customize hub: unified Installed / Marketplace header, category filter pills, 2-column shelf card grid, curated MCP templates, and direct full detail pages.
 * @param props - copy, reactive hooks, slot renderer, optional marketplace client, and commands.
 * @returns the Customize hub or active full detail page.
 */
export function Customize({ t, useModel, useNav, useConfigSlots, renderSlot, market, getConfigForm, openInbox, commands }: CustomizeProps): ReactNode {
  const model = useModel(state => state)
  const nav = useNav === undefined ? EMPTY_NAV : useNav(state => state)
  const configSlots = useConfigSlots === undefined ? EMPTY_SLOTS : useConfigSlots(state => state)
  const [view, setView] = useState<HubView>('installed')
  const [category, setCategory] = useState<InstalledFilter>('all')
  const [marketCat, setMarketCat] = useState<MarketFilter>('all')
  const [domainFilter, setDomainFilter] = useState<ExtensionCategory>('all')
  const [collapsedShelves, setCollapsedShelves] = useState<ReadonlySet<string>>(() => new Set())
  const [q, setQ] = useState('')
  const [onlyEnabled, setOnlyEnabled] = useState(false)
  const [skillScope, setSkillScope] = useState<'all' | SkillEntity['scope']>('all')
  const [marketSource, setMarketSource] = useState<'all' | 'official' | 'community'>('all')
  const [hideInstalled, setHideInstalled] = useState(false)
  const [marketEntries, setMarketEntries] = useState<readonly MarketSearchEntry[]>([])
  const [marketState, setMarketState] = useState<'idle' | 'loading' | 'error'>('idle')
  const [marketRefreshSeq, setMarketRefreshSeq] = useState(0)
  const [page, setPage] = useState<OpenPage | null>(null)
  const [dialog, setDialog] = useState<Dlg | null>(null)
  const { notice, setNotice, report, run } = useOutcomeNotice(t)

  const toggleShelf = (key: string): void => {
    setCollapsedShelves((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const isShelfCollapsed = (key: string): boolean => domainFilter === 'all' && collapsedShelves.has(key)
  const matchesDomain = (domain: ExtensionDomainCategory): boolean => domainFilter === 'all' || domainFilter === domain

  useEffect(() => {
    if (nav.seq === 0) return
    if (nav.tab === 'marketplace') {
      setView('marketplace')
      setMarketCat('all')
    } else if (nav.tab !== undefined) {
      setView('installed')
      setCategory(nav.tab === 'channels' ? 'feeds' : nav.tab)
    }
    setPage(nav.bundle !== undefined ? { kind: 'plugin', id: nav.bundle } : null)
  }, [nav.seq, nav.tab, nav.bundle])

  useEffect(() => {
    if (view !== 'marketplace' || market === undefined) {
      if (market === undefined) {
        setMarketEntries([])
        setMarketState('idle')
      }
      return
    }
    let cancelled = false
    setMarketState('loading')
    void market.search(q).then((entries) => {
      if (cancelled) return
      setMarketEntries(entries)
      setMarketState('idle')
    }, () => {
      if (cancelled) return
      setMarketEntries([])
      setMarketState('error')
    })
    return () => { cancelled = true }
  }, [view, market, q, marketRefreshSeq])

  const enable = (id: string, on: boolean): void => { void run(commands.setEnabled(id, on), on ? t('enabled') : t('disabled')) }
  const install = (id: string, options?: InstallPluginOptions): Promise<Outcome> =>
    run(options === undefined ? commands.install(id) : commands.install(id, options), t('installed'))
  const reauth = (id: string): void => { void run(commands.reauth(id), t('connected')) }
  const setAccess = (agentId: string, pluginId: string, level: PluginAccessLevel): void => {
    void run(commands.setAccess(agentId, pluginId, level), t('accessUpdated'))
  }
  const testConnector = (id: string): void => {
    void commands.testConnector(id).then((outcome) => {
      if (!outcome.ok) { setNotice({ text: t(outcome.key), tone: 'danger' }); return }
      const val = outcome.value
      if (typeof val === 'object' && val !== null && 'ok' in val && val.ok === true && 'tools' in val && Array.isArray(val.tools)) {
        setNotice({ text: t('connectorTestOk', { n: val.tools.length }), tone: 'success' })
      } else {
        setNotice({ text: t('connectorTestFailed'), tone: 'danger' })
      }
    })
  }

  const visiblePlugins = model.plugins.filter(item => item.installed && item.group !== 'runtime' && !isDedicatedFeedItem(item))
  const hasFeedSlot = renderSlot !== undefined && configSlots.itemIds.includes('feed')
  const totalAttention = visiblePlugins.filter(needsAttention).length + model.connectors.filter(needsAttention).length

  const connectedBrands = useMemo(() => {
    const set = new Set<string>()
    for (const conn of model.connectors) {
      if (!conn.installed) continue
      const brand = matchConnectorBrand(conn.id) ?? matchConnectorBrand(conn.name)
      if (brand !== undefined) set.add(brand)
    }
    return set
  }, [model.connectors])

  const searchedPlugins = visiblePlugins.filter((item) => {
    const copy = localizedPluginCopy(item, t)
    const domain = domainOfPlugin(item)
    if (!matchesWithTaxonomy(q, [copy.name, copy.desc, item.name, item.desc, item.pkg], domain, item.tags, t)) return false
    if (onlyEnabled && !item.on) return false
    return true
  })
  const filteredPlugins = searchedPlugins.filter(item => matchesDomain(domainOfPlugin(item)))

  const searchedConnectors = model.connectors.filter((item) => {
    const domain = domainOfPlugin(item)
    if (!matchesWithTaxonomy(q, [item.name, item.desc, item.id], domain, item.tags, t)) return false
    if (onlyEnabled && (!item.installed || !item.on)) return false
    return true
  })
  const filteredConnectors = searchedConnectors.filter(item => matchesDomain(domainOfPlugin(item)))

  const searchedSkills = model.skills.filter((skill) => {
    if (category === 'skills' && skillScope !== 'all' && skill.scope !== skillScope) return false
    if (onlyEnabled && !skill.on) return false
    const domain = domainOfSkill(skill)
    return matchesWithTaxonomy(q, [skill.name[1], skill.desc[1], skill.name[0], skill.desc[0]], domain, skill.tags, t)
  })
  const filteredSkills = searchedSkills.filter(skill => matchesDomain(domainOfSkill(skill)))

  const searchedAvailableTemplates = MCP_CONNECTOR_TEMPLATES.filter(tpl =>
    !connectedBrands.has(tpl.slug)
    && matchesWithTaxonomy(q, [tpl.name, tpl.slug, t(tpl.descKey)], tpl.category, tpl.tags, t),
  )
  const availableTemplates = searchedAvailableTemplates.filter(tpl => matchesDomain(tpl.category))

  const showFeedsCardBase = hasFeedSlot
    && matchesWithTaxonomy(q, [t('filterFeeds'), t('channelsFeeds'), t('feedsSummaryDesc')], 'communication', ['feeds', 'rss'], t)
  const showFeedsCard = showFeedsCardBase && matchesDomain('communication')

  // Marketplace data: installable bundles + remote entries (plugins, MCP, skills) + curated MCP templates.
  const marketBundles = model.plugins.filter(item => item.group === 'bundle')
  const knownBundleIds = new Set<string>(marketBundles.flatMap(item => item.pkg !== undefined && item.pkg !== '' ? [item.id, item.pkg] : [item.id]))
  const searchedBundles = marketBundles.filter((item) => {
    const copy = localizedPluginCopy(item, t)
    const domain = domainOfPlugin(item)
    return matchesWithTaxonomy(q, [copy.name, copy.desc, item.name, item.desc, item.pkg], domain, item.tags, t)
      && !(hideInstalled && item.installed)
      && (marketSource === 'all' || (marketSource === 'official') === (item.tier !== 'workspace'))
  })
  const shownBundles = searchedBundles.filter(item => matchesDomain(domainOfPlugin(item)))

  const searchedRemoteMarket = marketEntries.filter((entry) => {
    if (knownBundleIds.has(entry.id)) return false
    if (hideInstalled && entry.installed) return false
    if (marketSource !== 'all' && (marketSource === 'official') !== entry.official) return false
    const kind = entry.kind ?? 'plugin'
    if (marketCat === 'plugins' && kind !== 'plugin') return false
    if (marketCat === 'connectors' && kind !== 'mcp') return false
    if (marketCat === 'skills' && kind !== 'skill') return false
    const copy = marketCopy(entry, t)
    const domain = domainOfMarketEntry(entry)
    return matchesWithTaxonomy(q, [copy.name, copy.desc, entry.name, entry.desc, entry.id], domain, entry.keywords, t)
  })
  const shownRemoteMarket = searchedRemoteMarket.filter(entry => matchesDomain(domainOfMarketEntry(entry)))

  const searchedMarketTemplates = MCP_CONNECTOR_TEMPLATES.filter((tpl) => {
    const isConnected = connectedBrands.has(tpl.slug)
    return matchesWithTaxonomy(q, [tpl.name, tpl.slug, t(tpl.descKey)], tpl.category, tpl.tags, t)
      && !(hideInstalled && isConnected)
      && marketSource !== 'community'
  })
  const shownMarketTemplates = searchedMarketTemplates.filter(tpl => matchesDomain(tpl.category))

  const activeDomainCounts = useMemo(() => {
    if (view === 'marketplace') {
      const domains: ExtensionDomainCategory[] = []
      if (marketCat === 'all' || marketCat === 'plugins') {
        domains.push(...searchedBundles.map(domainOfPlugin))
      }
      domains.push(...searchedRemoteMarket.map(domainOfMarketEntry))
      if (marketCat === 'all' || marketCat === 'connectors') {
        domains.push(...searchedMarketTemplates.map(tpl => tpl.category))
      }
      return { total: domains.length, byDomain: countByDomain(domains) }
    }
    const domains: ExtensionDomainCategory[] = []
    if (category === 'all' || category === 'plugins') domains.push(...searchedPlugins.map(domainOfPlugin))
    if (category === 'all' || category === 'connectors') {
      domains.push(...searchedConnectors.map(domainOfPlugin))
      if (category === 'connectors') domains.push(...searchedAvailableTemplates.map(tpl => tpl.category))
    }
    if (category === 'all' || category === 'skills') domains.push(...searchedSkills.map(domainOfSkill))
    if (category === 'all' && showFeedsCardBase) domains.push('communication')
    return { total: domains.length, byDomain: countByDomain(domains) }
  }, [
    view, category, marketCat,
    searchedPlugins, searchedConnectors, searchedSkills, searchedAvailableTemplates, showFeedsCardBase,
    searchedBundles, searchedRemoteMarket, searchedMarketTemplates,
  ])

  const addMenuItems = [
    { id: 'add-internet', label: t('addFromInternetAction'), icon: Globe, onSelect: () => { setDialog({ kind: 'internet' }) } },
    { id: 'add-connector', label: t('addMcpConnector'), icon: Plug, onSelect: () => { setDialog({ kind: 'addConnector' }) } },
    { id: 'add-skill', label: t('addSkillAction'), icon: Sparkles, onSelect: () => { setDialog({ kind: 'skill' }) } },
    { id: 'add-marketplace', label: t('addMarketplaceAction'), icon: Store, onSelect: () => { setDialog({ kind: 'marketplace' }) } },
  ]

  const moreItems = [
    { id: 'export-plugins', label: t('exportPluginSet'), icon: Download, onSelect: () => { setDialog({ kind: 'exchange', mode: 'export-plugins', initial: JSON.stringify(visiblePlugins.filter(p => p.tier !== 'core').map(p => p.id), null, 2) }) } },
    { id: 'import-plugins', label: t('importPluginSet'), icon: Upload, onSelect: () => { setDialog({ kind: 'exchange', mode: 'import-plugins', initial: '' }) } },
    {
      id: 'export-mcp',
      label: t('exportMcpJson'),
      icon: Download,
      onSelect: () => {
        setDialog({ kind: 'exchange', mode: 'export-mcp', initial: buildExportedMcpJson(model.connectors) })
      },
    },
    { id: 'import-mcp', label: t('importMcpJson'), icon: Upload, onSelect: () => { setDialog({ kind: 'exchange', mode: 'import-mcp', initial: '' }) } },
  ]

  const headerActions = (
    <div className={css.headActions}>
      {totalAttention > 0 && <Badge v="warning">{t('pendingRequests', { n: totalAttention })}</Badge>}
      <Segmented
        variant="light"
        aria-label={t('customize')}
        value={view}
        onChange={(next) => { setView(next); setOnlyEnabled(false); setDomainFilter('all') }}
        items={[
          { id: 'installed', label: t('viewInstalled') },
          { id: 'marketplace', label: t('viewMarketplace') },
        ]}
      />
      <Button variant="secondary" size="sm" icon={<Globe size={16} />} onClick={() => { setDialog({ kind: 'internet' }) }}>
        {t('addFromInternetShort')}
      </Button>
      <Menu
        trigger={triggerProps => (
          <Button {...triggerProps} variant="primary" size="sm" icon={<Plus size={16} />}>
            <span>{t('addAction')}</span>
            <ChevronDown size={13} aria-hidden="true" />
          </Button>
        )}
        items={addMenuItems}
      />
      <Menu
        trigger={triggerProps => <Button {...triggerProps} variant="ghost" size="sm" icon={<MoreHorizontal size={16} />} aria-label={t('moreActions')} />}
        items={moreItems}
      />
    </div>
  )

  const resolvedPluginPageItem = page?.kind === 'plugin'
    ? [...model.plugins, ...model.connectors].find(item => item.id === page.id)
      ?? (page.template !== undefined ? templateToPluginEntity(page.template, t) : undefined)
      ?? (page.marketEntry !== undefined ? marketEntryToEntity(page.marketEntry, t) : undefined)
    : undefined

  const resolvedSkillPageItem = page?.kind === 'skill'
    ? model.skills.find(skill => skill.id === page.id)
    : undefined

  const renderPluginCard = (item: PluginEntity): ReactNode => (
    <PluginShelfCard
      key={`plugin:${item.id}`}
      t={t}
      item={item}
      onOpen={() => { setPage({ kind: 'plugin', id: item.id }) }}
      onEnable={enable}
    />
  )

  const renderConnectorCard = (item: PluginEntity): ReactNode => (
    <ConnectorShelfCard
      key={`connector:${item.id}`}
      t={t}
      item={item}
      onOpen={() => { setPage({ kind: 'plugin', id: item.id }) }}
      onEnable={enable}
      onInstall={(id) => { void install(id) }}
      onReauth={reauth}
    />
  )

  const renderSkillCard = (skill: SkillEntity): ReactNode => (
    <SkillShelfCard
      key={`skill:${skill.id}`}
      t={t}
      skill={skill}
      onOpen={() => { setPage({ kind: 'skill', id: skill.id }) }}
      onToggle={(id, on) => { void run(commands.setSkillOn(id, on), on ? t('enabled') : t('disabled')) }}
    />
  )

  const renderFeedsCard = (): ReactNode => (
    <div key="feeds-card" className={css.shelfCard}>
      <button type="button" className={css.shelfHit} aria-label={t('filterFeeds')} onClick={() => { setCategory('feeds') }}>
        <SquircleGlyph icon={Rss} tone="feed" size="md" />
        <span className={css.shelfBody}>
          <span className={css.shelfTop}><span className={css.shelfTitle}>{t('channelsFeeds')}</span></span>
          <span className={css.cardDs}>{t('feedsSummaryDesc')}</span>
        </span>
      </button>
      <div className={css.shelfFooter}>
        <span className={css.shelfPills}>
          <Badge v="outline">{t('builtIn')}</Badge>
          <Badge v="outline">{t('cat.communication')}</Badge>
        </span>
        <div className={css.shelfAct}>
          <Button variant="secondary" size="sm" onClick={() => { setCategory('feeds') }}>{t('openFeeds')}</Button>
        </div>
      </div>
    </div>
  )

  const renderInstalledBody = (): ReactNode => {
    if (category === 'feeds') {
      return <FeedsSection t={t} configSlots={configSlots} renderSlot={renderSlot} getConfigForm={getConfigForm} searchQuery={q} />
    }
    if (category === 'plugins') {
      if (filteredPlugins.length === 0) {
        return <EmptyState icon={<IconSearchOutlineRegular size={20} />} title={q === '' ? t('noPluginsInThisView') : t('noPluginsMatch', { q })} body={t('tryAnotherKeywordOrLook')} />
      }
      return (
        <>
          {groupByDomain(filteredPlugins, domainOfPlugin).map(({ domain, items }) => {
            const key = `installed-plugins:${domain}`
            return (
              <DomainShelf key={key} t={t} domain={domain} count={items.length} collapsed={isShelfCollapsed(key)} onToggle={() => { toggleShelf(key) }}>
                {items.map(renderPluginCard)}
              </DomainShelf>
            )
          })}
        </>
      )
    }
    if (category === 'connectors') {
      return (
        <>
          {filteredConnectors.length === 0 && availableTemplates.length === 0 ? (
            <EmptyState
              icon={q === '' ? <IconPlusOutlineRegular size={20} /> : <IconSearchOutlineRegular size={20} />}
              title={q === '' ? t('noConnectorsYet') : t('noConnectorsMatch', { q })}
              body={q === '' ? t('connectGithubLinearAndOther') : t('tryAnotherKeywordOrAdd')}
            />
          ) : (
            <>
              {filteredConnectors.length > 0 && (
                <section>
                  <GroupHead label={t('connectedApps')} n={filteredConnectors.length} />
                  {groupByDomain(filteredConnectors, domainOfPlugin).map(({ domain, items }) => {
                    const key = `installed-connectors:${domain}`
                    return (
                      <DomainShelf key={key} t={t} domain={domain} count={items.length} collapsed={isShelfCollapsed(key)} onToggle={() => { toggleShelf(key) }}>
                        {items.map(renderConnectorCard)}
                      </DomainShelf>
                    )
                  })}
                </section>
              )}
              {availableTemplates.length > 0 && (
                <section>
                  <GroupHead label={t('recommendedTemplates')} n={availableTemplates.length} />
                  {groupByDomain(availableTemplates, tpl => tpl.category).map(({ domain, items }) => {
                    const key = `installed-templates:${domain}`
                    return (
                      <DomainShelf key={key} t={t} domain={domain} count={items.length} collapsed={isShelfCollapsed(key)} onToggle={() => { toggleShelf(key) }}>
                        {items.map(tpl => (
                          <TemplateConnectorCard
                            key={tpl.slug}
                            t={t}
                            tpl={tpl}
                            connected={false}
                            onOpen={() => { setPage({ kind: 'plugin', id: tpl.id, template: tpl }) }}
                            onConnect={() => { setDialog({ kind: 'addConnector', template: tpl }) }}
                          />
                        ))}
                      </DomainShelf>
                    )
                  })}
                </section>
              )}
            </>
          )}
          <HttpAllowlistSection t={t} getConfigForm={getConfigForm} onSaved={() => { setNotice({ text: t('httpAllowlistSaved'), tone: 'success' }) }} />
        </>
      )
    }
    if (category === 'skills') {
      if (model.skills.length === 0) {
        return <EmptyState icon={<IconChecklistOutlineRegular size={20} />} title={t('noSkillsYet')} body={t('aSkillIsAWritten')} />
      }
      return (
        <>
          <div className={css.scope}>
            <Segmented variant="light" value={skillScope} onChange={setSkillScope} items={[
              { id: 'all', label: t('all') },
              { id: 'space', label: t('space') },
              { id: 'personal', label: t('personal') },
              { id: 'plugin', label: t('plugin') },
            ]} />
          </div>
          {filteredSkills.length === 0 ? (
            <EmptyState icon={<IconSearchOutlineRegular size={20} />} title={t('noSkillsMatch', { q })} body={t('tryAnotherKeywordOrCreate')} action={<Button variant="secondary" onClick={() => { setDialog({ kind: 'skill' }) }}>{t('newSkill')}</Button>} />
          ) : (
            groupByDomain(filteredSkills, domainOfSkill).map(({ domain, items }) => {
              const key = `installed-skills:${domain}`
              return (
                <DomainShelf key={key} t={t} domain={domain} count={items.length} collapsed={isShelfCollapsed(key)} onToggle={() => { toggleShelf(key) }}>
                  {items.map(renderSkillCard)}
                </DomainShelf>
              )
            })
          )}
        </>
      )
    }

    // Unified All view: Plugins + Connectors + Skills + Feeds grouped cleanly into collapsible domain shelves.
    type UnifiedInstalledItem =
      | { readonly kind: 'plugin'; readonly domain: ExtensionDomainCategory; readonly item: PluginEntity }
      | { readonly kind: 'connector'; readonly domain: ExtensionDomainCategory; readonly item: PluginEntity }
      | { readonly kind: 'skill'; readonly domain: ExtensionDomainCategory; readonly skill: SkillEntity }
      | { readonly kind: 'feeds'; readonly domain: ExtensionDomainCategory }

    const unified: UnifiedInstalledItem[] = [
      ...filteredPlugins.map(item => ({ kind: 'plugin' as const, domain: domainOfPlugin(item), item })),
      ...filteredConnectors.map(item => ({ kind: 'connector' as const, domain: domainOfPlugin(item), item })),
      ...filteredSkills.map(skill => ({ kind: 'skill' as const, domain: domainOfSkill(skill), skill })),
      ...(showFeedsCard ? [{ kind: 'feeds' as const, domain: 'communication' as const }] : []),
    ]
    if (unified.length === 0) {
      return <EmptyState icon={<IconSearchOutlineRegular size={20} />} title={q === '' ? t('noItemsInView') : t('noItemsMatch', { q })} body={t('tryAnotherKeywordOrLook')} />
    }
    return (
      <>
        {groupByDomain(unified, entry => entry.domain).map(({ domain, items }) => {
          const key = `installed-all:${domain}`
          return (
            <DomainShelf key={key} t={t} domain={domain} count={items.length} collapsed={isShelfCollapsed(key)} onToggle={() => { toggleShelf(key) }}>
              {items.map((entry) => {
                if (entry.kind === 'plugin') return renderPluginCard(entry.item)
                if (entry.kind === 'connector') return renderConnectorCard(entry.item)
                if (entry.kind === 'skill') return renderSkillCard(entry.skill)
                return renderFeedsCard()
              })}
            </DomainShelf>
          )
        })}
      </>
    )
  }

  const renderMarketplaceBody = (): ReactNode => {
    const showBundles = marketCat === 'all' || marketCat === 'plugins'
    const showTemplates = marketCat === 'all' || marketCat === 'connectors'

    type MarketShelfItem =
      | { readonly kind: 'bundle'; readonly domain: ExtensionDomainCategory; readonly item: PluginEntity }
      | { readonly kind: 'remote'; readonly domain: ExtensionDomainCategory; readonly entry: MarketSearchEntry }
      | { readonly kind: 'template'; readonly domain: ExtensionDomainCategory; readonly tpl: McpConnectorTemplate }

    const marketItems: MarketShelfItem[] = [
      ...(showBundles ? shownBundles.map(item => ({ kind: 'bundle' as const, domain: domainOfPlugin(item), item })) : []),
      ...shownRemoteMarket.map(entry => ({ kind: 'remote' as const, domain: domainOfMarketEntry(entry), entry })),
      ...(showTemplates ? shownMarketTemplates.map(tpl => ({ kind: 'template' as const, domain: tpl.category, tpl })) : []),
    ]

    return (
      <>
        <div className={css.filters} role="group" aria-label={t('filters')}>
          <Segmented
            variant="light"
            value={marketSource}
            onChange={setMarketSource}
            items={[
              { id: 'all', label: t('allSources') },
              { id: 'official', label: t('official') },
              { id: 'community', label: t('community') },
            ]}
          />
          <Chip on={hideInstalled} onClick={() => { setHideInstalled(v => !v) }}>{t('hideInstalled')}</Chip>
          <Button size="sm" variant="secondary" icon={<Store size={16} />} onClick={() => { setDialog({ kind: 'marketplace' }) }}>
            {t('addMarketplaceAction')}
          </Button>
        </div>
        {marketState === 'loading' && <div className={css.caption} role="status">{t('marketLoading')}</div>}
        {marketState === 'error' && <div className={css.banner} data-v="warning" role="status">{t('marketError')}</div>}
        {marketItems.length === 0 ? (
          <EmptyState icon={<IconSearchOutlineRegular size={20} />} title={t('noMatches')} body={t('loosenTheFiltersOrInstall')} />
        ) : (
          groupByDomain(marketItems, entry => entry.domain).map(({ domain, items }) => {
            const key = `market:${domain}`
            return (
              <DomainShelf key={key} t={t} domain={domain} count={items.length} collapsed={isShelfCollapsed(key)} onToggle={() => { toggleShelf(key) }}>
                {items.map((item) => {
                  if (item.kind === 'bundle') {
                    const copy = localizedPluginCopy(item.item, t)
                    return (
                      <MarketPluginCard
                        key={item.item.id}
                        title={copy.name}
                        desc={copy.desc}
                        glyph={<SquircleGlyph icon={pluginIcon(item.item)} src={item.item.icon} brand={connectorBrandOf(item.item)} tone={iconToneOf(item.item)} size="md" />}
                        pills={(
                          <>
                            <Badge v={item.item.tier === 'official' ? 'accent' : 'outline'}>{item.item.tier === 'workspace' ? t('community') : t('official')}</Badge>
                            {categoryLabelKey(item.item.category) !== undefined && (
                              <Badge v="outline">{t(categoryLabelKey(item.item.category) ?? 'cat.custom')}</Badge>
                            )}
                            {item.item.exp === true && <Badge v="info">{t('experimental')}</Badge>}
                          </>
                        )}
                        installed={item.item.installed}
                        t={t}
                        onOpen={() => { setPage({ kind: 'plugin', id: item.item.id }) }}
                        onInstall={() => { void install(item.item.id) }}
                      />
                    )
                  }
                  if (item.kind === 'remote') {
                    const entry = item.entry
                    const copy = marketCopy(entry, t)
                    const entryKind = entry.kind ?? 'plugin'
                    return (
                      <MarketPluginCard
                        key={`market:${entry.id}`}
                        title={copy.name}
                        desc={copy.desc}
                        glyph={(
                          <SquircleGlyph
                            icon={entryKind === 'skill' ? IconSparkleRegular : pluginIcon({ id: entry.id, kind: entryKind === 'mcp' ? 'connector' : 'plugin', pkg: entry.id })}
                            tone={entryKind === 'skill' ? 'skill' : entryKind === 'mcp' ? 'connector' : domain}
                            size="md"
                          />
                        )}
                        pills={(
                          <>
                            <Badge v={entry.official ? 'accent' : 'outline'}>{entry.official ? t('official') : t('community')}</Badge>
                            <Badge v="outline">{t(MARKET_KIND_KEYS[entryKind])}</Badge>
                            <Badge v="outline">{entry.indexTitle ?? t('marketRegistry')}</Badge>
                            {entry.version !== undefined && <span className={`${css.tnum} ${css.caption}`}>{entry.version}</span>}
                          </>
                        )}
                        installed={entry.installed}
                        t={t}
                        onOpen={() => { setPage({ kind: 'plugin', id: entry.id, marketEntry: entry }) }}
                        onInstall={() => {
                          const needsNormalizer = entryKind === 'mcp' || entryKind === 'skill'
                            || (entry.spec !== undefined && /^https:\/\/github\.com\/[^/]+\/[^/]+\/(?:tree|blob)\//i.test(entry.spec))
                          if (needsNormalizer && typeof commands.installExtensionFromSource === 'function') {
                            void run(
                              commands.installExtensionFromSource({
                                source: entry.spec ?? entry.id,
                                name: entry.id,
                                category: domain,
                              }),
                              t('extensionInstalled'),
                            )
                            return
                          }
                          void install(entry.id, entry.spec === undefined ? undefined : { spec: entry.spec })
                        }}
                      />
                    )
                  }
                  const tpl = item.tpl
                  return (
                    <TemplateConnectorCard
                      key={`tpl:${tpl.slug}`}
                      t={t}
                      tpl={tpl}
                      connected={connectedBrands.has(tpl.slug)}
                      onOpen={() => { setPage({ kind: 'plugin', id: tpl.id, template: tpl }) }}
                      onConnect={() => { setDialog({ kind: 'addConnector', template: tpl }) }}
                    />
                  )
                })}
              </DomainShelf>
            )
          })
        )}
      </>
    )
  }

  let body: ReactNode
  if (model.status === 'error') {
    body = <ErrorState title={t('couldNotLoadCustomize')} desc={t('theConnectionToTheWorkspace')} retryLabel={t('retry')} onRetry={() => { commands.reload() }} />
  } else if (model.status === 'loading') {
    body = <ShelfSkeleton label={t('loading')} />
  } else if (view === 'marketplace') {
    body = renderMarketplaceBody()
  } else {
    body = renderInstalledBody()
  }

  const installedPills: readonly { readonly id: InstalledFilter; readonly label: string; readonly count?: number }[] = [
    { id: 'all', label: t('filterAll') },
    { id: 'plugins', label: t('filterPlugins'), count: visiblePlugins.length },
    { id: 'connectors', label: t('filterConnectors'), count: model.connectors.length },
    { id: 'skills', label: t('filterSkills'), count: model.skills.length },
    { id: 'feeds', label: t('filterFeeds') },
  ]

  const marketPills: readonly { readonly id: MarketFilter; readonly label: string }[] = [
    { id: 'all', label: t('filterAll') },
    { id: 'plugins', label: t('filterPlugins') },
    { id: 'connectors', label: t('filterConnectors') },
    { id: 'skills', label: t('filterSkills') },
  ]

  const showDomainBar = model.status === 'ready' && !(view === 'installed' && category === 'feeds')

  return (
    <div className={css.cz} data-customize-page="">
      {page?.kind === 'plugin' && (
        <PluginPage
          t={t}
          model={model}
          item={resolvedPluginPageItem}
          backLabel={t('backToCustomize')}
          onBack={() => { setPage(null) }}
          onEnable={enable}
          onInstall={(id) => {
            if (page.template !== undefined) {
              setDialog({ kind: 'addConnector', template: page.template })
              return
            }
            if (page.marketEntry !== undefined) {
              void install(id, page.marketEntry.spec === undefined ? undefined : { spec: page.marketEntry.spec })
              return
            }
            void install(id)
          }}
          onRemove={(item) => { setDialog({ kind: 'remove', item }) }}
          onReauth={reauth}
          onTestConnector={testConnector}
          onSetAccess={setAccess}
          renderSlot={renderSlot}
          configSlots={configSlots}
          getConfigForm={getConfigForm}
        />
      )}
      {page?.kind === 'skill' && (
        <SkillDetailPage
          t={t}
          model={model}
          skill={resolvedSkillPageItem}
          backLabel={t('backToCustomize')}
          onBack={() => { setPage(null) }}
          onToggle={(id, on) => { void run(commands.setSkillOn(id, on), on ? t('enabled') : t('disabled')) }}
          onEdit={(skill) => { setDialog({ kind: 'skill', skill }) }}
          onDelete={(skill) => { setDialog({ kind: 'delete', skill }) }}
        />
      )}
      {page === null && (
        <div className={css.main} data-page-scroll="" role="region" aria-label={t('customize')}>
          <PageFrame width="wide" className={css.in} style={{ boxSizing: 'border-box' }}>
            <PageHeader title={t('customize')} subtitle={t('managePluginsConnectedAppsAnd')} actions={headerActions} />
            {!model.online && <div className={css.banner} data-v="warning" role="status">{t('youAreOfflineChangesSync')}</div>}
            <div className={css.toolbar}>
              <div className={css.filterPills} role="group" aria-label={t('filters')}>
                {view === 'installed' ? installedPills.map(pill => (
                  <Chip key={pill.id} on={category === pill.id} onClick={() => { setCategory(pill.id) }}>
                    {pill.count === undefined ? pill.label : `${pill.label} · ${pill.count}`}
                  </Chip>
                )) : marketPills.map(pill => (
                  <Chip key={pill.id} on={marketCat === pill.id} onClick={() => { setMarketCat(pill.id) }}>
                    {pill.label}
                  </Chip>
                ))}
              </div>
              {!(view === 'installed' && category === 'feeds') && (
                <div className={css.toolbarTools}>
                  {view === 'installed' && (
                    <Chip on={onlyEnabled} onClick={() => { setOnlyEnabled(v => !v) }}>{t('enabled')}</Chip>
                  )}
                  <div className={css.input}>
                    <I icon={IconSearchOutlineRegular} />
                    <input
                      aria-label={t('search')}
                      placeholder={t('searchCustomize')}
                      value={q}
                      onChange={(event) => { setQ(event.target.value) }}
                    />
                    {q !== '' && (
                      <button type="button" className={css.clear} aria-label={t('clearSearch')} onClick={() => { setQ('') }}>
                        <I icon={IconCloseOutlineRegular} size={14} />
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
            {showDomainBar && (
              <div className={css.domainBar} role="group" aria-label={t('domainFilters')}>
                <Chip on={domainFilter === 'all'} onClick={() => { setDomainFilter('all') }}>
                  {activeDomainCounts.total > 0 ? `${t('cat.all')} · ${activeDomainCounts.total}` : t('cat.all')}
                </Chip>
                {EXTENSION_DOMAIN_CATEGORIES.map((domain) => {
                  const count = activeDomainCounts.byDomain[domain]
                  return (
                    <Chip key={domain} on={domainFilter === domain} onClick={() => { setDomainFilter(domain) }}>
                      {count > 0 ? `${t(DOMAIN_KEYS[domain])} · ${count}` : t(DOMAIN_KEYS[domain])}
                    </Chip>
                  )
                })}
              </div>
            )}
            {body}
          </PageFrame>
        </div>
      )}
      {dialog?.kind === 'internet' && (
        <AddFromInternetDialog
          t={t}
          onClose={() => { setDialog(null) }}
          onInspect={source => commands.inspectExtensionSource(source)}
          onInstall={input => run(commands.installExtensionFromSource(input), t('extensionInstalled'))}
          onOpenInbox={openInbox}
        />
      )}
      {dialog?.kind === 'skill' && (
        <SkillEditor
          t={t}
          model={model}
          skill={dialog.skill}
          onClose={() => { setDialog(null) }}
          onSave={draft => run(commands.saveSkill(draft, dialog.skill), dialog.skill === undefined ? t('skillCreated') : t('skillSaved'))}
          onInspectSource={typeof commands.inspectExtensionSource === 'function' ? source => commands.inspectExtensionSource(source) : undefined}
        />
      )}
      {dialog?.kind === 'marketplace' && (
        <AddMarketplaceDialog
          t={t}
          onClose={() => { setDialog(null) }}
          onRegister={async (input) => {
            if (market?.registerCatalog === undefined) {
              return { ok: false, message: t('marketplaceUnavailable') }
            }
            const res = await market.registerCatalog(input)
            if (res.ok) {
              const display = res.title ?? res.url
              setView('marketplace')
              setMarketRefreshSeq(seq => seq + 1)
              setNotice({
                text: t(res.alreadyRegistered === true ? 'marketplaceAlreadyAdded' : 'marketplaceAdded', { name: display }),
                tone: 'success',
              })
            }
            return res
          }}
        />
      )}
      {dialog?.kind === 'addConnector' && (
        <AddConnectorDialog
          t={t}
          initialTemplate={dialog.template}
          onClose={() => { setDialog(null) }}
          onAdd={(id, options) => install(id, options)}
          onTest={(id, options) => commands.testConnector(id, options)}
        />
      )}
      {dialog?.kind === 'exchange' && (
        <ExchangeDialog
          t={t}
          mode={dialog.mode}
          initial={dialog.initial}
          onClose={() => { setDialog(null) }}
          onImportPlugins={async (ids) => {
            let last: Outcome = { ok: true, value: null }
            for (const id of ids) {
              last = await install(id)
              if (!last.ok) return last
            }
            return last
          }}
          onImportMcpJson={json => run(commands.importMcpServersJson(json), t('mcpServersImported'))}
        />
      )}
      {dialog?.kind === 'delete' && (
        <Confirm
          t={t}
          title={t('deleteSkill', { name: dialog.skill.name[1] })}
          confirm={t('delete')}
          lines={[
            ...dialog.skill.agents.length > 0 ? [t('canNoLongerLoadIt', { names: dialog.skill.agents.map(id => model.agents.find(agent => agent.id === id)?.name ?? id).join(t('list.sep')) })] : [],
            t('runningSessionsOnlyNoticeOn'),
          ]}
          onClose={() => { setDialog(null) }}
          onConfirm={() => {
            const { skill } = dialog
            setDialog(null)
            setPage(null)
            void run(commands.deleteSkill(skill.id), t('skillDeleted'))
          }}
        />
      )}
      {dialog?.kind === 'remove' && (
        <Confirm
          t={t}
          title={t('remove', { name: localizedPluginCopy(dialog.item, t).name })}
          confirm={t('removeAction')}
          lines={[
            t('callsInFlightFinishFirst'),
            ...dialog.item.agents !== undefined && dialog.item.agents.length > 0 ? [t('loseItsTools', { names: dialog.item.agents.map(id => model.agents.find(agent => agent.id === id)?.name ?? id).join(t('list.sep')) })] : [],
          ]}
          onClose={() => { setDialog(null) }}
          onConfirm={() => {
            const { item } = dialog
            setDialog(null)
            setPage(null)
            void run(commands.remove(item.id), t('removed'))
          }}
        />
      )}
      {notice !== null && (() => {
        const actions: { label: string; onClick: () => void }[] = []
        if (notice.undo !== undefined) {
          const undo = notice.undo
          actions.push({ label: t('undo'), onClick: () => { void undo().then((outcome) => { report(outcome, t('undone')) }) } })
        }
        if (notice.openInbox === true && openInbox !== undefined) {
          const draftId = notice.draftId
          actions.push({ label: t('openInboxAction'), onClick: () => { openInbox(draftId) } })
        }
        if (notice.rollback !== undefined) {
          const rollback = notice.rollback
          actions.push({ label: t('rollbackAction'), onClick: () => { void rollback().then((outcome) => { report(outcome, t('rolledBack')) }) } })
        }
        return (
          <Toast
            text={notice.text}
            {...notice.tone === 'danger' ? { icon: <I icon={IconWarningTriangleOutlineRegular} size={14} />, holdMs: 5000 } : { tone: 'success' as const }}
            {...actions.length === 0 ? {} : { actions }}
            onDone={clearNotice(setNotice)}
          />
        )
      })()}
    </div>
  )
}

function clearNotice(setNotice: (next: OutcomeNotice | null) => void): () => void {
  return () => { setNotice(null) }
}
