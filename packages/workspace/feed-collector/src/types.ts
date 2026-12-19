/** Public feed catalog and snapshot fields. */
import type { Branded } from '@moonweaveai/orsus-brand'
import type { MailboxProviderId } from './mailbox-providers.ts'
export type { MailboxProviderId } from './mailbox-providers.ts'
export type { WechatMessageFeedProvider, WechatPublisherId } from './wechat-message-provider.ts'

/** Stable identifier assigned by the source registry. */
export type FeedSourceId = Branded<'FeedSourceId'>
/** Reference to an item revision in a retained feed snapshot. */
export type FeedItemRef = Branded<'FeedItemRef'>
/** Registry category for the requested stream. */
export type FeedFlow = 'F1' | 'F2' | 'F3' | 'F4' | 'F5' | 'F6'
/** Prerequisite or current implementation gap for a catalog flow. */
export type FeedUnavailableReason = 'registration-missing' | 'auth-required' | 'desktop-only' | 'input-required' | 'paid-access' | 'scope-mismatch' | 'local-source-unavailable'

/** Resource the caller selects for a feed read. */
export type FeedInputKind = 'url' | 'repository' | 'channel' | 'site' | 'account' | 'actor' | 'community' | 'query'

/** A catalog index independent of the source platform and of general web search. */
export type FeedIndexProvider = 'crossref'

/** One catalog source and the flows provided by bundled adapters. */
export interface FeedSource {
  id: FeedSourceId
  name: string
  category: string
  flows: FeedFlow[]
  available: FeedFlow[]
  /** Local operations are available for snapshots that have been collected. */
  capabilities?: {
    collectedSearch: boolean
    collectedRead: boolean
    nativeSearch: boolean
    nativeRead?: boolean
    publicArticleRead?: boolean
  }
  /** Flows that accept a native search query. */
  nativeSearchFlows?: FeedFlow[]
  /** Resource selector to show for a native search flow. */
  nativeSearchInputByFlow?: Partial<Record<FeedFlow, FeedInputKind>>
  /** Public web search is independent of the selected collection flow. */
  webSearch?: 'fixed' | 'site'
  /** External index with a query restricted to this source's records. */
  indexSearch?: FeedIndexProvider
  /** External index that can read a summary for an exact source record. */
  indexRead?: FeedIndexProvider
  unavailableReasons?: Partial<Record<FeedFlow, FeedUnavailableReason>>
  /** Resource the caller can enter in the Feed panel. */
  input?: FeedInputKind
  /** Available flows accepting a selected resource. */
  inputFlows?: FeedFlow[]
  /** Available flows with a built-in default, present on sources with both modes. */
  fixedFlows?: FeedFlow[]
  /** Input kind for a flow whose selector differs from {@link FeedSource.input}. */
  inputByFlow?: Partial<Record<FeedFlow, FeedInputKind>>
  /** Owner-only publisher views excluded from retention and automatic collection. */
  ephemeralFlows?: FeedFlow[]
  /** Flows available to the Host owner after connecting a provider account. */
  accountFlows?: FeedFlow[]
  /** Personal lanes collected through the local, phone-verified Maimai grant. */
  nativeMaimaiFlows?: FeedFlow[]
  /** Friends updates collected through the phone-verified native BeReal account. */
  nativeBeRealFlows?: FeedFlow[]
  /** Followed channels collected through native Yangshipin phone verification. */
  nativeYangshipinFlows?: FeedFlow[]
  /** Private radio queues, followed posts and saved songs from the verified Douban FM native account. */
  nativeDoubanFlows?: FeedFlow[]
  /** Native subscribed voice updates from the verified Lizhi FM account. */
  nativeLizhiFlows?: FeedFlow[]
  /** Channel selections using separately authorized macOS News cached stories. */
  nativeAppleNewsCacheFlows?: FeedFlow[]
  /** Selected native-followed channels using independent macOS News following-cache consent. */
  nativeAppleNewsFollowingCacheFlows?: FeedFlow[]
  /** Local cached editorial Top Stories and configured Trending lists under separate consent. */
  nativeAppleNewsEditorialCacheFlows?: FeedFlow[]
  /** Local provider used for the explicitly advertised native account lanes. */
  nativeAccount?: 'maimai' | 'apple-news-local' | 'bereal' | 'yangshipin' | 'douban' | 'lizhi'
  /** Offers fixed-location local WeChat discovery and bundled source authorization. */
  localWechatSetup?: true
  /** Issuer application used by account flows for this source. */
  issuer?: IssuerProviderId
  /** The issuer consent step needs this extra value before it can start. */
  issuerHint?: 'handle'
  /** HTTPS server origins the owner can choose when connecting this issuer. */
  issuerSites?: readonly string[]
  /** The Host owner connects this source with an app password kept in credentials. */
  mailbox?: true
  /** Fixed mailbox server and saved credential slot for this source. */
  mailboxProvider?: MailboxProviderId
  /** The owner can connect a Mastodon instance for account flows. */
  mastodon?: true
}

