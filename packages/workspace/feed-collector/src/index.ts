/** Public feed collection for authenticated Cantilune clients. */
import { Service, type Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/dsh-brand'
import { Remote, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import z from '@moonweaveai/schemastery'
import { DEFAULT_USER_AGENT, HttpFetchProvider, requestAlternatePublicGet } from '@moonweaveai/dsh-web-fetch-http'
import { FeedAccountError } from './account-errors.ts'
import { AppleNewsCacheError, AppleNewsCachedChannelAccount, createAppleNewsCacheSystem, appleNewsChannelId,
  type AppleNewsCachedChannelProvider } from './apple-news-cache-provider.ts'
import { AppleNewsCachedFollowingAccount, createAppleNewsFollowingCacheSystem,
  type AppleNewsCachedFollowingProvider } from './apple-news-following-cache-provider.ts'
import { AppleNewsEditorialCacheAccount, createAppleNewsEditorialCacheSystem,
  type AppleNewsEditorialCacheProvider, type AppleNewsEditorialCacheView } from './apple-news-editorial-cache-provider.ts'
import type { AppleNewsEditorialCacheConnection } from './apple-news-cache-types.ts'
import { appleNewsLocalFlow, appleNewsPublicMetadataFetch } from './apple-news-local.ts'
import { AppleNewsNativeError, AppleNewsNativeSavedProvider, createAppleNewsNativeSystem, type AppleNewsNativeFeedProvider } from './apple-news-native-provider.ts'
import type { AppleNewsNativeConnection } from './apple-news-local-types.ts'
import { boundedFeedResponse, boundedFetch, FeedHttpError } from './bounded-fetch.ts'
import { feedCatalog } from './catalog.ts'
import { FeedCollection, type FeedCollectionSnapshot } from './collection.ts'
import type {} from './desktop-provider.ts'
import type { DesktopFeedSource } from './desktop-types.ts'
import { FeedRequestIntervals } from './feed-request-intervals.ts'
import { GmxMailbox } from './gmx.ts'
import { heldFeedFlows } from './held-flows.ts'
import { getInputAdapter, inputSources } from './input-routes.ts'
import { IssuerAccounts } from './issuer-account.ts'
import { issuerNativeSource, issuerProviderForSource, issuerResource, issuerSearchResource } from './issuer-providers.ts'
import { mailboxProviders, type MailboxProviderId } from './mailbox-providers.ts'
import { MastodonAccount } from './mastodon.ts'
import { LizhiNativeAccount } from './audio-lizhi-native-account.ts'
import { lizhiNativeMobile } from './audio-lizhi-native-protocol.ts'
import type { LizhiNativeConnection } from './audio-lizhi-native-types.ts'
import { DoubanNativeAccount } from './audio-douban-native-account.ts'
import type { DoubanNativeConnection } from './audio-douban-native-types.ts'
import { YangshipinNativeAccount } from './yangshipin-native-account.ts'
import { resolveYangshipinNativeClient } from './yangshipin-native-protocol.ts'
import type { YangshipinNativeAuthorization, YangshipinNativeAuthorizationState, YangshipinNativeChallengeAnswer,
  YangshipinNativeCompletion, YangshipinNativeConnection } from './yangshipin-native-types.ts'
import { BeRealNativeAccount } from './bereal-native-account.ts'
import { beRealNativeResource } from './platform-batches/wave7/bereal-native-protocol.ts'
import type { BeRealNativeAuthorization, BeRealNativeAuthorizationState, BeRealNativeCompletion,
  BeRealNativeConnection } from './bereal-native-types.ts'
import { MaimaiNativeAccount } from './maimai-native-account.ts'
import { maimaiNativeCollection } from './maimai-native-feeds.ts'
import { resolveMaimaiNativeClient } from './maimai-native-protocol.ts'
import type { WechatFeedOnboarding, WechatSetupCandidateId, WechatSetupState } from './wechat-onboarding-types.ts'
import type { MaimaiNativeAuthorization, MaimaiNativeAuthorizationState, MaimaiNativeCompletion,
  MaimaiNativeConnection } from './maimai-native-types.ts'
import { installFeedTools, type FeedListOverview, type FeedModelAccess, type FeedModelAuthorization, type FeedSourcesListing, type FeedSubscribeResult } from './model-tools.ts'
import { buildExcerpt, enrichFeedItem, safeMediaUrl, stripHtmlToText } from './media-extract.ts'
import { mergeAndRankCrossSourceHits, searchPublicDiscovery } from './cross-source-search.ts'
import { searchSourceLive } from './source-live-search.ts'
import { parseFeed } from './parse.ts'
import { PlatformAccounts } from './platform-account.ts'
import { hasPublicArticleReader, publicArticleUrl, readPublicArticle } from './public-article-reader.ts'
import { PublicWebSearch } from './public-web-search.ts'
import { publicWebScope } from './public-web-sites.ts'
import { indexedFeedDetailRoutes, indexedFeedSearchRoutes, nativeFeedDetailRoutes, nativeFeedSearchRoutes, type InstanceFeedSearchRoute, type NativeFeedSearchRoute } from './public-api.ts'
import { PublisherFeeds, publisherSource } from './publisher-feeds.ts'
import { mailboxProfile, mailboxSelection, type MailboxSelection } from './routes/mailbox-inputs.ts'
import { routes, type FeedRoute } from './routes.ts'
import { openFeedSubscriptions, type FeedSubscriptionHandle } from './subscriptions.ts'
import { readWechatMessageArticle, wechatMessageFlow, wechatMessageSelection, type WechatMessageFeedProvider,
  type WechatMessageSelection } from './wechat-message-provider.ts'

import type { FeedAccountResult, FeedCrossSourceSearchRequest, FeedFlow, FeedInputKind, FeedItemRef, FeedItemResult, FeedMediaType, FeedReadResult, FeedSearchHit, FeedSearchRequest, FeedSearchResult, FeedSource, FeedSourceId, FeedSubscription, FeedSubscriptionList, FeedSubscriptionRequest, FeedUnavailableReason, IssuerAuthorization, IssuerCompletionResult, IssuerConnection, IssuerProviderId, MailboxConnection, MastodonAttemptId, MastodonAuthorization, MastodonConnection, ParsedFeedItem, PlatformAccountConnection } from './types.ts'
export type { FeedCrossSourceSearchRequest, FeedFlow, FeedMediaType, FeedReadResult, FeedSource, FeedSourceId, PlatformAccountConnection } from './types.ts'
export {
  auditCatalogSearchCoverage, resolveCatalogSearchSpec, resolveCatalogSearchSpecByName,
  type CatalogSearchCoverageAudit, type CatalogSearchStrategy, type CatalogSourceSearchSpec,
} from './catalog-search-registry.ts'
export {
  decodeHexAndUnicodeEscapes, isBlockedSearchResult, matchesQueryRelevance, query360Search,
  queryBingRss, queryDuckDuckGoLite, querySo360Web, queryYahooWeb, resolveSourceDomain,
  searchSiteLive, searchSourceLive, type LiveSourceRecord,
} from './source-live-search.ts'
export {
  queryApplePodcasts, queryBangumi, queryCrossref, queryHuggingFace, queryMyAnimeList,
  queryNpm, queryPackagist, queryRubyGems, queryToutiao, queryWeRead,
} from './platform-live-search.ts'

function beRealNativeFlow(name: string | undefined, flow: FeedFlow): boolean {
  return name === 'BeReal' && (flow === 'F2' || flow === 'F5')
}

function appleNewsEditorialView(name: string | undefined, flow: FeedFlow): AppleNewsEditorialCacheView | undefined {
  if (name !== 'Apple News') return undefined
  return flow === 'F1' ? 'top-stories' : flow === 'F4' ? 'trending' : undefined
}

function mastodonFlow(name: string | undefined, flow: FeedFlow): 'F2' | 'F6' | undefined {
  if (flow === 'F2' && (name === 'Mastodon' || name === 'ActivityPub实例')) return flow
  if (flow === 'F6' && name === 'Mastodon') return flow
}

function mastodonSearchFlow(name: string, flows: readonly FeedFlow[]): 'F3' | undefined {
  if (flows.includes('F3') && (name === 'Mastodon' || name === 'ActivityPub实例')) return 'F3'
}

const FLAGSHIP_PUBLIC_INSTANCES: Readonly<Record<string, string>> = {
  Lemmy: 'https://lemmy.world',
  Misskey: 'https://misskey.io',
  Pixelfed: 'https://pixelfed.social',
  'Pleroma Akkoma': 'https://pleroma.soykaf.com',
  'WordPress.com': 'https://public-api.wordpress.com',
}

function isHttpsFeedUrl(url: URL): boolean {
  return url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash
}

function selectedInstance(resource: string | undefined): URL | undefined {
  if (resource === undefined || resource.length > 2048) return undefined
  const url = URL.parse(resource.trim())
  if (url && isHttpsFeedUrl(url) && !url.search) return url
}

function collectedSelection(entry: Pick<FeedCollectionSnapshot, 'flow' | 'resource'>): string {
  return JSON.stringify([entry.flow, entry.resource])
}

const desktopIssuerAlternatives = new Map<string, { collection: readonly FeedFlow[]; search?: FeedFlow; detail?: readonly FeedFlow[] }>([
  ['MyAnimeList', { collection: ['F1'], search: 'F1', detail: ['F1'] }],
  ['DeviantArt', { collection: ['F2', 'F3'], search: 'F2', detail: ['F2', 'F3'] }],
  ['SoundCloud', { collection: ['F2', 'F3'], search: 'F2', detail: ['F2', 'F3'] }],
  ['Nexus Mods', { collection: ['F2'], search: 'F2', detail: ['F2'] }],
  ['Product Hunt', { collection: ['F2'] }],
  ['Plurk', { collection: ['F2'] }],
  ['VK', { collection: ['F1', 'F2', 'F3', 'F5', 'F6'] }],
  ['Nextdoor', { collection: ['F5'] }],
  ['Ebay', { collection: ['F2', 'F5', 'F6'], detail: ['F5', 'F6'] }],
  ['AliExpress', { collection: ['F1', 'F2', 'F5'] }],
  ['Roboflow Universe', { collection: ['F2'], detail: ['F2'] }],
])

type CollectionAccount = { kind: 'issuer'; provider: IssuerProviderId; key: string | null }
  | { kind: 'desktop'; descriptor: DesktopFeedSource }

type NativeSearchAccount = { kind: 'public'; flow: FeedFlow; key: undefined }
  | { kind: 'mastodon'; flow: FeedFlow; key: string | null; origin: string | undefined }
  | { kind: 'issuer'; flow: FeedFlow; provider: IssuerProviderId; key: string | null; resource: string | undefined }
  | { kind: 'desktop'; flow: FeedFlow; key: string | null | undefined }
  | { kind: 'mailbox'; flow: FeedFlow; key: string | null; selection: MailboxSelection; resource: string | undefined }

function collectionIssuer(name: string, flow: FeedFlow, resource: string | undefined) {
  const issuer = issuerProviderForSource(name)
  if (!issuer?.flowsBySource[name]?.includes(flow)) return undefined
  const selection = issuerResource(issuer, name, flow)
  if (resource === undefined ? selection === undefined : selection && (!selection.publicFallback
    || selection.patterns[flow]?.test(resource))) {
    return issuer
  }
}

function desktopOwnsSelection(name: string, flow: FeedFlow, resource: string): boolean {
  return name === 'Levels.fyi' && flow === 'F5' && resource.length <= 100 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(resource)
    || name === 'Patreon' && flow === 'F5'
      && /^https:\/\/www\.patreon\.com\/(?:c(?:w)?\/)?[A-Za-z0-9][A-Za-z0-9_-]{0,63}(?:\/posts)?\/?$/.test(resource)
    || name === 'Ko-fi' && flow === 'F5' && /^member:https:\/\/ko-fi\.com\/[A-Za-z0-9][A-Za-z0-9_-]{0,79}\/posts\/?$/.test(resource)
    || name === 'Google Scholar' && flow === 'F2' && resource === 'gmail'
    || name === '腾讯自选股' && (flow === 'F2' || flow === 'F6') && /^[1-9]\d{0,11}$/.test(resource)
    || name === 'Nextdoor' && flow === 'F5' && /^https:\/\/nextdoor\.com\/profile\/[A-Za-z0-9_-]{1,128}\/?$/.test(resource)
    || name === 'Steam' && (flow === 'F2' && (resource === 'friends' || resource === 'followed')
      || flow === 'F6' && (resource === 'wishlist' || resource === 'recent'))
}

/** Collection limits applied by the Host. */
export interface Config {
  /** Deadline for one provider read, in milliseconds. */
  timeoutMs: number
  /** Maximum response bytes accepted by a Host read. */
  maxBytes: number
  /** Maximum number of items retained in one snapshot. */
  maxItems: number
  /** Maximum UTF-8 bytes retained from a provider-supplied item body. */
  maxItemBodyBytes?: number
  /** Byte limit per native News record-store snapshot, copied database plus WAL, or decoder output. */
  appleNewsCacheMaxBytes?: number
  /** Interval between automatic collection rounds and lifetime of a cached fixed-feed read, in milliseconds. */
  refreshIntervalMs: number
  /** Maximum concurrent reads of caller-selected public URLs. */
  maxInputReads: number
  /** Maximum same-origin redirects for caller-selected public URLs. */
  maxInputRedirects: number
  /** How long a Mastodon code can be submitted after registration. */
  mastodonAuthorizationTimeoutMs: number
  /** Authorization broker that exchanges issuer application codes. */
  authorizationBroker: string
  /** SearXNG engines used for explicit public site searches. Defaults to Bing, DuckDuckGo, Brave, and Google. */
  publicWebEngines?: readonly string[]
  /** Allow agent sessions (Work Sessions, Space Chat, Duty, Subagents) to invoke feed tools. Defaults to true. */
  allowAgentFeedTools?: boolean
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Public feed controller for authenticated clients. */
    feedController: FeedController
    /** Optional access to authorized WeChat subscription messages. */
    wechatMessageFeedProvider: WechatMessageFeedProvider
    /** Optional local WeChat source discovery and owner authorization. */
    wechatFeedOnboarding: WechatFeedOnboarding
    /** Optional fixed-container News cache carrier, separate from saved-story consent. */
    appleNewsCachedChannelProvider: AppleNewsCachedChannelProvider
    appleNewsCachedFollowingProvider: AppleNewsCachedFollowingProvider
    appleNewsEditorialCacheProvider: AppleNewsEditorialCacheProvider
  }
}

/** Serve the catalog and coalesce bounded reads of the same public stream. */
export default class FeedController extends TypertRemoteService {
  static inject = ['typert', 'credentials', 'storageDomain']
  static Config = z.object({
    timeoutMs: z.number().min(100).max(60000).step(1).default(10000),
    maxBytes: z.number().min(1024).max(8388608).step(1).default(2097152),
    maxItems: z.number().min(1).max(100).step(1).default(30),
    maxItemBodyBytes: z.number().min(256).max(524288).step(1).default(65536),
    appleNewsCacheMaxBytes: z.number().min(1048576).max(1073741824).step(1).default(134217728),
    refreshIntervalMs: z.number().min(1000).max(3600000).step(1).default(60000),
    maxInputReads: z.number().min(1).max(16).step(1).default(4),
    maxInputRedirects: z.number().min(0).max(10).step(1).default(3),
    mastodonAuthorizationTimeoutMs: z.number().min(1000).max(900000).step(1).default(300000),
    authorizationBroker: z.string().default('https://auth.moonweaveai.org'),
    publicWebEngines: z.array(z.string().pattern(/^[a-z0-9][a-z0-9 _-]{0,39}$/)).min(1).max(8).default(['bing', 'duckduckgo', 'brave', 'google']),
    allowAgentFeedTools: z.boolean().default(true),
  })

  private subscriptions: FeedSubscriptionHandle | undefined
  private readonly mastodon?: MastodonAccount
  private readonly maimai?: MaimaiNativeAccount
  private readonly lizhi?: LizhiNativeAccount
  private readonly douban?: DoubanNativeAccount
  private readonly beReal?: BeRealNativeAccount
  private readonly yangshipin?: YangshipinNativeAccount
  private readonly appleNews: AppleNewsNativeFeedProvider | undefined
  private readonly appleNewsCache: AppleNewsCachedChannelProvider | undefined
  private readonly appleNewsFollowingCache: AppleNewsCachedFollowingProvider | undefined
  private readonly appleNewsEditorialCache: AppleNewsEditorialCacheProvider | undefined
  private readonly issuers?: IssuerAccounts
  private readonly publishers?: PublisherFeeds
  private readonly platformAccounts?: PlatformAccounts
  private readonly mailboxes = new Map<MailboxProviderId, GmxMailbox>()
  private readonly inputFetcher: HttpFetchProvider
  private readonly activityFetcher: HttpFetchProvider
  private activeInputReads = 0
  private readonly requestIntervals = new FeedRequestIntervals()
  private readonly lifetime = new AbortController()
  private readonly reads = new Map<string, { result: Promise<FeedReadResult>; expiresAt: number }>()
  private readonly collection: FeedCollection
  private readonly nativeResults: FeedCollection
  private readonly webResults: PublicWebSearch

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'feedController', { namespace: 'feeds' })
    this.collection = new FeedCollection(config.maxBytes)
    this.nativeResults = new FeedCollection(config.maxBytes)
    const limits = {
      directOnly: true,
      maxResponseBytes: config.maxBytes,
      maxBodyChars: config.maxBytes,
      timeoutMs: config.timeoutMs,
      maxRedirects: config.maxInputRedirects,
      userAgent: DEFAULT_USER_AGENT,
    }
    this.inputFetcher = new HttpFetchProvider(limits)
    const appleNewsProvider = ctx.get('appleNewsNativeFeedProvider')
    const appleNewsCacheProvider = ctx.get('appleNewsCachedChannelProvider')
    const appleNewsFollowingCacheProvider = ctx.get('appleNewsCachedFollowingProvider')
    const appleNewsEditorialCacheProvider = ctx.get('appleNewsEditorialCacheProvider')
    this.appleNews = appleNewsProvider
    this.appleNewsCache = appleNewsCacheProvider
    this.appleNewsFollowingCache = appleNewsFollowingCacheProvider
    this.appleNewsEditorialCache = appleNewsEditorialCacheProvider
    this.webResults = new PublicWebSearch(this.inputFetcher, config, config.publicWebEngines)
    const broker = new URL(config.authorizationBroker)
    if (broker.protocol !== 'https:' || broker.username || broker.password || broker.port) {
      throw new Error('Invalid authorization broker')
    }
    const credentials = ctx.get('credentials')
    if (credentials) {
      if (!this.appleNews) {
        const appleLimits = { maxBytes: config.maxBytes, maxItems: config.maxItems, timeoutMs: config.timeoutMs }
        this.appleNews = new AppleNewsNativeSavedProvider(credentials, this.lifetime.signal, appleLimits,
          createAppleNewsNativeSystem(appleLimits), appleNewsPublicMetadataFetch(this.inputFetcher, this.lifetime.signal))
      }
      if (!this.appleNewsCache) {
        const resolved = FeedController.Config(config.appleNewsCacheMaxBytes === undefined
          ? {} : { appleNewsCacheMaxBytes: config.appleNewsCacheMaxBytes })
        const appleLimits = { maxBytes: resolved.appleNewsCacheMaxBytes, maxItems: config.maxItems, timeoutMs: config.timeoutMs }
        this.appleNewsCache = new AppleNewsCachedChannelAccount(credentials, this.lifetime.signal, appleLimits,
          createAppleNewsCacheSystem(appleLimits), appleNewsPublicMetadataFetch(this.inputFetcher, this.lifetime.signal))
      }
      if (!this.appleNewsFollowingCache) {
        const resolved = FeedController.Config(config.appleNewsCacheMaxBytes === undefined
          ? {} : { appleNewsCacheMaxBytes: config.appleNewsCacheMaxBytes })
        const appleLimits = { maxBytes: resolved.appleNewsCacheMaxBytes, maxItems: config.maxItems, timeoutMs: config.timeoutMs }
        this.appleNewsFollowingCache = new AppleNewsCachedFollowingAccount(credentials, this.lifetime.signal, appleLimits,
          createAppleNewsCacheSystem(appleLimits), createAppleNewsFollowingCacheSystem(appleLimits),
          appleNewsPublicMetadataFetch(this.inputFetcher, this.lifetime.signal))
      }
      if (!this.appleNewsEditorialCache) {
        const resolved = FeedController.Config(config.appleNewsCacheMaxBytes === undefined
          ? {} : { appleNewsCacheMaxBytes: config.appleNewsCacheMaxBytes })
        const appleLimits = { maxBytes: resolved.appleNewsCacheMaxBytes, maxItems: config.maxItems, timeoutMs: config.timeoutMs }
        this.appleNewsEditorialCache = new AppleNewsEditorialCacheAccount(credentials, this.lifetime.signal, appleLimits,
          createAppleNewsEditorialCacheSystem(appleLimits), appleNewsPublicMetadataFetch(this.inputFetcher, this.lifetime.signal))
      }
      this.mastodon = new MastodonAccount(credentials, this.inputFetcher, this.lifetime.signal, config.mastodonAuthorizationTimeoutMs, {
        broker: config.authorizationBroker, fetchImpl: fetch, timeoutMs: config.timeoutMs,
      })
      this.issuers = new IssuerAccounts(credentials, config.authorizationBroker, this.lifetime.signal,
        config.mastodonAuthorizationTimeoutMs, fetch, config.timeoutMs,
        { maxItems: config.maxItems, maxBytes: config.maxBytes, maxInputReads: config.maxInputReads })
      this.publishers = new PublisherFeeds(credentials, config.authorizationBroker, config.timeoutMs, config.maxBytes, fetch)
      this.platformAccounts = new PlatformAccounts(credentials, this.lifetime.signal)
      this.maimai = new MaimaiNativeAccount(credentials, this.lifetime.signal, resolveMaimaiNativeClient(undefined, config.maxBytes),
        config.timeoutMs, config.mastodonAuthorizationTimeoutMs, fetch)
      this.yangshipin = new YangshipinNativeAccount(credentials, this.lifetime.signal,
        resolveYangshipinNativeClient(undefined, config.maxBytes), config.timeoutMs, config.mastodonAuthorizationTimeoutMs, fetch)
      this.lizhi = new LizhiNativeAccount(credentials, this.lifetime.signal, config.timeoutMs,
        config.mastodonAuthorizationTimeoutMs, config.maxBytes, fetch)
      this.douban = new DoubanNativeAccount(credentials, this.lifetime.signal, config.timeoutMs,
        config.mastodonAuthorizationTimeoutMs, config.maxBytes, fetch)
      this.beReal = new BeRealNativeAccount(credentials, this.lifetime.signal, config.timeoutMs,
        config.mastodonAuthorizationTimeoutMs, config.maxBytes, fetch)
      for (const provider of mailboxProviders) {
        this.mailboxes.set(provider.id, new GmxMailbox(credentials, this.lifetime.signal, config.timeoutMs, undefined, provider))
      }
    }
    this.activityFetcher = new HttpFetchProvider({
      ...limits,
      accept: 'application/activity+json, application/ld+json; profile="https://www.w3.org/ns/activitystreams", application/jrd+json',
    })
    ctx.effect(() => () => {
      this.lifetime.abort()
      if (!appleNewsProvider) this.appleNews?.dispose()
      if (!appleNewsCacheProvider) this.appleNewsCache?.dispose()
      if (!appleNewsFollowingCacheProvider) this.appleNewsFollowingCache?.dispose()
      if (!appleNewsEditorialCacheProvider) this.appleNewsEditorialCache?.dispose()
    })
    installFeedTools(ctx, {
      enabled: config.allowAgentFeedTools !== false,
      access: (source, mode, flow, resource, ref) => this.modelAccess(brandString<FeedSourceId>(source.id), source.name,
        mode, flow, resource, ref),
      search: (request, signal, authorization) => this.searchVisible(request, signal, authorization),
      searchAcrossSources: (request, signal, authorization) => this.searchAcrossSources(request, signal, authorization),
      listOverview: (limit, mediaType) => this.listFeedOverview(limit, mediaType),
      listCatalog: filter => Promise.resolve(this.listCatalogForTool(filter)),
      setSubscription: request => this.setSubscriptionForTool(request),
      read: (source, ref, signal, authorization) => this.readRetained(ref, signal, brandString<FeedSourceId>(source.id), authorization),
      readByTarget: (target, signal, authorization) => this.readByTarget(target, signal, authorization),
    })
  }

  protected async [Service.init](): Promise<void> {
    const loadPublisherLabels = async () => {
      try {
        await this.publishers?.initialize()
      } catch {
        this.ctx.logger.warn('Could not check publisher feed entitlement')
      }
    }
    this.ctx.on('credentials/reference-updated', () => { void loadPublisherLabels() })
    await loadPublisherLabels()
    const subscriptions = await openFeedSubscriptions(this.ctx.storageDomain, {
      intervalMs: this.config.refreshIntervalMs,
      maxItems: this.config.maxItems,
      now: () => new Date().toISOString(),
      collect: (value, signal, accountKey) => this.collectSubscription(value, signal, accountKey),
      accountKey: value => this.accountKey(value.source, value.flow, value.resource),
      onResult: () => {},
      onError: (_value, reason) => { this.ctx.logger.warn(`Feed subscription refresh failed: ${reason}`) },
    })
    this.subscriptions = subscriptions
    this.ctx.effect(() => async () => {
      this.lifetime.abort()
      await subscriptions.close()
      this.subscriptions = undefined
    })
  }

  /** List the Host owner's saved subscriptions and latest outcomes.
   * @returns Saved subscriptions.
   */
  @Remote
  async listSubscriptions(): Promise<FeedSubscriptionList> {
    const items = (await this.ownerSubscriptions().visible()).map(({ snapshot, accountKey, ...value }) => ({
      ...value,
      ...(snapshot && { snapshot: this.collection.project({ ...value, accountKey, snapshot: { ...snapshot, status: 'ok' } }) }),
    }))
    return { items, refreshIntervalMs: this.config.refreshIntervalMs }
  }

  /** Save a supported subscription for automatic refresh.
   * @param request - Source, flow, optional resource, and enabled state.
   * @returns Resolution after durable storage.
   */
  @Remote
  async upsertSubscription(request: FeedSubscriptionRequest): Promise<void> {
    const subscriptions = this.ownerSubscriptions()
    if (!this.supportsSubscription(request)) throw new Error('Unsupported feed subscription')
    const resource = this.collectionResource(request.source, request.flow, request.resource)
    await subscriptions.upsert({ source: request.source, flow: request.flow, enabled: request.enabled,
      ...(resource !== undefined && { resource }) })
  }

  /** Remove a saved subscription.
   * @param request - Subscription identity.
   * @returns Whether a subscription was removed.
   */
  @Remote
  async removeSubscription(request: FeedSubscriptionRequest): Promise<boolean> {
    const subscriptions = this.ownerSubscriptions()
    const { resource: selected, ...identity } = request
    const resource = this.collectionResource(request.source, request.flow, selected)
    return subscriptions.remove({ ...identity, ...(resource !== undefined && { resource }) })
  }

  private collectionResource(source: FeedSourceId, flow: FeedFlow, resource: string | undefined): string | undefined {
    if (flow !== 'F2' || resource !== undefined && resource !== 'followedUpdates'
      || !feedCatalog.some(entry => entry.id === source && entry.name === 'WhatsApp Channels')) return resource
    // Retained references use the stored selection, including the earlier explicit updates view.
    const saved = this.subscriptions?.list().filter(entry => entry.source === source && entry.flow === flow)
    if (saved?.some(entry => entry.resource === resource)) return resource
    return saved?.some(entry => entry.resource === 'followedUpdates') ? 'followedUpdates' : undefined
  }

  private ownerSubscriptions(): NonNullable<typeof this.subscriptions> {
    if (!this.isOwner()) throw new Error('Feed subscriptions require the Host owner')
    if (!this.subscriptions) throw new Error('Feed subscriptions are unavailable')
    return this.subscriptions
  }

  private isOwner(): boolean {
    return this.ctx.invocation?.peer.principal.kind === 'owner'
  }

  private async accountKey(source: FeedSourceId, flow: FeedFlow, resource: string | undefined): Promise<string | null | undefined> {
    const name = feedCatalog.find(row => row.id === source)?.name
    if (name === undefined || resource !== undefined && publisherSource(name, flow, resource)) return null
    if (wechatMessageFlow(name, flow)) {
      const selection = wechatMessageSelection(name, flow, resource)
      const provider = this.wechatProvider(selection)
      try { return await provider?.accountKey(this.lifetime.signal) ?? null }
      catch (error) { void error; return null }
    }
    if (name === '荔枝FM' && flow === 'F2') return resource === undefined ? await this.lizhi?.accountKey() ?? null : null
    if (name === '豆瓣FM' && (flow === 'F1' || flow === 'F2' || flow === 'F6')) {
      return resource === undefined ? await this.douban?.accountKey() ?? null : null
    }
    if (name === '央视频' && flow === 'F2') return resource === undefined ? await this.yangshipin?.accountKey() ?? null : null
    if (beRealNativeFlow(name, flow)) return (flow === 'F2' || flow === 'F5') && beRealNativeResource(flow, resource) ? await this.beReal?.accountKey() ?? null : null
    if (maimaiNativeCollection(name, flow)) return resource === undefined ? await this.maimai?.accountKey() ?? null : null
    if (appleNewsEditorialView(name, flow)) {
      return resource === undefined ? await this.appleNewsEditorialCache?.accountKey(this.lifetime.signal) ?? null : null
    }
    if (name === 'Apple News' && flow === 'F2') {
      return resource !== undefined && appleNewsChannelId(resource)
        ? await this.appleNewsFollowingCache?.accountKey(this.lifetime.signal) ?? null : null
    }
    if (name === 'Apple News' && flow === 'F5') {
      return resource !== undefined && appleNewsChannelId(resource)
        ? await this.appleNewsCache?.accountKey(this.lifetime.signal) ?? null : null
    }
    if (appleNewsLocalFlow(name, flow)) return resource === undefined
      ? await this.appleNews?.accountKey(this.lifetime.signal) ?? null : null
    if (resource === undefined && mastodonFlow(name, flow)) return await this.mastodon?.accountKey() ?? null
    const selector = resource?.trim()
    const mailbox = mailboxProfile(name)
    if (mailbox?.flows.some(value => value === flow) && (selector === undefined || !desktopOwnsSelection(name, flow, selector))) {
      return mailboxSelection(mailbox, flow, selector) ? await this.mailboxes.get(mailbox.provider)?.accountKey() ?? null : null
    }
    const selected = await this.collectionAccount(source, name, flow, selector)
    if (selected?.kind !== 'desktop') return selected ? selected.key : undefined
    if (selected.descriptor.publicFlows?.includes(flow)) return undefined
    const scopedConnection = selected.descriptor.instanceFlows?.includes(flow)
      || name === 'Google Scholar' && flow === 'F2' && selector === 'gmail'
    return await this.ctx.get('desktopFeedProvider')?.accountKey(source, flow, this.lifetime.signal, undefined,
      scopedConnection ? selector : undefined) ?? null
  }

  private async collectionAccount(source: FeedSourceId, name: string, flow: FeedFlow,
    resource: string | undefined): Promise<CollectionAccount | undefined> {
    const issuer = collectionIssuer(name, flow, resource)
    const desktop = this.desktopSource(source, flow, resource)
    if (issuer) {
      const key = await this.issuers?.accountKey(issuer.id, flow, resource) ?? null
      const publicProject = name !== 'Roboflow Universe' || resource?.startsWith('https://universe.roboflow.com/')
      if (key !== null || !desktop || !publicProject || !desktopIssuerAlternatives.get(name)?.collection.includes(flow)) {
        return { kind: 'issuer', provider: issuer.id, key }
      }
    }
    return desktop ? { kind: 'desktop', descriptor: desktop } : undefined
  }

  private desktopSource(source: FeedSourceId, flow: FeedFlow, resource: string | undefined): DesktopFeedSource | undefined {
    const name = feedCatalog.find(row => row.id === source)?.name
    if (name === undefined) return undefined
    const desktop = this.ctx.get('desktopFeedProvider')?.catalog().find((value) => {
      if (value.id !== source || !value.flows.includes(flow)) return false
      const choices = value.inputChoices?.[flow]
      const whatsappUpdates = name === 'WhatsApp Channels' && flow === 'F2' && resource === 'followedUpdates'
      return choices ? resource === undefined || choices.some((choice, index) => (index > 0 || whatsappUpdates) && choice === resource)
        : value.optionalInputFlows?.includes(flow) || (value.inputFlows?.[flow] !== undefined) === (resource !== undefined)
    })
    if (desktop?.canVerifyPublic && desktop.publicFlows?.includes(flow)) return desktop
    const nextdoorSelf = name === 'Nextdoor' && flow === 'F5' && resource === 'self'
    if (resource === undefined
      ? routes.some(route => route.sourceName === name && route.flow === flow)
      : !nextdoorSelf && !desktopOwnsSelection(name, flow, resource.trim()) && getInputAdapter(name, flow) !== undefined) return undefined
    return desktop
  }

  private async readDesktop(desktop: DesktopFeedSource, flow: FeedFlow, resource: string | undefined, signal: AbortSignal,
    accountKey: string | undefined, background: boolean): Promise<FeedReadResult> {
    const provider = this.ctx.get('desktopFeedProvider')
    if (!provider || (background && !desktop.autoFlows?.includes(flow))
      || (accountKey === undefined) !== (desktop.publicFlows?.includes(flow) === true)) return { status: 'unavailable' }
    const result = accountKey === undefined ? await provider.read(desktop.id, flow, resource, signal)
      : await provider.read(desktop.id, flow, resource, signal, accountKey)
    return result.status === 'auth-required' || result.status === 'verification-required' ? { status: 'unavailable' }
      : result.status === 'ok' ? this.snapshot(result.items) : result
  }

  private async readAccountCollection(source: FeedSourceId, name: string, flow: FeedFlow, resource: string | undefined,
    signal: AbortSignal, accountKey: string | undefined, background: boolean): Promise<FeedReadResult | undefined> {
    if (!background && !this.isOwner()) return collectionIssuer(name, flow, resource) ? { status: 'unavailable' } : undefined
    const selected = await this.collectionAccount(source, name, flow, resource)
    if (!selected) return undefined
    if (selected.kind === 'desktop') return this.readDesktop(selected.descriptor, flow, resource, signal, accountKey, background)
    if (selected.key === null || selected.key !== accountKey) return { status: 'unavailable' }
    const issuer = issuerProviderForSource(name)
    const selection = issuer && issuerResource(issuer, name, flow)
    if (resource !== undefined && !selection?.patterns[flow]?.test(resource)) return { status: 'failed' }
    try {
      const items = await this.issuers?.read(selected.provider, flow, signal, resource, name, selected.key)
      return items ? this.snapshot(items) : { status: 'unavailable' }
    } catch { return { status: 'failed' } }
  }

  private desktopNative(source: FeedSourceId): DesktopFeedSource | undefined {
    return this.ctx.get('desktopFeedProvider')?.catalog().find(value => value.id === source)
  }

  private async desktopNativeKey(source: FeedSourceId, flow: FeedFlow, scope: 'search' | 'detail', signal = this.lifetime.signal): Promise<string | null | undefined> {
    const descriptor = this.desktopNative(source)
    if (!descriptor) return null
    if (scope === 'search' ? descriptor.nativeSearchPublic : descriptor.nativeDetailPublic) return undefined
    return await this.ctx.get('desktopFeedProvider')?.accountKey(source, flow, signal, scope) ?? null
  }

  private async nativeSearchAccount(source: FeedSourceId, name: string, flows: readonly FeedFlow[], resource: string | undefined,
    signal = this.lifetime.signal): Promise<NativeSearchAccount | undefined> {
    const instance = selectedInstance(resource)
    const publicFlow = resource === undefined || instance ? this.nativeSearchFlow(name, flows, instance !== undefined) : undefined
    if (publicFlow !== undefined) return { kind: 'public', flow: publicFlow, key: undefined }
    const mastodonSearch = mastodonSearchFlow(name, flows)
    if (mastodonSearch && this.mastodon) {
      const connection = await this.mastodon.connection()
      if (resource !== undefined && (!instance || instance.pathname !== '/' || instance.origin !== connection?.origin)) return undefined
      return { kind: 'mastodon', flow: mastodonSearch, origin: connection?.origin, key: await this.mastodon.accountKey() }
    }
    if (instance) return undefined
    const desktop = this.desktopNative(source)
    const desktopFlow = desktop?.nativeSearchFlow
    const issuer = issuerProviderForSource(name)
    const issuerNative = issuer && issuerNativeSource(issuer, name)
    const issuerFlow = issuerNative?.searchFlow
    const mailbox = mailboxProfile(name)
    const defaultNative = resource === undefined && flows.length > 1
      && [desktopFlow, issuerFlow].some(flow => flow !== undefined && flows.includes(flow))
    if (mailbox && !defaultNative) {
      for (const flow of flows) {
        const selection = mailboxSelection(mailbox, flow, resource)
        if (selection) return { kind: 'mailbox', flow, key: await this.mailboxes.get(mailbox.provider)?.accountKey() ?? null,
          selection, resource: resource?.trim() }
      }
    }
    if (issuer && issuerNative && issuerFlow && flows.includes(issuerFlow)) {
      const selected = issuerSearchResource(issuerNative, resource)
      if (selected === null) return undefined
      const key = await this.issuers?.accountKey(issuer.id) ?? null
      if (key !== null || selected !== undefined || desktopFlow !== issuerFlow || desktop?.nativeSearchPublic !== true
        || desktopIssuerAlternatives.get(name)?.search !== issuerFlow) {
        return { kind: 'issuer', provider: issuer.id, flow: issuerFlow, key, resource: selected }
      }
    }
    if (resource !== undefined) return undefined
    if (desktopFlow === undefined || !flows.includes(desktopFlow)) return undefined
    return { kind: 'desktop', flow: desktopFlow, key: await this.desktopNativeKey(source, desktopFlow, 'search', signal) }
  }

  private async retainedNativeKey(entry: FeedCollectionSnapshot, signal: AbortSignal): Promise<string | null | undefined> {
    const name = feedCatalog.find(source => source.id === entry.source)?.name
    return name === undefined ? null : (await this.nativeSearchAccount(entry.source, name, [entry.flow], entry.resource, signal))?.key
  }

  private async visibleSnapshots(source?: FeedSourceId, flow?: FeedFlow, access?: FeedModelAccess): Promise<FeedCollectionSnapshot[]> {
    const accepts = (entry: Pick<FeedCollectionSnapshot, 'source' | 'flow'>) =>
      (source === undefined || entry.source === source) && (flow === undefined || entry.flow === flow)
    const [saved, transient] = await Promise.all([
      this.subscriptions?.visible(source, flow),
      Promise.all(this.collection.snapshots().filter(entry => entry.accountKey !== undefined && accepts(entry)).map(async entry =>
        entry.accountKey === await this.accountKey(entry.source, entry.flow, entry.resource) ? entry : undefined)),
    ])
    return [
      ...transient.filter(entry => entry !== undefined),
      ...(saved ?? []).flatMap(({ snapshot, ...value }): FeedCollectionSnapshot[] =>
        snapshot && accepts(value) ? [{ ...value, snapshot: { ...snapshot, status: 'ok' } }] : []),
    ].filter(entry => access === undefined || entry.accountKey === undefined
      || access.collectedAccounts?.get(collectedSelection(entry)) === entry.accountKey)
  }

  private async modelAccess(source: FeedSourceId, name: string, mode: FeedSearchRequest['mode'] | 'item', flow?: FeedFlow, resource?: string, ref?: FeedItemRef): Promise<FeedModelAccess> {
    if (mode === 'web') return { protected: false, fence: 'web-query' }
    if (mode === 'index') return { protected: false, fence: 'index-query' }
    if (mode === 'item' && ref !== undefined && this.webResults.has(ref, source)) return { protected: false, fence: 'web-item' }
    if (mode === 'item' && ref !== undefined) {
      const indexed = this.nativeResults.lookup(ref, [])?.entry
      if (indexed?.indexProvider && indexed.source === source) return { protected: false, fence: 'index-item' }
    }
    const desktop = this.desktopNative(source)
    const issuer = issuerProviderForSource(name)
    const issuerNative = issuer && issuerNativeSource(issuer, name)
    if (mode === 'native') {
      const hostFlows = flow === undefined ? feedCatalog.find(row => row.id === source)?.flows ?? [] : [flow]
      const selected = await this.nativeSearchAccount(source, name, hostFlows, resource)
      const key = selected?.key
      return { protected: key !== undefined && key !== null, fence: JSON.stringify(selected ?? null), nativeSearchAccounts: [key],
        ...(selected?.kind === 'issuer' && selected.resource !== undefined && { resource: selected.resource }) }
    }
    const entries = [...this.collection.snapshots(), ...this.subscriptions?.list() ?? []]
      .filter(entry => entry.source === source && (flow === undefined || entry.flow === flow))
    const selections = new Map(entries.map(entry => [collectedSelection(entry), entry]))
    const accountKeys = await Promise.all([...selections.entries()].sort(([left], [right]) => left.localeCompare(right))
      .map(async ([selection, entry]) => ({ selection, resourceSelected: entry.resource !== undefined,
        key: await this.accountKey(source, entry.flow, entry.resource) })))
    const protectedSelections = accountKeys.filter(value => value.key !== undefined || value.resourceSelected)
    const searchFlows = new Set([desktop?.nativeSearchFlow, issuerNative?.searchFlow, mastodonSearchFlow(name, ['F3'])])
    const mailbox = mailboxProfile(name)
    const scopedFlow = issuerNative?.searchSelection ? issuerNative.searchFlow : undefined
    const scopedEntry = scopedFlow !== undefined && ref !== undefined
      ? this.nativeResults.lookup(ref, this.nativeResults.snapshots().filter(entry => entry.source === source
        && entry.flow === scopedFlow && entry.resource !== undefined && entry.accountKey !== undefined))?.entry : undefined
    const [nativeSearches, nativeDetailAccounts, mailboxKey, scopedSearch] = mode === 'item' ? await Promise.all([
      Promise.all([...searchFlows].flatMap(value => value === undefined ? [] : [this.nativeSearchAccount(source, name,
        [value], undefined)])),
      Promise.all([
        ...(desktop?.nativeDetail ? desktop.flows.map(flow => this.desktopNativeKey(source, flow, 'detail')) : []),
        ...(issuer && issuerNative?.detail && (flow === undefined || issuerNative.detailFlows?.includes(flow) !== false)
          ? [this.issuers?.accountKey(issuer.id)] : []),
      ]),
      mailbox ? this.mailboxes.get(mailbox.provider)?.accountKey() : undefined,
      scopedEntry ? this.nativeSearchAccount(source, name, [scopedEntry.flow], scopedEntry.resource) : undefined,
    ]) : [[], [], undefined, undefined]
    const scopedAccount = scopedSearch?.kind === 'issuer' && typeof scopedSearch.key === 'string' && scopedEntry?.accountKey === scopedSearch.key
      ? scopedSearch : undefined
    const nativeSearchAccounts = [...nativeSearches.map(value => value?.key), mailboxKey, scopedAccount?.key]
    const privateNative = [...nativeSearchAccounts, ...nativeDetailAccounts]
    return { protected: protectedSelections.length > 0 || privateNative.some(key => key !== undefined && key !== null),
      fence: JSON.stringify([protectedSelections, nativeSearches, nativeDetailAccounts, mailboxKey, scopedAccount]),
      collectedAccounts: new Map(protectedSelections.map(({ selection, key }) => [selection, key])),
      ...(scopedFlow !== undefined && { scopedNativeSearchAccount: scopedAccount ?? null }),
      ...(scopedAccount?.resource !== undefined && { resource: scopedAccount.resource }),
      nativeSearchAccounts }
  }

  private supportsSubscription(value: FeedSubscriptionRequest): boolean {
    const entry = feedCatalog.find(row => row.id === value.source && row.flows.includes(value.flow))
    if (!entry || value.resource !== undefined && publisherSource(entry.name, value.flow, value.resource)) return false
    if (wechatMessageFlow(entry.name, value.flow)) {
      return this.wechatProvider(wechatMessageSelection(entry.name, value.flow, value.resource))?.available() === true
    }
    const desktopSelection = value.resource !== undefined && desktopOwnsSelection(entry.name, value.flow, value.resource.trim())
    const mailbox = mailboxProfile(entry.name)
    if (!desktopSelection && mailbox?.flows.some(flow => flow === value.flow)) return mailboxSelection(mailbox, value.flow,
      value.resource) !== undefined
    if (entry.name === '荔枝FM' && value.flow === 'F2') return this.lizhi !== undefined && value.resource === undefined
    if (entry.name === '豆瓣FM' && (value.flow === 'F1' || value.flow === 'F2' || value.flow === 'F6')) {
      return this.douban !== undefined && value.resource === undefined
    }
    if (entry.name === '央视频' && value.flow === 'F2') return this.yangshipin !== undefined && value.resource === undefined
    if (beRealNativeFlow(entry.name, value.flow)) return this.beReal !== undefined && (value.flow === 'F2' || value.flow === 'F5') && beRealNativeResource(value.flow, value.resource)
    if (maimaiNativeCollection(entry.name, value.flow)) return value.resource === undefined && this.maimai !== undefined
    if (appleNewsEditorialView(entry.name, value.flow)) {
      return value.resource === undefined && this.appleNewsEditorialCache?.available() === true
    }
    if (entry.name === 'Apple News' && value.flow === 'F2') {
      return value.resource !== undefined && appleNewsChannelId(value.resource) !== undefined
        && this.appleNewsFollowingCache?.available() === true
    }
    if (entry.name === 'Apple News' && value.flow === 'F5') {
      return value.resource !== undefined && appleNewsChannelId(value.resource) !== undefined && this.appleNewsCache?.available() === true
    }
    if (appleNewsLocalFlow(entry.name, value.flow)) return value.resource === undefined && this.appleNews?.available() === true
    const issuer = issuerProviderForSource(entry.name)
    const resource = issuer && issuerResource(issuer, entry.name, value.flow)
    if (value.resource !== undefined) {
      const selected = value.resource.trim()
      if (!selected || selected.length > 2048) return false
      if (desktopSelection) {
        return this.desktopSource(value.source, value.flow, selected)?.autoFlows?.includes(value.flow) === true
      }
      if (resource?.patterns[value.flow]?.test(selected)) return true
      const adapter = getInputAdapter(entry.name, value.flow)
      if (!adapter?.flows.includes(value.flow)) return this.desktopSource(value.source, value.flow,
        selected)?.autoFlows?.includes(value.flow) === true
      try {
        const url = adapter.resolve(selected, value.flow)
        return Boolean(url && url.protocol === 'https:' && !url.port && !url.username && !url.password
          && (!adapter.fixedOrigin || url.origin === adapter.fixedOrigin))
      } catch {
        return false
      }
    }
    if (issuer?.flowsBySource[entry.name]?.includes(value.flow) && !resource) return true
    return mastodonFlow(entry.name, value.flow) !== undefined
      || routes.some(route => route.sourceName === entry.name && route.flow === value.flow)
      || this.desktopSource(value.source, value.flow, undefined)?.autoFlows?.includes(value.flow) === true
  }

  private async collectSubscription(value: FeedSubscription, signal: AbortSignal, accountKey: string | undefined): Promise<FeedReadResult> {
    if (value.resource !== undefined) return this.readSelected(value.source, value.flow, value.resource, signal, true, false, accountKey)
    const entry = feedCatalog.find(row => row.id === value.source && row.flows.includes(value.flow))
    if (wechatMessageFlow(entry?.name, value.flow)) {
      return this.readWechatMessages(wechatMessageSelection(entry?.name, value.flow), signal, accountKey)
    }
    const editorial = appleNewsEditorialView(entry?.name, value.flow)
    if (editorial) return this.readAppleNewsEditorial(editorial, signal, accountKey)
    if (entry?.name === '荔枝FM' && value.flow === 'F2') return this.readLizhi(signal, accountKey)
    if (entry?.name === '豆瓣FM' && (value.flow === 'F1' || value.flow === 'F2' || value.flow === 'F6')) {
      return this.readDouban(value.flow, signal, accountKey)
    }
    if (entry?.name === '央视频' && value.flow === 'F2') return this.readYangshipin(signal, accountKey)
    if (beRealNativeFlow(entry?.name, value.flow)) return this.readBeReal(value.flow, undefined, signal, accountKey)
    if (maimaiNativeCollection(entry?.name, value.flow)) return this.readMaimai(entry?.name, value.flow, signal, accountKey)
    if (entry?.name === 'Apple News' && (value.flow === 'F2' || value.flow === 'F5')) return { status: 'unavailable' }
    if (appleNewsLocalFlow(entry?.name, value.flow)) return this.readAppleNews(signal, accountKey)
    const mailbox = mailboxProfile(entry?.name)
    if (mailbox?.flows.some(flow => flow === value.flow)) return this.readMailbox(mailboxSelection(mailbox, value.flow,
      undefined), signal, true)
    const mastodon = mastodonFlow(entry?.name, value.flow)
    if (mastodon !== undefined) {
      try {
        const items = await this.mastodon?.read(mastodon, signal)
        return items ? this.snapshot(items) : { status: 'unavailable' }
      } catch { return { status: 'failed' } }
    }
    const selected = entry && await this.readAccountCollection(value.source, entry.name, value.flow, undefined, signal, accountKey, true)
    if (selected) return selected
    const route = entry && routes.find(route => route.sourceName === entry.name && route.flow === value.flow)
    return route ? this.collect(route, signal) : { status: 'unavailable' }
  }

  /** List candidate sources and the subset of their flows available to read.
   * @returns Registry rows with collection availability.
   */
  @Remote
  catalog(): FeedSource[] {
    const owner = this.isOwner()
    const desktopCatalog = owner ? this.ctx.get('desktopFeedProvider')?.catalog() ?? [] : []
    const wechat = owner ? this.ctx.get('wechatMessageFeedProvider') : undefined
    const wechatAvailable = wechat?.available() === true
    return feedCatalog.map((source) => {
      const adapter = inputSources.get(source.name)
      const issuer = issuerProviderForSource(source.name)
      const wechatF2 = wechatAvailable && wechatMessageFlow(source.name, 'F2')
      const wechatF5 = wechatAvailable && wechat.readPublisher !== undefined && wechatMessageFlow(source.name, 'F5')
      const fixed = source.flows.filter(flow => wechatF2 && flow === 'F2'
        || routes.some(route => route.sourceName === source.name && route.flow === flow))
      const publicInputFlows = source.flows.filter(flow => adapter?.flows.includes(flow))
      const resourceFlows = issuer && this.issuers
        ? source.flows.filter(flow => issuerResource(issuer, source.name, flow) && !publicInputFlows.includes(flow))
        : []
      const ephemeralFlows = owner ? source.flows.filter((flow) => {
        const publisher = publisherSource(source.name, flow)
        return publisher !== undefined && this.publishers?.has(publisher)
      }) : []
      const lizhiFlows = this.lizhi && source.name === '荔枝FM' ? ['F2' as const] : []
      const doubanFlows = this.douban && this.ctx.get('desktopFeedProvider')?.authorizeDouban && source.name === '豆瓣FM'
        ? source.flows.filter(flow => flow === 'F1' || flow === 'F2' || flow === 'F6') : []
      const yangshipinFlows = this.yangshipin && source.name === '央视频' ? ['F2' as const] : []
      const beRealFlows = this.beReal ? source.flows.filter(flow => beRealNativeFlow(source.name, flow)) : []
      const beRealInput = beRealFlows.includes('F5') ? ['F5' as const] : []
      const cacheInput: FeedFlow[] = source.name === 'Apple News'
        ? [...(this.appleNewsCache?.available() ? ['F5' as const] : []),
          ...(this.appleNewsFollowingCache?.available() ? ['F2' as const] : [])] : []
      const inputFlows = [...new Set([...beRealInput, ...cacheInput, ...publicInputFlows, ...resourceFlows, ...ephemeralFlows, ...(wechatF5 ? ['F5' as const] : [])])]
      const resourceInput = issuer?.resourceBySource?.[source.name]?.input
      const inputByFlow: Partial<Record<FeedFlow, FeedInputKind>> = {
        ...(adapter?.inputByFlow),
        ...Object.fromEntries(resourceFlows.flatMap(flow => resourceInput ? [[flow, resourceInput] as const] : [])),
        ...Object.fromEntries(ephemeralFlows.map(flow => [flow, 'account'])),
        ...(beRealInput.length > 0 && { F5: 'account' as const }),
        ...Object.fromEntries(cacheInput.map(flow => [flow, 'account'] as const)),
        ...(wechatF5 && { F5: 'account' }),
      }
      const mailbox = this.mailboxes.size > 0 ? mailboxProfile(source.name) : undefined
      const input = adapter?.input ?? (resourceFlows.length > 0 ? resourceInput : undefined)
        ?? (mailbox && mailbox.inputFlows.length > 0 ? 'account' as const : undefined)
      const mastodonFlows = this.ownerAccount() ? source.flows.filter(flow => mastodonFlow(source.name, flow) !== undefined) : []
      const mastodon = mastodonFlows.length > 0
      const desktop = desktopCatalog.find(value => value.id === source.id)
      const webSearch = owner && this.ctx.get('web') !== undefined ? publicWebScope(source.name) : undefined
      const indexSearch = owner ? indexedFeedSearchRoutes.find(route => route.sourceName === source.name)?.indexProvider : undefined
      const indexRead = owner ? indexedFeedDetailRoutes.find(route => route.sourceName === source.name)?.indexProvider : undefined
      const issuerNative = this.issuers && issuer && issuerNativeSource(issuer, source.name)
      const issuerSearch = issuerNative?.searchFlow
      const nativeSearchFlows = source.flows.filter(flow => this.nativeSearchFlow(source.name, [flow], false) !== undefined
        || this.nativeSearchFlow(source.name, [flow], true) !== undefined || desktop?.nativeSearchFlow === flow || issuerSearch === flow
        || (mastodon && mastodonSearchFlow(source.name, [flow]) !== undefined)
        || mailbox?.flows.some(candidate => candidate === flow))
      const nativeSearchInputByFlow: Partial<Record<FeedFlow, FeedInputKind>> = Object.fromEntries(nativeSearchFlows
        .flatMap<[FeedFlow, FeedInputKind]>(flow => this.nativeSearchFlow(source.name, [flow], false) !== undefined ? []
          : mailbox?.inputFlows.some(candidate => candidate === flow) ? [[flow, 'account']]
            : issuerNative?.searchFlow === flow && issuerNative.searchSelection ? [[flow, issuerNative.searchSelection.input]]
              : this.nativeSearchFlow(source.name, [flow], true) !== undefined && desktop?.nativeSearchFlow !== flow
                && issuerSearch !== flow
                ? [[flow, 'site']] : []))
      const maimaiFlows = this.maimai ? source.flows.filter(flow => maimaiNativeCollection(source.name, flow)) : []
      const appleNews = source.flows.some(flow => appleNewsLocalFlow(source.name, flow))
      const appleNewsFlows = this.appleNews?.available() ? source.flows.filter(flow => appleNewsLocalFlow(source.name, flow)) : []
      const appleNewsCacheFlows = source.name === 'Apple News' && this.appleNewsCache?.available() ? ['F5' as const] : []
      const appleNewsFollowingCacheFlows = source.name === 'Apple News' && this.appleNewsFollowingCache?.available() ? ['F2' as const] : []
      const appleNewsEditorialCacheFlows = this.appleNewsEditorialCache?.available()
        ? source.flows.filter(flow => appleNewsEditorialView(source.name, flow)) : []
      const accountFlows = [...new Set([...maimaiFlows, ...lizhiFlows, ...doubanFlows, ...beRealFlows, ...yangshipinFlows,
        ...appleNewsFlows, ...appleNewsCacheFlows, ...appleNewsFollowingCacheFlows, ...appleNewsEditorialCacheFlows,
        ...(mastodon ? mastodonFlows
          : mailbox ? mailbox.flows.filter(flow => source.flows.includes(flow))
            : issuer && this.issuers ? issuer.flowsBySource[source.name] ?? [] : [])])]
      const unavailableReasons: Partial<Record<FeedFlow, FeedUnavailableReason>> = {}
      const canCollect = fixed.length > 0 || publicInputFlows.length > 0 || accountFlows.length > 0
        || Boolean(desktop?.flows.length) || wechatF5
      for (const flow of source.flows) {
        if (fixed.includes(flow)) continue
        const held = heldFeedFlows.find(value => value.sourceName === source.name && value.flow === flow)
        if (wechatF5 && flow === 'F5') unavailableReasons[flow] = 'input-required'
        else if (owner && wechatMessageFlow(source.name, flow)) unavailableReasons[flow] = 'local-source-unavailable'
        else if (accountFlows.some(value => value === flow)) unavailableReasons[flow] = 'auth-required'
        else if (publicInputFlows.includes(flow) || ephemeralFlows.includes(flow)) unavailableReasons[flow] = 'input-required'
        else if (desktop?.flows.includes(flow)) unavailableReasons[flow] = 'desktop-only'
        else if (held) unavailableReasons[flow] = held.reason === 'paid' ? 'paid-access' : 'scope-mismatch'
        else unavailableReasons[flow] = 'registration-missing'
      }
      return {
        id: brandString<FeedSourceId>(source.id),
        name: source.name,
        category: source.category,
        flows: [...source.flows],
        capabilities: { collectedSearch: canCollect, collectedRead: canCollect,
          nativeSearch: nativeSearchFlows.length > 0,
          publicArticleRead: hasPublicArticleReader(source.name),
          nativeRead: nativeFeedDetailRoutes.some(route => route.sourceName === source.name)
            || desktop?.nativeDetail === true || issuerNative?.detail !== undefined || wechatF2 || wechatF5 },
        ...(nativeSearchFlows.length > 0 && { nativeSearchFlows }),
        ...(webSearch && { webSearch }),
        ...(indexSearch && { indexSearch }),
        ...(indexRead && { indexRead }),
        ...(Object.keys(nativeSearchInputByFlow).length > 0 && { nativeSearchInputByFlow }),
        unavailableReasons,
        ...(source.flows.some(flow => wechatMessageFlow(source.name, flow)) && { localWechatSetup: true as const }),
        ...(lizhiFlows.length > 0 && { accountFlows, nativeLizhiFlows: lizhiFlows, nativeAccount: 'lizhi' as const }),
        ...(doubanFlows.length > 0 && { accountFlows, nativeDoubanFlows: doubanFlows, nativeAccount: 'douban' as const }),
        ...(yangshipinFlows.length > 0 && { accountFlows, nativeYangshipinFlows: yangshipinFlows, nativeAccount: 'yangshipin' as const }),
        ...(beRealFlows.length > 0 && { accountFlows, nativeBeRealFlows: beRealFlows, nativeAccount: 'bereal' as const }),
        ...(maimaiFlows.length > 0 && { accountFlows: maimaiFlows, nativeMaimaiFlows: maimaiFlows, nativeAccount: 'maimai' as const }),
        ...(appleNews && { nativeAccount: 'apple-news-local' as const, accountFlows, nativeAppleNewsCacheFlows: appleNewsCacheFlows,
          nativeAppleNewsFollowingCacheFlows: appleNewsFollowingCacheFlows,
          nativeAppleNewsEditorialCacheFlows: appleNewsEditorialCacheFlows }),
        ...(mastodon && { mastodon: true as const, accountFlows: [...accountFlows] }),
        ...(issuer && this.issuers && issuer.flowsBySource[source.name] ? {
          issuer: issuer.id,
          accountFlows: [...accountFlows],
          ...(issuer.hint && { issuerHint: issuer.hint }),
          ...(issuer.sites && { issuerSites: [...issuer.sites] }),
        } : {}),
        ...(mailbox && { mailbox: true as const, mailboxProvider: mailbox.provider, accountFlows: [...accountFlows] }),
        available: source.flows.filter(flow => fixed.includes(flow) || publicInputFlows.includes(flow) || ephemeralFlows.includes(flow)
          || (wechatF5 && flow === 'F5')),
        ...(ephemeralFlows.length > 0 && { ephemeralFlows }),
        ...((adapter || resourceFlows.length > 0 || mailbox || ephemeralFlows.length > 0
          || wechatF5 || cacheInput.length > 0 || beRealInput.length > 0) && {
          ...(input && { input }),
          inputFlows: mailbox ? [...new Set([...inputFlows, ...mailbox.inputFlows.filter(flow =>
            source.flows.includes(flow))])] : inputFlows,
          ...(Object.keys(inputByFlow).length > 0 && { inputByFlow }),
          ...(fixed.length > 0 && { fixedFlows: fixed }),
        }),
      }
    })
  }

  /** Read a stream that does not require a caller-supplied resource.
   * @param source - Catalog source identifier.
   * @param flow - A flow type advertised for this source.
   * @returns The bounded snapshot, or the absence or failure of its adapter.
   */
  @Remote
  async read(source: FeedSourceId, flow: FeedFlow): Promise<FeedReadResult> {
    const resource = this.collectionResource(source, flow, undefined)
    return this.readAndRetain(source, flow, resource, accountKey => this.readDefault(source, flow, accountKey))
  }

  private async readDefault(source: FeedSourceId, flow: FeedFlow, accountKey: string | undefined): Promise<FeedReadResult> {
    const entry = feedCatalog.find(row => row.id === source && row.flows.includes(flow))
    if (wechatMessageFlow(entry?.name, flow)) {
      return this.readWechatMessages(wechatMessageSelection(entry?.name, flow), this.invocationSignal(), accountKey)
    }
    const editorial = appleNewsEditorialView(entry?.name, flow)
    if (editorial) return this.readAppleNewsEditorial(editorial, this.invocationSignal(), accountKey)
    if (entry?.name === '荔枝FM' && flow === 'F2') return this.readLizhi(this.invocationSignal(), accountKey)
    if (entry?.name === '豆瓣FM' && (flow === 'F1' || flow === 'F2' || flow === 'F6')) {
      return this.readDouban(flow, this.invocationSignal(), accountKey)
    }
    if (entry?.name === '央视频' && flow === 'F2') return this.readYangshipin(this.invocationSignal(), accountKey)
    if (beRealNativeFlow(entry?.name, flow)) return this.readBeReal(flow, undefined, this.invocationSignal(), accountKey)
    if (maimaiNativeCollection(entry?.name, flow)) return this.readMaimai(entry?.name, flow, this.invocationSignal(), accountKey)
    if (entry?.name === 'Apple News' && (flow === 'F2' || flow === 'F5')) return { status: 'unavailable' }
    if (appleNewsLocalFlow(entry?.name, flow)) return this.readAppleNews(this.invocationSignal(), accountKey)
    const mastodon = mastodonFlow(entry?.name, flow)
    if (mastodon !== undefined) {
      try {
        const items = await this.ownerAccount()?.read(mastodon)
        return items ? this.snapshot(items) : { status: 'unavailable' }
      } catch {
        return { status: 'failed' }
      }
    }
    const mailbox = mailboxProfile(entry?.name)
    if (mailbox?.flows.some(value => value === flow)) return this.readMailbox(mailboxSelection(mailbox, flow, undefined),
      this.invocationSignal())
    const selected = entry && await this.readAccountCollection(source, entry.name, flow, undefined, this.invocationSignal(),
      accountKey, false)
    if (selected) return selected
    const route = entry && routes.find(route => route.sourceName === entry.name && route.flow === flow)
    if (!route) return { status: 'unavailable' }
    const key = `${source}/${flow}`
    const previous = this.reads.get(key)
    if (previous && Date.now() < previous.expiresAt) return previous.result
    const pending = { result: this.collect(route), expiresAt: Infinity }
    this.reads.set(key, pending)
    const result = await pending.result
    pending.expiresAt = Date.now() + this.config.refreshIntervalMs
    return result
  }

  private async readLizhi(signal: AbortSignal, accountKey: string | undefined): Promise<FeedReadResult> {
    if (!this.lizhi || accountKey === undefined) return { status: 'unavailable' }
    try {
      const items = await this.lizhi.collect(signal, accountKey)
      return items ? this.snapshot(items) : { status: 'unavailable' }
    } catch (error) { void error; return { status: 'failed' } }
  }

  private async readDouban(flow: 'F1' | 'F2' | 'F6', signal: AbortSignal, accountKey: string | undefined): Promise<FeedReadResult> {
    if (!this.douban || accountKey === undefined) return { status: 'unavailable' }
    try {
      const items = await this.douban.collect(flow, signal, accountKey)
      return items ? this.snapshot(items) : { status: 'unavailable' }
    } catch (error) { void error; return { status: 'failed' } }
  }

  private async readYangshipin(signal: AbortSignal, accountKey: string | undefined): Promise<FeedReadResult> {
    if (!this.yangshipin || accountKey === undefined) return { status: 'unavailable' }
    try {
      const items = await this.yangshipin.collect(signal, accountKey, this.config.maxItems)
      return items ? this.snapshot(items) : { status: 'unavailable' }
    } catch (error) { void error; return { status: 'failed' } }
  }

  private async readBeReal(flow: FeedFlow, resource: string | undefined, signal: AbortSignal,
    accountKey: string | undefined): Promise<FeedReadResult> {
    if (!this.beReal || accountKey === undefined || (flow !== 'F2' && flow !== 'F5') || !beRealNativeResource(flow, resource)) return { status: 'unavailable' }
    try {
      const items = await this.beReal.collect(flow, resource, signal, accountKey, this.config.maxItems)
      return items ? this.snapshot(items) : { status: 'unavailable' }
    } catch (error) { void error; return { status: 'failed' } }
  }

  private async readMaimai(name: string | undefined, flow: FeedFlow, signal: AbortSignal,
    accountKey: string | undefined): Promise<FeedReadResult> {
    const collection = maimaiNativeCollection(name, flow)
    if (!collection || !this.maimai || accountKey === undefined) return { status: 'unavailable' }
    try {
      const items = await this.maimai.collect(collection, signal, accountKey, this.config.maxItems)
      return items ? this.snapshot(items) : { status: 'unavailable' }
    } catch (error) {
      void error
      return { status: 'failed' }
    }
  }

  private async readAppleNewsEditorial(view: AppleNewsEditorialCacheView, signal: AbortSignal,
    accountKey: string | undefined): Promise<FeedReadResult> {
    if (!this.appleNewsEditorialCache?.available() || accountKey === undefined) return { status: 'unavailable' }
    try {
      const items = await this.appleNewsEditorialCache.read(view, this.config.maxItems, signal, accountKey)
      return items ? this.snapshot(items) : { status: 'unavailable' }
    } catch (error) { void error; return { status: 'failed' } }
  }

  private async readAppleNewsFollowingCache(resource: string, signal: AbortSignal,
    accountKey: string | undefined): Promise<FeedReadResult> {
    if (!this.appleNewsFollowingCache?.available() || accountKey === undefined || !appleNewsChannelId(resource)) {
      return { status: 'unavailable' }
    }
    try {
      const items = await this.appleNewsFollowingCache.read(resource, this.config.maxItems, signal, accountKey)
      return items ? this.snapshot(items) : { status: 'unavailable' }
    } catch (error) { void error; return { status: 'failed' } }
  }

  private async readAppleNewsCache(resource: string, signal: AbortSignal, accountKey: string | undefined): Promise<FeedReadResult> {
    if (!this.appleNewsCache?.available() || accountKey === undefined || !appleNewsChannelId(resource)) return { status: 'unavailable' }
    try {
      const items = await this.appleNewsCache.read(resource, this.config.maxItems, signal, accountKey)
      return items ? this.snapshot(items) : { status: 'unavailable' }
    } catch (error) { void error; return { status: 'failed' } }
  }

  private async readAppleNews(signal: AbortSignal, accountKey: string | undefined): Promise<FeedReadResult> {
    if (!this.appleNews?.available() || accountKey === undefined) return { status: 'unavailable' }
    try {
      const items = await this.appleNews.read(this.config.maxItems, signal, accountKey)
      return items ? this.snapshot(items) : { status: 'unavailable' }
    } catch (error) {
      void error
      return { status: 'failed' }
    }
  }

  private wechatProvider(selection: WechatMessageSelection | undefined): WechatMessageFeedProvider | undefined {
    if (!selection) return undefined
    const provider = this.ctx.get('wechatMessageFeedProvider')
    return selection.kind === 'received' || provider?.readPublisher ? provider : undefined
  }

  private async readWechatMessages(selection: WechatMessageSelection | undefined, signal: AbortSignal,
    accountKey: string | undefined): Promise<FeedReadResult> {
    const provider = this.wechatProvider(selection)
    if (accountKey === undefined || !provider || !selection) return { status: 'unavailable' }
    try {
      const items = selection.kind === 'received' ? await provider.read(this.config.maxItems, signal, accountKey)
        : await provider.readPublisher?.(selection.id, this.config.maxItems, signal, accountKey)
      return items ? this.snapshot(items) : { status: 'unavailable' }
    } catch (error) {
      void error
      return { status: 'failed' }
    }
  }

  /** Read a caller-selected feed over HTTPS. Caller-selected public hosts require address pinning.
   * @param source - Catalog source that accepts the selected resource.
   * @param flow - Flow type advertised by the source.
   * @param input - Selected resource accepted by the adapter.
   * @returns A bounded snapshot or a classified collection failure. Publisher views are display only.
   */
  @Remote
  async readInput(source: FeedSourceId, flow: FeedFlow, input: string): Promise<FeedReadResult> {
    const publisher = publisherSource(feedCatalog.find(row => row.id === source && row.flows.includes(flow))?.name, flow, input)
    if (publisher) {
      if (!this.isOwner()) return { status: 'unavailable' }
      try {
        const items = await this.publishers?.read(publisher, flow, input, this.invocationSignal())
        return items === undefined ? { status: 'unavailable' } : this.snapshot(items)
      } catch {
        return { status: 'failed' }
      }
    }
    const saved = this.isOwner() && this.subscriptions?.list().some(entry =>
      entry.source === source && entry.flow === flow && entry.resource === input)
    const resource = this.collectionResource(source, flow, saved ? input : input.trim())
    return this.readAndRetain(source, flow, resource, accountKey => this.readSelected(source, flow, input,
      this.invocationSignal(), false, false, accountKey))
  }

  private async readAndRetain(source: FeedSourceId, flow: FeedFlow, resource: string | undefined,
    read: (accountKey: string | undefined) => Promise<FeedReadResult>): Promise<FeedReadResult> {
    const owner = this.isOwner()
    try {
      const account = owner ? await this.accountKey(source, flow, resource) : undefined
      if (account === null) return { status: 'unavailable' }
      const result = await read(account)
      if (result.status !== 'ok') return result
      if (!owner) return { ...result, items: result.items.map(({ content: _content, ...item }) => item) }
      if (account !== await this.accountKey(source, flow, resource)) return { status: 'unavailable' }
      return this.collection.retain(source, flow, resource, result, account)
    } catch {
      return { status: 'failed' }
    }
  }

  /** Search the owner's collected feeds, one platform, or a public index for one source.
   * @param request - Text, explicit search mode, and the source and selection applicable to that mode.
   * @returns Search hits or an explicit unavailable or failed outcome.
   */
  @Remote
  async search(request: FeedSearchRequest): Promise<FeedSearchResult> {
    if (!this.isOwner()) return { status: 'unavailable' }
    return this.searchVisible(request, this.invocationSignal())
  }

  /**
   * Search across all subscribed/collected snapshots and, when local matches are sparse or live mode is requested,
   * concurrently query enabled public live adapters and free public discovery with graceful degradation.
   * @param request - Free-text query, optional mediaType/source filter, limit, and live flag.
   * @param signal - Optional caller cancellation signal.
   * @param authorization - Optional model tool authorization context.
   * @returns Deduplicated, ranked cross-source search hits with rich media metadata.
   */
  async searchAcrossSources(
    request: FeedCrossSourceSearchRequest,
    signal: AbortSignal = this.invocationSignal(),
    authorization?: FeedModelAuthorization,
  ): Promise<FeedSearchResult> {
    const query = request.query.trim()
    const limit = request.limit ?? 30
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || request.query.length > 512) return { status: 'failed' }
    if (request.sourceId !== undefined && !feedCatalog.some(row => row.id === request.sourceId)) return { status: 'unavailable' }
    try {
      const spotifyId = feedCatalog.find(row => row.name === 'Spotify')?.id
      const snapshots = (await this.visibleSnapshots(request.sourceId, undefined, authorization?.access))
        .filter(entry => authorization === undefined || entry.source !== spotifyId)
      signal.throwIfAborted()
      const localResult = this.collection.search({
        mode: 'collected',
        query,
        limit,
        ...(request.sourceId && { source: request.sourceId }),
        ...(request.mediaType && { mediaType: request.mediaType }),
      }, snapshots)
      const sourceNameOf = (id: FeedSourceId): string | undefined => feedCatalog.find(row => row.id === id)?.name
      const collectedHits: FeedSearchHit[] = localResult.status === 'ok'
        ? localResult.items.map(hit => ({
          ...hit,
          item: enrichFeedItem(hit.item, { sourceName: hit.item.sourceName ?? sourceNameOf(hit.source) }),
        }))
        : []

      let partial = false
      const liveHits: FeedSearchHit[] = []
      const shouldQueryLive = query.length > 0 && (request.live === true || collectedHits.length < Math.min(limit, 8))
      if (shouldQueryLive) {
        const cancellation = AbortSignal.any([signal, this.lifetime.signal])
        const subscribedIds = new Set((this.subscriptions?.list() ?? []).filter(entry => entry.enabled).map(entry => entry.source))
        const liveTargets = request.sourceId !== undefined
          ? feedCatalog.filter(row => row.id === request.sourceId && row.name !== 'Spotify')
          : feedCatalog.filter(row => subscribedIds.has(brandString<FeedSourceId>(row.id)) && row.name !== 'Spotify')
        const publicLiveRoutes = liveTargets
          .map(entry => ({
            entry,
            route: nativeFeedSearchRoutes.find(route => route.sourceName === entry.name && route.instance !== true),
          }))
          .filter((pair): pair is { entry: typeof feedCatalog[number]; route: NativeFeedSearchRoute } => pair.route !== undefined)
          .slice(0, 3)

        const selectedEntry = request.sourceId !== undefined
          ? feedCatalog.find(row => row.id === request.sourceId && row.name !== 'Spotify')
          : undefined
        const retainLiveHits = (
          sourceId: FeedSourceId,
          sourceName: string,
          flow: FeedFlow,
          items: readonly ParsedFeedItem[],
          fetchedAt: string,
          origin: FeedSearchHit['origin'],
          options?: { resource?: string | undefined; accountKey?: string | undefined; indexProvider?: 'crossref' | undefined },
        ): FeedSearchHit[] => {
          if (items.length === 0) return []
          const enrichedItems = items.map(item => enrichFeedItem(item, { sourceName }))
          const snapshot = { status: 'ok' as const, items: enrichedItems, fetchedAt }
          this.nativeResults.retain(sourceId, flow, options?.resource, snapshot, options?.accountKey, query, options?.indexProvider)
          const projected = this.nativeResults.project({
            source: sourceId,
            flow,
            snapshot,
            ...(options?.resource !== undefined && { resource: options.resource }),
            ...(options?.accountKey !== undefined && { accountKey: options.accountKey }),
            ...(options?.indexProvider !== undefined && { indexProvider: options.indexProvider }),
            nativeQuery: query,
          })
          return projected.items.flatMap((item): FeedSearchHit[] => item.ref ? [{
            ref: item.ref,
            source: sourceId,
            ...(origin !== 'crossref' && { flow }),
            ...(origin !== undefined ? { origin } : {}),
            item,
            fetchedAt,
          }] : [])
        }

        const searchSelectedDesktop = async (): Promise<FeedSearchHit[]> => {
          const sourceId = request.sourceId
          if (!selectedEntry || !sourceId) return []
          const desktop = this.desktopNative(sourceId)
          const provider = this.ctx.get('desktopFeedProvider')
          const desktopFlow = desktop?.nativeSearchFlow
          if (!desktopFlow || !provider) return []
          try {
            const desktopSignal = AbortSignal.any([cancellation, AbortSignal.timeout(Math.min(this.config.timeoutMs, 18_000))])
            const key = await this.desktopNativeKey(sourceId, desktopFlow, 'search', desktopSignal)
            if (key === null) return []
            const res = key === undefined
              ? await provider.search(sourceId, query, desktopSignal)
              : await provider.search(sourceId, query, desktopSignal, key)
            if (res.status !== 'ok' || res.items.length === 0) return []
            return retainLiveHits(sourceId, selectedEntry.name, desktopFlow, res.items, res.fetchedAt, 'live', { accountKey: key })
          } catch (error) {
            void error
            return []
          }
        }

        const searchSelectedInstanceRoute = async (): Promise<FeedSearchHit[]> => {
          const sourceId = request.sourceId
          if (!selectedEntry || !sourceId) return []
          const instanceRoute = nativeFeedSearchRoutes.find(
            (route): route is InstanceFeedSearchRoute => route.sourceName === selectedEntry.name && route.instance === true,
          )
          if (!instanceRoute) return []
          const instanceUrl = selectedInstance(request.resource ?? FLAGSHIP_PUBLIC_INSTANCES[selectedEntry.name])
          if (!instanceUrl) return []
          try {
            const routeSignal = AbortSignal.any([cancellation, AbortSignal.timeout(Math.min(this.config.timeoutMs, 6500))])
            const url = instanceRoute.resolve(query, new URL(instanceUrl))
            if (!url) return []
            const fetcher = this.instanceRead(instanceUrl.origin, instanceRoute.maxRequests, routeSignal, instanceRoute.accept)
            const items = instanceRoute.read
              ? await instanceRoute.read(url, fetcher, query)
              : instanceRoute.parse(await fetcher(url), query)
            return retainLiveHits(sourceId, selectedEntry.name, instanceRoute.flow, items, new Date().toISOString(), 'live', {
              resource: instanceUrl.href,
            })
          } catch (error) {
            void error
            return []
          }
        }

        const searchSelectedInputNative = async (): Promise<FeedSearchHit[]> => {
          const sourceId = request.sourceId
          if (!selectedEntry || !sourceId) return []
          const adapter = inputSources.get(selectedEntry.name)
          const nativeFlow = request.flow && adapter?.nativeSearch?.includes(request.flow)
            ? request.flow
            : adapter?.nativeSearch?.[0]
          if (!nativeFlow) return []
          try {
            const routeSignal = AbortSignal.any([cancellation, AbortSignal.timeout(Math.min(this.config.timeoutMs, 6500))])
            const res = await this.readSelected(sourceId, nativeFlow, query, routeSignal, false, true)
            if (res.status !== 'ok') return []
            return retainLiveHits(sourceId, selectedEntry.name, nativeFlow, res.items, res.fetchedAt, 'live')
          } catch (error) {
            void error
            return []
          }
        }

        const searchSelectedIndexedRoute = async (): Promise<FeedSearchHit[]> => {
          const sourceId = request.sourceId
          if (!selectedEntry || !sourceId) return []
          const indexedRoute = indexedFeedSearchRoutes.find(route => route.sourceName === selectedEntry.name)
          if (!indexedRoute) return []
          try {
            const routeSignal = AbortSignal.any([cancellation, AbortSignal.timeout(Math.min(this.config.timeoutMs, 6500))])
            const res = await this.searchFixedPublic(indexedRoute, query, routeSignal)
            if (res.status !== 'ok') return []
            return retainLiveHits(sourceId, selectedEntry.name, indexedRoute.flow, res.items, res.fetchedAt, indexedRoute.indexProvider, {
              indexProvider: indexedRoute.indexProvider,
            })
          } catch (error) {
            void error
            return []
          }
        }

        const searchSelectedConnectedAccounts = async (): Promise<FeedSearchHit[]> => {
          const sourceId = request.sourceId
          if (!selectedEntry || !sourceId || authorization !== undefined) return []
          const hits: FeedSearchHit[] = []
          const routeSignal = AbortSignal.any([cancellation, AbortSignal.timeout(Math.min(this.config.timeoutMs, 6500))])
          const fetchedAt = new Date().toISOString()

          const mastoFlow = mastodonSearchFlow(selectedEntry.name, selectedEntry.flows)
          if (mastoFlow && this.mastodon) {
            try {
              const connection = await this.mastodon.connection()
              const key = await this.mastodon.accountKey()
              if (connection && key) {
                const items = await this.mastodon.search(query, connection.origin, key, routeSignal)
                if (items && key === await this.mastodon.accountKey()) {
                  hits.push(...retainLiveHits(sourceId, selectedEntry.name, mastoFlow, items, fetchedAt, 'live', {
                    resource: connection.origin,
                    accountKey: key,
                  }))
                }
              }
            } catch (error) { void error }
          }

          const issuer = issuerProviderForSource(selectedEntry.name)
          const issuerNative = issuer && issuerNativeSource(issuer, selectedEntry.name)
          if (issuer && issuerNative?.searchFlow && this.issuers) {
            try {
              const key = await this.issuers.accountKey(issuer.id)
              const resource = issuerSearchResource(issuerNative, request.resource)
              if (key && resource !== null) {
                const items = await this.issuers.search(issuer.id, selectedEntry.name, query, routeSignal, key, resource)
                if (items && key === await this.issuers.accountKey(issuer.id)) {
                  hits.push(...retainLiveHits(sourceId, selectedEntry.name, issuerNative.searchFlow, items, fetchedAt, 'live', {
                    resource,
                    accountKey: key,
                  }))
                }
              }
            } catch (error) { void error }
          }

          const mailbox = mailboxProfile(selectedEntry.name)
          if (mailbox) {
            const client = this.mailboxes.get(mailbox.provider)
            if (client) {
              try {
                const key = await client.accountKey()
                if (key) {
                  const candidateFlows = request.flow ? [request.flow] : mailbox.flows
                  for (const candidateFlow of candidateFlows) {
                    const selection = mailboxSelection(mailbox, candidateFlow, request.resource)
                    if (!selection) continue
                    const items = await client.read(
                      candidateFlow,
                      selection.sender,
                      routeSignal,
                      selection.body === 'text'
                        ? { maxBodyBytes: this.maxItemBodyBytes(), ...(selection.subject && { subject: selection.subject }) }
                        : undefined,
                      { query, accountKey: key },
                    )
                    if (items && key === await client.accountKey()) {
                      hits.push(...retainLiveHits(sourceId, selectedEntry.name, candidateFlow, items, fetchedAt, 'live', {
                        resource: request.resource?.trim(),
                        accountKey: key,
                      }))
                    }
                    break
                  }
                }
              } catch (error) { void error }
            }
          }

          return hits
        }

        const siteDomainOverride = selectedEntry && publicWebScope(selectedEntry.name) === 'site'
          ? selectedInstance(request.resource)?.hostname.replace(/^www\./i, '')
          : undefined

        const fixedAdapter = { failed: false }
        const [adapterResults, instanceHits, inputNativeHits, indexedHits, accountHits, desktopHits, discovery] = await Promise.all([
          Promise.all(publicLiveRoutes.map(async ({ entry, route }) => {
            try {
              const routeSignal = AbortSignal.any([cancellation, AbortSignal.timeout(Math.min(this.config.timeoutMs, 6500))])
              const readResult = await this.searchFixedPublic(route, query, routeSignal)
              if (readResult.status !== 'ok') { fixedAdapter.failed = true; return [] as FeedSearchHit[] }
              const sourceId = brandString<FeedSourceId>(entry.id)
              return retainLiveHits(sourceId, entry.name, route.flow, readResult.items, readResult.fetchedAt, 'live')
            } catch (error) {
              // Individual live adapter timeouts degrade gracefully so other sources still return hits.
              void error
              fixedAdapter.failed = true
              return [] as FeedSearchHit[]
            }
          })),
          searchSelectedInstanceRoute(),
          searchSelectedInputNative(),
          searchSelectedIndexedRoute(),
          searchSelectedConnectedAccounts(),
          searchSelectedDesktop(),
          request.sourceId === undefined
            ? searchPublicDiscovery({
              query,
              limit,
              signal: cancellation,
              timeoutMs: this.config.timeoutMs,
              web: this.ctx.get('web'),
            })
            : selectedEntry
              ? searchSourceLive({
                sourceId: request.sourceId,
                sourceName: selectedEntry.name,
                query,
                limit,
                signal: cancellation,
                timeoutMs: this.config.timeoutMs,
                ...(siteDomainOverride && { domainOverride: siteDomainOverride }),
                web: this.ctx.get('web'),
              }).then(res => ({ records: res.record ? [res.record] : [], partial: res.partial }))
              : Promise.resolve({ records: [], partial: false }),
        ])

        for (const group of adapterResults) liveHits.push(...group)
        liveHits.push(...instanceHits, ...inputNativeHits, ...indexedHits, ...accountHits, ...desktopHits)
        const fetchedAt = new Date().toISOString()
        for (const record of discovery.records) {
          const snapshot = { status: 'ok' as const, items: record.items, fetchedAt }
          this.nativeResults.retain(record.source, 'F1', undefined, snapshot, undefined, `discovery:${query}`)
          const projected = this.nativeResults.project({
            source: record.source, flow: 'F1', snapshot, nativeQuery: `discovery:${query}`,
          })
          for (const item of projected.items) {
            if (!item.ref) continue
            liveHits.push({
              ref: item.ref,
              source: record.source,
              origin: 'discovery',
              item,
              fetchedAt,
            })
          }
        }
        if (request.sourceId === undefined) {
          if (fixedAdapter.failed || discovery.partial) partial = true
        } else if ((fixedAdapter.failed || discovery.partial) && liveHits.length === 0) {
          partial = true
        }
      }

      const merged = mergeAndRankCrossSourceHits([...collectedHits, ...liveHits], query, request.mediaType, limit)
      return {
        status: 'ok',
        mode: 'all',
        items: merged.items,
        truncated: merged.truncated,
        ...(partial && { partial: true as const }),
      }
    } catch (error) {
      void error
      return { status: 'failed' }
    }
  }

  private async listFeedOverview(limit = 20, mediaType?: FeedMediaType): Promise<FeedListOverview> {
    const spotifyId = feedCatalog.find(row => row.name === 'Spotify')?.id
    const subscriptions = (this.subscriptions?.list() ?? []).filter(entry => entry.source !== spotifyId)
    const snapshots = (await this.visibleSnapshots()).filter(entry => entry.source !== spotifyId)
    const searched = this.collection.search({
      mode: 'collected',
      query: '',
      limit: Math.max(1, Math.min(limit, 50)),
      ...(mediaType && { mediaType }),
    }, snapshots)
    const sourceNameOf = (id: FeedSourceId) => feedCatalog.find(row => row.id === id)?.name ?? id
    const headlines = searched.status === 'ok'
      ? searched.items.map((hit) => {
        const enriched = enrichFeedItem(hit.item, { sourceName: hit.item.sourceName ?? sourceNameOf(hit.source) })
        return {
          ref: hit.ref,
          id: enriched.id,
          title: enriched.title,
          mediaType: enriched.mediaType ?? 'article',
          source: enriched.sourceName ?? sourceNameOf(hit.source),
          sourceId: hit.source,
          ...(enriched.author && { author: enriched.author }),
          ...(enriched.publishedAt && { publishedAt: enriched.publishedAt }),
          ...(enriched.url && { url: enriched.url }),
          ...(enriched.excerpt && { excerpt: enriched.excerpt }),
          ...(enriched.coverUrl && { coverUrl: enriched.coverUrl }),
          ...(enriched.videoUrl && { videoUrl: enriched.videoUrl }),
          ...(enriched.durationText && { durationText: enriched.durationText }),
        }
      })
      : []
    return {
      status: 'ok',
      subscriptions: subscriptions.map(entry => ({
        sourceId: entry.source,
        source: sourceNameOf(entry.source),
        flow: entry.flow,
        enabled: entry.enabled,
        ...(entry.resource && { resource: entry.resource }),
        itemCount: entry.snapshot?.items.length ?? 0,
        ...(entry.snapshot?.fetchedAt && { fetchedAt: entry.snapshot.fetchedAt }),
      })),
      headlines,
    }
  }

  private listCatalogForTool(filter?: {
    readonly query?: string | undefined
    readonly category?: string | undefined
    readonly subscribedOnly?: boolean | undefined
    readonly limit?: number | undefined
  }): FeedSourcesListing {
    const subscribedIds = new Set(
      (this.subscriptions?.list() ?? []).filter(entry => entry.enabled).map(entry => entry.source),
    )
    const allowed = feedCatalog.filter(row => row.name !== 'Spotify')
    const needle = filter?.query?.trim().toLowerCase() ?? ''
    const catNeedle = filter?.category?.trim().toLowerCase() ?? ''
    const limit = filter?.limit !== undefined && Number.isFinite(filter.limit)
      ? Math.max(1, Math.min(Math.trunc(filter.limit), 500))
      : 50
    const matched = allowed.filter((row) => {
      const id = brandString<FeedSourceId>(row.id)
      if (filter?.subscribedOnly === true && !subscribedIds.has(id)) return false
      if (catNeedle !== '' && !row.category.toLowerCase().includes(catNeedle)) return false
      if (needle !== '') {
        const hay = `${row.id} ${row.name} ${row.category} ${row.notes}`.toLowerCase()
        if (!hay.includes(needle)) return false
      }
      return true
    })
    return {
      status: 'ok',
      total: matched.length,
      catalogTotal: allowed.length,
      sources: matched.slice(0, limit).map((row) => {
        const id = brandString<FeedSourceId>(row.id)
        return {
          id,
          name: row.name,
          category: row.category,
          subscribed: subscribedIds.has(id),
          flows: [...row.flows],
        }
      }),
    }
  }

  private async setSubscriptionForTool(request: {
    readonly source: typeof feedCatalog[number]
    readonly subscribed: boolean
    readonly flow?: FeedFlow | undefined
    readonly resource?: string | undefined
  }): Promise<FeedSubscribeResult> {
    const sourceId = brandString<FeedSourceId>(request.source.id)
    if (!this.subscriptions) {
      return { status: 'unavailable', sourceId, source: request.source.name, subscribed: false }
    }
    const pickFlow = (): FeedFlow | undefined => {
      if (request.flow !== undefined && request.source.flows.includes(request.flow)) return request.flow
      const supported = request.source.flows.find(candidate => this.supportsSubscription({
        source: sourceId,
        flow: candidate,
        enabled: true,
        ...(request.resource !== undefined && { resource: request.resource }),
      }))
      return supported ?? request.source.flows[0]
    }
    const flow = pickFlow()
    if (flow === undefined) {
      return { status: 'unavailable', sourceId, source: request.source.name, subscribed: false }
    }
    const resource = this.collectionResource(sourceId, flow, request.resource)
    if (request.subscribed) {
      await this.subscriptions.upsert({
        source: sourceId,
        flow,
        enabled: true,
        ...(resource !== undefined && { resource }),
      })
      return { status: 'ok', sourceId, source: request.source.name, subscribed: true, flow }
    }
    if (request.flow === undefined && request.resource === undefined) {
      const existing = this.subscriptions.list().filter(entry => entry.source === sourceId)
      for (const entry of existing) {
        await this.subscriptions.remove({
          source: entry.source,
          flow: entry.flow,
          enabled: entry.enabled,
          ...(entry.resource !== undefined && { resource: entry.resource }),
        })
      }
      return { status: 'ok', sourceId, source: request.source.name, subscribed: false, flow }
    }
    await this.subscriptions.remove({
      source: sourceId,
      flow,
      enabled: false,
      ...(resource !== undefined && { resource }),
    })
    return { status: 'ok', sourceId, source: request.source.name, subscribed: false, flow }
  }

  private async readByTarget(
    target: { ref?: FeedItemRef | undefined; id?: string | undefined; url?: string | undefined; source?: FeedSourceId | undefined },
    signal: AbortSignal,
    authorization?: FeedModelAuthorization,
  ): Promise<FeedItemResult> {
    if (target.ref) {
      const retained = await this.readRetained(target.ref, signal, target.source, authorization)
      if (retained.status === 'ok' && retained.content.kind === 'full') return retained
      if (retained.status === 'ok' && retained.hit.item.url && (retained.content.kind === 'unavailable' || retained.content.kind === 'summary')) {
        const fetched = await this.fetchReadableUrl(retained.hit.item.url, signal)
        if (fetched) return { ...retained, content: { kind: 'full', origin: 'native', ...boundContent(fetched, this.maxItemBodyBytes()) } }
        return retained
      }
      if (retained.status === 'ok') return retained
    }

    const matchKey = target.id ?? target.url
    if (matchKey) {
      const snapshots = await this.visibleSnapshots(target.source, undefined, authorization?.access)
      const allSnapshots = [...this.nativeResults.snapshots().filter(entry => entry.accountKey === undefined), ...snapshots]
      for (const entry of allSnapshots) {
        if (target.source !== undefined && entry.source !== target.source) continue
        const found = entry.snapshot.items.find(item => item.id === matchKey || item.url === matchKey)
        if (!found) continue
        const projected = this.collection.project(entry).items.find(item => item.id === found.id)
        if (projected?.ref) {
          const retained = await this.readRetained(projected.ref, signal, entry.source, authorization)
          if (retained.status === 'ok') {
            if (retained.content.kind !== 'full' && retained.hit.item.url) {
              const fetched = await this.fetchReadableUrl(retained.hit.item.url, signal)
              if (fetched) return { ...retained, content: { kind: 'full', origin: 'native', ...boundContent(fetched, this.maxItemBodyBytes()) } }
            }
            return retained
          }
        }
        const sourceName = feedCatalog.find(row => row.id === entry.source)?.name
        const enriched = enrichFeedItem(found, { sourceName })
        const ref = projected?.ref ?? brandString<FeedItemRef>('0'.repeat(64))
        const hit: FeedSearchHit = { ref, source: entry.source, flow: entry.flow, fetchedAt: entry.snapshot.fetchedAt, item: enriched }
        if (found.content) return { status: 'ok', hit, content: { kind: 'full', ...boundContent(found.content, this.maxItemBodyBytes()) } }
        if (enriched.bodyText) return { status: 'ok', hit, content: { kind: 'full', text: enriched.bodyText, format: 'text' } }
        if (enriched.url) {
          const fetched = await this.fetchReadableUrl(enriched.url, signal)
          if (fetched) return { status: 'ok', hit, content: { kind: 'full', origin: 'native', ...boundContent(fetched, this.maxItemBodyBytes()) } }
        }
        const summaryText = enriched.excerpt ?? enriched.summary
        if (summaryText) {
          return { status: 'ok', hit, content: { kind: 'summary', text: summaryText, format: 'text' } }
        }
        return { status: 'ok', hit, content: { kind: 'unavailable' } }
      }
    }

    const directUrl = safeMediaUrl(target.url ?? target.id)
    if (directUrl) {
      const fetched = await this.fetchReadableUrl(directUrl, signal)
      if (fetched) {
        const source = target.source ?? brandString<FeedSourceId>('feed-web-direct')
        const host = URL.parse(directUrl)?.hostname.replace(/^www\./, '')
        const ref = brandString<FeedItemRef>('0'.repeat(64))
        const excerpt = buildExcerpt(fetched.text)
        const item = enrichFeedItem({
          id: directUrl,
          title: host ?? directUrl,
          url: directUrl,
          ...(excerpt && { excerpt }),
          bodyText: fetched.text,
          ...(host && { sourceName: host }),
        })
        return {
          status: 'ok',
          hit: { ref, source, origin: 'web', fetchedAt: new Date().toISOString(), item },
          content: { kind: 'full', origin: 'native', ...boundContent(fetched, this.maxItemBodyBytes()) },
        }
      }
    }
    return { status: 'unavailable' }
  }

  private async fetchReadableUrl(url: string, signal: AbortSignal): Promise<ParsedFeedItem['content'] | undefined> {
    const safe = safeMediaUrl(url)
    if (!safe || !safe.startsWith('https://') || this.activeInputReads >= this.config.maxInputReads) return undefined
    this.activeInputReads++
    try {
      const cancellation = AbortSignal.any([signal, this.lifetime.signal, AbortSignal.timeout(this.config.timeoutMs)])
      const response = await this.inputFetcher.fetch({ url: safe }, cancellation)
      if (response.statusCode < 200 || response.statusCode >= 300) return undefined
      if (response.body.kind === 'text' && typeof response.body.content === 'string') {
        const text = response.body.content.trim()
        return text ? { format: 'text', text } : undefined
      }
      if (response.body.kind !== 'html' || typeof response.body.content !== 'string') return undefined
      const [{ JSDOM }, { Readability }] = await Promise.all([import('jsdom'), import('@mozilla/readability')])
      const { window } = new JSDOM(response.body.content, { url: response.url || safe })
      try {
        const parsed = new Readability(window.document, { maxElemsToParse: 20_000 }).parse()
        const readable = parsed?.textContent?.trim().replace(/\n[\t ]*\n(?:[\t ]*\n)+/g, '\n\n')
        const text = readable && readable.length > 0 ? readable : stripHtmlToText(response.body.content)
        return text ? { format: 'text', text } : undefined
      } finally {
        window.close()
      }
    } catch (error) {
      void error
      return undefined
    } finally {
      this.activeInputReads--
    }
  }

  private async searchVisible(request: FeedSearchRequest, signal: AbortSignal,
    authorization?: FeedModelAuthorization): Promise<FeedSearchResult> {
    try {
      if (request.mode === 'all') {
        return await this.searchAcrossSources({
          query: request.query,
          ...(request.mediaType && { mediaType: request.mediaType }),
          ...(request.source && { sourceId: request.source }),
          ...(request.flow && { flow: request.flow }),
          ...(request.resource !== undefined && { resource: request.resource }),
          ...(request.limit !== undefined && { limit: request.limit }),
          ...(request.live !== undefined && { live: request.live }),
        }, signal, authorization)
      }
      if (request.mode === 'native') return await this.searchNative(request, signal, authorization)
      if (request.mode === 'index') return await this.searchIndex(request, signal, authorization)
      if (request.mode === 'web') {
        const source = feedCatalog.find(row => row.id === request.source)
        if (!source) return { status: 'unavailable', reason: 'web-site' }
        if (this.activeInputReads >= this.config.maxInputReads) return { status: 'failed' }
        this.activeInputReads++
        try {
          return await this.webResults.search(this.ctx.get('web'), source.name, request,
            AbortSignal.any([signal, this.lifetime.signal]), authorization && (() => authorization.stillAuthorized()))
        } finally { this.activeInputReads-- }
      }
      if (request.resource !== undefined) return { status: 'failed' }
      if (request.source !== undefined && !feedCatalog.some(row => row.id === request.source
        && (request.flow === undefined || row.flows.includes(request.flow)))) return { status: 'unavailable' }
      const snapshots = await this.visibleSnapshots(request.source, request.flow, authorization?.access)
      signal.throwIfAborted()
      return this.collection.search(request, snapshots)
    } catch {
      return { status: 'failed' }
    }
  }

  /** Read a retained item visible to the Host owner.
   * @param ref - Reference returned by a feed read or search.
   * @returns Retained body or summary coverage, or unavailable when the item is no longer visible.
   */
  @Remote
  async readItem(ref: FeedItemRef): Promise<FeedItemResult> {
    if (!this.isOwner() || !/^[0-9a-f]{64}$/.test(ref)) return { status: 'unavailable' }
    return this.readRetained(ref, this.invocationSignal())
  }

  private async readRetained(
    ref: FeedItemRef, signal: AbortSignal, scope?: FeedSourceId, authorization?: FeedModelAuthorization,
  ): Promise<FeedItemResult> {
    if (this.webResults.has(ref, scope)) {
      const available = this.activeInputReads < this.config.maxInputReads
      if (available) this.activeInputReads++
      try {
        return await this.webResults.read(ref, AbortSignal.any([signal, this.lifetime.signal]), scope, available,
          body => boundContent(body, this.maxItemBodyBytes()))
      } finally { if (available) this.activeInputReads-- }
    }
    const retained = async () => {
      const indexed = this.nativeResults.lookup(ref, [])
      if (indexed?.entry.indexProvider) return scope === undefined || indexed.entry.source === scope ? indexed : undefined
      const candidates = this.nativeResults.snapshots().filter(entry => entry.accountKey !== undefined
        && (authorization === undefined || authorization.access.nativeSearchAccounts?.includes(entry.accountKey))
        && (authorization?.access.scopedNativeSearchAccount === undefined
          || (authorization.access.scopedNativeSearchAccount?.flow === entry.flow
            && authorization.access.scopedNativeSearchAccount.resource === entry.resource
            && authorization.access.scopedNativeSearchAccount.key === entry.accountKey))
        && (scope === undefined || entry.source === scope))
      const privateNative = await Promise.all(candidates.map(async entry =>
        entry.accountKey === await this.retainedNativeKey(entry, signal) ? entry : undefined))
      const native = this.nativeResults.lookup(ref, privateNative.filter(entry => entry !== undefined))
      return native ?? this.collection.lookup(ref, await this.visibleSnapshots(scope, undefined, authorization?.access))
    }
    const revision = await retained()
    signal.throwIfAborted()
    if (revision === undefined) return { status: 'unavailable' }
    const { result, entry } = revision
    if (scope !== undefined && result.hit.source !== scope) return { status: 'unavailable' }
    if (result.content.kind === 'full' || this.activeInputReads >= this.config.maxInputReads) return result
    const name = feedCatalog.find(row => row.id === result.hit.source)?.name
    const issuer = name === undefined ? undefined : issuerProviderForSource(name)
    const issuerRoute = issuer && name !== undefined ? issuerNativeSource(issuer, name) : undefined
    const issuerNative = issuerRoute?.detailFlows === undefined || issuerRoute.detailFlows.includes(entry.flow) ? issuerRoute : undefined
    const instanceRoute = nativeFeedDetailRoutes.find(value => value.sourceName === name && value.instance === true)
    const indexedRoute = entry.accountKey === undefined
      ? indexedFeedDetailRoutes.find(value => value.sourceName === name
        && (entry.indexProvider === value.indexProvider || entry.nativeQuery === undefined)) : undefined
    const nativeRoute = nativeFeedDetailRoutes.find(value => value.sourceName === name && value.instance !== true)
    const fixedRoute = entry.indexProvider ? indexedRoute : nativeRoute ?? indexedRoute
    const desktop = this.desktopNative(result.hit.source)
    const instanceScoped = (instanceRoute !== undefined && entry.resource !== undefined)
      || desktop?.instanceFlows?.includes(entry.flow) === true
    const instance = instanceScoped ? selectedInstance(entry.resource) : undefined
    const articleName = name !== undefined && entry.accountKey === undefined && publicArticleUrl(name, result.hit.item.url)
      ? name : undefined
    const wechatArticle = entry.nativeQuery === undefined && entry.accountKey !== undefined
      && wechatMessageSelection(name, entry.flow, entry.resource) !== undefined
    if (articleName === undefined && !wechatArticle
      && (instanceScoped ? !instanceRoute || !instance : !fixedRoute && !desktop?.nativeDetail && !issuerNative?.detail)) return result
    this.activeInputReads++
    try {
      const cancellation = AbortSignal.any([signal, this.lifetime.signal, AbortSignal.timeout(this.config.timeoutMs)])
      const { item, source } = result.hit
      const { flow } = entry
      let content: Extract<FeedItemResult, { status: 'ok' }>['content'] = result.content
      let publicDetailGrant: { provider: IssuerProviderId; key: string } | undefined
      if (instance && instanceRoute?.instance) {
        const url = instanceRoute.resolve(item, flow, new URL(instance))
        if (url) {
          const request = this.instanceRead(instance.origin, instanceRoute.maxRequests, cancellation, instanceRoute.accept)
          const body = instanceRoute.read ? await instanceRoute.read(url, request, item) : instanceRoute.parse(await request(url), item)
          if (body) content = { kind: instanceRoute.coverage ?? 'full', origin: 'native', ...boundContent(body, this.maxItemBodyBytes()) }
        }
      } else if (!instanceScoped && !wechatArticle) {
        const route = fixedRoute?.instance !== true ? fixedRoute : undefined
        const scopedIssuer = issuer && issuerNative?.detail && name !== undefined && entry.accountKey !== undefined
          && (!issuerNative.detailSelection || entry.resource !== undefined) ? issuer : undefined
        const issuerKey = scopedIssuer ? await this.issuers?.accountKey(scopedIssuer.id) ?? null : undefined
        const issuerOwnsItem = scopedIssuer && typeof issuerKey === 'string' && issuerKey === entry.accountKey
        const preferDesktop = route?.desktopPreferred === 'anonymous' && desktop?.nativeDetailPublic === true
          || route?.desktopPreferred === 'signed-in' && desktop?.nativeDetailPublic === false && entry.accountKey !== undefined
        const url = issuerOwnsItem || preferDesktop ? undefined : route?.resolve(item, flow)
        let tryDesktopDetail = false
        if (issuerOwnsItem && name !== undefined && issuerNative?.detail) {
          if (!authorization || await authorization.stillAuthorized()) {
            const body = await this.issuers?.detail(scopedIssuer.id, name, item.id, cancellation, issuerKey, entry.resource)
            if (body) content = { kind: issuerNative.detail, origin: 'native', ...boundContent(body, this.maxItemBodyBytes()) }
          }
        } else if (url && route && isHttpsFeedUrl(url)) {
          const provider = indexedRoute && route === indexedRoute ? indexedRoute.indexProvider : undefined
          if (provider && authorization && !await authorization.stillAuthorized()) return { status: 'unavailable' }
          let text: string
          if (route.read) {
            const reader = route.read
            const origin = url.origin
            if (!Number.isSafeInteger(reader.maxRequests) || reader.maxRequests <= 0) throw new Error('Invalid fixed feed reader')
            const fetcher = this.readerFetch(reader.maxRequests, target => isHttpsFeedUrl(target) && target.origin === origin,
              cancellation, route.alternateAddressOnReset)
            text = await reader.get(url, fetcher, item)
          } else {
            const postJson = route.postJson?.(item)
            const referer = route.referer?.(item)
            const response = await this.fetchFixed(url, {
              ...(postJson !== undefined && { method: 'POST', body: postJson }),
              headers: { ...(route.userAgent && { 'user-agent': route.userAgent }), ...(route.accept && { accept: route.accept }),
                ...(route.range && { range: route.range }),
                ...(referer !== undefined && { referer: typeof referer === 'string' ? referer : referer.href }),
                ...(postJson !== undefined && { 'content-type': 'application/json' }) },
            }, cancellation, route.alternateAddressOnReset)
            text = route.encoding ? new TextDecoder(route.encoding).decode(await response.arrayBuffer()) : await response.text()
          }
          const body = route.parse(text, item)
          if (body) {
            const bounded = boundContent(body, this.maxItemBodyBytes())
            content = provider ? { kind: 'summary', origin: provider, ...bounded }
              : { kind: route.coverage ?? 'full', origin: 'native', ...bounded }
          } else tryDesktopDetail = route.desktopFallbackOnMissingBody?.(text, item) === true
        } else tryDesktopDetail = true
        if (tryDesktopDetail && desktop?.nativeDetail && (!scopedIssuer || (issuerKey === null && name !== undefined
          && desktopIssuerAlternatives.get(name)?.detail?.includes(flow) && desktop.nativeDetailPublic))) {
          const key = await this.desktopNativeKey(source, flow, 'detail', cancellation)
          if (key !== null && (key === undefined || key === entry.accountKey) && (!authorization
            || await authorization.stillAuthorized())) {
            const detail = { id: item.id, ...(item.url && { url: item.url }) }
            const provider = this.ctx.get('desktopFeedProvider')
            const details = key === undefined ? await provider?.readItem(source, flow, detail, cancellation)
              : await provider?.readItem(source, flow, detail, cancellation, key)
            if (details?.status === 'ok' && details.items.length === 1
              && key === await this.desktopNativeKey(source, flow, 'detail', cancellation)) {
              const first = details.items[0]
              if (first?.id === item.id && first.content) content = { kind: 'full', origin: 'native', ...boundContent(first.content, this.maxItemBodyBytes()) }
              else if (first?.id === item.id && first.summary) content = { kind: 'summary', origin: 'native',
                ...boundContent({ text: first.summary, format: 'text' }, this.maxItemBodyBytes()) }
            }
          }
        }
      }
      if (entry.accountKey === undefined && entry.nativeQuery === undefined && entry.indexProvider === undefined
        && content.kind !== 'full' && issuerNative?.detailOnPublicCollection
        && issuer && name !== undefined && entry.resource !== undefined) {
        const key = await this.issuers?.accountKey(issuer.id)
        if (key && (!authorization || await authorization.stillAuthorized())) {
          publicDetailGrant = { provider: issuer.id, key }
          try {
            const body = await this.issuers?.detail(issuer.id, name, item.id, cancellation, key, entry.resource)
            if (body) content = { kind: 'full', origin: 'native', ...boundContent(body, this.maxItemBodyBytes()) }
          } catch (error) {
            if (!(error instanceof FeedAccountError) || error.code !== 'denied') throw error
            content = { kind: 'unavailable', reason: 'account-access' }
          }
        }
      }
      if (articleName !== undefined && content === result.content) {
        const body = await readPublicArticle(articleName, item.url, url => this.inputFetcher.fetch({ url: url.href }, cancellation))
        if (body) content = { kind: 'summary', origin: 'public-article', ...boundContent(body, this.maxItemBodyBytes()) }
      }
      if (wechatArticle && content === result.content && (!authorization || await authorization.stillAuthorized())
        && entry.accountKey === await this.accountKey(source, flow, entry.resource)) {
        const body = await readWechatMessageArticle(item.url, async (url) => {
          const response = await this.fetchFixed(url, { headers: { accept: 'text/html, application/xhtml+xml' } }, cancellation)
          const mediaType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
          if (mediaType !== 'text/html' && mediaType !== 'application/xhtml+xml') {
            return { url: url.href, statusCode: response.status, truncated: false, body: { kind: 'unsupported' } }
          }
          return { url: url.href, statusCode: response.status, truncated: false,
            body: { kind: 'html', content: await response.text() } }
        })
        if (body) content = { kind: 'full', origin: 'native', ...boundContent(body, this.maxItemBodyBytes()) }
      }
      cancellation.throwIfAborted()
      if (await retained() === undefined) return { status: 'unavailable' }
      if (publicDetailGrant && (publicDetailGrant.key !== await this.issuers?.accountKey(publicDetailGrant.provider)
        || (authorization && !await authorization.stillAuthorized()))) return result
      return { ...result, content }
    } catch (error) {
      void error
      return await retained() === undefined ? { status: 'unavailable' } : result
    } finally {
      this.activeInputReads--
    }
  }

  private nativeSearchFlow(name: string, flows: readonly FeedFlow[], instance: boolean): FeedFlow | undefined {
    return flows.find(flow => nativeFeedSearchRoutes.some(route => route.sourceName === name && route.flow === flow
      && (route.instance === true) === instance)
      || (!instance && getInputAdapter(name, flow)?.nativeSearch?.includes(flow)))
  }

  private instanceRead(origin: string, maxRequests: number | undefined, signal: AbortSignal, accept?: string): (target: URL,
    postJson?: string) => Promise<string> {
    let requests = 0
    return async (target, postJson) => {
      if (!isHttpsFeedUrl(target) || target.origin !== origin) throw new Error('Cross-origin feed resource')
      if (++requests > (maxRequests ?? 1)) throw new Error('Feed request limit exceeded')
      const result = postJson === undefined
        ? await this.inputFetcher.fetch({ url: target.href }, signal, accept)
        : await this.inputFetcher.fetchPinned({ url: target.href, method: 'POST', json: true, body: postJson }, signal)
      if (result.statusCode < 200 || result.statusCode >= 300 || result.truncated) {
        throw new Error('Feed resource unavailable')
      }
      return result.body.content
    }
  }

  private async searchFixedPublic(route: NativeFeedSearchRoute, query: string, signal: AbortSignal): Promise<FeedReadResult> {
    const url = route.resolve(query)
    if (!isHttpsFeedUrl(url)) return { status: 'failed' }
    const postJson = route.postJson?.(query)
    const read = route.read
    return await this.collect({ url: url.href, parse: body => route.parse(body, query),
      ...(route.userAgent && { userAgent: route.userAgent }), ...(postJson !== undefined && { postJson }),
      ...(route.accept && { accept: route.accept }),
      ...(read && { read: {
        origins: [url.origin], maxRequests: read.maxRequests,
        collect: async fetcher => route.parse(await read.get(url, fetcher, query), query),
      } }),
      ...(route.alternateAddressOnReset && { alternateAddressOnReset: true }) }, signal)
  }

  private async searchIndex(request: FeedSearchRequest, signal: AbortSignal,
    authorization?: FeedModelAuthorization): Promise<FeedSearchResult> {
    const query = request.query.trim()
    const limit = request.limit ?? 20
    if (!request.source || !query || request.query.length > 512 || request.flow !== undefined || request.resource !== undefined
      || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) return { status: 'failed' }
    const source = feedCatalog.find(row => row.id === request.source)
    const route = indexedFeedSearchRoutes.find(value => value.sourceName === source?.name)
    if (!route) return { status: 'unavailable' }
    if (this.activeInputReads >= this.config.maxInputReads) return { status: 'failed' }
    this.activeInputReads++
    try {
      if (authorization && !await authorization.stillAuthorized()) return { status: 'unavailable' }
      const snapshot = await this.searchFixedPublic(route, query, signal)
      if (snapshot.status !== 'ok') return snapshot
      signal.throwIfAborted()
      if (authorization && !await authorization.stillAuthorized()) return { status: 'unavailable' }
      const { flow, indexProvider } = route
      const retained = this.nativeResults.retain(request.source, flow, undefined, snapshot, undefined, query, indexProvider)
      if (retained.items.some(item => item.ref === undefined)) return { status: 'failed' }
      return this.nativeResults.search(request, [{ source: request.source, flow, snapshot, nativeQuery: query, indexProvider }])
    } finally { this.activeInputReads-- }
  }

  private async searchNative(request: FeedSearchRequest, signal: AbortSignal,
    authorization?: FeedModelAuthorization): Promise<FeedSearchResult> {
    const query = request.query.trim()
    const limit = request.limit ?? 20
    if (!request.source || !query || query.length > 512 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) return { status: 'failed' }
    const entry = feedCatalog.find(row => row.id === request.source)
    if (!entry) return { status: 'unavailable' }
    const flows = request.flow ? entry.flows.filter(flow => flow === request.flow) : entry.flows
    const instance = selectedInstance(request.resource)
    const selected = await this.nativeSearchAccount(request.source, entry.name, flows, request.resource, signal)
    if (!selected && request.resource !== undefined && !instance) return { status: 'failed' }
    if (!selected || selected.key === null) return { status: 'unavailable' }
    const { flow, key: accountKey } = selected
    const route = selected.kind === 'public' && nativeFeedSearchRoutes.find(route => route.sourceName === entry.name && route.flow === flow
      && (route.instance === true) === (instance !== undefined))
    let snapshot: FeedReadResult
    if (route) {
      if (this.activeInputReads >= this.config.maxInputReads) return { status: 'failed' }
      this.activeInputReads++
      try {
        if (route.instance) {
          if (!instance) return { status: 'unavailable' }
          const request = this.instanceRead(instance.origin, route.maxRequests,
            AbortSignal.any([signal, this.lifetime.signal, AbortSignal.timeout(this.config.timeoutMs)]), route.accept)
          const url = route.resolve(query, new URL(instance))
          if (!url) return { status: 'failed' }
          snapshot = this.snapshot(route.read ? await route.read(url, request, query) : route.parse(await request(url), query))
        } else snapshot = await this.searchFixedPublic(route, query, signal)
      } finally { this.activeInputReads-- }
    } else if (selected.kind === 'public') {
      snapshot = await this.readSelected(request.source, flow, query, signal, false, true)
    } else if (selected.kind === 'mastodon') {
      if (!selected.origin || !this.mastodon) return { status: 'unavailable' }
      if (this.activeInputReads >= this.config.maxInputReads) return { status: 'failed' }
      this.activeInputReads++
      try {
        if (authorization && (!authorization.access.nativeSearchAccounts?.includes(selected.key) || !await authorization.stillAuthorized())) return { status: 'unavailable' }
        const items = await this.mastodon.search(query, selected.origin, selected.key, signal)
        if (!items || selected.key !== await this.mastodon.accountKey()) return { status: 'unavailable' }
        snapshot = this.snapshot(items)
      } finally { this.activeInputReads-- }
    } else if (selected.kind === 'mailbox') {
      if (this.activeInputReads >= this.config.maxInputReads) return { status: 'failed' }
      this.activeInputReads++
      try {
        if (authorization && (!authorization.access.nativeSearchAccounts?.includes(selected.key) || !await authorization.stillAuthorized())) return { status: 'unavailable' }
        const { selection } = selected
        const mailbox = this.mailboxes.get(selection.provider)
        const items = await mailbox?.read(flow, selection.sender, signal, selection.body === 'text'
          ? { maxBodyBytes: this.maxItemBodyBytes(), ...(selection.subject && { subject: selection.subject }) } : undefined,
        { query, accountKey: selected.key })
        if (!items || selected.key !== await mailbox?.accountKey()) return { status: 'unavailable' }
        snapshot = this.snapshot(items)
      } finally { this.activeInputReads-- }
    } else if (selected.kind === 'issuer') {
      if (!this.issuers) return { status: 'unavailable' }
      if (this.activeInputReads >= this.config.maxInputReads) return { status: 'failed' }
      this.activeInputReads++
      try {
        if (authorization && (!authorization.access.nativeSearchAccounts?.includes(accountKey) || !await authorization.stillAuthorized())) return { status: 'unavailable' }
        const items = await this.issuers.search(selected.provider, entry.name, query, signal, accountKey, selected.resource)
        if (!items || accountKey !== await this.issuers.accountKey(selected.provider)) return { status: 'unavailable' }
        snapshot = this.snapshot(items)
      } finally { this.activeInputReads-- }
    } else {
      const provider = this.ctx.get('desktopFeedProvider')
      if (provider === undefined) return { status: 'unavailable' }
      if (authorization && (!authorization.access.nativeSearchAccounts?.includes(accountKey) || !await authorization.stillAuthorized())) return { status: 'unavailable' }
      const result = accountKey === undefined ? await provider.search(request.source, query, signal)
        : await provider.search(request.source, query, signal, accountKey)
      if (result.status === 'auth-required' || result.status === 'verification-required'
        || accountKey !== await this.desktopNativeKey(request.source, flow, 'search', signal)) return { status: 'unavailable' }
      snapshot = result.status === 'ok' ? this.snapshot(result.items) : result
    }
    if (snapshot.status !== 'ok') return snapshot
    signal.throwIfAborted()
    const resource = selected.kind === 'mailbox' || selected.kind === 'issuer' ? selected.resource
      : selected.kind === 'mastodon' ? selected.origin : instance?.href
    const retained = this.nativeResults.retain(request.source, flow, resource, snapshot, accountKey, query)
    if (retained.items.some(item => item.ref === undefined)) return { status: 'failed' }
    return this.nativeResults.search(request, [{ source: request.source, flow, resource, snapshot, accountKey, nativeQuery: query }])
  }

  private async readSelected(source: FeedSourceId, flow: FeedFlow, input: string, cancellation: AbortSignal,
    background = false, publicOnly = false, accountKey?: string): Promise<FeedReadResult> {
    const entry = feedCatalog.find(row => row.id === source && row.flows.includes(flow))
    if (!publicOnly && wechatMessageFlow(entry?.name, flow)) {
      return this.readWechatMessages(wechatMessageSelection(entry?.name, flow, input.trim()), cancellation, accountKey)
    }
    const resource = input.trim()
    if (!publicOnly && beRealNativeFlow(entry?.name, flow)) return this.readBeReal(flow, resource, cancellation, accountKey)
    if (!publicOnly && entry?.name === 'Apple News' && flow === 'F2') {
      return this.readAppleNewsFollowingCache(resource, cancellation, accountKey)
    }
    if (!publicOnly && entry?.name === 'Apple News' && flow === 'F5') return this.readAppleNewsCache(resource, cancellation, accountKey)
    const desktopSelection = entry && desktopOwnsSelection(entry.name, flow, resource)
    const mailbox = mailboxProfile(entry?.name)
    if (!publicOnly && !desktopSelection && mailbox?.flows.some(value => value === flow)) {
      return this.readMailbox(mailboxSelection(mailbox, flow, input), cancellation, background)
    }
    const selected = !publicOnly && entry && await this.readAccountCollection(source, entry.name, flow, resource,
      cancellation, accountKey, background)
    if (selected) return selected
    if (desktopSelection) return { status: 'unavailable' }
    const adapter = entry && getInputAdapter(entry.name, flow)
    if (!adapter?.flows.includes(flow)) return { status: 'unavailable' }
    if (this.activeInputReads >= this.config.maxInputReads || input.length > 2048) return { status: 'failed' }
    this.activeInputReads++
    try {
      const url = adapter.resolve(input.trim(), flow)
      if (!url || url.protocol !== 'https:' || url.port || url.username || url.password) return { status: 'failed' }
      const signal = AbortSignal.any([this.lifetime.signal, cancellation, AbortSignal.timeout(this.config.timeoutMs)])
      const paced = <T>(target: URL, operation: () => Promise<T>) =>
        this.requestIntervals.run(target, adapter.requestIntervalMs, signal, operation, adapter.requestIntervalScope)
      if (adapter.fixedOrigin) {
        if (url.origin !== adapter.fixedOrigin) return { status: 'failed' }
        if (adapter.readFixed) {
          let requests = 0
          const reserveRequest = () => {
            if (++requests > (adapter.maxRequests ?? 1)) throw new Error('Feed request limit exceeded')
          }
          const fetcher: typeof fetch = async (input, init) => {
            const target = new URL(input instanceof Request ? input.url : input.toString())
            if (target.origin !== adapter.fixedOrigin || target.username || target.password) throw new Error('Cross-origin feed resource')
            reserveRequest()
            return paced(target, () => this.fetchFixed(input, init, signal, adapter.alternateAddressOnReset ? reserveRequest : undefined))
          }
          return this.snapshot(await adapter.readFixed(url, fetcher))
        }
        return await paced(url, () => this.collect({ url: url.href, ...(adapter.parse && { parse: adapter.parse }),
          ...(adapter.alternateAddressOnReset && { alternateAddressOnReset: true }) }, signal))
      }
      const fetcher = adapter.negotiation === 'activitypub' ? this.activityFetcher : this.inputFetcher
      const fetchResource = (target: URL) => paced(target, () => adapter.accept === undefined
        ? fetcher.fetch({ url: target.href }, signal)
        : fetcher.fetch({ url: target.href }, signal, adapter.accept))
      if (adapter.read) {
        let requests = 0
        return this.snapshot(await adapter.read(url, async (target) => {
          if (target.origin !== url.origin) throw new Error('Cross-origin feed resource')
          if (++requests > (adapter.maxRequests ?? 1)) throw new Error('Feed request limit exceeded')
          const result = await fetchResource(target)
          if (result.statusCode < 200 || result.statusCode >= 300 || result.truncated) {
            throw new Error('Feed resource unavailable')
          }
          return result.body.content
        }))
      }
      const result = await fetchResource(url)
      if (result.statusCode < 200 || result.statusCode >= 300 || result.truncated || result.body.kind !== 'text') {
        return { status: 'failed' }
      }
      const body = result.body.content
      if (!adapter.parse && body.trimStart()[0] !== (adapter.format === 'json' ? '{' : '<')) return { status: 'failed' }
      return this.snapshot(adapter.parse ? adapter.parse(body) : parseFeed(body, result.url))
    } catch {
      return { status: 'failed' }
    } finally {
      this.activeInputReads--
    }
  }

  /** Get the Host owner's connected Mastodon identity.
   * @returns Connected account identity, or null.
   */
  @Remote
  async mastodonConnection(): Promise<MastodonConnection | null> {
    return await this.ownerAccount()?.connection() ?? null
  }

  /** Open a Mastodon authorization attempt for the Host owner.
   * @param site - HTTPS Mastodon instance origin.
   * @param reconnect - Whether to replace the existing connection.
   * @returns Browser authorization view, or null.
   */
  @Remote
  async beginMastodon(site: string, reconnect?: boolean): Promise<MastodonAuthorization | null> {
    return await this.ownerAccount()?.begin(site, reconnect) ?? null
  }

  /** Finish a Mastodon authorization attempt for the Host owner.
   * @param id - Pending authorization identifier.
   * @param code - Code shown by the authorization page.
   * @returns Connected account identity, or null.
   */
  @Remote
  async finishMastodon(id: MastodonAttemptId, code: string): Promise<MastodonConnection | null> {
    return await this.ownerAccount()?.finish(id, code) ?? null
  }

  /** Complete the Host owner's Mastodon authorization after the browser callback.
   * @param id - Pending authorization identifier.
   * @returns Verified account, pending consent, or a classified failure.
   */
  @Remote
  async finishMastodonResult(id: MastodonAttemptId): Promise<FeedAccountResult<MastodonConnection>> {
    return await this.ownerAccount()?.finishResult(id) ?? { ok: false, code: 'unavailable' }
  }

  /** Revoke the Host owner's Mastodon connection.
   * @returns Whether the connection is removed.
   */
  @Remote
  async disconnectMastodon(): Promise<boolean> {
    return await this.ownerAccount()?.disconnect() ?? false
  }

  /** List issuer accounts connected by the Host owner.
   * @returns Connected accounts. The access token stays on the broker.
   */
  @Remote
  async issuerConnections(): Promise<IssuerConnection[]> {
    return await this.ownerIssuers()?.connections() ?? []
  }

  /** Start issuer consent for the Host owner.
   * @param provider - Issuer application id.
   * @param hint - Account handle or supported server origin required before consent.
   * @returns Browser authorization view, or null.
   */
  @Remote
  async beginIssuer(provider: IssuerProviderId, hint?: string): Promise<IssuerAuthorization | null> {
    return await this.ownerIssuers()?.begin(provider, hint) ?? null
  }

  /** Begin issuer consent for the owner, preserving provider and connection failures.
   * @param provider - Issuer application.
   * @param hint - Account hint when required by the issuer.
   * @param reconnect - Whether to replace the existing connection.
   * @returns Consent URL or a classified failure.
   */
  @Remote
  async beginIssuerResult(provider: IssuerProviderId, hint?: string, reconnect?: boolean): Promise<FeedAccountResult<IssuerAuthorization>> {
    return await this.ownerIssuers()?.beginResult(provider, hint, reconnect) ?? { ok: false, code: 'unavailable' }
  }

  /** Confirm the broker stored the issuer session.
   * @param state - Pending state from {@link beginIssuer}.
   * @returns Connected account, or null.
   */
  @Remote
  async finishIssuer(state: string): Promise<IssuerConnection | null> {
    return await this.ownerIssuers()?.finish(state) ?? null
  }

  /** Finish a pending issuer consent attempt for the owner.
   * @param state - Pending authorization state.
   * @returns Connected account, the next verification page, or a classified failure.
   */
  @Remote
  async finishIssuerResult(state: string): Promise<IssuerCompletionResult> {
    return await this.ownerIssuers()?.finishResult(state) ?? { ok: false, code: 'unavailable' }
  }

  /** Remove one issuer connection for the Host owner.
   * @param provider - Issuer application id.
   * @param mode - Feishu workspace authorization when the selected resource uses OpenAPI.
   * @returns Whether the connection is removed.
   */
  @Remote
  async disconnectIssuer(provider: IssuerProviderId, mode?: 'workspace'): Promise<boolean> {
    const issuers = this.ownerIssuers()
    if (!issuers) return false
    const disconnected = await issuers.disconnect(provider, mode)
    if (provider === 'spotify' && disconnected) {
      const spotify = feedCatalog.find(source => source.name === 'Spotify')
      if (spotify) {
        const source = brandString<FeedSourceId>(spotify.id)
        const flows = ['F2', 'F6'] as const
        this.collection.removeSource(source, flows)
        await this.ownerSubscriptions().clearSnapshots(source, flows)
      }
    }
    return disconnected
  }

  private ownerAccount(): MastodonAccount | undefined {
    return this.ctx.invocation?.peer.principal.kind === 'owner' ? this.mastodon : undefined
  }

  /** Saved mailbox address for the Host owner.
   * @param provider - Fixed mailbox provider, or GMX for older clients.
   * @returns The address, or null.
   */
  @Remote
  async mailboxConnection(provider?: MailboxProviderId): Promise<MailboxConnection | null> {
    return await this.ownerMailbox(provider)?.connection() ?? null
  }

  /** Store a mailbox app password for the Host owner.
   * @param address - Mailbox address.
   * @param password - App password. It is stored in credentials and not returned.
   * @param provider - Fixed mailbox provider, or GMX for older clients.
   * @returns The stored address, or null.
   */
  @Remote
  async connectMailbox(address: string, password: string, provider?: MailboxProviderId): Promise<MailboxConnection | null> {
    return await this.ownerMailbox(provider)?.connect(address, password) ?? null
  }

  /** Store a validated mailbox app password for the owner.
   * @param address - Mailbox address.
   * @param password - App password.
   * @param provider - Fixed mailbox provider, or GMX for older clients.
   * @returns Connected identity or a classified failure.
   */
  @Remote
  async connectMailboxResult(address: string, password: string,
    provider?: MailboxProviderId): Promise<FeedAccountResult<MailboxConnection>> {
    return await this.ownerMailbox(provider)?.connectResult(address, password) ?? { ok: false, code: 'unavailable' }
  }

  /** Remove the Host owner's mailbox app password.
   * @param provider - Fixed mailbox provider, or GMX for older clients.
   * @returns Whether the credential is gone.
   */
  @Remote
  async disconnectMailbox(provider?: MailboxProviderId): Promise<boolean> {
    return await this.ownerMailbox(provider)?.disconnect() ?? false
  }

  private async lizhiResult<T>(operation: (account: LizhiNativeAccount) => Promise<T>): Promise<FeedAccountResult<T>> {
    if (!this.isOwner() || !this.lizhi) return { ok: false, code: 'unavailable' }
    try { return { ok: true, value: await operation(this.lizhi) } }
    catch (error) { return { ok: false, code: error instanceof FeedAccountError ? error.code : 'unavailable' } }
  }

  /** Read the verified Lizhi FM identity without its native service credentials.
   * @returns Safe account identity or a classified owner-access failure.
   */
  @Remote
  async lizhiNativeConnection(): Promise<FeedAccountResult<LizhiNativeConnection | null>> {
    return this.lizhiResult(async account => await account.connection() ?? null)
  }

  /** Verify the owner's registered Lizhi account and native subscription session before saving a grant.
   * @param countryCode - Country calling code without a plus prefix.
   * @param phone - National phone number.
   * @param password - Transient provider password; neither password nor digest is stored.
   * @param reconnect - Preserve the current grant until a replacement is verified.
   * @param signal - Owner cancellation before the credential commit.
   * @returns Verified account, or a classified failure retaining the previous grant.
   */
  @Remote
  async connectLizhiNative(countryCode: string, phone: string, password: string, reconnect: boolean, signal: AbortSignal):
  Promise<FeedAccountResult<LizhiNativeConnection>> {
    return this.lizhiResult(async (account) => {
      signal.throwIfAborted()
      const mobile = lizhiNativeMobile(countryCode, phone)
      const attempt = await account.begin(reconnect)
      const active = AbortSignal.any([signal, this.lifetime.signal, AbortSignal.timeout(this.config.mastodonAuthorizationTimeoutMs)])
      const cancel = () => { account.cancelAttempt(attempt.state) }
      active.addEventListener('abort', cancel, { once: true })
      try { active.throwIfAborted(); return await account.finish(attempt.state, mobile, password) }
      finally { active.removeEventListener('abort', cancel); account.cancelAttempt(attempt.state) }
    })
  }

  /** Revoke the local Lizhi grant and hide retained private subscription updates.
   * @returns Whether revocation was persisted; unknown outcomes require a connection recheck.
   */
  @Remote
  async disconnectLizhiNative(): Promise<FeedAccountResult<boolean>> {
    return this.lizhiResult(account => account.disconnect())
  }

  private async doubanResult<T>(operation: (account: DoubanNativeAccount) => Promise<T>): Promise<FeedAccountResult<T>> {
    if (!this.isOwner() || !this.douban) return { ok: false, code: 'unavailable' }
    try { return { ok: true, value: await operation(this.douban) } }
    catch (error) { return { ok: false, code: error instanceof FeedAccountError ? error.code : 'unavailable' } }
  }

  /** Read the verified Douban FM account without native music credentials.
   * @returns Safe display identity or a classified owner-access failure.
   */
  @Remote
  async doubanNativeConnection(): Promise<FeedAccountResult<DoubanNativeConnection | null>> {
    return this.doubanResult(async account => await account.connection() ?? null)
  }

  /** Sign in through the trusted Desktop window and verify the native music account before saving it.
   * @param reconnect - Preserve the current grant until a replacement is verified.
   * @param signal - Owner cancellation, propagated to the dedicated authorization window.
   * @returns Verified account; closing or cancelling retains the previous grant.
   */
  @Remote
  async connectDoubanNative(reconnect: boolean, signal: AbortSignal): Promise<FeedAccountResult<DoubanNativeConnection>> {
    return this.doubanResult(async (account) => {
      const carrier = this.ctx.get('desktopFeedProvider')
      if (!carrier?.authorizeDouban) throw new FeedAccountError('unavailable')
      signal.throwIfAborted()
      const attempt = await account.begin(reconnect)
      const active = AbortSignal.any([signal, this.lifetime.signal, AbortSignal.timeout(this.config.mastodonAuthorizationTimeoutMs)])
      const cancel = () => { account.cancelAttempt(attempt.state) }
      active.addEventListener('abort', cancel, { once: true })
      try {
        active.throwIfAborted()
        const callback = await carrier.authorizeDouban(attempt.url, active)
        if (callback === null) throw new FeedAccountError('denied')
        signal.throwIfAborted()
        return await account.finish(attempt.state, callback)
      } finally { active.removeEventListener('abort', cancel); account.cancelAttempt(attempt.state) }
    })
  }

  /** Revoke only the local Douban FM grant and hide its retained private queue and saved songs.
   * @returns Whether revocation was persisted; unknown mutation outcomes require a connection recheck.
   */
  @Remote
  async disconnectDoubanNative(): Promise<FeedAccountResult<boolean>> {
    return this.doubanResult(account => account.disconnect())
  }

  private async yangshipinResult<T>(operation: (account: YangshipinNativeAccount) => Promise<T>): Promise<FeedAccountResult<T>> {
    if (!this.isOwner() || !this.yangshipin) return { ok: false, code: 'unavailable' }
    try { return { ok: true, value: await operation(this.yangshipin) } }
    catch (error) { return { ok: false, code: error instanceof FeedAccountError ? error.code : 'unavailable' } }
  }

  /** Read the verified Yangshipin account without native access tokens.
   * @returns Confirmed display identity or a classified owner-access failure.
   */
  @Remote
  async yangshipinNativeConnection(): Promise<FeedAccountResult<YangshipinNativeConnection | null>> {
    return this.yangshipinResult(async account => await account.connection() ?? null)
  }

  /** Request an SMS code for the owner's mainland-China phone number.
   * @param countryCode - Supported native calling code, 86.
   * @param phone - Owner-entered national phone number.
   * @param reconnect - Preserve the current grant until another account is verified.
   * @returns Expiring attempt, accepted SMS request, or the required official interactive challenge.
   */
  @Remote
  async beginYangshipinNative(countryCode: string, phone: string, reconnect?: boolean):
  Promise<FeedAccountResult<YangshipinNativeAuthorization>> {
    return this.yangshipinResult(account => account.begin(countryCode, phone, reconnect))
  }

  /** Submit the official interactive challenge result through the original SMS request.
   * @param state - Active native authorization identifier.
   * @param answer - Ticket and random value produced by the official widget, never manually entered.
   * @returns Accepted code request or another provider challenge; delivery is never retried automatically.
   */
  @Remote
  async answerYangshipinNativeChallenge(state: YangshipinNativeAuthorizationState, answer: YangshipinNativeChallengeAnswer):
  Promise<FeedAccountResult<YangshipinNativeAuthorization>> {
    return this.yangshipinResult(account => account.answerChallenge(state, answer))
  }

  /** Verify the owner-entered SMS code and persist only a complete current-account grant.
   * @param state - Active native authorization identifier.
   * @param code - Owner-entered SMS verification code.
   * @returns Verified connection or an explicit first-party registration/verification requirement.
   */
  @Remote
  async finishYangshipinNative(state: YangshipinNativeAuthorizationState, code: string):
  Promise<FeedAccountResult<YangshipinNativeCompletion>> {
    return this.yangshipinResult(account => account.finish(state, code))
  }

  /** Cancel a pending Yangshipin attempt while retaining the connected account.
   * @param state - Exact pending authorization identifier.
   * @returns Whether the attempt was cancelled before its credential commit.
   */
  @Remote
  async cancelYangshipinNative(state: YangshipinNativeAuthorizationState): Promise<FeedAccountResult<boolean>> {
    return this.yangshipinResult(account => Promise.resolve(account.cancelAttempt(state)))
  }

  /** Revoke the local Yangshipin grant and fence private followed-channel snapshots.
   * @returns Whether no grant remains, or a classified storage/access failure.
   */
  @Remote
  async disconnectYangshipinNative(): Promise<FeedAccountResult<boolean>> {
    return this.yangshipinResult(account => account.disconnect())
  }

  private async beRealResult<T>(operation: (account: BeRealNativeAccount) => Promise<T>): Promise<FeedAccountResult<T>> {
    if (!this.isOwner() || !this.beReal) return { ok: false, code: 'unavailable' }
    try { return { ok: true, value: await operation(this.beReal) } }
    catch (error) { return { ok: false, code: error instanceof FeedAccountError ? error.code : 'unavailable' } }
  }

  /** Read the verified BeReal native account without access tokens.
   * @returns Current confirmed account or a classified owner-access failure.
   */
  @Remote
  async beRealNativeConnection(): Promise<FeedAccountResult<BeRealNativeConnection | null>> {
    return this.beRealResult(async account => await account.connection() ?? null)
  }

  /** Prepare a first-party interactive BeReal verification challenge; this action sends no SMS.
   * @param phone - Owner-entered E.164 phone number.
   * @param reconnect - Allow replacing the saved account only after successful verification.
   * @returns Expiring verification attempt and official widget configuration.
   */
  @Remote
  async beginBeRealNative(phone: string, reconnect?: boolean): Promise<FeedAccountResult<BeRealNativeAuthorization>> {
    return this.beRealResult(account => account.begin(phone, reconnect))
  }

  /** Submit the official widget result and request one SMS for that attempt.
   * @param state - Active local authorization identifier.
   * @param validation - Result returned by the official interactive widget.
   * @returns Accepted OTP request or a classified failure; failed delivery is never automatically repeated.
   */
  @Remote
  async completeBeRealNativeChallenge(state: BeRealNativeAuthorizationState, validation: string):
  Promise<FeedAccountResult<BeRealNativeAuthorization>> {
    return this.beRealResult(account => account.completeChallenge(state, validation))
  }

  /** Verify an SMS code and commit only the provider-confirmed existing account.
   * @param state - Active local authorization identifier.
   * @param code - User-entered six-digit SMS code.
   * @returns Connected account or a registration requirement; no account is created automatically.
   */
  @Remote
  async finishBeRealNative(state: BeRealNativeAuthorizationState, code: string): Promise<FeedAccountResult<BeRealNativeCompletion>> {
    return this.beRealResult(account => account.finish(state, code))
  }

  /** Cancel one uncommitted BeReal attempt while retaining the saved account.
   * @param state - Exact attempt to cancel.
   * @returns Whether that attempt was cancelled before its credential commit.
   */
  @Remote
  async cancelBeRealNative(state: BeRealNativeAuthorizationState): Promise<FeedAccountResult<boolean>> {
    return this.beRealResult(account => Promise.resolve(account.cancelAttempt(state)))
  }

  /** Revoke the local BeReal native grant and fence retained private posts.
   * @returns Whether no grant remains; storage errors do not claim disconnection.
   */
  @Remote
  async disconnectBeRealNative(): Promise<FeedAccountResult<boolean>> {
    return this.beRealResult(account => account.disconnect())
  }

  private async maimaiResult<T>(operation: (account: MaimaiNativeAccount) => Promise<T>): Promise<FeedAccountResult<T>> {
    if (!this.isOwner() || !this.maimai) return { ok: false, code: 'unavailable' }
    try { return { ok: true, value: await operation(this.maimai) } }
    catch (error) { return { ok: false, code: error instanceof FeedAccountError ? error.code : 'unavailable' } }
  }

  private async appleNewsResult<T>(operation: (provider: AppleNewsNativeFeedProvider) => Promise<T>): Promise<FeedAccountResult<T>> {
    if (!this.isOwner() || !this.appleNews) return { ok: false, code: 'unavailable' }
    try { return { ok: true, value: await operation(this.appleNews) } }
    catch (error) {
      return { ok: false, code: error instanceof AppleNewsNativeError && (error.code === 'storage' || error.code === 'busy')
        ? error.code : 'unavailable' }
    }
  }

  /** Check the owner's local Saved Stories grant without reading Apple cloud identity.
   * @returns The last verified local state, or a classified access/storage failure.
   */
  @Remote
  async appleNewsLocalConnection(): Promise<FeedAccountResult<AppleNewsNativeConnection>> {
    return this.appleNewsResult(provider => provider.connection())
  }

  /** Authorize the fixed macOS user's native Saved Stories store after an explicit owner action.
   * @returns Connection or permission state; no OS privacy setting is changed.
   */
  @Remote
  async connectAppleNewsLocal(): Promise<FeedAccountResult<AppleNewsNativeConnection>> {
    return this.appleNewsResult(provider => provider.connect(this.invocationSignal()))
  }

  /** Revoke the owner's local Saved Stories grant and fence its retained snapshots.
   * @returns Whether the revocation was saved, or a classified failure.
   */
  @Remote
  async disconnectAppleNewsLocal(): Promise<FeedAccountResult<boolean>> {
    return this.appleNewsResult(provider => provider.disconnect())
  }

  private async appleNewsEditorialCacheResult<T>(operation: (provider: AppleNewsEditorialCacheProvider) => Promise<T>):
  Promise<FeedAccountResult<T>> {
    if (!this.isOwner() || !this.appleNewsEditorialCache) return { ok: false, code: 'unavailable' }
    try { return { ok: true, value: await operation(this.appleNewsEditorialCache) } }
    catch (error) {
      return { ok: false, code: error instanceof AppleNewsCacheError && (error.code === 'storage' || error.code === 'busy')
        ? error.code : 'unavailable' }
    }
  }

  /** Read the independent cached editorial-list authorization without inferring the active News region.
   * @returns Local consent, native availability or explicitly ambiguous cached configuration.
   */
  @Remote
  async appleNewsEditorialCacheConnection(): Promise<FeedAccountResult<AppleNewsEditorialCacheConnection>> {
    return this.appleNewsEditorialCacheResult(provider => provider.connection())
  }

  /** Authorize uniquely identifiable cached editorial lists, independently of all other local News scopes.
   * @param signal - Owner cancellation before the grant commit.
   * @returns Local cached-list consent or typed permission/ambiguity failure.
   */
  @Remote
  async connectAppleNewsEditorialCache(signal: AbortSignal): Promise<FeedAccountResult<AppleNewsEditorialCacheConnection>> {
    return this.appleNewsEditorialCacheResult(provider => provider.connect(signal))
  }

  /** Revoke only editorial-cache consent and hide retained Top Stories and configured Trending summaries.
   * @returns Whether the independent revocation was saved; unknown outcomes require a connection recheck.
   */
  @Remote
  async disconnectAppleNewsEditorialCache(): Promise<FeedAccountResult<boolean>> {
    return this.appleNewsEditorialCacheResult(provider => provider.disconnect())
  }

  private async appleNewsFollowingCacheResult<T>(operation: (provider: AppleNewsCachedFollowingProvider) => Promise<T>):
  Promise<FeedAccountResult<T>> {
    if (!this.isOwner() || !this.appleNewsFollowingCache) return { ok: false, code: 'unavailable' }
    try { return { ok: true, value: await operation(this.appleNewsFollowingCache) } }
    catch (error) {
      return { ok: false, code: error instanceof AppleNewsCacheError && (error.code === 'storage' || error.code === 'busy')
        ? error.code : 'unavailable' }
    }
  }

  /** Read the independent local following-cache grant without claiming an Apple cloud login.
   * @returns Current local following-cache authorization and native-store availability.
   */
  @Remote
  async appleNewsFollowingCacheConnection(): Promise<FeedAccountResult<AppleNewsNativeConnection>> {
    return this.appleNewsFollowingCacheResult(provider => provider.connection())
  }

  /** Authorize native following membership and selected cached channel metadata independently of other News scopes.
   * @param signal - Owner cancellation before the grant commit.
   * @returns Verified local-store consent or an explicit permission/availability state.
   */
  @Remote
  async connectAppleNewsFollowingCache(signal: AbortSignal): Promise<FeedAccountResult<AppleNewsNativeConnection>> {
    return this.appleNewsFollowingCacheResult(provider => provider.connect(signal))
  }

  /** Revoke only the local following-cache consent and hide its retained channel snapshots.
   * @returns Whether revocation was persisted; storage uncertainty requires a connection recheck.
   */
  @Remote
  async disconnectAppleNewsFollowingCache(): Promise<FeedAccountResult<boolean>> {
    return this.appleNewsFollowingCacheResult(provider => provider.disconnect())
  }

  private async appleNewsCacheResult<T>(operation: (provider: AppleNewsCachedChannelProvider) => Promise<T>):
  Promise<FeedAccountResult<T>> {
    if (!this.isOwner() || !this.appleNewsCache) return { ok: false, code: 'unavailable' }
    try { return { ok: true, value: await operation(this.appleNewsCache) } }
    catch (error) {
      return { ok: false, code: error instanceof AppleNewsCacheError && (error.code === 'storage' || error.code === 'busy')
        ? error.code : 'unavailable' }
    }
  }

  /** Read only the separate local News channel-cache authorization state.
   * @returns Current OS cache grant state; Saved Stories authorization does not grant this scope.
   */
  @Remote
  async appleNewsCacheConnection(): Promise<FeedAccountResult<AppleNewsNativeConnection>> {
    return this.appleNewsCacheResult(provider => provider.connection())
  }

  /** Authorize fixed-container cached channel stories after an explicit owner action.
   * @param signal - Owner cancellation before the cache authorization commits.
   * @returns Verified cache permission state, without reading Apple cloud account identity or modifying Saved Stories consent.
   */
  @Remote
  async connectAppleNewsCache(signal: AbortSignal): Promise<FeedAccountResult<AppleNewsNativeConnection>> {
    return this.appleNewsCacheResult(provider => provider.connect(signal))
  }

  /** Revoke only the local cached-channel consent.
   * @returns Whether that grant is gone; the separate Saved Stories authorization is preserved.
   */
  @Remote
  async disconnectAppleNewsCache(): Promise<FeedAccountResult<boolean>> {
    return this.appleNewsCacheResult(provider => provider.disconnect())
  }

  /** Read the verified native Maimai connection without credentials.
   * @returns Owner-safe account identity or a classified failure.
   */
  @Remote
  async maimaiNativeConnection(): Promise<FeedAccountResult<MaimaiNativeConnection | null>> {
    return this.maimaiResult(async account => await account.connection() ?? null)
  }

  /** Request one SMS code after an explicit owner action.
   * @param countryCode - Phone calling code without a plus sign.
   * @param phone - National phone number.
   * @param reconnect - Keep the previous grant until replacement succeeds.
   * @returns Expiring OTP or provider challenge view; delivery is never retried automatically.
   */
  @Remote
  async beginMaimaiNative(countryCode: string, phone: string, reconnect?: boolean): Promise<FeedAccountResult<MaimaiNativeAuthorization>> {
    return this.maimaiResult(account => account.begin(countryCode, phone, reconnect))
  }

  /** Submit the owner's image challenge text through the original OTP attempt.
   * @param state - Opaque active attempt identifier.
   * @param answer - User-entered image text, never a technical verification token.
   * @returns Updated delivery or challenge view. Widget completion uses completeMaimaiNativeWidget.
   */
  @Remote
  async answerMaimaiNativeChallenge(state: MaimaiNativeAuthorizationState, answer: string):
  Promise<FeedAccountResult<MaimaiNativeAuthorization>> {
    return this.maimaiResult(account => account.answerChallenge(state, { kind: 'image', answer }))
  }

  /** Submit the official widget's completed verification to the native OTP attempt.
   * @param state - Opaque active attempt identifier.
   * @param validation - Result emitted by the official interactive widget, never manually entered.
   * @returns Updated delivery or challenge view; the provider verifies the widget result before accepting delivery.
   */
  @Remote
  async completeMaimaiNativeWidget(state: MaimaiNativeAuthorizationState, validation: string):
  Promise<FeedAccountResult<MaimaiNativeAuthorization>> {
    return this.maimaiResult(account => account.answerChallenge(state, { kind: 'yidun', validation }))
  }

  /** Cancel one pending OTP attempt while preserving the saved native account.
   * @param state - Opaque attempt being closed.
   * @returns Whether that attempt was active and cancelled.
   */
  @Remote
  async cancelMaimaiNative(state: MaimaiNativeAuthorizationState): Promise<FeedAccountResult<boolean>> {
    return this.maimaiResult(account => Promise.resolve(account.cancelAttempt(state)))
  }

  /** Verify the owner-entered SMS code and persist only a complete existing-account grant.
   * @param state - Opaque active attempt identifier.
   * @param code - Numeric SMS verification code.
   * @returns Connection or a first-party registration/verification requirement; neither requirement saves a grant.
   */
  @Remote
  async finishMaimaiNative(state: MaimaiNativeAuthorizationState, code: string): Promise<FeedAccountResult<MaimaiNativeCompletion>> {
    return this.maimaiResult(account => account.finish(state, code))
  }

  /** Cancel pending native Maimai work and clear its local grant.
   * @returns Whether the credential is gone, or a classified failure. Browser and issuer grants are independent.
   */
  @Remote
  async disconnectMaimaiNative(): Promise<FeedAccountResult<boolean>> {
    return this.maimaiResult(account => account.disconnect())
  }

  /** Discover local WeChat account candidates through the bundled provider.
   * @param signal - Client cancellation, forwarded to fixed-location discovery.
   * @returns Safe account candidates or an actionable state. Only the Host owner can enumerate local accounts.
   */
  @Remote
  async discoverWechatFeedAccounts(signal: AbortSignal): Promise<WechatSetupState> {
    if (!this.isOwner()) return { status: 'unavailable', reason: 'permission-required' }
    const provider = this.ctx.get('wechatFeedOnboarding')
    if (!provider) return { status: 'unavailable', reason: 'provider-disabled' }
    try { return await provider.discover(signal) }
    catch (error) { void error; return { status: 'unavailable', reason: 'setup-failed' } }
  }

  /** Authorize one discovered local WeChat account without accepting paths, helper hashes or developer settings.
   * @param candidate - Opaque candidate from the active provider's discovery.
   * @param signal - Client cancellation; the provider owns its configuration commit point.
   * @returns Verified connection or an actionable state. Preflight failures preserve settings; committed selections may be disconnected.
   */
  @Remote
  async connectWechatFeedAccount(candidate: WechatSetupCandidateId, signal: AbortSignal): Promise<WechatSetupState> {
    if (!this.isOwner()) return { status: 'unavailable', reason: 'permission-required' }
    const provider = this.ctx.get('wechatFeedOnboarding')
    if (!provider) return { status: 'unavailable', reason: 'provider-disabled' }
    try { return await provider.connect(candidate, signal) }
    catch (error) { void error; return { status: 'unavailable', reason: 'setup-failed' } }
  }

  /** List the Host owner's legacy, unverified saved account names for cleanup.
   * @returns Legacy saved account names without passwords; these do not indicate sign-in.
   */
  @Remote
  async platformConnections(): Promise<PlatformAccountConnection[]> {
    return this.isOwner() ? await this.platformAccounts?.connections() ?? [] : []
  }

  /** Reject unsupported generic password sign-in without changing legacy saved credentials.
   * @param source - Catalog source identifier.
   * @param account - Username, email, phone, or handle for the platform.
   * @param password - Password or token for the platform.
   * @returns Unavailable for valid input; use the platform browser or provider authorization flow.
   */
  @Remote
  async connectPlatformAccount(
    source: FeedSourceId,
    account: string,
    password: string,
  ): Promise<FeedAccountResult<PlatformAccountConnection>> {
    if (!this.isOwner() || !this.platformAccounts) return { ok: false, code: 'unavailable' }
    return this.platformAccounts.connectResult(source, account, password)
  }

  /** Remove the Host owner's saved platform account and password.
   * @param source - Catalog source identifier.
   * @returns Whether the credential is gone.
   */
  @Remote
  async disconnectPlatformAccount(source: FeedSourceId): Promise<boolean> {
    return this.isOwner() ? await this.platformAccounts?.disconnect(source) ?? false : false
  }

  private ownerIssuers(): IssuerAccounts | undefined {
    return this.ctx.invocation?.peer.principal.kind === 'owner' ? this.issuers : undefined
  }

  private ownerMailbox(provider?: MailboxProviderId): GmxMailbox | undefined {
    return this.isOwner() ? this.mailboxes.get(provider ?? 'gmx') : undefined
  }

  private async readMailbox(selection: MailboxSelection | undefined, signal: AbortSignal, background = false): Promise<FeedReadResult> {
    if (!selection) return { status: 'unavailable' }
    try {
      const mailbox = background ? this.mailboxes.get(selection.provider) : this.ownerMailbox(selection.provider)
      if (!mailbox) return { status: 'unavailable' }
      const items = selection.body === 'text'
        ? await mailbox.read(selection.flow, selection.sender, signal,
          { maxBodyBytes: this.maxItemBodyBytes(), ...(selection.subject && { subject: selection.subject }) })
        : await mailbox.read(selection.flow, selection.sender, signal)
      return items ? this.snapshot(items) : { status: 'unavailable' }
    } catch {
      return { status: 'failed' }
    }
  }

  /** Request-budgeted fetch for one multi-request feed reader; address retries draw on the same budget. */
  private readerFetch(
    maxRequests: number, allows: (target: URL) => boolean, signal: AbortSignal, alternateAddressOnReset: boolean | undefined,
  ): typeof fetch {
    let requests = 0
    const reserveRequest = () => {
      if (++requests > maxRequests) throw new Error('Feed request limit exceeded')
    }
    return async (input, init) => {
      const target = new URL(input instanceof Request ? input.url : String(input))
      if (!allows(target)) throw new Error('Cross-origin feed resource')
      reserveRequest()
      return this.fetchFixed(input, init, signal, alternateAddressOnReset ? reserveRequest : undefined)
    }
  }

  private async fetchFixed(
    input: RequestInfo | URL, init: RequestInit | undefined, signal: AbortSignal, alternateAddressOnReset?: true | (() => void),
  ): Promise<Response> {
    const request = new Request(input, init)
    const target = new URL(request.url)
    const cancellation = AbortSignal.any([signal, request.signal])
    return this.requestIntervals.run(target, undefined, cancellation, async () => {
      try {
        try {
          return await boundedFetch(request, undefined, cancellation, this.config.maxBytes)
        } catch (error) {
          if (!alternateAddressOnReset || request.method !== 'GET' || !(error instanceof TypeError)
            || !error.cause || typeof error.cause !== 'object' || !('code' in error.cause) || error.cause.code !== 'ECONNRESET') throw error
          const accept = request.headers.get('accept')
          const userAgent = request.headers.get('user-agent')
          if (typeof alternateAddressOnReset === 'function') alternateAddressOnReset()
          const alternate = await requestAlternatePublicGet(target, {
            ...(accept !== null && { accept }), ...(userAgent !== null && { 'user-agent': userAgent }),
          }, cancellation)
          if (!alternate) throw error
          try {
            return await boundedFeedResponse(alternate.response, cancellation, this.config.maxBytes)
          } finally {
            await alternate.close()
          }
        }
      } catch (error) {
        if (error instanceof FeedHttpError && (error.status === 429 || (error.status === 403 && error.rateLimitReset))) {
          const retryAfter = error.retryAfter?.trim()
          const ms = retryAfter && /^\d+$/.test(retryAfter)
            ? Number(retryAfter) * 1000
            : retryAfter ? Date.parse(retryAfter) - Date.now() : Number.NaN
          const reset = error.rateLimitReset && /^\d+$/.test(error.rateLimitReset)
            ? Number(error.rateLimitReset) * 1000 - Date.now()
            : Number.NaN
          const cooldown = Math.max(Number.isSafeInteger(ms) && ms >= 0 ? ms : -1,
            Number.isSafeInteger(reset) && reset >= 0 ? reset : -1)
          this.requestIntervals.defer(target, cooldown >= 0 ? cooldown : this.config.refreshIntervalMs)
        }
        throw error
      }
    })
  }

  private async collect(
    route: Pick<FeedRoute, 'url' | 'parse' | 'postJson' | 'userAgent' | 'alternateAddressOnReset' | 'read'> & { accept?: string },
    cancellation = this.lifetime.signal,
  ): Promise<FeedReadResult> {
    try {
      const signal = AbortSignal.any([this.lifetime.signal, cancellation, AbortSignal.timeout(this.config.timeoutMs)])
      const reader = route.read
      if (reader) {
        const origins = new Set(reader.origins)
        if (!origins.has(new URL(route.url).origin) || !Number.isSafeInteger(reader.maxRequests) || reader.maxRequests <= 0) {
          throw new Error('Invalid fixed feed reader')
        }
        const fetcher = this.readerFetch(reader.maxRequests, target => target.protocol === 'https:' && !target.port
          && !target.username && !target.password && origins.has(target.origin), signal, reader.alternateAddressOnReset)
        return this.snapshot(await reader.collect(fetcher))
      }
      const response = await this.fetchFixed(route.url, {
        headers: { ...(route.userAgent && { 'user-agent': route.userAgent }), ...(route.accept && { accept: route.accept }),
          ...(route.postJson && { 'content-type': 'application/json' }) },
        ...(route.postJson && { method: 'POST', body: route.postJson }),
      }, signal, route.alternateAddressOnReset)
      const body = await response.text()
      return this.snapshot(route.parse ? route.parse(body) : parseFeed(body, route.url))
    } catch {
      return { status: 'failed' }
    }
  }

  private snapshot(parsed: readonly ParsedFeedItem[]): FeedReadResult {
    const maxBodyBytes = this.maxItemBodyBytes()
    const items = parsed.slice(0, this.config.maxItems).map(item => ({
      id: item.id.slice(0, 2048),
      title: item.title.slice(0, 512),
      ...(item.url && item.url.length <= 2048 ? { url: item.url } : {}),
      ...(item.publishedAt ? { publishedAt: item.publishedAt.slice(0, 64) } : {}),
      ...(item.summary ? { summary: item.summary.slice(0, 1024) } : {}),
      ...(item.mediaType ? { mediaType: item.mediaType } : {}),
      ...(item.author ? { author: item.author.slice(0, 200) } : {}),
      ...(item.sourceName ? { sourceName: item.sourceName.slice(0, 200) } : {}),
      ...(item.sourceIcon && item.sourceIcon.length <= 2048 ? { sourceIcon: item.sourceIcon } : {}),
      ...(item.coverUrl && item.coverUrl.length <= 2048 ? { coverUrl: item.coverUrl } : {}),
      ...(item.images && item.images.length > 0 ? { images: item.images.filter(img => img.length <= 2048).slice(0, 8) } : {}),
      ...(item.videoUrl && item.videoUrl.length <= 2048 ? { videoUrl: item.videoUrl } : {}),
      ...(item.durationSeconds !== undefined ? { durationSeconds: item.durationSeconds } : {}),
      ...(item.durationText ? { durationText: item.durationText.slice(0, 32) } : {}),
      ...(item.excerpt ? { excerpt: item.excerpt.slice(0, 512) } : {}),
      ...(item.bodyText ? { bodyText: item.bodyText.slice(0, Math.min(32768, maxBodyBytes)) } : {}),
      ...(item.bodyMarkdown ? { bodyMarkdown: item.bodyMarkdown.slice(0, Math.min(32768, maxBodyBytes)) } : {}),
      ...(item.tags && item.tags.length > 0 ? { tags: item.tags.map(tag => tag.slice(0, 64)).slice(0, 12) } : {}),
      ...(item.content && { content: boundContent(item.content, maxBodyBytes) }),
    }))
    return { status: 'ok', items, fetchedAt: new Date().toISOString() }
  }

  private maxItemBodyBytes(): number {
    return Math.min(this.config.maxBytes, this.config.maxItemBodyBytes ?? this.config.maxBytes)
  }

  private invocationSignal(): AbortSignal {
    const signal = this.ctx.invocation?.signal
    return signal === undefined ? this.lifetime.signal : AbortSignal.any([this.lifetime.signal, signal])
  }
}

function boundContent(content: NonNullable<ParsedFeedItem['content']>, limit: number): NonNullable<ParsedFeedItem['content']> {
  const bytes = Buffer.from(content.text)
  if (bytes.length <= limit) return { ...content }
  let end = limit
  while (((bytes[end] ?? 0) & 0xc0) === 0x80) end--
  return { text: bytes.subarray(0, end).toString(), format: content.format, truncated: true }
}
