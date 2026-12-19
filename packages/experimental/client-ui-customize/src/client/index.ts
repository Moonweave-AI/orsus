/** Browser entry of the Customize and Automations pages: registers both panels, their sidebar entries, breadcrumbs, and config slots. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type { Crumb, MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar/client'
import type {} from '@moonweaveai/orsus-client-ui-settings/client'
import type {} from '@moonweaveai/orsus-client-ui-settings-models/client'
import type {} from '@moonweaveai/orsus-client-ui-space/client'
import type {} from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { AutomationsPage } from './Automations.tsx'
import { Customize } from './Customize.tsx'
import { AutomationsIcon, CustomizeIcon } from './CustomizeIcon.tsx'
import { CustomizeController } from './controller.ts'
import { en, NS, zh, type CustomizeKey } from './locales.ts'
import { memberPage } from './member-page.ts'
import { AgentsSettings, CredentialsSettings, WorkspaceSettings } from './Settings.tsx'
import { SettingsController } from './settings-controller.ts'
import {
  resolveExtensionCategory,
  type ConfigSlotsSnapshot, type CustomizeNavTarget, type CustomizeTab, type LocalizedPair,
  type MarketClient, type MarketEntryMetadata, type MarketExtensionKind, type MarketSearchEntry,
  type MarketplaceCatalogRegistrationInput, type MarketplaceCatalogRegistrationResult,
  type ModelOption,
} from './types.ts'

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Customize and Automations page copy. */
    customize: CustomizeKey
  }
}

/** Main panel id of the Customize page. */
export const PANEL_ID = 'customize' as MainPanelId

/** Main panel id of the standalone Automations page. */
export const AUTOMATIONS_PANEL_ID = 'automations' as MainPanelId

/** Browser services required before the panels are mounted. */
export const inject = ['slots', 'locale', 'layout', 'breadcrumbs', 'workspaceStore', 'uiSpaceMemberAccess']

/** Structural reader for `remote.pluginMarket` when the optional plugin market bundle is mounted. */
interface RemotePluginMarketLike {
  listIndexes?(): Promise<{
    readonly ok: boolean
    readonly value?: readonly {
      readonly url: string
      readonly title?: string | { readonly en: string; readonly zh?: string }
      readonly error?: string
    }[]
  }>
  search?(url: string, query: { readonly text?: string; readonly sort: { readonly kind: 'index' | 'relevance' }; readonly offset: number; readonly limit: number }): Promise<{
    readonly ok: boolean
    readonly value?: {
      readonly title?: string | { readonly en: string; readonly zh?: string }
      readonly entries?: readonly {
        readonly name: string
        readonly title?: string | { readonly en: string; readonly zh?: string }
        readonly description?: string | { readonly en: string; readonly zh?: string }
        readonly defaultVersion?: string
        readonly kind?: MarketExtensionKind
        readonly metadata?: {
          readonly category?: string
          readonly keywords?: readonly string[]
          readonly labels?: readonly string[]
        }
        readonly installation?: { readonly status: string }
        readonly versions?: readonly { readonly version: string; readonly install?: { readonly spec: string }; readonly trust?: string }[]
      }[]
    }
  }>
  registerMarketplaceCatalog?(input: MarketplaceCatalogRegistrationInput): Promise<{
    readonly ok: boolean
    readonly value?: {
      readonly url: string
      readonly title?: string | { readonly en: string; readonly zh?: string }
      readonly entriesCount?: number
      readonly alreadyRegistered?: boolean
    }
    readonly error?: { readonly message?: string }
  }>
  addSource?(input: MarketplaceCatalogRegistrationInput): Promise<{
    readonly ok: boolean
    readonly value?: {
      readonly url: string
      readonly title?: string | { readonly en: string; readonly zh?: string }
      readonly entriesCount?: number
      readonly alreadyRegistered?: boolean
    }
    readonly error?: { readonly message?: string }
  }>
}

interface RemoteSessionCatalogLike {
  modelCatalog?(): Promise<{
    readonly ok: boolean
    readonly value?: {
      readonly groups?: readonly {
        readonly id: string
        readonly label?: string
        readonly models?: readonly { readonly id: string; readonly label?: string }[]
      }[]
    }
  }>
}

