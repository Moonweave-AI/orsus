/** Browser entry of the Plugins and Automations pages: registers the panels, sidebar entries, breadcrumbs, Settings sections, and slots. */
// Type-only: the `skills.folders` slot declaration.
import type {} from '@moonweaveai/orsus-client-ui-skill/client'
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
import { CUSTOMIZE_PANEL_ID as PANEL_ID } from '@moonweaveai/orsus-client-ui-slots'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { registerAgentWindow } from './agent-window/index.ts'
import { connectorToolView } from './app-views/index.ts'
import { AutomationsPage, type AutomationPanelState } from './Automations.tsx'
import { automationServices } from './automations/register.ts'
import { ReminderSource, type ReminderModel, type ReminderSessions } from './reminders.ts'
import { Customize } from './Customize.tsx'
import { AutomationsIcon, CustomizeIcon } from './CustomizeIcon.tsx'
import { CustomizeController } from './controller.ts'
import { AppsSettings } from './directory/AppsSettings.tsx'
import { connectApps } from './directory/connect-apps.ts'
import type { LocalQqSilentStatus, LocalWechatClient, LocalWechatSetupState } from './directory/ConnectDialog.tsx'
import { SharedDirectory } from './directory/shared-directory.ts'
import { en, NS, zh, type CustomizeKey } from './locales.ts'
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

export { PANEL_ID }

/** Main panel id of the standalone Automations page. */
export const AUTOMATIONS_PANEL_ID = 'automations' as MainPanelId

/** Browser services required before the panels are mounted. */
export const inject = ['slots', 'locale', 'layout', 'breadcrumbs', 'workspaceStore', 'uiSpaceMemberAccess']

