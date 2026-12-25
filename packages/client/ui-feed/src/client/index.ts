/** Feed catalog and reader client contribution. */
import type { WechatSetupState } from '@moonweaveai/orsus-feed-collector/types'
import type { DesktopFeedBridge } from '@moonweaveai/orsus-feed-collector/desktop-types'
import type { Context } from '@moonweaveai/cordis'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import { FeedPluginPage } from './FeedPluginPage.tsx'
import type {} from '@moonweaveai/orsus-client-ui-plugin-manager/client'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import { FeedPage, type FeedInjected } from './FeedPage.tsx'
import { en, zh } from './locales.ts'

const PANEL = 'feed' as MainPanelId

interface OptionalFeedWorkspace {
  newSessionTarget?: { getSnapshot(): unknown }
  startSession?: (
    workspaceId: undefined,
    options: {
      readonly fresh: true
      readonly prompt: string
      readonly source?: { readonly id: MainPanelId; readonly label: string; readonly restore: () => void }
    },
  ) => void
}

interface OptionalFeedLayout {
  selectPanel?: (id: MainPanelId) => void
}

function readOptionalWorkspace(ctx: Context): OptionalFeedWorkspace | undefined {
  const candidate = (ctx as { get(name: string): unknown }).get('uiWorkspace')
  return typeof candidate === 'object' && candidate !== null ? candidate : undefined
}

function readOptionalLayout(ctx: Context): OptionalFeedLayout | undefined {
  const candidate = (ctx as { get(name: string): unknown }).get('layout')
  return typeof candidate === 'object' && candidate !== null ? candidate : undefined
}

