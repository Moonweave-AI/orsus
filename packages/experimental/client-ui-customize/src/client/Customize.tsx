/* oxlint-disable @stylistic/max-len -- concise JSX rows keep layout readable */
/**
 * The Plugins page: one directory with the tabs Apps, Plugins, and Skills, search, a filter menu, and an Add menu.
 * Every entry opens as its own page under `#/plugins/…`.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, Download, Globe, ListFilter, Plug, Plus, Sparkles, Store, Upload } from 'lucide-react'
import { ErrorBar,
  Button, EmptyState, IconButton, IconWarningTriangleOutlineRegular, SearchField, Tabs, Toast, kit, pluginDisplayName,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { AppView } from '@moonweaveai/orsus-experimental-integrations'
import type { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { ConnectionView } from '@moonweaveai/orsus-experimental-integrations/types'
import type {
  CustomizeController, CustomizeModel, InstallPluginOptions, Outcome, UniversalExtensionInstallInput,
} from './controller.ts'
import { AppsTab } from './directory/AppsTab.tsx'
import { AppMissing, AppPage } from './directory/AppPage.tsx'
import { ConnectDialog, type LocalWechatClient, type McpAppCommands } from './directory/ConnectDialog.tsx'
import { DOMAIN_KEYS } from './directory/domains.ts'
import { McpTab } from './directory/McpTab.tsx'
import {
  appRows, connectorMark, familyKey, FAMILIES, filterRows, isConnectionSignedOut, isConnectionUnreachable, isConnectionVerified,
  NO_FILTER, type AppFilter, type AppRow,
} from './directory/model.ts'
import { Confirm, AddConnectorDialog, ExchangeDialog } from './directory/McpDialogs.tsx'
import { RowsSkeleton } from './directory/parts.tsx'
import { PluginsTab } from './directory/PluginsTab.tsx'
import { failureText } from './directory/failure.ts'
import { connectDesktopChat, desktopChatRequest } from './directory/desktop-chat.ts'
import { formatPluginsHash, parsePluginsHash, type PluginsRoute, type PluginsTab as TabId } from './directory/route.ts'
import { SkillEditor } from './directory/SkillEditor.tsx'
import type { AppsCommands, AppsModel } from './directory/source.ts'
import { DetailBackRow, HeaderShowsWayBack } from './DetailBackRow.tsx'
import { resolveBrandMark } from './BrandAppMark.tsx'
import { WorkspaceLoadError } from './WorkspaceLoadError.tsx'
import {
  AddFromInternetDialog, AddMarketplaceDialog, buildExportedMcpJson,
} from './InternetInstallDialog.tsx'
import { en, zh as zhText, type CustomizeT } from './locales.ts'
import {
  MCP_CONNECTOR_TEMPLATES, matchConnectorBrand, templateToPluginEntity, type McpConnectorTemplate,
} from './mcp-templates.ts'
import { useOutcomeNotice, type OutcomeNotice } from './outcome-notice.ts'
import {
  ConfigSlotMount, localizedPluginCopy, humanizePluginName, PluginPage,
  type ConfigFormGetter, type DetailTab, type PluginConfigRenderSlot,
} from './PluginPage.tsx'
import { SkillDetailPage } from './SkillDetailPage.tsx'
import { SkillsTab } from './SkillsTab.tsx'
import {
  EXTENSION_DOMAIN_CATEGORIES,
  resolveExtensionCategory,
  type ConfigSlotsSnapshot, type CustomizeNavTarget,
  type ExtensionCategory, type ExtensionDomainCategory,
  type MarketClient, type MarketSearchEntry,
  type PluginEntity, type SkillEntity,
} from './types.ts'
import { ViewOnly } from './view-only.ts'
import css from './Customize.module.css'
import dir from './directory/directory.module.css'

const { I, Menu } = kit

type MenuItems = Parameters<typeof Menu>[0]['items']

const isDedicatedFeedItem = (item: PluginEntity): boolean => item.id === 'feeds'

function connectorTestNotice(outcome: Outcome, t: CustomizeT): OutcomeNotice {
  if (!outcome.ok) return { text: t(outcome.key), tone: 'danger' }
  const val = outcome.value
  if (typeof val === 'object' && val !== null && 'ok' in val && val.ok === true && 'tools' in val && Array.isArray(val.tools)) {
    return { text: t('connectorTestOk', { n: val.tools.length }), tone: 'success' }
  }
  return { text: t('connectorTestFailed'), tone: 'danger' }
}

/** Services the registration injects into {@link Customize}. */
export interface CustomizeInjected {
  readonly commands: CustomizeController
  readonly market?: MarketClient | undefined
  readonly getConfigForm?: ConfigFormGetter | undefined
  readonly ensureConfigForms?: (() => Promise<void>) | undefined
  readonly openInbox?: ((draftId?: string) => void) | undefined
  /** Commands of connected apps. */
  readonly apps?: AppsCommands | undefined
  /** Local WeChat desktop database discovery & onboarding client (`remote.messages`). */
  readonly localWechat?: LocalWechatClient | undefined
  /** Open a new session with the text in the message box. */
  readonly openSession?: ((title: string, text: string) => void) | undefined
  /** Open the automation editor with a trigger of a connection. */
  readonly openAutomationEditor?: ((connection: string, trigger: string) => void) | undefined
  /** Name the open entry in the header path; `null` on a list. */
  readonly setCrumb?: ((name: string | null, back: () => void) => void) | undefined
}

/** Props of the page; hooks are bound by the slot renderer. */
export interface CustomizeProps extends CustomizeInjected {
  readonly t: CustomizeT
  readonly useModel: SnapshotSelectorHook<CustomizeModel>
  readonly useIntegrations?: SnapshotSelectorHook<AppsModel> | undefined
  readonly useNav?: SnapshotSelectorHook<CustomizeNavTarget> | undefined
  readonly useConfigSlots?: SnapshotSelectorHook<ConfigSlotsSnapshot> | undefined
  readonly renderSlot?: PluginConfigRenderSlot | undefined
}