function pairOf(value: string | { readonly en: string; readonly zh?: string } | undefined): LocalizedPair | undefined {
  if (value === undefined || typeof value === 'string') return undefined
  return value.zh === undefined ? { en: value.en } : { en: value.en, zh: value.zh }
}

function textOf(value: string | { readonly en: string; readonly zh?: string } | undefined, fallback: string): string {
  if (value === undefined) return fallback
  return typeof value === 'string' ? value : value.en
}

function inferMarketKind(entry: {
  readonly name: string
  readonly kind?: MarketExtensionKind | undefined
  readonly metadata?: {
    readonly category?: string | undefined
    readonly keywords?: readonly string[] | undefined
    readonly labels?: readonly string[] | undefined
  } | undefined
}): MarketExtensionKind {
  if (entry.kind === 'plugin' || entry.kind === 'mcp' || entry.kind === 'skill') return entry.kind
  const hay = [
    entry.name,
    entry.metadata?.category ?? '',
    ...(entry.metadata?.keywords ?? []),
    ...(entry.metadata?.labels ?? []),
  ].join(' ').toLowerCase()
  if (/(?:^|\b)mcp(?:\b|$)|mcp-server|connector/.test(hay)) return 'mcp'
  if (/(?:^|\b)skill(?:s)?(?:\b|$)|playbook/.test(hay)) return 'skill'
  return 'plugin'
}

function normalizeMarketMetadata(raw: {
  readonly category?: string | undefined
  readonly keywords?: readonly string[] | undefined
  readonly labels?: readonly string[] | undefined
} | undefined): MarketEntryMetadata | undefined {
  if (raw === undefined) return undefined
  const category = raw.category?.trim()
  const keywords = raw.keywords?.filter(item => typeof item === 'string' && item.trim() !== '')
  const labels = raw.labels?.filter(item => typeof item === 'string' && item.trim() !== '')
  if (
    (category === undefined || category === '')
    && (keywords === undefined || keywords.length === 0)
    && (labels === undefined || labels.length === 0)
  ) {
    return undefined
  }
  return {
    ...(category === undefined || category === '' ? {} : { category }),
    ...(keywords === undefined || keywords.length === 0 ? {} : { keywords }),
    ...(labels === undefined || labels.length === 0 ? {} : { labels }),
  }
}