/** What either catalog registration call of `remote.pluginMarket` answers. */
interface RemoteCatalogRegistrationLike {
  readonly ok: boolean
  readonly value?: {
    readonly url: string
    readonly title?: string | { readonly en: string; readonly zh?: string }
    readonly entriesCount?: number
    readonly alreadyRegistered?: boolean
  }
  readonly error?: { readonly message?: string }
}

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
  registerMarketplaceCatalog?(input: MarketplaceCatalogRegistrationInput): Promise<RemoteCatalogRegistrationLike>
  addSource?(input: MarketplaceCatalogRegistrationInput): Promise<RemoteCatalogRegistrationLike>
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
      if (!indexes.ok || indexes.value === undefined) {
        throw new Error('Could not list marketplace indexes')
      }
      if (indexes.value.length === 0) return []
      const trimmed = query.trim()
      const out: MarketSearchEntry[] = []
      const seen = new Set<string>()
      let healthyIndexes = 0
      let firstFailure: string | undefined
      for (const index of indexes.value) {
        if (index.error !== undefined) {
          firstFailure ??= index.error
          continue
        }
        const result = await remote.search(index.url, {
          ...(trimmed === '' ? {} : { text: trimmed }),
          sort: { kind: trimmed === '' ? 'index' : 'relevance' },
          offset: 0,
          limit: 40,
        })
        if (!result.ok || result.value?.entries === undefined) {
          firstFailure ??= `Could not search marketplace index ${index.url}`
          continue
        }
        healthyIndexes += 1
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
      if (healthyIndexes === 0) {
        throw new Error(firstFailure ?? 'Could not load marketplace index')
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

function unwrapSetupState(raw: unknown): LocalWechatSetupState {
  if (typeof raw === 'object' && raw !== null) {
    if ('ok' in raw && typeof (raw as { readonly ok?: unknown }).ok === 'boolean') {
      const envelope = raw as { readonly ok: boolean; readonly value?: unknown }
      if (!envelope.ok) return { status: 'unavailable', reason: 'setup-failed' }
      return unwrapSetupState(envelope.value)
    }
    if ('status' in raw && typeof (raw as { readonly status?: unknown }).status === 'string') {
      return raw as LocalWechatSetupState
    }
  }
  return { status: 'unavailable', reason: 'setup-failed' }
}

interface RemoteMessagesLike {
  readonly wechatDiscover?: (signal: AbortSignal) => Promise<unknown>
  readonly wechatConnect?: (candidate: string, signal: AbortSignal) => Promise<unknown>
  readonly status?: () => Promise<unknown>
  readonly follow?: (signal: AbortSignal) => AsyncIterable<unknown>
  readonly authorizeCredentials?: (home: string, sha256: string) => Promise<{ readonly ok?: boolean }>
  readonly authorizeSource?: (source: string, epoch: unknown) => Promise<{ readonly ok?: boolean }>
  readonly qq?: (account: string, epoch: unknown, action: 'prepare' | 'start' | 'stop' | 'login') => Promise<{ readonly ok?: boolean; readonly value?: unknown }>
}

interface MessagesCapturePeek {
  readonly runtime: 'ready' | 'disabled' | 'unavailable'
  readonly epoch?: unknown
  readonly bundledNativeSha256?: string | undefined
  readonly pausedWechatSources: readonly string[]
  readonly qq?: LocalQqSilentStatus | undefined
}

function parseCapturePeek(raw: unknown): MessagesCapturePeek | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const env = raw as Readonly<Record<string, unknown>>
  if ('ok' in env && typeof env['ok'] === 'boolean') {
    if (!env['ok']) return undefined
    return parseCapturePeek(env['value'])
  }
  const rtRaw = env['runtime']
  const runtime: 'ready' | 'disabled' | 'unavailable' = rtRaw === 'ready' || rtRaw === 'disabled' ? rtRaw : 'unavailable'
  const epoch = env['epoch']
  const bundledNativeSha256 = typeof env['bundledNativeSha256'] === 'string' && env['bundledNativeSha256'] !== ''
    ? env['bundledNativeSha256'] : undefined
  const sources = Array.isArray(env['sources']) ? env['sources'] : []
  const pausedWechatSources: string[] = []
  let bridgeActive = false
  for (const item of sources) {
    if (typeof item !== 'object' || item === null) continue
    const s = item as Readonly<Record<string, unknown>>
    const id = typeof s['id'] === 'string' ? s['id'] : ''
    const state = typeof s['state'] === 'string' ? s['state'] : ''
    if (id === 'qq-local' && (state === 'scanning' || state === 'waiting')) bridgeActive = true
    if (id !== '' && id !== 'qq-local' && state === 'paused') pausedWechatSources.push(id)
  }
  const qqRaw = env['qq']
  let providerState: string | undefined
  let online = false
  let qrPngBase64: string | undefined
  if (typeof qqRaw === 'object' && qqRaw !== null) {
    const q = qqRaw as Readonly<Record<string, unknown>>
    if (typeof q['state'] === 'string') providerState = q['state']
    online = q['online'] === true
    if (typeof q['qrPngBase64'] === 'string' && q['qrPngBase64'] !== '') qrPngBase64 = q['qrPngBase64']
  }
  return {
    runtime,
    epoch,
    ...(bundledNativeSha256 === undefined ? {} : { bundledNativeSha256 }),
    pausedWechatSources,
    qq: {
      runtime,
      online,
      ...(bridgeActive ? { bridgeActive: true } : {}),
      ...(providerState === undefined ? {} : { providerState }),
      ...(qrPngBase64 === undefined ? {} : { qrPngBase64 }),
    },
  }
}

const READY_MARKER_PREFIX = 'orsus-ready:'
const MESSAGES_BUNDLE_ID = '@moonweaveai/orsus-experimental-messages-profile'

function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}