/** Outcome of reading a bounded snapshot from one registered public route. */
export type FeedReadResult =
  | { status: 'ok'; items: ParsedFeedItem[]; fetchedAt: string }
  | { status: 'unavailable' }
  | { status: 'failed' }

/** Feed item media presentation category. */
export type FeedMediaType = 'video' | 'image' | 'article'

/** Feed item fields consumed by the collector. */
export interface ParsedFeedItem {
  id: string
  title: string
  url?: string
  publishedAt?: string
  summary?: string
  /** Auto-detected or provider-supplied media category. */
  mediaType?: FeedMediaType
  /** Author, creator, or channel display name. */
  author?: string
  /** Display name of the originating source or publication. */
  sourceName?: string
  /** Optional icon URL for the originating source. */
  sourceIcon?: string
  /** Primary preview thumbnail or cover image URL. */
  coverUrl?: string
  /** Extracted image URLs for image or gallery posts. */
  images?: string[]
  /** Video enclosure, watch, or embed URL. */
  videoUrl?: string
  /** Media duration in seconds when provided by the feed. */
  durationSeconds?: number
  /** Formatted media duration label such as `12:45`. */
  durationText?: string
  /** Clean plain-text 2-4 sentence summary stripped of HTML markup. */
  excerpt?: string
  /** Clean full readable plain text for the reader drawer. */
  bodyText?: string
  /** Optional markdown representation of the readable body. */
  bodyMarkdown?: string
  /** Topic or category tags supplied by the provider. */
  tags?: string[]
  /** Set by the collector when the item can be read from a retained snapshot. */
  ref?: FeedItemRef
  /** Provider-supplied item body, when the response includes it. */
  content?: FeedItemBody
}

/** Text or markup supplied as the item's body by its provider. */
export interface FeedItemBody {
  text: string
  format: 'text' | 'html'
  truncated?: true
}

/** Filter retained snapshots, search across all sources, or explicitly query a platform, public website, or source index. */
export interface FeedSearchRequest {
  query: string
  mode: 'all' | 'collected' | 'native' | 'web' | 'index'
  source?: FeedSourceId
  flow?: FeedFlow
  /** Optional media category filter applied to search results. */
  mediaType?: FeedMediaType
  /** Native selector, or an HTTPS site origin for a web search requiring one. Omit for collected and index searches. */
  resource?: string
  limit?: number
  /** Force live cross-source adapter and discovery lookups even when local snapshots already match. */
  live?: boolean
}

/** Options for free cross-source search across collected snapshots, live adapters, and public discovery. */
export interface FeedCrossSourceSearchRequest {
  query: string
  mediaType?: FeedMediaType
  sourceId?: FeedSourceId
  flow?: FeedFlow
  resource?: string
  limit?: number
  live?: boolean
}

/** Metadata and stable read reference of a search hit. */
export interface FeedSearchHit {
  ref: FeedItemRef
  source: FeedSourceId
  /** Collection or native search flow. Public web, discovery, and external index hits have no flow. */
  flow?: FeedFlow
  /** External index or live discovery channel that returned the hit. */
  origin?: 'web' | 'live' | 'discovery' | FeedIndexProvider
  item: Omit<ParsedFeedItem, 'content'>
  fetchedAt: string
}

/** A bounded result set or an explicit search failure. */
export type FeedSearchResult =
  | { status: 'ok'; mode: FeedSearchRequest['mode']; items: FeedSearchHit[]; truncated: boolean; partial?: true }
  | { status: 'unavailable'; reason?: 'web-provider' | 'web-site' }
  | { status: 'failed'; reason?: 'web-upstream' }

/** Detail for one retained item. A summary is distinct from the item body. */
export type FeedItemResult =
  | {
    status: 'ok'
    hit: FeedSearchHit
    content: (
      | ({ kind: 'full' | 'summary'; origin?: 'native' } & FeedItemBody)
      | ({ kind: 'summary'; origin: 'public-article' | 'web-index' | FeedIndexProvider } & FeedItemBody)
      | { kind: 'unavailable'; reason?: 'account-access' }
    )
  }
  | { status: 'unavailable' }

/** Opaque identifier of a pending Mastodon authorization. */
export type MastodonAttemptId = Branded<'MastodonAttemptId'>

/** Browser-safe information for one Mastodon authorization attempt. */
export interface MastodonAuthorization {
  /** The Host polls the broker for the browser callback when present. */
  completion?: 'automatic'
  id: MastodonAttemptId
  url: string
  expiresAt: string
}

/** Browser-safe identity of the connected Mastodon account. */
export interface MastodonConnection {
  origin: string
  accountId: string
}