/** Browser services required by the Feed panel. */
export const inject = ['slots', 'locale', 'remote', 'remote.feeds']
/** Register Feed in Plugins while retaining its existing main-panel address.
 * @param ctx - browser services.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('feed', { en, zh }), 'ui-feed: dictionaries')
  const t = ctx.locale.bind('feed')
  const desktop = (
    window as Window & { orsusDesktop?: { readonly protocolVersion: number; readonly feeds?: DesktopFeedBridge } }
  ).orsusDesktop
  const discoverWechatFeedAccounts = async (signal: AbortSignal): Promise<WechatSetupState> => {
    const result = await ctx.remote.feeds.discoverWechatFeedAccounts(signal)
    if (!result.ok) throw new Error(result.error.message)
    return result.value
  }
  const queries: FeedInjected = {
    searchItems: async (request) => {
      const result = await ctx.remote.feeds.search(request)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    readItem: async (ref) => {
      const result = await ctx.remote.feeds.readItem(ref)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    listSubscriptions: async () => {
      const result = await ctx.remote.feeds.listSubscriptions()
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    upsertSubscription: async (request) => {
      const result = await ctx.remote.feeds.upsertSubscription(request)
      if (!result.ok) throw new Error(result.error.message)
    },
    removeSubscription: async (request) => {
      const result = await ctx.remote.feeds.removeSubscription(request)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    ...(desktop?.protocolVersion === 1 && desktop.feeds ? { desktop: desktop.feeds } : {}),
    mastodonConnection: async () => {
      const result = await ctx.remote.feeds.mastodonConnection()
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    beginMastodon: async (site, reconnect) => {
      const result = await ctx.remote.feeds.beginMastodon(site, reconnect)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    finishMastodon: async (id, code) => {
      const result = await ctx.remote.feeds.finishMastodon(id, code)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    finishMastodonResult: async (id) => {
      const result = await ctx.remote.feeds.finishMastodonResult(id)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    disconnectMastodon: async () => {
      const result = await ctx.remote.feeds.disconnectMastodon()
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    issuerConnections: async () => {
      const result = await ctx.remote.feeds.issuerConnections()
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    beginIssuer: async (provider, hint, reconnect) => {
      const result = await ctx.remote.feeds.beginIssuerResult(provider, hint, reconnect)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    finishIssuer: async (state) => {
      const result = await ctx.remote.feeds.finishIssuerResult(state)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    disconnectIssuer: async (provider, mode) => {
      const result = mode ? await ctx.remote.feeds.disconnectIssuer(provider, mode) : await ctx.remote.feeds.disconnectIssuer(provider)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    mailboxConnection: async (provider) => {
      const result = provider ? await ctx.remote.feeds.mailboxConnection(provider) : await ctx.remote.feeds.mailboxConnection()
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    connectMailbox: async (address, password, provider) => {
      const result = provider ? await ctx.remote.feeds.connectMailboxResult(address, password, provider)
        : await ctx.remote.feeds.connectMailboxResult(address, password)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    disconnectMailbox: async (provider) => {
      const result = provider ? await ctx.remote.feeds.disconnectMailbox(provider) : await ctx.remote.feeds.disconnectMailbox()
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    discoverWechatFeedAccounts,
    connectWechatFeedAccount: async (candidate, signal) => {
      const result = await ctx.remote.feeds.connectWechatFeedAccount(candidate, signal)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    enableWechatFeedProvider: async (signal) => {
      signal.throwIfAborted()
      const listed = await ctx.remote.pluginManager.listBundles()
      if (!listed.ok) throw new Error(listed.error.message)
      const bundle = listed.value.find(value => value.name === '@moonweaveai/orsus-experimental-messages-profile')
      if (!bundle || bundle.availability === 'missing' || bundle.error) {
        return { status: 'unavailable', reason: 'native-runtime-missing' }
      }
      signal.throwIfAborted()
      const changed = await ctx.remote.pluginManager.setBundleEnabled(bundle.name, true)
      signal.throwIfAborted()
      if (!changed.ok) throw new Error(changed.error.message)
      if (changed.value.application === 'restart-required') return { status: 'unavailable', reason: 'restart-required' }
      if (changed.value.application !== 'applied') return { status: 'unavailable', reason: 'setup-failed' }
      return discoverWechatFeedAccounts(signal)
    },
    maimaiNativeConnection: async () => {
      const result = await ctx.remote.feeds.maimaiNativeConnection()
      if (!result.ok) throw new Error(result.error.message)
      if (!result.value.ok) throw new Error(result.value.code)
      return result.value.value
    },
    appleNewsEditorialCacheConnection: async () => {
      const result = await ctx.remote.feeds.appleNewsEditorialCacheConnection()
      if (!result.ok) throw new Error(result.error.message)
      if (!result.value.ok) throw new Error(result.value.code)
      return result.value.value
    },
    connectAppleNewsEditorialCache: async () => {
      const result = await ctx.remote.feeds.connectAppleNewsEditorialCache()
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    disconnectAppleNewsEditorialCache: async () => {
      const result = await ctx.remote.feeds.disconnectAppleNewsEditorialCache()
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    appleNewsFollowingCacheConnection: async () => {
      const result = await ctx.remote.feeds.appleNewsFollowingCacheConnection()
      if (!result.ok) throw new Error(result.error.message)
      if (!result.value.ok) throw new Error(result.value.code)
      return result.value.value
    },
    connectAppleNewsFollowingCache: async () => {
      const result = await ctx.remote.feeds.connectAppleNewsFollowingCache()
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    disconnectAppleNewsFollowingCache: async () => {
      const result = await ctx.remote.feeds.disconnectAppleNewsFollowingCache()
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    appleNewsCacheConnection: async () => {
      const result = await ctx.remote.feeds.appleNewsCacheConnection()
      if (!result.ok) throw new Error(result.error.message)
      if (!result.value.ok) throw new Error(result.value.code)
      return result.value.value
    },
    connectAppleNewsCache: async () => {
      const result = await ctx.remote.feeds.connectAppleNewsCache()
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    disconnectAppleNewsCache: async () => {
      const result = await ctx.remote.feeds.disconnectAppleNewsCache()
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    lizhiNativeConnection: async () => {
      const result = await ctx.remote.feeds.lizhiNativeConnection()
      if (!result.ok) throw new Error(result.error.message)
      if (!result.value.ok) throw new Error(result.value.code)
      return result.value.value
    },
    connectLizhiNative: async (countryCode, phone, password, reconnect, signal) => {
      const result = await ctx.remote.feeds.connectLizhiNative(countryCode, phone, password, reconnect, signal)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    disconnectLizhiNative: async () => {
      const result = await ctx.remote.feeds.disconnectLizhiNative()
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    doubanNativeConnection: async () => {
      const result = await ctx.remote.feeds.doubanNativeConnection()
      if (!result.ok) throw new Error(result.error.message)
      if (!result.value.ok) throw new Error(result.value.code)
      return result.value.value
    },
    connectDoubanNative: async (reconnect, signal) => {
      const result = await ctx.remote.feeds.connectDoubanNative(reconnect, signal)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    disconnectDoubanNative: async () => {
      const result = await ctx.remote.feeds.disconnectDoubanNative()
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    beRealNativeConnection: async () => {
      const result = await ctx.remote.feeds.beRealNativeConnection()
      if (!result.ok) throw new Error(result.error.message)
      if (!result.value.ok) throw new Error(result.value.code)
      return result.value.value
    },
    beginBeRealNative: async (phone, reconnect) => {
      const result = await ctx.remote.feeds.beginBeRealNative(phone, reconnect)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    completeBeRealNativeChallenge: async (state, validation) => {
      const result = await ctx.remote.feeds.completeBeRealNativeChallenge(state, validation)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    finishBeRealNative: async (state, code) => {
      const result = await ctx.remote.feeds.finishBeRealNative(state, code)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    cancelBeRealNative: async (state) => {
      const result = await ctx.remote.feeds.cancelBeRealNative(state)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    disconnectBeRealNative: async () => {
      const result = await ctx.remote.feeds.disconnectBeRealNative()
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    yangshipinNativeConnection: async () => {
      const result = await ctx.remote.feeds.yangshipinNativeConnection()
      if (!result.ok) throw new Error(result.error.message)
      if (!result.value.ok) throw new Error(result.value.code)
      return result.value.value
    },
    beginYangshipinNative: async (countryCode, phone, reconnect) => {
      const result = await ctx.remote.feeds.beginYangshipinNative(countryCode, phone, reconnect)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    answerYangshipinNativeChallenge: async (state, answer) => {
      const result = await ctx.remote.feeds.answerYangshipinNativeChallenge(state, answer)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    finishYangshipinNative: async (state, code) => {
      const result = await ctx.remote.feeds.finishYangshipinNative(state, code)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    cancelYangshipinNative: async (state) => {
      const result = await ctx.remote.feeds.cancelYangshipinNative(state)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    disconnectYangshipinNative: async () => {
      const result = await ctx.remote.feeds.disconnectYangshipinNative()
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    appleNewsLocalConnection: async () => {
      const result = await ctx.remote.feeds.appleNewsLocalConnection()
      if (!result.ok) throw new Error(result.error.message)
      if (!result.value.ok) throw new Error(result.value.code)
      return result.value.value
    },
    connectAppleNewsLocal: async () => {
      const result = await ctx.remote.feeds.connectAppleNewsLocal()
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    disconnectAppleNewsLocal: async () => {
      const result = await ctx.remote.feeds.disconnectAppleNewsLocal()
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    beginMaimaiNative: async (countryCode, phone, reconnect) => {
      const result = await ctx.remote.feeds.beginMaimaiNative(countryCode, phone, reconnect)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    answerMaimaiNativeChallenge: async (state, answer) => {
      const result = await ctx.remote.feeds.answerMaimaiNativeChallenge(state, answer)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    finishMaimaiNative: async (state, code) => {
      const result = await ctx.remote.feeds.finishMaimaiNative(state, code)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    completeMaimaiNativeWidget: async (state, validation) => {
      const result = await ctx.remote.feeds.completeMaimaiNativeWidget(state, validation)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    cancelMaimaiNative: async (state) => {
      const result = await ctx.remote.feeds.cancelMaimaiNative(state)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    disconnectMaimaiNative: async () => {
      const result = await ctx.remote.feeds.disconnectMaimaiNative()
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    platformConnections: async () => {
      const result = await ctx.remote.feeds.platformConnections()
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    disconnectPlatformAccount: async (source) => {
      const result = await ctx.remote.feeds.disconnectPlatformAccount(source)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    catalog: async () => {
      const result = await ctx.remote.feeds.catalog()
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    readInput: async (source, flow, input) => {
      const result = await ctx.remote.feeds.readInput(source, flow, input)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    read: async (source, flow) => {
      const result = await ctx.remote.feeds.read(source, flow)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
  }
  const injectQueries = (): FeedInjected => {
    const workspace = readOptionalWorkspace(ctx)
    const startSession = typeof workspace?.startSession === 'function'
      ? workspace.startSession.bind(workspace)
      : undefined
    if (startSession === undefined) return queries
    return {
      ...queries,
      askAgent: (prompt) => {
        if (workspace?.newSessionTarget !== undefined && workspace.newSessionTarget.getSnapshot() === undefined) {
          throw new Error(t('askAgentNoWorkspace'))
        }
        const layout = readOptionalLayout(ctx)
        const selectPanel = typeof layout?.selectPanel === 'function' ? layout.selectPanel.bind(layout) : undefined
        startSession(undefined, {
          fresh: true,
          prompt,
          ...(selectPanel === undefined ? {} : {
            source: { id: PANEL, label: t('panel'), restore: () => { selectPanel(PANEL) } },
          }),
        })
      },
    }
  }
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL, locale: 'feed', inject: injectQueries }, FeedPage))
  ctx.slots.inject('plugins.item', () => ctx.slots.register({
    name: 'plugins.item', id: PANEL, order: 11, label: () => t('panel'), locale: 'feed', inject: injectQueries,
  }, FeedPluginPage))
}