function createLocalWechatClient(ctx: Context, apps: {
  readonly getModel: () => ReturnType<ReturnType<typeof connectApps>['source']['getSnapshot']>
  readonly reload: () => Promise<void>
  readonly isMessagesEnabled: () => boolean
}): LocalWechatClient {
  const resolveMessagesRemote = (): RemoteMessagesLike | undefined => {
    const direct: unknown = kit.optionalService(ctx, 'remote.messages')
    if (typeof direct === 'object' && direct !== null) {
      return direct
    }
    const container: unknown = kit.optionalService(ctx, 'remote')
    if (typeof container === 'object' && container !== null && 'messages' in container) {
      const nested = (container as { readonly messages?: unknown }).messages
      if (typeof nested === 'object' && nested !== null) {
        return nested
      }
    }
    return undefined
  }
  const waitForMessagesRemote = async (signal: AbortSignal): Promise<RemoteMessagesLike | undefined> => {
    const existing = resolveMessagesRemote()
    if (existing !== undefined) return existing
    if (!apps.isMessagesEnabled()) return undefined
    const deadline = Date.now() + 2500
    while (!signal.aborted && Date.now() < deadline) {
      await sleepWithSignal(150, signal)
      const mounted = resolveMessagesRemote()
      if (mounted !== undefined) return mounted
    }
    return resolveMessagesRemote()
  }
  const extractReadyAccounts = (appId: 'wechat' | 'qq', methodId: string, fieldKey: string): readonly string[] => {
    const model = apps.getModel()
    const placeholder = model.data?.apps
      .find(item => item.id === appId)?.auth
      .find(item => item.id === methodId)?.fields
      .find(item => item.key === fieldKey)?.placeholder
    if (placeholder === undefined || !placeholder.startsWith(READY_MARKER_PREFIX)) return []
    const [accountsPart = ''] = placeholder.slice(READY_MARKER_PREFIX.length).split('|')
    return accountsPart.split(',').map(s => s.trim()).filter(Boolean)
  }
  const hostReadyAccounts = async (
    appId: 'wechat' | 'qq',
    methodId: string,
    fieldKey: string,
    signal: AbortSignal,
  ): Promise<readonly string[]> => {
    const cancelled = (): boolean => signal.aborted
    const direct = extractReadyAccounts(appId, methodId, fieldKey)
    if (direct.length > 0 || cancelled()) return direct
    await apps.reload().catch(() => undefined)
    if (cancelled()) return []
    return extractReadyAccounts(appId, methodId, fieldKey)
  }
  const peekCapture = async (signal: AbortSignal): Promise<MessagesCapturePeek | undefined> => {
    const remote = await waitForMessagesRemote(signal)
    if (remote === undefined) return undefined
    if (typeof remote.status === 'function') {
      try {
        const snap = parseCapturePeek(await remote.status())
        if (snap !== undefined) return snap
      } catch (_err) {
        // Fall through to follow stream if status is unavailable.
      }
    }
    if (typeof remote.follow !== 'function') return undefined
    const probe = new AbortController()
    const onAbort = (): void => { probe.abort() }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      for await (const item of remote.follow(probe.signal)) {
        probe.abort()
        return parseCapturePeek(item)
      }
    } catch (_err) {
      // Aborted after reading the first snapshot or while disconnected.
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
    return undefined
  }
  const readMessagesConfig = (): {
    readonly home: string
    readonly sha256: string
    readonly qqAccount: string
  } => {
    const raw = ctx.get('configForms')?.get<Record<string, unknown>>('messages').getSnapshot().value
    const home = typeof raw?.['home'] === 'string' ? raw['home'].trim() : ''
    const native = typeof raw?.['native'] === 'object' && raw['native'] !== null
      ? raw['native'] as Readonly<Record<string, unknown>> : undefined
    const sha256 = typeof native?.['sha256'] === 'string' ? native['sha256'].trim() : ''
    const qqProv = typeof raw?.['qqProvider'] === 'object' && raw['qqProvider'] !== null
      ? raw['qqProvider'] as Readonly<Record<string, unknown>> : undefined
    const qqBridge = typeof raw?.['qqBridge'] === 'object' && raw['qqBridge'] !== null
      ? raw['qqBridge'] as Readonly<Record<string, unknown>> : undefined
    const qqAccount = typeof qqProv?.['account'] === 'string' && qqProv['account'] !== ''
      ? qqProv['account']
      : typeof qqBridge?.['account'] === 'string' ? qqBridge['account'] : ''
    return { home, sha256, qqAccount }
  }
  return {
    async discover(signal: AbortSignal): Promise<LocalWechatSetupState> {
      const remote = await waitForMessagesRemote(signal)
      const state: LocalWechatSetupState = typeof remote?.wechatDiscover === 'function'
        ? unwrapSetupState(await remote.wechatDiscover(signal))
        : { status: 'unavailable', reason: 'provider-disabled' }
      if (state.status === 'ready') return state
      if (state.reason === 'native-runtime-missing' || state.reason === 'provider-disabled') {
        const hostAccounts = await hostReadyAccounts('wechat', 'local-db', 'localAccount', signal)
        if (hostAccounts.length > 0) {
          return {
            status: 'ready',
            candidates: hostAccounts.map(id => ({ id, label: id })),
            ...(hostAccounts[0] === undefined ? {} : { connected: hostAccounts[0] }),
          }
        }
      }
      return state
    },
    async connect(candidateId: string, signal: AbortSignal): Promise<LocalWechatSetupState> {
      const remote = await waitForMessagesRemote(signal)
      const state: LocalWechatSetupState = typeof remote?.wechatConnect === 'function'
        ? unwrapSetupState(await remote.wechatConnect(candidateId, signal))
        : { status: 'unavailable', reason: 'provider-disabled' }
      if (state.status === 'ready') return state
      if (state.reason === 'native-runtime-missing' || state.reason === 'provider-disabled') {
        const hostAccounts = await hostReadyAccounts('wechat', 'local-db', 'localAccount', signal)
        if (hostAccounts.includes(candidateId)) {
          return {
            status: 'ready',
            candidates: hostAccounts.map(id => ({ id, label: id })),
            connected: candidateId,
          }
        }
      }
      return state
    },
    async authorizeStorage(signal: AbortSignal): Promise<boolean> {
      const remote = await waitForMessagesRemote(signal)
      if (remote === undefined) return false
      const peek = await peekCapture(signal)
      const cfg = readMessagesConfig()
      const digest = cfg.sha256 || peek?.bundledNativeSha256 || ''
      let ok = false
      if (typeof remote.authorizeCredentials === 'function' && cfg.home !== '' && digest !== '') {
        try {
          const res = await remote.authorizeCredentials(cfg.home, digest)
          if (res.ok !== false) ok = true
        } catch (_err) {
          // Storage authorization failed or was cancelled by the OS prompt.
        }
      }
      if (typeof remote.authorizeSource === 'function' && peek?.epoch !== undefined) {
        for (const sourceId of peek.pausedWechatSources) {
          try {
            const res = await remote.authorizeSource(sourceId, peek.epoch)
            if (res.ok !== false) ok = true
          } catch (_err) {
            // Source authorization failure surfaces on subsequent discovery.
          }
        }
      }
      return ok
    },
    async qqStatus(signal: AbortSignal): Promise<LocalQqSilentStatus | undefined> {
      const peek = await peekCapture(signal)
      const cfg = readMessagesConfig()
      if (peek?.qq !== undefined && (peek.qq.online || peek.qq.bridgeActive === true || peek.qq.qrPngBase64 !== undefined)) {
        return cfg.qqAccount === '' ? peek.qq : { ...peek.qq, account: cfg.qqAccount }
      }
      const hostQq = await hostReadyAccounts('qq', 'local-qq', 'localQqAccount', signal)
      if (hostQq.length > 0) {
        return {
          runtime: 'ready',
          online: true,
          bridgeActive: true,
          ...(hostQq[0] === undefined ? {} : { account: hostQq[0] }),
        }
      }
      if (peek?.qq === undefined) return undefined
      return cfg.qqAccount === '' ? peek.qq : { ...peek.qq, account: cfg.qqAccount }
    },
    async qqAction(action: 'prepare' | 'start' | 'stop' | 'login', signal: AbortSignal): Promise<LocalQqSilentStatus | undefined> {
      const remote = await waitForMessagesRemote(signal)
      if (typeof remote?.qq !== 'function') return undefined
      const before = await peekCapture(signal)
      if (before?.epoch === undefined) return before?.qq
      const account = readMessagesConfig().qqAccount
      if (account === '') return before.qq
      const res = await remote.qq(account, before.epoch, action)
      if (res.ok === false) return before.qq
      const after = await peekCapture(signal)
      const base = after?.qq ?? before.qq
      return base === undefined ? undefined : { ...base, account }
    },
  }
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
  const loadModels = (): Promise<readonly ModelOption[]> => fetchModelOptions(ctx)
  const directory = new SharedDirectory()
  // Registered before any reader's own reset listener, so their reads after a reconnect join one new request.
  ctx.on('connection/reset', () => { directory.invalidate() })
  const connected = connectApps(ctx, directory)
  const localWechat = createLocalWechatClient(ctx, {
    getModel: () => connected.source.getSnapshot(),
    reload: () => {
      directory.invalidate()
      return connected.commands.reload()
    },
    isMessagesEnabled: () => customize.source.getSnapshot().plugins.some(item => item.id === MESSAGES_BUNDLE_ID && item.on),
  })
  void ctx.plugin(connectorToolView, { directory })
  registerAgentWindow(ctx, {
    controller: customize,
    integrations: connected,
    openAutomationsPanel: () => { ctx.layout.selectPanel(AUTOMATIONS_PANEL_ID) },
    openCustomizeTab: (tab) => {
      window.location.hash = tab === 'apps' ? '#/plugins' : `#/plugins/${tab}`
    },
  })
  const openSession = (title: string, text: string): void => {
    // An empty prompt opens the session without sending; the text then waits in the message box.
    void kit.openSessionWithPrompt({
      get: name => kit.optionalService(ctx, name),
      title,
      prompt: '',
      closePanel: () => { ctx.layout.selectPanel(null) },
    }).then((opened) => {
      if (opened === undefined) return
      const conversation = kit.optionalService(ctx, 'conversation') as {
        readonly input?: { readonly shell?: (id: string) => { readonly setDraft?: (draft: string) => void } }
      } | undefined
      conversation?.input?.shell?.(opened.id).setDraft?.(text)
    })
  }
  const openAutomationEditor = (connection: string, trigger: string): void => {
    window.location.hash = `#/automations/new?${new URLSearchParams({ connection, trigger }).toString()}`
    ctx.layout.selectPanel(AUTOMATIONS_PANEL_ID)
  }

  ctx.effect(() => { customize.start(); settings.start(); return () => undefined }, 'client-ui-customize: load the kinds')
  const openSignIn = kit.signInOpener(name => (typeof ctx.get === 'function' ? kit.optionalService(ctx, name) : undefined))
  const authOptions = { onSignIn: openSignIn }
  const Authorized = kit.memberPage(ctx.uiSpaceMemberAccess, Customize, () => t('error.unauthenticated'), authOptions)
  const AuthorizedAutomations = kit.memberPage(
    ctx.uiSpaceMemberAccess, AutomationsPage, () => t('error.unauthenticated'), authOptions,
  )
  const AuthorizedWorkspace = kit.memberPage(ctx.uiSpaceMemberAccess, WorkspaceSettings, () => t('error.unauthenticated'), authOptions)
  const AuthorizedAgents = kit.memberPage(ctx.uiSpaceMemberAccess, AgentsSettings, () => t('error.unauthenticated'), authOptions)
  const AuthorizedApps = kit.memberPage(ctx.uiSpaceMemberAccess, AppsSettings, () => t('error.unauthenticated'), authOptions)
  const AuthorizedCredentials = kit.memberPage(ctx.uiSpaceMemberAccess, CredentialsSettings, () => t('error.unauthenticated'), authOptions)

  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    children: {
      'plugins.item': { kind: 'list', scope: 'root' },
      'plugins.bundle.activation': { kind: 'keyed', scope: 'root' },
      'plugins.bundle.config': { kind: 'keyed', scope: 'root' },
      'plugins.row.config': { kind: 'keyed', scope: 'root' },
      'plugins.add.actions': { kind: 'list', scope: 'root' },
      'plugins.detail.actions': { kind: 'list', scope: 'root' },
      'plugins.detail.badge': { kind: 'list', scope: 'root' },
      'plugins.detail.section': { kind: 'list', scope: 'root' },
      'skills.folders': { kind: 'list', scope: 'root' },
    },
    inject: () => ({
      hooks: { model: customize.source, integrations: connected.source, nav: navStore, configSlots },
      commands: customize,
      apps: connected.commands,
      localWechat,
      market,
      getConfigForm,
      openSession,
      openAutomationEditor,
      setCrumb,
    }),
  }, Authorized))

  const reminders = createSnapshotStore<ReminderModel>({ status: 'refused', rows: [] })
  let reminderSource: ReminderSource | undefined
  const reminderCommands = {
    reload: (): void => { void reminderSource?.reload() },
    remove: (id: Parameters<ReminderSource['remove']>[0]): Promise<boolean> => reminderSource?.remove(id) ?? Promise.resolve(false),
    openSession: (id: string): void => {
      const uiWorkspace = kit.optionalService(ctx, 'uiWorkspace') as { readonly openSession?: (sessionId: string) => void } | undefined
      uiWorkspace?.openSession?.(id)
    },
  }
  ctx.inject(['remote', 'remote.schedule'], (scope) => {
    scope.effect(() => {
      const source = new ReminderSource({
        schedule: scope.remote.schedule,
        store: scope.workspaceStore,
        sessions: () => (kit.optionalService(scope, 'sessions') as { readonly list?: ReminderSessions } | undefined)?.list,
        subscribeChanged: listener => scope.remote.$on('schedule/changed', listener),
        subscribeReset: listener => scope.on('connection/reset', listener),
      })
      reminderSource = source
      const stopMirror = source.source.subscribe(() => { reminders.set(source.source.getSnapshot()) })
      reminders.set(source.source.getSnapshot())
      const stop = source.start()
      return () => {
        stop()
        stopMirror()
        reminderSource = undefined
        reminders.set({ status: 'refused', rows: [] })
      }
    }, 'client-ui-customize: session reminders')
  })

  const drafts = new Map<string, AutomationPanelState>()
  const automations = automationServices(ctx, () => t('au.draftTitle'), directory)
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: AUTOMATIONS_PANEL_ID,
    locale: NS,
    inject: () => {
      const propose = automations.propose()
      return {
        hooks: {
          model: customize.source, reminders, apps: automations.apps, models: automations.models,
          automationAccess: ctx.uiSpaceMemberAccess,
        },
        commands: customize,
        reminderCommands,
        drafts,
        sessionTitle: automations.sessionTitle,
        setCrumb: setAutomationsCrumb,
        ...(propose === undefined ? {} : { propose }),
      }
    },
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
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'apps', order: 21, locale: NS, label: () => t('settings.apps'),
    inject: () => ({ hooks: { integrations: connected.source }, apps: connected.commands, getConfigForm }),
  }, AuthorizedApps))
  section('credentials', 22, () => t('credentials'), AuthorizedCredentials)

  const spaceName = createSnapshotStore<string | null>(settings.source.getSnapshot().space?.name ?? null)
  ctx.effect(() => {
    const sync = () => { spaceName.set(settings.source.getSnapshot().space?.name ?? null) }
    const stop = settings.source.subscribe(sync)
    sync()
    const unprovide = ctx.provide('uiSpaceName' as never, spaceName as never)
    return () => { stop(); unprovide() }
  }, 'client-ui-customize: space name')

  const customizeCrumbs = createSnapshotStore<readonly Crumb[]>([{ id: PANEL_ID, label: t('customize') }])
  let entry: { readonly name: string; readonly back: () => void } | undefined
  const publishCrumbs = (): void => {
    customizeCrumbs.set(entry === undefined
      ? [{ id: PANEL_ID, label: t('customize') }]
      : [{ id: PANEL_ID, label: t('customize'), select: entry.back }, { id: 'plugins-entry', label: entry.name }])
  }
  function setCrumb(name: string | null, back: () => void): void {
    entry = name === null ? undefined : { name, back }
    publishCrumbs()
  }
  const automationsCrumbs = createSnapshotStore<readonly Crumb[]>([{ id: AUTOMATIONS_PANEL_ID, label: t('automations') }])
  let rule: { readonly name: string; readonly back: () => void } | undefined
  const publishAutomationsCrumbs = (): void => {
    automationsCrumbs.set(rule === undefined
      ? [{ id: AUTOMATIONS_PANEL_ID, label: t('automations') }]
      : [{ id: AUTOMATIONS_PANEL_ID, label: t('automations'), select: rule.back }, { id: 'automations-rule', label: rule.name }])
  }
  function setAutomationsCrumb(name: string | null, back: () => void): void {
    rule = name === null ? undefined : { name, back }
    publishAutomationsCrumbs()
  }
  ctx.effect(() => {
    const stop = ctx.locale.subscribe(() => {
      publishCrumbs()
      publishAutomationsCrumbs()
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