type Dlg =
  | { readonly kind: 'internet' }
  | { readonly kind: 'marketplace' }
  | { readonly kind: 'skill'; readonly skill?: SkillEntity }
  | { readonly kind: 'remove'; readonly item: PluginEntity }
  | { readonly kind: 'disconnect'; readonly connection: ConnectionView }
  | { readonly kind: 'builds'; readonly packages: readonly string[]; readonly retry: () => void }
  | { readonly kind: 'delete'; readonly skill: SkillEntity }
  | { readonly kind: 'addConnector'; readonly template?: McpConnectorTemplate }
  | {
    readonly kind: 'connect'
    readonly app?: AppView | undefined
    readonly mcpTemplate?: McpConnectorTemplate | undefined
    readonly fallbackName?: string | undefined
    readonly fallbackMcpId?: string | undefined
    readonly mark?: string | undefined
    readonly existing?: ConnectionView | undefined
  }
  | { readonly kind: 'exchange'; readonly mode: 'export-plugins' | 'import-plugins' | 'export-mcp' | 'import-mcp'; readonly initial: string }

/** Choices of the filter menu of the Plugins and Skills tabs. */
interface ExtensionFilter {
  readonly category: ExtensionCategory
  readonly source: 'all' | 'official' | 'community'
  /** What a marketplace result installs. */
  readonly kind: 'all' | 'plugin' | 'mcp' | 'skill'
  readonly scope: 'all' | SkillEntity['scope']
  readonly enabled: boolean
  readonly hideInstalled: boolean
}