/** Shared OAuth providers brokered by `services/feed-auth` and registered in `issuerProviders`. */
export const BROKER_OAUTH_PROVIDER_IDS = [
  'github', 'codeberg', 'spotify', 'vimeo', 'google', 'jira', 'slack', 'microsoft', 'zoho', 'notion',
  'linear', 'asana', 'bluesky', 'tumblr', 'disqus', 'stocktwits', 'roboflow', 'blockworks', 'clickup',
  'feishu', 'ebay', 'wordpress', 'eventbrite', 'confluence', 'producthunt', 'discord', 'aliexpress',
  'vk', 'nextdoor', 'soundcloud', 'myanimelist', 'deviantart', 'nexusmods', 'outlook', 'pleroma', 'plurk',
] as const

/** Relay-only providers in `services/feed-auth` handled by a dedicated Host account flow rather than `issuerProviders`. */
export const BROKER_RELAY_PROVIDER_IDS = ['mastodon'] as const

/** Host-local issuer providers that never register in `services/feed-auth` (for example QR login). */
export const HOST_LOCAL_ISSUER_PROVIDER_IDS = ['kugou'] as const

/** Every provider key registered in `services/feed-auth` (`BROKER_OAUTH_PROVIDER_IDS` plus relay-only entries). */
export const BROKER_ISSUER_PROVIDER_IDS = [...BROKER_OAUTH_PROVIDER_IDS, ...BROKER_RELAY_PROVIDER_IDS] as const

/** Every issuer provider accepted by the Host `issuerProviders` registry. */
export const ISSUER_PROVIDER_IDS = [...BROKER_OAUTH_PROVIDER_IDS, ...HOST_LOCAL_ISSUER_PROVIDER_IDS] as const

/** Issuer application whose credentials remain in the broker or on the Host. */
export type IssuerProviderId = (typeof ISSUER_PROVIDER_IDS)[number]

/** Browser-safe view of one issuer consent attempt. */
export interface IssuerAuthorization {
  provider: IssuerProviderId
  state: string
  url: string
  expiresAt: string
  mode?: 'workspace'
  stage?: 'registration' | 'consent'
  /** Locally generated GIF for a provider's scan-only authorization URL. */
  qrImage?: string
}

/** Browser-safe identity of one connected issuer account. */
export interface IssuerConnection {
  provider: IssuerProviderId
  account: string
  mode?: 'workspace'
  workspaceAccess?: ('records' | 'record-history' | 'document-history')[]
}

/** Completion can return the next verification page for a multi-step account connection. */
export type IssuerCompletionResult = { ok: true; value: IssuerConnection }
  | { ok: false; code: FeedAccountFailureCode; authorization?: IssuerAuthorization }

/** Mailbox identity stored after an app-password connection. The password is not included. */
export interface MailboxConnection {
  account: string
}

/** Browser-safe identity of a platform account connected with a username and password. */
export interface PlatformAccountConnection {
  source: FeedSourceId
  account: string
}

/** Machine-readable outcome of an account connection operation. */
export type FeedAccountResult<T> = { ok: true; value: T } | { ok: false; code: FeedAccountFailureCode }

/** Reasons why an account connection could not be established. */
export type FeedAccountFailureCode = 'invalid-input' | 'already-connected' | 'busy' | 'expired' | 'pending'
  | 'reconnect-required' | 'unavailable' | 'denied' | 'protocol' | 'rate-limited' | 'storage'

/** A subscription request identifies a supported source and flow. */
export interface FeedSubscriptionRequest {
  source: FeedSourceId
  flow: FeedFlow
  resource?: string | undefined
  enabled: boolean
}

/** Durable subscription and latest refresh outcome. */
export interface FeedSubscription extends FeedSubscriptionRequest {
  snapshot?: { items: ParsedFeedItem[]; fetchedAt: string } | undefined
  lastStatus?: 'ok' | 'failed' | 'unavailable' | undefined
  lastAttempt?: string | undefined
}

/** Saved subscriptions and the configured delay between refresh rounds. */
export interface FeedSubscriptionList {
  items: FeedSubscription[]
  refreshIntervalMs: number
}

export type { MaimaiNativeAuthorizationState, MaimaiNativeAuthorization, MaimaiNativeConnection, MaimaiNativeCompletion,
  MaimaiNativeChallenge, MaimaiNativeChallengeAnswer } from './maimai-native-types.ts'
export type { AppleNewsNativeConnection } from './apple-news-local-types.ts'

export type { WechatSetupCandidateId, WechatSetupCandidate, WechatSetupUnavailableReason, WechatSetupState,
  WechatFeedOnboarding } from './wechat-onboarding-types.ts'

export type { YangshipinNativeAuthorizationState, YangshipinNativeChallenge, YangshipinNativeChallengeAnswer,
  YangshipinNativeAuthorization, YangshipinNativeConnection, YangshipinNativeCompletion } from './yangshipin-native-types.ts'
export type { BeRealNativeAuthorizationState, BeRealNativeChallenge, BeRealNativeAuthorization,
  BeRealNativeConnection, BeRealNativeCompletion } from './bereal-native-types.ts'

export type { DoubanNativeConnection } from './audio-douban-native-types.ts'

export type { LizhiNativeConnection } from './audio-lizhi-native-types.ts'

export type { AppleNewsEditorialCacheConnection } from './apple-news-cache-types.ts'