function createMarketClient(ctx: Context): MarketClient {
  return {
    async search(query: string): Promise<readonly MarketSearchEntry[]> {
      const raw: unknown = kit.optionalService(ctx, 'remote.pluginMarket')
      if (typeof raw !== 'object' || raw === null) return []
      const remote = raw as RemotePluginMarketLike
      if (typeof remote.listIndexes !== 'function' || typeof remote.search !== 'function') return []
      const indexes = await remote.listIndexes()
      if (!indexes.ok || indexes.value === undefined || indexes.value.length === 0) return []
      const trimmed = query.trim()
      const out: MarketSearchEntry[] = []
      const seen = new Set<string>()
      for (const index of indexes.value) {
        if (index.error !== undefined) continue
        const result = await remote.search(index.url, {
          ...(trimmed === '' ? {} : { text: trimmed }),
          sort: { kind: trimmed === '' ? 'index' : 'relevance' },
          offset: 0,
          limit: 40,
        })
        if (!result.ok || result.value?.entries === undefined) continue
        const indexTitle = textOf(result.value.title ?? index.title, '')
        for (const entry of result.value.entries) {
          if (seen.has(entry.name)) continue
          seen.add(entry.name)
          const chosen = entry.versions?.find(ver => ver.version === entry.defaultVersion) ?? entry.versions?.[0]
          const status = entry.installation?.status
          const titleLocalized = pairOf(entry.title)
          const descLocalized = pairOf(entry.description)
          const metadata = normalizeMarketMetadata(entry.metadata)
          const keywords = metadata?.keywords
          const nameText = textOf(entry.title, entry.name)
          const descText = textOf(entry.description, '')
          const kind = inferMarketKind(entry)
          const category = resolveExtensionCategory({
            rawCategory: metadata?.category,
            id: entry.name,
            name: nameText,
            desc: descText,
            keywords: [...(keywords ?? []), ...(metadata?.labels ?? [])],
          })
          out.push({
            id: entry.name,
            name: nameText,
            desc: descText,
            ...(titleLocalized === undefined ? {} : { titleLocalized }),
            ...(descLocalized === undefined ? {} : { descLocalized }),
            ...(chosen?.version === undefined ? {} : { version: chosen.version }),
            ...(chosen?.install?.spec === undefined ? {} : { spec: chosen.install.spec }),
            installed: status === 'installed' || status === 'provided' || status === 'update-available' || status === 'different-version',
            official: entry.name.startsWith('@moonweaveai/') || chosen?.trust === 'verified',
            ...(indexTitle === '' ? {} : { indexTitle }),
            kind,
            category,
            ...(keywords === undefined ? {} : { keywords }),
            ...(metadata === undefined ? {} : { metadata }),
          })
        }
      }
      return out
    },
    async registerCatalog(input: MarketplaceCatalogRegistrationInput): Promise<MarketplaceCatalogRegistrationResult> {
      const raw: unknown = kit.optionalService(ctx, 'remote.pluginMarket')
      if (typeof raw !== 'object' || raw === null) return { ok: false }
      const remote = raw as RemotePluginMarketLike
      const fn = typeof remote.registerMarketplaceCatalog === 'function'
        ? remote.registerMarketplaceCatalog.bind(remote)
        : typeof remote.addSource === 'function'
          ? remote.addSource.bind(remote)
          : undefined
      if (fn === undefined) return { ok: false }
      try {
        const res = await fn(input)
        if (!res.ok || res.value === undefined) {
          return { ok: false, ...(res.error?.message === undefined ? {} : { message: res.error.message }) }
        }
        const title = textOf(res.value.title, res.value.url)
        return {
          ok: true,
          url: res.value.url,
          title,
          ...(res.value.entriesCount === undefined ? {} : { entriesCount: res.value.entriesCount }),
          ...(res.value.alreadyRegistered === undefined ? {} : { alreadyRegistered: res.value.alreadyRegistered }),
        }
      } catch (error: unknown) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}

async function fetchModelOptions(ctx: Context): Promise<readonly ModelOption[]> {
  const remoteContainer: unknown = kit.optionalService(ctx, 'remote')
  const raw: unknown = kit.optionalService(ctx, 'remote.session')
    ?? (typeof remoteContainer === 'object' && remoteContainer !== null && 'session' in remoteContainer
      ? (remoteContainer as { readonly session?: unknown }).session
      : undefined)
  if (typeof raw !== 'object' || raw === null) return []
  const session = raw as RemoteSessionCatalogLike
  if (typeof session.modelCatalog !== 'function') return []
  try {
    const response = await session.modelCatalog()
    if (!response.ok || response.value?.groups === undefined) return []
    const out: ModelOption[] = []
    for (const group of response.value.groups) {
      for (const model of group.models ?? []) {
        const route = `${group.id}/${model.id}`
        const providerLabel = group.label ?? group.id
        const modelLabel = model.label ?? model.id
        out.push({ id: route, label: `${providerLabel} · ${modelLabel}`, provider: group.id })
      }
    }
    return out
  } catch (_error) {
    // Model catalog is optional enrichment; Add Agent falls back to the workspace default model.
    return []
  }
}

function resolveActiveSpaceId(ctx: Context): string | undefined {
  const uiSpace: unknown = kit.optionalService(ctx, 'uiSpace')
  if (typeof uiSpace === 'object' && uiSpace !== null) {
    if ('getSnapshot' in uiSpace && typeof uiSpace.getSnapshot === 'function') {
      const snap: unknown = (uiSpace as { getSnapshot(): unknown }).getSnapshot()
      if (typeof snap === 'object' && snap !== null && 'spaceId' in snap && typeof snap.spaceId === 'string' && snap.spaceId !== '') {
        return snap.spaceId
      }
    }
    if ('spaceId' in uiSpace && typeof (uiSpace as { spaceId?: unknown }).spaceId === 'string') {
      const id = (uiSpace as { spaceId: string }).spaceId
      if (id !== '') return id
    }
  }
  const members: unknown = kit.optionalService(ctx, 'uiSpaceMembers')
  if (typeof members === 'object' && members !== null && 'getSnapshot' in members && typeof members.getSnapshot === 'function') {
    const snap: unknown = (members as { getSnapshot(): unknown }).getSnapshot()
    if (typeof snap === 'object' && snap !== null && 'spaceId' in snap && typeof snap.spaceId === 'string' && snap.spaceId !== '') {
      return snap.spaceId
    }
  }
  const access: unknown = ctx.get('uiSpaceMemberAccess')
  if (typeof access === 'object' && access !== null && 'getSnapshot' in access && typeof access.getSnapshot === 'function') {
    const snap: unknown = (access as { getSnapshot(): unknown }).getSnapshot()
    if (typeof snap === 'object' && snap !== null && 'spaceId' in snap && typeof snap.spaceId === 'string' && snap.spaceId !== '') {
      return snap.spaceId
    }
  }
  return undefined
}

function readSlotKeys(ctx: Context, slotName: 'plugins.bundle.config' | 'plugins.row.config' | 'plugins.bundle.activation'): readonly string[] {
  return ctx.slots.entries(slotName).flatMap((entry) => {
    const key = entry.options['key']
    return typeof key === 'string' ? [key] : []
  })
}

function readItemSlotIds(ctx: Context): readonly string[] {
  return ctx.slots.entries('plugins.item').flatMap((entry) => {
    const id = entry.options['id']
    return typeof id === 'string' ? [id] : []
  })
}

/**
 * Register the Automations and Customize panels, their sidebar entries, breadcrumbs, Settings sections, and `pluginNavigation`.
 * @param ctx - browser context with the declared services.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'client-ui-customize: dictionaries')
  const t = ctx.locale.bind(NS)
  const customize = new CustomizeController(ctx.workspaceStore)
  const settings = new SettingsController(ctx.workspaceStore, () => resolveActiveSpaceId(ctx))
  const navStore = createSnapshotStore<CustomizeNavTarget>({ seq: 0 })
  const configSlots = createSnapshotStore<ConfigSlotsSnapshot>({
    itemIds: readItemSlotIds(ctx),
    bundleKeys: readSlotKeys(ctx, 'plugins.bundle.config'),
    rowKeys: readSlotKeys(ctx, 'plugins.row.config'),
    activationKeys: readSlotKeys(ctx, 'plugins.bundle.activation'),
  })
  const market = createMarketClient(ctx)
  const getConfigForm = (namespace: string) => ctx.get('configForms')?.get<Record<string, unknown>>(namespace)
  const openAutomations = (): void => { ctx.layout.selectPanel(AUTOMATIONS_PANEL_ID) }
  const loadModels = (): Promise<readonly ModelOption[]> => fetchModelOptions(ctx)

  ctx.effect(() => { customize.start(); settings.start(); return () => undefined }, 'client-ui-customize: load the kinds')
  const openSignIn = kit.signInOpener(name => (typeof ctx.get === 'function' ? kit.optionalService(ctx, name) : undefined))
  const authOptions = { onSignIn: openSignIn }
  const Authorized = memberPage(ctx.uiSpaceMemberAccess, Customize, () => t('error.unauthenticated'), authOptions)
  const AuthorizedAutomations = memberPage(ctx.uiSpaceMemberAccess, AutomationsPage, () => t('error.unauthenticated'), authOptions)
  const AuthorizedWorkspace = memberPage(ctx.uiSpaceMemberAccess, WorkspaceSettings, () => t('error.unauthenticated'), authOptions)
  const AuthorizedAgents = memberPage(ctx.uiSpaceMemberAccess, AgentsSettings, () => t('error.unauthenticated'), authOptions)
  const AuthorizedCredentials = memberPage(ctx.uiSpaceMemberAccess, CredentialsSettings, () => t('error.unauthenticated'), authOptions)

  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    children: {
      'plugins.item': { kind: 'list', scope: 'root' },
      'plugins.bundle.activation': { kind: 'keyed', scope: 'root' },
      'plugins.bundle.config': { kind: 'keyed', scope: 'root' },
      'plugins.row.config': { kind: 'keyed', scope: 'root' },
    },
    inject: () => ({
      hooks: { model: customize.source, nav: navStore, configSlots },
      commands: customize,
      market,
      getConfigForm,
      openAutomations,
    }),
  }, Authorized))

  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: AUTOMATIONS_PANEL_ID,
    locale: NS,
    inject: () => ({ hooks: { model: customize.source }, commands: customize }),
  }, AuthorizedAutomations))

  ctx.effect(() => {
    const syncSlots = (): void => {
      configSlots.set({
        itemIds: readItemSlotIds(ctx),
        bundleKeys: readSlotKeys(ctx, 'plugins.bundle.config'),
        rowKeys: readSlotKeys(ctx, 'plugins.row.config'),
        activationKeys: readSlotKeys(ctx, 'plugins.bundle.activation'),
      })
    }
    const stopItem = ctx.slots.subscribe('plugins.item', syncSlots)
    const stopBundle = ctx.slots.subscribe('plugins.bundle.config', syncSlots)
    const stopRow = ctx.slots.subscribe('plugins.row.config', syncSlots)
    const stopActivation = ctx.slots.subscribe('plugins.bundle.activation', syncSlots)
    syncSlots()
    return () => { stopItem(); stopBundle(); stopRow(); stopActivation() }
  }, 'client-ui-customize: observe plugin config slots')

  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: AUTOMATIONS_PANEL_ID, order: 40, locale: NS, label: () => t('automations'),
  }, AutomationsIcon))

  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 44, locale: NS, label: () => t('customize'),
  }, CustomizeIcon))

  const section = (id: string, order: number, label: () => string, Page: typeof AuthorizedAgents): void => {
    ctx.slots.inject('settings.section', () => ctx.slots.register({
      name: 'settings.section', id, order, locale: NS, label,
      inject: () => ({ hooks: { model: settings.source }, commands: settings, loadModels }),
    }, Page))
  }
  section('workspace', 19, () => t('spaceAndMembers'), AuthorizedWorkspace)
  section('agents', 20, () => t('agents'), AuthorizedAgents)
  ctx.slots.inject('settings.models.footer', () => ctx.slots.register({
    name: 'settings.models.footer', id: 'credentials', order: 20, locale: NS,
    inject: () => ({ hooks: { model: settings.source }, commands: settings }),
  }, AuthorizedCredentials))

  const spaceName = createSnapshotStore<string | null>(settings.source.getSnapshot().space?.name ?? null)
  ctx.effect(() => {
    const sync = () => { spaceName.set(settings.source.getSnapshot().space?.name ?? null) }
    const stop = settings.source.subscribe(sync)
    sync()
    const unprovide = ctx.provide('uiSpaceName' as never, spaceName as never)
    return () => { stop(); unprovide() }
  }, 'client-ui-customize: space name')

  const customizeCrumbs = createSnapshotStore<readonly Crumb[]>([{ id: PANEL_ID, label: t('customize') }])
  const automationsCrumbs = createSnapshotStore<readonly Crumb[]>([{ id: AUTOMATIONS_PANEL_ID, label: t('automations') }])
  ctx.effect(() => {
    const stop = ctx.locale.subscribe(() => {
      customizeCrumbs.set([{ id: PANEL_ID, label: t('customize') }])
      automationsCrumbs.set([{ id: AUTOMATIONS_PANEL_ID, label: t('automations') }])
    })
    const unregisterCustomize = ctx.breadcrumbs.register(PANEL_ID, customizeCrumbs)
    const unregisterAutomations = ctx.breadcrumbs.register(AUTOMATIONS_PANEL_ID, automationsCrumbs)
    return () => { stop(); unregisterCustomize(); unregisterAutomations() }
  }, 'client-ui-customize: breadcrumbs')

  let navSeq = 0
  ctx.effect(() => ctx.provide('pluginNavigation', {
    openBundle: (packageName: string) => {
      navSeq += 1
      if (packageName === 'feeds' || packageName === 'feed') {
        navStore.set({ seq: navSeq, tab: 'channels' })
      } else {
        navStore.set({ seq: navSeq, tab: 'plugins', bundle: packageName })
      }
      ctx.layout.selectPanel(PANEL_ID)
    },
    openTab: (tabId: string) => {
      if (tabId === 'automations') {
        ctx.layout.selectPanel(AUTOMATIONS_PANEL_ID)
        return
      }
      const mapped: CustomizeTab = tabId === 'channels' || tabId === 'feeds'
        ? 'channels'
        : tabId === 'discover' || tabId === 'marketplace'
          ? 'marketplace'
          : tabId === 'connectors'
            ? 'connectors'
            : tabId === 'skills'
              ? 'skills'
              : 'plugins'
      navSeq += 1
      navStore.set({ seq: navSeq, tab: mapped })
      ctx.layout.selectPanel(PANEL_ID)
    },
  }), 'client-ui-customize: plugin navigation')
}