const NO_EXTENSION_FILTER: ExtensionFilter = { category: 'all', source: 'all', kind: 'all', scope: 'all', enabled: false, hideInstalled: false }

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
    tags: [...new Set([...(entry.keywords ?? []), ...(entry.metadata?.keywords ?? []), ...(entry.metadata?.labels ?? [])])],
    name: copy.name,
    desc: copy.desc,
    tier: entry.official ? 'official' : 'workspace',
    installed: entry.installed,
    on: entry.installed,
    ...(entry.version === undefined ? {} : { version: entry.version }),
    agents: [],
  }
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
    window.dispatchEvent(new CustomEvent('orsus:feed-query-sync', { detail: { query: searchQuery, submit: false } }))
  }, [searchQuery])

  if (renderSlot === undefined || !configSlots.itemIds.includes('feed')) {
    return <EmptyState illustration="signals" title={t('channelsFeeds')} body={t('channel.feedUnavailable')} />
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

const EMPTY_NAV: CustomizeNavTarget = { seq: 0 }
const EMPTY_SLOTS: ConfigSlotsSnapshot = { itemIds: [], bundleKeys: [], rowKeys: [], activationKeys: [] }
const NO_APPS: AppsModel = { status: 'absent' }

/** Persisted list scroll, search, and filter state per CustomizeController so returning from any detail page restores them. */
interface PersistedListState {
  readonly scroll: Partial<Record<TabId, number>>
  readonly queries: Partial<Record<TabId, string>>
  readonly appFilter: AppFilter
  readonly filter: ExtensionFilter
}

const LIST_STATE = new WeakMap<CustomizeController, PersistedListState>()

/** Last navigation request a page applied, so that returning to the page does not repeat it. */
const CONSUMED = new WeakMap<CustomizeController, number>()

const START: PluginsRoute = { tab: 'apps' }

/** Follow the address: every `#/plugins…` or old `#/customize…` address names a place on this page. */
function useRoute(): readonly [PluginsRoute, (route: PluginsRoute) => void] {
  const [route, setRoute] = useState<PluginsRoute>(() => parsePluginsHash(window.location.hash) ?? START)
  useEffect(() => {
    const apply = (): void => {
      const next = parsePluginsHash(window.location.hash)
      if (next === undefined) return
      setRoute(next)
      if (window.location.hash.startsWith('#/customize')) {
        window.history.replaceState(window.history.state, '', formatPluginsHash(next))
      }
    }
    apply()
    window.addEventListener('hashchange', apply)
    window.addEventListener('popstate', apply)
    return () => {
      window.removeEventListener('hashchange', apply)
      window.removeEventListener('popstate', apply)
    }
  }, [])
  const navigate = useCallback((next: PluginsRoute): void => {
    setRoute(next)
    window.history.pushState(null, '', formatPluginsHash(next))
  }, [])
  return [route, navigate]
}

/**
 * The Plugins page: a list with three tabs, or the page of one app, MCP server, plugin, or skill.
 * @param props - copy, reactive hooks, slot renderer, optional marketplace and apps commands, and navigation.
 * @returns the page.
 */
export function Customize(props: CustomizeProps): ReactNode {
  const {
    t, useModel, useIntegrations, useNav, useConfigSlots, renderSlot, market, getConfigForm, openInbox, commands, apps,
  } = props
  const zh = t('locale.code') === 'zh'
  const model = useModel(state => state)
  const connected = useIntegrations === undefined ? NO_APPS : useIntegrations(state => state)
  const nav = useNav === undefined ? EMPTY_NAV : useNav(state => state)
  const configSlots = useConfigSlots === undefined ? EMPTY_SLOTS : useConfigSlots(state => state)
  const [route, navigate] = useRoute()
  const [queries, setQueries] = useState<Partial<Record<TabId, string>>>(() => LIST_STATE.get(commands)?.queries ?? {})
  const [appFilter, setAppFilter] = useState<AppFilter>(() => LIST_STATE.get(commands)?.appFilter ?? NO_FILTER)
  useEffect(() => {
    if (route.purpose !== undefined) setAppFilter({ ...NO_FILTER, purpose: route.purpose })
  }, [route])
  const [filter, setFilter] = useState<ExtensionFilter>(() => LIST_STATE.get(commands)?.filter ?? NO_EXTENSION_FILTER)
  const [marketEntries, setMarketEntries] = useState<readonly MarketSearchEntry[]>([])
  const [marketState, setMarketState] = useState<'idle' | 'loading' | 'error'>('idle')
  const [marketRefreshSeq, setMarketRefreshSeq] = useState(0)
  /** Marketplace result whose page is open and that the workspace does not list yet. */
  const [opened, setOpened] = useState<MarketSearchEntry | undefined>(undefined)
  const [detailTab, setDetailTab] = useState<DetailTab | undefined>(undefined)
  /** Plugin just switched on from a list, until its first-use guidance is dismissed. */
  const [activation, setActivation] = useState<string | null>(null)
  const [dialog, setDialog] = useState<Dlg | null>(null)
  const { notice, setNotice, report, run } = useOutcomeNotice(t)
  const desktopRequests = useRef(new Set<string>())
  const scroller = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const searchBox = useRef<HTMLDivElement>(null)

  const { tab } = route
  const q = queries[tab] ?? ''
  const setQ = (value: string): void => { setQueries(current => ({ ...current, [tab]: value })) }
  const listing = route.id === undefined

  useEffect(() => {
    const prev = LIST_STATE.get(commands)
    LIST_STATE.set(commands, {
      scroll: prev?.scroll ?? {},
      queries,
      appFilter,
      filter,
    })
  }, [commands, queries, appFilter, filter])

  useEffect(() => { void apps?.reload() }, [apps])

  useEffect(() => {
    if (nav.seq === 0 || CONSUMED.get(commands) === nav.seq) return
    CONSUMED.set(commands, nav.seq)
    if (nav.bundle !== undefined) navigate({ tab: 'plugins', id: nav.bundle })
    else if (nav.tab === 'channels') navigate({ tab: 'plugins', id: 'feeds' })
    else if (nav.tab === 'connectors') navigate({ tab: 'apps' })
    else if (nav.tab === 'skills') navigate({ tab: 'skills' })
    else if (nav.tab !== undefined) navigate({ tab: 'plugins' })
  }, [nav.seq, nav.tab, nav.bundle, navigate, commands])

  useEffect(() => {
    if (tab !== 'plugins' || market === undefined) {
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
  }, [tab, market, q, marketRefreshSeq])

  useLayoutEffect(() => {
    if (listing) {
      if (scroller.current !== null) {
        scroller.current.scrollTop = LIST_STATE.get(commands)?.scroll[tab] ?? 0
      }
      return
    }
    const detailScroller = rootRef.current?.querySelector<HTMLElement>('[data-page-scroll]')
    if (detailScroller !== null && detailScroller !== undefined) {
      detailScroller.scrollTop = 0
    }
  }, [listing, tab, route.id, commands, model.status, connected.status])

  // `/` moves to the search box from anywhere on the list that does not take text itself.
  useEffect(() => {
    if (!listing || dialog !== null) return
    const focusSearch = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement
      if (event.key !== '/' || event.metaKey || event.ctrlKey || target.closest('input, textarea, [contenteditable="true"]') !== null) return
      const input = searchBox.current?.querySelector('input')
      if (input === undefined || input === null) return
      event.preventDefault()
      input.focus()
    }
    window.addEventListener('keydown', focusSearch)
    return () => { window.removeEventListener('keydown', focusSearch) }
  }, [listing, dialog])

  /** Items whose switch change is running; another click on the same switch is ignored until it answers. */
  const switching = useRef(new Set<string>())
  const flip = (key: string, on: boolean, change: () => Promise<Outcome>): void => {
    if (switching.current.has(key)) return
    switching.current.add(key)
    void run(change(), on ? t('enabled') : t('disabled')).finally(() => { switching.current.delete(key) })
  }
  const enable = (id: string, on: boolean): void => { flip(id, on, () => commands.setEnabled(id, on)) }
  const enableSkill = (id: string, on: boolean): void => { flip(`skill:${id}`, on, () => commands.setSkillOn(id, on)) }
  const enableFromList = (id: string, on: boolean): void => {
    // An ignored click leaves the first-use guidance of the running change in place.
    if (!switching.current.has(id)) setActivation(on ? id : null)
    enable(id, on)
  }
  /** Report an install; when install scripts wait for permission, ask for it and repeat the install with it. */
  const reportInstall = async (work: Promise<Outcome>, done: string, retry: (approvedBuilds: readonly string[]) => void): Promise<Outcome> => {
    const outcome = await run(work, done)
    if (!outcome.ok && outcome.pendingBuilds !== undefined) {
      const packages = outcome.pendingBuilds
      setNotice(null)
      setDialog({ kind: 'builds', packages, retry: () => { retry(packages) } })
    }
    return outcome
  }
  const install = (id: string, options?: InstallPluginOptions): Promise<Outcome> => reportInstall(
    options === undefined ? commands.install(id) : commands.install(id, options),
    t('installed'),
    (approvedBuilds) => { void install(id, { ...options, approvedBuilds }) },
  )
  const installFromSource = (input: UniversalExtensionInstallInput): Promise<Outcome> => reportInstall(
    commands.installExtensionFromSource(input),
    t('extensionInstalled'),
    (approvedBuilds) => { void installFromSource({ ...input, approvedBuilds }) },
  )
  const installEntry = (entry: MarketSearchEntry): void => {
    const kind = entry.kind ?? 'plugin'
    const needsNormalizer = kind === 'mcp' || kind === 'skill'
      || (entry.spec !== undefined && /^https:\/\/github\.com\/[^/]+\/[^/]+\/(?:tree|blob)\//i.test(entry.spec))
    if (needsNormalizer) {
      void installFromSource({ source: entry.spec ?? entry.id, name: entry.id, category: domainOfMarketEntry(entry) })
      return
    }
    void install(entry.id, entry.spec === undefined ? undefined : { spec: entry.spec })
  }
  const reauth = (id: string): void => { void run(commands.reauth(id), t('connected')) }
  const testConnector = (id: string): void => {
    setNotice(null)
    void commands.testConnector(id).then((outcome) => { setNotice(connectorTestNotice(outcome, t)) })
  }

  const data = connected.data
  const rows = useMemo(() => appRows({
    directory: data,
    connectors: model.connectors,
    templates: MCP_CONNECTOR_TEMPLATES,
    brandOf: matchConnectorBrand,
    templateText: template => ({ en: en[template.descKey], zh: zhText[template.descKey] }),
    zh,
  }), [data, model.connectors, t, zh])

  // Plugin and skill lists of the two other tabs.
  const inFilter = (domain: ExtensionDomainCategory): boolean => filter.category === 'all' || filter.category === domain
  const pluginMatches = (item: PluginEntity): boolean => {
    const copy = localizedPluginCopy(item, t)
    const domain = domainOfPlugin(item)
    return inFilter(domain) && matchesWithTaxonomy(q, [copy.name, copy.desc, item.name, item.desc, item.pkg], domain, item.tags, t)
  }
  const sourceMatches = (official: boolean): boolean => filter.source === 'all' || (filter.source === 'official') === official
  const listed = model.plugins.filter(item => item.group !== 'runtime' && !isDedicatedFeedItem(item))
  const isBuiltIn = (item: PluginEntity): boolean => item.tier === 'core' || item.readOnly === true
  const installed = listed.filter(item => item.installed && !isBuiltIn(item) && (!filter.enabled || item.on)
    && sourceMatches(item.tier !== 'workspace') && pluginMatches(item))
  const builtIn = listed.filter(item => item.installed && isBuiltIn(item) && filter.source !== 'community' && pluginMatches(item))
  const bundles = filter.enabled ? [] : model.plugins.filter(item => item.group === 'bundle' && !item.installed
    && sourceMatches(item.tier !== 'workspace') && pluginMatches(item))
  const knownBundleIds = new Set(model.plugins.filter(item => item.group === 'bundle')
    .flatMap(item => item.pkg !== undefined && item.pkg !== '' ? [item.id as string, item.pkg] : [item.id as string]))
  const marketRows = marketEntries.filter((entry) => {
    if (filter.enabled || knownBundleIds.has(entry.id) || (filter.hideInstalled && entry.installed)
      || !sourceMatches(entry.official) || (filter.kind !== 'all' && (entry.kind ?? 'plugin') !== filter.kind)) return false
    const copy = marketCopy(entry, t)
    const domain = domainOfMarketEntry(entry)
    return inFilter(domain) && matchesWithTaxonomy(q, [copy.name, copy.desc, entry.name, entry.desc, entry.id], domain, entry.keywords, t)
  }).map(entry => ({ entry, ...marketCopy(entry, t) }))
  const includePlugins = filter.kind === 'all' || filter.kind === 'plugin'
  const includeInstalled = includePlugins && !filter.hideInstalled
  const feeds = includeInstalled && sourceMatches(true) && renderSlot !== undefined && configSlots.itemIds.includes('feed') && inFilter('communication')
    && matchesWithTaxonomy(q, [t('filterFeeds'), t('channelsFeeds'), t('feedsSummaryDesc')], 'communication', ['feeds', 'rss'], t)
  const skills = model.skills.filter((skill) => {
    if (filter.scope !== 'all' && skill.scope !== filter.scope) return false
    if (filter.enabled && !skill.on) return false
    const domain = domainOfSkill(skill)
    return inFilter(domain) && matchesWithTaxonomy(q, [skill.name[1], skill.desc[1], skill.name[0], skill.desc[0]], domain, skill.tags, t)
  })

  const visiblePlugins = listed.filter(item => item.installed)
  const guided = listing && dialog === null && activation !== null && configSlots.activationKeys.includes(activation)
    ? visiblePlugins.find(item => item.id === activation && item.on)
    : undefined

  const mcpAppCommands = useMemo<McpAppCommands>(() => ({
    install: (id, options) => install(id, options),
    testConnector: async (id, options) => {
      const outcome = await (options === undefined ? commands.testConnector(id) : commands.testConnector(id, options))
      setNotice(connectorTestNotice(outcome, t))
      return outcome
    },
    setEnabled: (id, on) => run(commands.setEnabled(id, on), on ? t('enabled') : t('disabled')),
    remove: id => run(commands.remove(id), t('removed')),
    reauth: id => run(commands.reauth(id), t('connected')),
    setAccess: (agent, plugin, level) => run(commands.setAccess(agent, plugin, level), t('updated')),
  }), [commands, run, setNotice, t])

  const { ensureConfigForms } = props
  const enableLocalMessages = useMemo<(() => Promise<boolean>) | undefined>(() => {
    if (getConfigForm === undefined) return undefined
    return async () => {
      await ensureConfigForms?.()
      const formRef = getConfigForm('messages')
      const snap = formRef?.getSnapshot()
      if (formRef !== undefined && snap?.status === 'ready' && snap.writable && snap.value?.['runtimeEnabled'] === false) {
        const saved = await formRef.set('runtimeEnabled', true)
        if (!saved) return false
      }
      await apps?.reload().catch(() => undefined)
      return true
    }
  }, [apps, ensureConfigForms, getConfigForm])

  // The entry an address names.
  const isAppLikeTab = tab === 'apps' || tab === 'mcp'
  const matchedAppRow = isAppLikeTab && route.id !== undefined
    ? rows.find(row => row.id === route.id || row.servers?.some(server => server.id === route.id))
    : undefined
  const appView = isAppLikeTab && route.id !== undefined
    ? (matchedAppRow?.app ?? data?.apps.find(app => app.id === route.id))
    : undefined
  const appTemplate = isAppLikeTab && route.id !== undefined
    ? (matchedAppRow?.template
      ?? MCP_CONNECTOR_TEMPLATES.find(item => item.id === route.id || item.slug === matchConnectorBrand(route.id ?? '')))
    : undefined
  const appConnectors = useMemo<readonly PluginEntity[]>(() => {
    if (!isAppLikeTab || route.id === undefined) return []
    const list: PluginEntity[] = []
    const pushUnique = (item: PluginEntity | undefined): void => {
      if (item !== undefined && !list.some(existing => existing.id === item.id)) list.push(item)
    }
    pushUnique(matchedAppRow?.connector)
    for (const srv of matchedAppRow?.servers ?? []) pushUnique(srv.connector)
    const direct = model.connectors.find(item => item.id === route.id)
    pushUnique(direct)
    if (appTemplate !== undefined) {
      for (const item of model.connectors) {
        if (matchConnectorBrand(item.id) === appTemplate.slug || matchConnectorBrand(item.name) === appTemplate.slug) {
          pushUnique(item)
        }
      }
    }
    return list
  }, [appTemplate, isAppLikeTab, matchedAppRow, model.connectors, route.id])

  const template = isAppLikeTab && route.id !== undefined && appView === undefined
    ? MCP_CONNECTOR_TEMPLATES.find(item => item.id === route.id) : undefined
  const marketEntry = opened !== undefined && opened.id === route.id ? opened : marketEntries.find(entry => entry.id === route.id)
  const pluginItem = tab !== 'skills' && route.id !== undefined && appView === undefined
    ? [...model.plugins, ...model.connectors].find(item => item.id === route.id)
      ?? (template !== undefined ? templateToPluginEntity(template, t) : undefined)
      ?? (marketEntry !== undefined ? marketEntryToEntity(marketEntry, t) : undefined)
    : undefined
  const skillItem = tab === 'skills' && route.id !== undefined ? model.skills.find(skill => skill.id === route.id) : undefined
  const entryName = appView?.name
    ?? matchedAppRow?.name
    ?? appTemplate?.name
    ?? (pluginItem === undefined ? undefined : localizedPluginCopy(pluginItem, t).name)
    ?? (skillItem === undefined ? undefined : zh ? (skillItem.name[0] || skillItem.name[1]) : (skillItem.name[1] || skillItem.name[0]))
    ?? (route.id === 'feeds' ? t('channelsFeeds') : undefined)

  const back = useCallback(() => { navigate({ tab }) }, [navigate, tab])
  const { setCrumb } = props
  useEffect(() => { setCrumb?.(entryName ?? null, back) }, [setCrumb, entryName, back])

  const saveScroll = (scrollTop: number): void => {
    const prev = LIST_STATE.get(commands)
    LIST_STATE.set(commands, {
      scroll: { ...(prev?.scroll ?? {}), [tab]: scrollTop },
      queries: prev?.queries ?? queries,
      appFilter: prev?.appFilter ?? appFilter,
      filter: prev?.filter ?? filter,
    })
  }

  const open = (next: PluginsRoute): void => {
    if (listing && scroller.current !== null) saveScroll(scroller.current.scrollTop)
    setDetailTab(undefined)
    navigate(next)
  }

  const openUnifiedConnect = (params: {
    readonly app?: AppView | undefined
    readonly mcpTemplate?: McpConnectorTemplate | undefined
    readonly fallbackName?: string | undefined
    readonly fallbackMcpId?: string | undefined
    readonly mark?: string | undefined
    readonly existing?: ConnectionView | undefined
  }, manual = false): void => {
    const input = !manual && !params.existing ? desktopChatRequest(params.app) : undefined
    if (input && apps && !data?.connections.some(row => row.app === input.app)) {
      const pending = desktopRequests.current
      if (pending.has(input.app)) return
      pending.add(input.app)
      void connectDesktopChat(apps, input).then((answer) => {
        if (!answer.ok) setNotice({ text: failureText(t, answer), tone: 'danger' })
        else if (answer.value.notice) setNotice({ text: t(answer.value.notice), tone: 'danger' })
        else setNotice({ text: t('connect.connectedAs', { account: answer.value.connection.account }), tone: 'success' })
      }).finally(() => { pending.delete(input.app) })
      return
    }
    setDialog({ kind: 'connect', ...params })
  }

  const connectRow = (row: AppRow): void => {
    const tpl = row.template ?? MCP_CONNECTOR_TEMPLATES.find(item => item.slug === matchConnectorBrand(row.id))
    if (row.app !== undefined || tpl !== undefined || row.connector !== undefined) {
      openUnifiedConnect({
        app: row.app,
        mcpTemplate: tpl,
        fallbackName: row.name,
        fallbackMcpId: row.id.startsWith('mcp:') ? row.id : undefined,
        mark: row.mark,
      })
    } else {
      void install(row.id)
    }
  }

  const addMenuItems: MenuItems = [
    { id: 'add-internet', label: t('addFromInternetAction'), icon: Globe, onSelect: () => { setDialog({ kind: 'internet' }) } },
    { id: 'add-connector', label: t('addMcpConnector'), icon: Plug, onSelect: () => { setDialog({ kind: 'addConnector' }) } },
    { id: 'add-skill', label: t('addSkillAction'), icon: Sparkles, onSelect: () => { setDialog({ kind: 'skill' }) } },
    { id: 'add-marketplace', label: t('addMarketplaceAction'), icon: Store, onSelect: () => { setDialog({ kind: 'marketplace' }) } },
    { type: 'sep' },
    { id: 'export-plugins', label: t('exportPluginSet'), icon: Download, onSelect: () => { setDialog({ kind: 'exchange', mode: 'export-plugins', initial: JSON.stringify(visiblePlugins.filter(p => p.tier !== 'core').map(p => p.id), null, 2) }) } },
    { id: 'import-plugins', label: t('importPluginSet'), icon: Upload, onSelect: () => { setDialog({ kind: 'exchange', mode: 'import-plugins', initial: '' }) } },
    { id: 'export-mcp', label: t('exportMcpJson'), icon: Download, onSelect: () => { setDialog({ kind: 'exchange', mode: 'export-mcp', initial: buildExportedMcpJson(model.connectors) }) } },
    { id: 'import-mcp', label: t('importMcpJson'), icon: Upload, onSelect: () => { setDialog({ kind: 'exchange', mode: 'import-mcp', initial: '' }) } },
  ]

  const choices = <V extends string>(id: string, label: string, values: readonly (readonly [V, string])[], current: V | undefined, pick: (value: V | undefined) => void): MenuItems[number] => ({
    type: 'submenu',
    id,
    label,
    items: values.map(([value, text]) => ({
      id: `${id}-${value}`, label: text, checked: current === value, role: 'menuitemradio', onSelect: () => { pick(current === value ? undefined : value) },
    })),
  })
  const categoryChoice = choices('category', t('category'), EXTENSION_DOMAIN_CATEGORIES.map(domain => [domain, t(DOMAIN_KEYS[domain])] as const),
    filter.category === 'all' ? undefined : filter.category, (category) => { setFilter(current => ({ ...current, category: category ?? 'all' })) })
  const enabledChoice: MenuItems[number] = {
    id: 'enabled', label: t('enabled'), checked: filter.enabled, onSelect: () => { setFilter(current => ({ ...current, enabled: !current.enabled })) },
  }
  const filterItems: MenuItems = tab === 'apps'
    ? [
      choices('family', t('dir.filter.family'), FAMILIES.map(family => [family, t(familyKey(family))] as const), appFilter.family,
        (family) => { setAppFilter(current => ({ ...current, family })) }),
      choices('cost', t('dir.filter.cost'), [['free', t('cost.free')], ['own-account', t('cost.own-account')], ['metered', t('cost.metered')]] as const, appFilter.cost,
        (cost) => { setAppFilter(current => ({ ...current, cost })) }),
      choices('state', t('dir.filter.state'), [['connected', t('dir.group.connected')], ['none', t('dir.filter.notConnected')], ['attention', t('dir.filter.attention')]] as const, appFilter.state,
        (state) => { setAppFilter(current => ({ ...current, state })) }),
      { type: 'sep' },
      { id: 'unconnectable', label: t('dir.group.unconnectable'), checked: appFilter.unconnectable, onSelect: () => { setAppFilter(current => ({ ...current, unconnectable: !current.unconnectable })) } },
    ]
    : tab === 'mcp'
      ? [
        choices('state', t('dir.filter.state'), [['connected', t('dir.group.connected')], ['none', t('dir.filter.notConnected')], ['attention', t('dir.filter.attention')]] as const, appFilter.state,
          (state) => { setAppFilter(current => ({ ...current, state })) }),
      ]
      : tab === 'plugins'
        ? [
          categoryChoice,
          choices('source', t('dir.filter.source'), [['official', t('official')], ['community', t('community')]] as const,
            filter.source === 'all' ? undefined : filter.source, (source) => { setFilter(current => ({ ...current, source: source ?? 'all' })) }),
          choices('kind', t('dir.filter.kind'), [['plugin', t('dir.tab.plugins')], ['mcp', t('dir.mcpServer')], ['skill', t('dir.tab.skills')]] as const,
            filter.kind === 'all' ? undefined : filter.kind, (kind) => { setFilter(current => ({ ...current, kind: kind ?? 'all' })) }),
          { type: 'sep' },
          enabledChoice,
          { id: 'hide-installed', label: t('hideInstalled'), checked: filter.hideInstalled, onSelect: () => { setFilter(current => ({ ...current, hideInstalled: !current.hideInstalled })) } },
        ]
        : [
          categoryChoice,
          choices('scope', t('scope'), [['space', t('space')], ['personal', t('personal')], ['plugin', t('plugin')]] as const,
            filter.scope === 'all' ? undefined : filter.scope, (scope) => { setFilter(current => ({ ...current, scope: scope ?? 'all' })) }),
          { type: 'sep' },
          enabledChoice,
        ]
  const filtering = tab === 'apps'
    ? appFilter.purpose !== undefined || appFilter.family !== undefined || appFilter.cost !== undefined || appFilter.state !== undefined || appFilter.unconnectable
    : tab === 'mcp'
      ? appFilter.state !== undefined
      : Object.entries(filter).some(([key, value]) => value !== NO_EXTENSION_FILTER[key as keyof ExtensionFilter])
  const clear = (): void => {
    setQ('')
    if (tab === 'apps' || tab === 'mcp') setAppFilter(NO_FILTER)
    else setFilter(NO_EXTENSION_FILTER)
  }
  const searchLabel = tab === 'apps'
    ? t('dir.searchApps', { n: filterRows(rows, appFilter).length })
    : tab === 'mcp'
      ? t('dir.searchMcp')
      : t(tab === 'plugins' ? 'dir.searchPlugins' : 'dir.searchSkills')

  const toolbar = (
    <div className={dir.head}>
      <Tabs
        ariaLabel={t('customize')}
        value={tab}
        onChange={(next) => { open({ tab: next as TabId }) }}
        tabs={[
          { id: 'apps', label: t('dir.tab.apps') },
          { id: 'mcp', label: t('dir.tab.mcp') },
          { id: 'plugins', label: t('dir.tab.plugins') },
          { id: 'skills', label: t('dir.tab.skills') },
        ]}
      />
      <span className={dir.spacer} />
      <div ref={searchBox} className={dir.search}>
        <SearchField value={q} onChange={setQ} ariaLabel={t('search')} placeholder={searchLabel} clearLabel={t('clearSearch')} />
      </div>
      <Menu
        align="end"
        items={filterItems}
        trigger={trigger => (
          <IconButton ref={trigger.ref} icon={ListFilter} label={t('filters')} pressed={filtering} aria-expanded={trigger['aria-expanded']} onClick={() => { trigger.onClick() }} />
        )}
      />
      {model.viewer !== true && (
        <Menu
          align="end"
          width={280}
          items={addMenuItems}
          extra={tab !== 'plugins' || renderSlot === undefined ? undefined : close => renderSlot('plugins.add.actions', { onDismiss: close })}
          trigger={trigger => (
            <Button {...trigger} variant="primary" size="md" icon={<Plus size={14} />}>
              {t('addAction')}<ChevronDown size={14} aria-hidden="true" />
            </Button>
          )}
        />
      )}
    </div>
  )

  let body: ReactNode
  if (model.status === 'error') {
    body = <WorkspaceLoadError t={t} onRetry={() => { commands.reload() }} />
  } else if (model.status === 'loading' || (tab === 'apps' && connected.status === 'loading')) {
    body = <RowsSkeleton label={t('loading')} />
  } else if (tab === 'apps') {
    body = (
      <>
        {connected.failure !== undefined && (
          <ErrorBar>
            {t('dir.appsFailed', { reason: failureText(t, connected.failure) })}
            <Button size="sm" variant="secondary" onClick={() => { void apps?.reload() }}>{t('retry')}</Button>
          </ErrorBar>
        )}
        <AppsTab
          t={t}
          rows={rows}
          query={q}
          filter={appFilter}
          freeOnly={data?.settings.freeOnly ?? true}
          onFilter={setAppFilter}
          onClear={clear}
          onOpen={(row) => { open({ tab: 'apps', id: row.id }) }}
          onConnect={connectRow}
          onSignIn={(row) => {
            const existing = row.connections.find(isConnectionSignedOut)
            if (row.app !== undefined && existing !== undefined) {
              openUnifiedConnect({ app: row.app, mcpTemplate: row.template, mark: row.mark, existing })
            } else {
              reauth(row.id)
            }
          }}
          onCheck={(row) => {
            const target = row.connections.find(isConnectionUnreachable)
              ?? row.connections.find(conn => !isConnectionVerified(conn))
              ?? row.connections[0]
            if (target !== undefined && apps !== undefined) {
              void apps.check(target.id).then((answer) => {
                if (answer.ok) setNotice({ text: t('connected'), tone: 'success' })
                else setNotice({ text: failureText(t, answer), tone: 'danger' })
              })
            } else {
              reauth(row.id)
            }
          }}
          onToggle={(row, on) => { enable(row.id, on) }}
          onRemove={(row) => { if (row.connector !== undefined) setDialog({ kind: 'remove', item: row.connector }) }}
          onDisconnect={apps === undefined ? undefined : (connection) => { setDialog({ kind: 'disconnect', connection }) }}
        />
      </>
    )
  } else if (tab === 'mcp') {
    body = (
      <McpTab
        t={t}
        connectors={model.connectors}
        templates={MCP_CONNECTOR_TEMPLATES}
        query={q}
        stateFilter={appFilter.state}
        onOpenServer={(connector) => { open({ tab: 'mcp', id: connector.id }) }}
        onOpenTemplate={(tpl) => { open({ tab: 'mcp', id: tpl.id }) }}
        onConnectTemplate={(tpl) => {
          const matchingApp = data?.apps.find(item => item.id === tpl.slug)
          openUnifiedConnect({
            app: matchingApp,
            mcpTemplate: tpl,
            fallbackName: tpl.name,
            fallbackMcpId: tpl.id,
            mark: connectorMark(tpl.slug),
          })
        }}
        onAddCustom={() => { setDialog({ kind: 'addConnector' }) }}
        onTest={testConnector}
        onReauth={reauth}
        onToggle={enable}
        onRemove={(item) => { setDialog({ kind: 'remove', item }) }}
        onClear={clear}
      />
    )
  } else if (tab === 'plugins') {
    body = (
      <PluginsTab
        t={t}
        installed={includeInstalled ? installed : []}
        bundles={includePlugins ? bundles : []}
        market={marketRows}
        marketState={marketState}
        builtIn={includeInstalled ? builtIn : []}
        feeds={feeds}
        query={q}
        filtered={filtering || q !== ''}
        onOpen={(id, entry) => { setOpened(entry); open({ tab: 'plugins', id }) }}
        onEnable={enableFromList}
        onRemove={(item) => { setDialog({ kind: 'remove', item }) }}
        onInstall={(id) => { void install(id) }}
        onInstallEntry={installEntry}
        onClear={clear}
      />
    )
  } else {
    body = (
      <>
        {renderSlot !== undefined && renderSlot('skills.folders', {})}
        <SkillsTab
          t={t}
          skills={skills}
          any={model.skills.length > 0}
          query={q}
          onOpen={(id) => { open({ tab: 'skills', id }) }}
          onToggle={enableSkill}
          onCreate={() => { setDialog({ kind: 'skill' }) }}
          onClear={clear}
        />
      </>
    )
  }

  const column = (content: ReactNode, label: string): ReactNode => (
    <div key={`detail:${tab}:${route.id}`} className={css.main} data-page-scroll="" role="region" aria-label={label}>
      <kit.PageFrame width="wide" className={css.in}>{content}</kit.PageFrame>
    </div>
  )

  let page: ReactNode
  if (listing) {
    page = (
      <div
        key={tab}
        ref={scroller}
        className={css.main}
        data-page-scroll=""
        role="region"
        aria-label={t('customize')}
        onScroll={(event) => { saveScroll(event.currentTarget.scrollTop) }}
      >
        <div className={dir.col}>
          <h1 className={css.srOnly}>{t('customize')}</h1>
          {!model.online && model.status !== 'error' && (
            <ErrorBar tone="warning">
              <span className={css.grow}>{t('dir.offlineNotice')}</span>
              <Button size="xs" variant="secondary" onClick={() => { commands.reload(); void apps?.reload() }}>{t('retry')}</Button>
            </ErrorBar>
          )}
          {model.viewer === true && <div className={css.banner} data-v="warning" role="status">{t('reason.act.viewer')}</div>}
          {toolbar}
          {body}
        </div>
      </div>
    )
  } else if (isAppLikeTab && (appView !== undefined || appTemplate !== undefined || appConnectors.length > 0)) {
    const entry = appView === undefined ? undefined : data?.catalogue.find(item => item.app === appView.id)
    const routeId = route.id ?? ''
    const resolvedName = appView?.name ?? matchedAppRow?.name ?? appTemplate?.name ?? appConnectors[0]?.name ?? (routeId === '' ? '' : pluginDisplayName(routeId))
    const resolvedMark = resolveBrandMark(
      routeId,
      appView?.mark
        ?? entry?.mark
        ?? matchedAppRow?.mark
        ?? connectorMark(appTemplate?.slug ?? matchConnectorBrand(routeId)),
    )
    page = column(
      <>
        <DetailBackRow label={t('backToCustomize')} onBack={back} />
        <AppPage
          key={appView?.id ?? route.id}
          t={t}
          app={appView}
          mcpTemplate={appTemplate}
          mcpConnectors={appConnectors}
          fallbackName={resolvedName}
          fallbackSummary={matchedAppRow?.summary ?? appConnectors[0]?.desc}
          mark={resolvedMark}
          entry={entry}
          connections={appView === undefined ? [] : (data?.connections ?? []).filter(item => item.app === appView.id)}
          allConnections={data?.connections ?? []}
          agents={model.agents}
          people={model.people}
          freeOnly={data?.settings.freeOnly ?? true}
          commands={apps}
          mcpCommands={mcpAppCommands}
          onHookSecret={renew => commands.createWebhookSecret(renew)}
          onTry={(text) => { props.openSession?.(resolvedName, text) }}
          onAutomate={(connection, trigger) => { props.openAutomationEditor?.(connection, trigger) }}
          onConnect={(existing, manual) => {
            openUnifiedConnect({
              app: appView,
              mcpTemplate: appTemplate,
              fallbackName: resolvedName,
              fallbackMcpId: route.id?.startsWith('mcp:') ? route.id : undefined,
              mark: resolvedMark,
              existing,
            }, manual)
          }}
        />
      </>,
      resolvedName,
    )
  } else if (tab === 'plugins' && route.id === 'feeds') {
    page = column(
      <>
        <DetailBackRow label={t('backToCustomize')} onBack={back} />
        <FeedsSection t={t} configSlots={configSlots} renderSlot={renderSlot} getConfigForm={getConfigForm} searchQuery="" />
      </>,
      t('channelsFeeds'),
    )
  } else if (model.status === 'loading' || (isAppLikeTab && connected.status === 'loading' && pluginItem === undefined)) {
    page = column(<RowsSkeleton label={t('loading')} />, t('customize'))
  } else if (tab === 'skills') {
    page = (
      <SkillDetailPage
        key={route.id}
        t={t}
        model={model}
        skill={skillItem}
        backLabel={t('backToCustomize')}
        onBack={back}
        onToggle={enableSkill}
        onAssignAgent={(id, agentId, assign) => {
          flip(`skill-agent:${id}:${agentId}`, assign, () => commands.assignSkill(id, agentId, assign))
        }}
        onReadFile={(id, filePath) => commands.readSkillFile(id, filePath)}
        onEdit={(skill) => { setDialog({ kind: 'skill', skill }) }}
        onDelete={(skill) => { setDialog({ kind: 'delete', skill }) }}
      />
    )
  } else if (isAppLikeTab) {
    page = column(<AppMissing t={t} onBack={back} />, t('customize'))
  } else {
    page = (
      <PluginPage
        key={route.id}
        t={t}
        model={model}
        item={pluginItem}
        initialTab={detailTab}
        indexTitle={marketEntry?.indexTitle}
        onTry={props.openSession}
        backLabel={t('backToCustomize')}
        onBack={back}
        onEnable={enable}
        onInstall={(id) => {
          if (template !== undefined) {
            setDialog({ kind: 'addConnector', template })
            return
          }
          if (marketEntry !== undefined) {
            void install(id, marketEntry.spec === undefined ? undefined : { spec: marketEntry.spec })
            return
          }
          void install(id)
        }}
        onRemove={(item) => { setDialog({ kind: 'remove', item }) }}
        onSetAccess={(agentId, pluginId, level) => {
          flip(`access:${agentId}:${pluginId}`, level !== 'off', () => commands.setAccess(agentId, pluginId, level))
        }}
        onReauth={reauth}
        onTestConnector={testConnector}
        renderSlot={renderSlot}
        configSlots={configSlots}
        getConfigForm={getConfigForm}
      />
    )
  }

  return (
    <ViewOnly.Provider value={model.viewer === true ? t('reason.act.viewer') : undefined}>
      <div ref={rootRef} className={css.cz} data-customize-page="">
        <HeaderShowsWayBack.Provider value={setCrumb !== undefined}>{page}</HeaderShowsWayBack.Provider>
        {guided !== undefined && renderSlot !== undefined && renderSlot('plugins.bundle.activation', {
          packageName: guided.id,
          onDismiss: () => { setActivation(null) },
          onOpenDetails: () => {
            setActivation(null)
            open({ tab: 'plugins', id: guided.id })
            setDetailTab('settings')
          },
        }, { entryKey: guided.id })}
        {dialog?.kind === 'connect' && (dialog.app !== undefined || dialog.mcpTemplate !== undefined || dialog.fallbackMcpId !== undefined) && (
          <ConnectDialog
            t={t}
            app={dialog.app}
            mcpTemplate={dialog.mcpTemplate}
            fallbackName={dialog.fallbackName}
            fallbackMcpId={dialog.fallbackMcpId}
            mark={dialog.mark}
            commands={apps}
            mcpCommands={mcpAppCommands}
            localWechat={props.localWechat}
            onEnableLocalMessages={enableLocalMessages}
            existing={dialog.existing}
            onClose={() => { setDialog(null) }}
          />
        )}
        {dialog?.kind === 'internet' && (
          <AddFromInternetDialog
            t={t}
            onClose={() => { setDialog(null) }}
            onInspect={source => commands.inspectExtensionSource(source)}
            onInstall={installFromSource}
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
            onInspectSource={source => commands.inspectExtensionSource(source)}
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
              setNotice(null)
              const res = await market.registerCatalog(input)
              if (res.ok) {
                const display = res.title ?? res.url
                open({ tab: 'plugins' })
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
              back()
              void run(commands.deleteSkill(skill.id), t('skillDeleted'))
            }}
          />
        )}
        {dialog?.kind === 'builds' && (
          <Confirm
            t={t}
            title={t('buildsTitle')}
            confirm={t('buildsAllowAndRetry')}
            lines={[t('buildsPackages', { names: dialog.packages.join(t('list.sep')) }), t('buildsConsequence')]}
            onClose={() => { setDialog(null) }}
            onConfirm={() => {
              setDialog(null)
              dialog.retry()
            }}
          />
        )}
        {dialog?.kind === 'disconnect' && (
          <Confirm
            t={t}
            title={t('remove', { name: dialog.connection.label })}
            confirm={t('disconnect')}
            lines={[t('callsInFlightFinishFirst')]}
            onClose={() => { setDialog(null) }}
            onConfirm={() => {
              const { connection } = dialog
              setDialog(null)
              if (apps === undefined) return
              void apps.disconnect(connection.id).then((answer) => {
                if (answer.ok) setNotice({ text: t('removed'), tone: 'success' })
                else setNotice({ text: failureText(t, answer), tone: 'danger' })
              })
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
              if (!listing) back()
              void run(commands.remove(item.id), t('removed'))
            }}
          />
        )}
        {notice !== null && (() => {
          const actions: { label: string; onClick: () => void }[] = []
          if (notice.undo !== undefined) {
            const undo = notice.undo
            actions.push({ label: t('undo'), onClick: () => { setNotice(null); void undo().then((outcome) => { report(outcome, t('undone')) }) } })
          }
          if (notice.openInbox === true && openInbox !== undefined) {
            const draftId = notice.draftId
            actions.push({ label: t('openInboxAction'), onClick: () => { openInbox(draftId) } })
          }
          if (notice.rollback !== undefined) {
            const rollback = notice.rollback
            actions.push({ label: t('rollbackAction'), onClick: () => { setNotice(null); void rollback().then((outcome) => { report(outcome, t('rolledBack')) }) } })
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
    </ViewOnly.Provider>
  )
}

function clearNotice(setNotice: (next: OutcomeNotice | null) => void): () => void {
  return () => { setNotice(null) }
}
