/** Catalog and reader for feed sources. */
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ErrorBar, Button, EmptyState, ErrorState, Input, SegmentedTabs, IconChevronLeftOutlineRegular, IconCheckCircleOutlineRegular,
  IconLinkOutlineRegular, IconPlayOutlineRegular, IconArchiveOutlineRegular,
  IconSparkleRegular, IconUserOutlineRegular, IconUsersOutlineRegular, IconRightUpOutlineRegular, IconBrowseOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { BeRealNativeAuthorization, BeRealNativeAuthorizationState, BeRealNativeCompletion, BeRealNativeConnection,
  YangshipinNativeAuthorization, YangshipinNativeAuthorizationState, YangshipinNativeChallengeAnswer,
  YangshipinNativeCompletion, YangshipinNativeConnection } from '@moonweaveai/orsus-feed-collector/types'
import type { WechatSetupCandidateId, WechatSetupState } from '@moonweaveai/orsus-feed-collector/types'
import type { MaimaiNativeAuthorization, MaimaiNativeAuthorizationState, MaimaiNativeCompletion,
  MaimaiNativeConnection } from '@moonweaveai/orsus-feed-collector/types'
import type { LizhiNativeConnection } from '@moonweaveai/orsus-feed-collector/types'
import type { DoubanNativeConnection } from '@moonweaveai/orsus-feed-collector/types'
import type { AppleNewsEditorialCacheConnection, AppleNewsNativeConnection } from '@moonweaveai/orsus-feed-collector/types'
import type { FeedAccountFailureCode, FeedAccountResult, FeedFlow, FeedInputKind, FeedReadResult, FeedSource, FeedSourceId, FeedUnavailableReason, MastodonConnection, MastodonAuthorization, MastodonAttemptId, IssuerAuthorization, IssuerCompletionResult, IssuerConnection, IssuerProviderId, MailboxConnection, MailboxProviderId, PlatformAccountConnection, FeedSubscriptionRequest, FeedSubscriptionList } from '@moonweaveai/orsus-feed-collector/types'
import type { DesktopFeedBridge, DesktopFeedConnection, DesktopFeedReadResult, DesktopFeedSource } from '@moonweaveai/orsus-feed-collector/desktop-types'
import type { InjectFace, PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-layout/client'
import css from './FeedPage.module.css'
import type { FeedKey } from './locales.ts'
import { FeedAuthorizationLink } from './FeedAuthorizationLink.tsx'
import { MaimaiNativeLogin } from './MaimaiNativeLogin.tsx'
import { WechatFeedConnect } from './WechatFeedConnect.tsx'
import { BeRealNativeLogin } from './BeRealNativeLogin.tsx'
import { LizhiNativeLogin } from './LizhiNativeLogin.tsx'
import { DoubanNativeLogin } from './DoubanNativeLogin.tsx'
import { YangshipinNativeLogin } from './YangshipinNativeLogin.tsx'
import { AppleNewsLocalConnect } from './AppleNewsLocalConnect.tsx'
import { FeedItem, formatFeedTime, webLink, type AskFeedAgent, type ReadFeedItem } from './FeedItems.tsx'
import { FeedDiscoveryBar } from './FeedDiscoveryBar.tsx'
import { FeedSearch, type SearchFeed } from './FeedSearch.tsx'
import { desktopInstanceOrigin, feedRoute, hostFeedAccess } from './feed-route.ts'
import { FeedSourceCatalog, FeedSourceMark, type CatalogConnection } from './FeedSourceCatalog.tsx'

const allFlows: readonly FeedFlow[] = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6']
const flowIcons = {
  F1: IconSparkleRegular, F2: IconUsersOutlineRegular, F3: IconBrowseOutlineRegular,
  F4: IconRightUpOutlineRegular, F5: IconUserOutlineRegular, F6: IconArchiveOutlineRegular,
}

const flowHelp: Record<FeedFlow, FeedKey> = {
  F1: 'flowHelpF1', F2: 'flowHelpF2', F3: 'flowHelpF3', F4: 'flowHelpF4', F5: 'flowHelpF5', F6: 'flowHelpF6',
}

const inputLabels: Record<FeedInputKind, FeedKey> = {
  url: 'feedUrl', repository: 'repository', channel: 'channel', account: 'account', site: 'site', actor: 'actor', community: 'community', query: 'query',
}

function feedInputKey(source: FeedSource, flow: FeedFlow | undefined, input: FeedInputKind, kofiMember: boolean): FeedKey {
  if (source.name === '阿里云开发者社区' && flow === 'F2' && input === 'community') return 'aliyunFollowedGroupSelection'
  if (source.name === 'SSRN' && flow === 'F2' && input === 'account') return 'ssrnNetwork'
  if (source.mailbox && input === 'account' && flow && source.accountFlows?.includes(flow)) return 'mailboxSender'
  if (source.name === 'Proton Mail' && input === 'account' && (flow === 'F2' || flow === 'F5')) return 'mailboxSender'
  if (source.name === 'Matrix公开房间公告') return flow === 'F2' ? 'matrixJoinedRoomSelection'
    : flow === 'F5' ? 'matrixRoomAuthorSelection' : 'matrixRoomSelection'
  if (source.name === 'Trello看板动态') return 'trelloBoardSelection'
  if (source.name === 'Notion公开主页') return 'notionPublicPageSelection'
  if (source.issuer === 'feishu' && flow === 'F5') return 'feishuCommentSelection'
  if (source.issuer === 'feishu' && flow === 'F2') return 'feishuDocumentSelection'
  if (source.issuer === 'wordpress' && flow === 'F2') return 'wordpressReaderSelection'
  if (source.name === 'Eventbrite') {
    if (flow === 'F2') return 'eventbriteFollowedOrganizerSelection'
    if (flow === 'F4') return 'eventbritePopularLocation'
    if (flow === 'F5') return 'eventbriteOrganizerSelection'
  }
  if (source.issuer === 'ebay' && flow === 'F5') return 'ebaySellerSelection'
  if (source.issuer === 'clickup') return flow === 'F5' ? 'clickupAuthorSelection' : 'clickupListSelection'
  if (source.issuer === 'confluence') return flow === 'F5' ? 'confluenceAuthorSelection' : 'confluenceWatchSelection'
  if (source.name === 'Discord公开公告频道') {
    if (flow === 'F3') return 'discordWebChannelSelection'
    if (flow === 'F5') return 'discordWebAuthorSelection'
    return 'discordChannelSelection'
  }
  if ((source.name === 'Instagram' || source.name === 'Instagram Reels') && flow === 'F4' && input === 'url') {
    return 'instagramPopularTopicSelection'
  }
  if (source.name === 'Snapchat' && flow === 'F4' && input === 'channel') return 'snapchatSpotlightHashtagSelection'
  if (source.name === 'Lemon8' && flow === 'F4' && input === 'channel') return 'lemon8PopularTopicSelection'
  if (source.name === 'LinkedIn' && flow === 'F4' && input === 'url') return 'linkedinTopContentSelection'
  if (source.name === 'Fishbowl' && flow === 'F2') return 'fishbowlBowlSelection'
  if (source.name === 'Fishbowl' && flow === 'F5') return 'fishbowlOwnProfileSelection'
  if (source.name === '马蜂窝' && flow === 'F3') return 'mafengwoCommunitySelection'
  if (source.name === '美团' && flow === 'F4') return 'meituanBlackPearlSelection'
  if (flow && source.nativeAppleNewsFollowingCacheFlows?.includes(flow)) return 'appleNewsFollowingCacheChannel'
  if (flow && source.nativeAppleNewsCacheFlows?.includes(flow)) return 'appleNewsCacheChannel'
  if (flow === 'F5' && source.nativeBeRealFlows?.includes(flow)) return 'beRealFriendSelection'
  if (source.name === 'Product Hunt' && flow === 'F2') return 'productHuntFollowedSelection'
  if (source.name === 'ResearchGate' && flow === 'F2') return 'researchGateFollowedSelection'
  if (source.name === 'ResearchGate' && flow === 'F4') return 'researchGateJournalSelection'
  if (source.name === 'Write.as' && flow === 'F4') return 'writeAsBlogSelection'
  if (source.name === 'CoinGecko' && flow === 'F5') return 'coinGeckoCoinSelection'
  if (source.name === 'LinkedIn Jobs' && (flow === 'F2' || flow === 'F5')) return 'linkedinJobEmployerSelection'
  if (source.issuer === 'aliexpress' && flow === 'F5') return 'aliExpressSellerSelection'
  if (source.issuer === 'vk' && (flow === 'F3' || flow === 'F5')) return 'vkProfileSelection'
  if (source.name === 'Google Calendar更新' && flow === 'F6') return 'calendarPastSelection'
  if (source.name === 'Google Drive变更流' && flow === 'F5') return 'driveActivitySelection'
  if (source.name === 'Roboflow Universe' && flow === 'F2') return 'roboflowSubscriptionSelection'
  if (source.issuer === 'roboflow' && flow === 'F5') return 'roboflowProjectSelection'
  if (source.name === 'Patreon' && flow === 'F5') return 'patreonCreatorSelection'
  if (source.name === 'Ko-fi' && flow === 'F5') return kofiMember ? 'kofiMemberCreator' : 'kofiPublicCreator'
  if (source.name === 'Nextdoor') {
    if (flow === 'F2') return 'nextdoorFollowedNeighborhoodSelection'
    if (flow === 'F3') return source.ephemeralFlows?.includes(flow) ? 'nextdoorTopicSelection' : 'nextdoorNeighborhoodSelection'
    if (flow === 'F4') return source.ephemeralFlows?.includes(flow) ? 'nextdoorCitySelection' : 'nextdoorCityPageSelection'
    if (flow === 'F5') {
      if (!source.ephemeralFlows?.includes(flow)) return source.issuer ? 'nextdoorAuthorSelection' : 'nextdoorAgencyPageSelection'
      return source.issuer ? 'nextdoorAuthorOrAgencySelection' : 'nextdoorAgencySelection'
    }
  }
  if (source.name === 'Trustpilot') {
    if (flow === 'F4') return 'trustpilotCategorySelection'
    if (input === 'url') return flow && source.ephemeralFlows?.includes(flow) ? 'trustpilotBusinessOrPageSelection' : 'trustpilotBusinessPageSelection'
    if (flow && source.ephemeralFlows?.includes(flow)) return 'trustpilotBusinessSelection'
  }
  if (source.name === 'Etsy' && flow === 'F5' && input === 'url') {
    return source.ephemeralFlows?.includes(flow) ? 'etsyShopOrPageSelection' : 'etsyShopPageSelection'
  }
  if (source.name === 'Google Maps商家' && flow === 'F3') return 'googleMapsPlaceSelection'
  if (source.name === 'Google Maps商家' && flow === 'F5') return 'googleMapsOwnerPostsSelection'
  if (source.name === 'Associated Press AP' && flow === 'F5') {
    return source.ephemeralFlows?.includes(flow) ? 'apBylineSelection' : 'apAuthorPageSelection'
  }
  if (flow === 'F5' && source.ephemeralFlows?.includes(flow)) {
    if (source.name === 'Expedia') return 'expediaNewsroomSelection'
    if (source.name === 'Etsy') return 'etsyShopSelection'
  }
  return inputLabels[input]
}

const unavailableCopy: Record<FeedUnavailableReason, FeedKey> = {
  'auth-required': 'issuerAuthRequired', 'desktop-only': 'desktopOnly', 'input-required': 'resourceRequiredLabel',
  'registration-missing': 'noAdapter', 'paid-access': 'paidAccess', 'scope-mismatch': 'scopeMismatch',
  'local-source-unavailable': 'wechatSourceUnavailable',
}

const accountFailureCopy: Record<FeedAccountFailureCode, FeedKey> = {
  'invalid-input': 'accountInvalid', 'already-connected': 'accountAlreadyConnected', busy: 'accountBusy',
  expired: 'accountExpired', pending: 'accountPending', 'reconnect-required': 'accountReconnectRequired',
  unavailable: 'accountUnavailable', denied: 'accountDenied', protocol: 'accountProtocol',
  'rate-limited': 'accountRateLimited', storage: 'accountStorage',
}

const mailboxHelp: Partial<Record<MailboxProviderId, FeedKey>> = {
  gmx: 'gmxAppPasswordHelp', gmail: 'gmailAppPasswordHelp', fastmail: 'fastmailAppPasswordHelp',
  icloud: 'icloudAppPasswordHelp', 'tencent-enterprise': 'businessMailboxPasswordHelp',
  'aliyun-enterprise': 'businessMailboxPasswordHelp',
}

function mailboxProviderOf(source: FeedSource | undefined): MailboxProviderId | undefined {
  return source?.mailbox ? source.mailboxProvider ?? 'gmx' : undefined
}

function feishuWorkspaceScope(flow: FeedFlow | undefined, input: string): NonNullable<IssuerConnection['workspaceAccess']>[number] | undefined {
  const selection = /^https:\/\/[a-z0-9.-]+\.feishu\.cn\/(base|docx)\//i.exec(input)
  if ((flow === 'F2' || flow === 'F5') && selection && /\|history(?:\/|$)/.test(input)) {
    return selection[1] === 'base' ? 'record-history' : 'document-history'
  }
  if (flow === 'F2' && selection?.[1] === 'base') return 'records'
  if (flow === 'F5' && selection?.[1] === 'base' && input.includes('|author/')) return 'records'
}

type MailboxStatus = { kind: 'ready'; account: string | undefined } | { kind: 'loading' | 'error' }

/** Feed queries supplied by the host. */
export interface FeedInjected {
  desktop?: DesktopFeedBridge
  searchItems?: SearchFeed
  readItem?: ReadFeedItem
  askAgent?: AskFeedAgent
  listSubscriptions?: () => Promise<FeedSubscriptionList>
  upsertSubscription?: (request: FeedSubscriptionRequest) => Promise<void>
  removeSubscription?: (request: FeedSubscriptionRequest) => Promise<boolean>
  /** List supported sources. */
  catalog: () => Promise<FeedSource[]>
  /** Read a user-supplied feed resource. */
  readInput: (source: FeedSourceId, flow: FeedFlow, input: string) => Promise<FeedReadResult>
  mastodonConnection: () => Promise<MastodonConnection | null>
  beginMastodon: (site: string, reconnect?: boolean) => Promise<MastodonAuthorization | null>
  finishMastodon: (id: MastodonAttemptId, code: string) => Promise<MastodonConnection | null>
  /** Complete the Mastodon callback after provider consent. */
  finishMastodonResult: (id: MastodonAttemptId) => Promise<FeedAccountResult<MastodonConnection>>
  disconnectMastodon: () => Promise<boolean>
  issuerConnections?: () => Promise<IssuerConnection[]>
  beginIssuer?: (provider: IssuerProviderId, hint?: string, reconnect?: boolean) => Promise<FeedAccountResult<IssuerAuthorization>>
  finishIssuer?: (state: string) => Promise<IssuerCompletionResult>
  disconnectIssuer?: (provider: IssuerProviderId, mode?: 'workspace') => Promise<boolean>
  mailboxConnection?: (provider?: MailboxProviderId) => Promise<MailboxConnection | null>
  connectMailbox?: (address: string, password: string, provider?: MailboxProviderId) => Promise<FeedAccountResult<MailboxConnection>>
  disconnectMailbox?: (provider?: MailboxProviderId) => Promise<boolean>
  maimaiNativeConnection?: () => Promise<MaimaiNativeConnection | null>
  beginMaimaiNative?: (countryCode: string, phone: string, reconnect: boolean) => Promise<FeedAccountResult<MaimaiNativeAuthorization>>
  answerMaimaiNativeChallenge?: (state: MaimaiNativeAuthorizationState, answer: string) =>
  Promise<FeedAccountResult<MaimaiNativeAuthorization>>
  finishMaimaiNative?: (state: MaimaiNativeAuthorizationState, code: string) => Promise<FeedAccountResult<MaimaiNativeCompletion>>
  disconnectMaimaiNative?: () => Promise<FeedAccountResult<boolean>>
  cancelMaimaiNative?: (state: MaimaiNativeAuthorizationState) => Promise<FeedAccountResult<boolean>>
  completeMaimaiNativeWidget?: (state: MaimaiNativeAuthorizationState, validation: string) =>
  Promise<FeedAccountResult<MaimaiNativeAuthorization>>
  appleNewsLocalConnection?: () => Promise<AppleNewsNativeConnection>
  connectAppleNewsLocal?: () => Promise<FeedAccountResult<AppleNewsNativeConnection>>
  disconnectAppleNewsLocal?: () => Promise<FeedAccountResult<boolean>>
  lizhiNativeConnection?: () => Promise<LizhiNativeConnection | null>
  connectLizhiNative?: (countryCode: string, phone: string, password: string, reconnect: boolean, signal: AbortSignal)
  => Promise<FeedAccountResult<LizhiNativeConnection>>
  disconnectLizhiNative?: () => Promise<FeedAccountResult<boolean>>
  doubanNativeConnection?: () => Promise<DoubanNativeConnection | null>
  connectDoubanNative?: (reconnect: boolean, signal: AbortSignal) => Promise<FeedAccountResult<DoubanNativeConnection>>
  disconnectDoubanNative?: () => Promise<FeedAccountResult<boolean>>
  beRealNativeConnection?: () => Promise<BeRealNativeConnection | null>
  beginBeRealNative?: (phone: string, reconnect: boolean) => Promise<FeedAccountResult<BeRealNativeAuthorization>>
  completeBeRealNativeChallenge?: (state: BeRealNativeAuthorizationState, validation: string) =>
  Promise<FeedAccountResult<BeRealNativeAuthorization>>
  finishBeRealNative?: (state: BeRealNativeAuthorizationState, code: string) => Promise<FeedAccountResult<BeRealNativeCompletion>>
  cancelBeRealNative?: (state: BeRealNativeAuthorizationState) => Promise<FeedAccountResult<boolean>>
  disconnectBeRealNative?: () => Promise<FeedAccountResult<boolean>>
  yangshipinNativeConnection?: () => Promise<YangshipinNativeConnection | null>
  beginYangshipinNative?: (countryCode: string, phone: string, reconnect: boolean) =>
  Promise<FeedAccountResult<YangshipinNativeAuthorization>>
  answerYangshipinNativeChallenge?: (state: YangshipinNativeAuthorizationState, answer: YangshipinNativeChallengeAnswer) =>
  Promise<FeedAccountResult<YangshipinNativeAuthorization>>
  finishYangshipinNative?: (state: YangshipinNativeAuthorizationState, code: string) =>
  Promise<FeedAccountResult<YangshipinNativeCompletion>>
  cancelYangshipinNative?: (state: YangshipinNativeAuthorizationState) => Promise<FeedAccountResult<boolean>>
  disconnectYangshipinNative?: () => Promise<FeedAccountResult<boolean>>
  appleNewsEditorialCacheConnection?: () => Promise<AppleNewsEditorialCacheConnection>
  connectAppleNewsEditorialCache?: () => Promise<FeedAccountResult<AppleNewsEditorialCacheConnection>>
  disconnectAppleNewsEditorialCache?: () => Promise<FeedAccountResult<boolean>>
  appleNewsFollowingCacheConnection?: () => Promise<AppleNewsNativeConnection>
  connectAppleNewsFollowingCache?: () => Promise<FeedAccountResult<AppleNewsNativeConnection>>
  disconnectAppleNewsFollowingCache?: () => Promise<FeedAccountResult<boolean>>
  appleNewsCacheConnection?: () => Promise<AppleNewsNativeConnection>
  connectAppleNewsCache?: () => Promise<FeedAccountResult<AppleNewsNativeConnection>>
  disconnectAppleNewsCache?: () => Promise<FeedAccountResult<boolean>>
  discoverWechatFeedAccounts?: (signal: AbortSignal) => Promise<WechatSetupState>
  enableWechatFeedProvider?: (signal: AbortSignal) => Promise<WechatSetupState>
  connectWechatFeedAccount?: (candidate: WechatSetupCandidateId, signal: AbortSignal) => Promise<WechatSetupState>
  platformConnections?: () => Promise<PlatformAccountConnection[]>
  disconnectPlatformAccount?: (source: FeedSourceId) => Promise<boolean>
  /** Read a source flow. */
  read: (source: FeedSourceId, flow: FeedFlow) => Promise<FeedReadResult>
}
/** Feed panel properties. */
export type FeedPageProps = InjectFace<FeedInjected> & PropsLocale<'feed'>

/** Render source availability and load the selected flow on demand.
 * @param props - localized copy and host queries.
 * @returns Feed catalog and reader.
 */
export function FeedPage({
  catalog, read, readInput, mastodonConnection, beginMastodon, finishMastodon, finishMastodonResult, disconnectMastodon,
  issuerConnections, beginIssuer, finishIssuer, disconnectIssuer,
  mailboxConnection, connectMailbox, disconnectMailbox, desktop,
  platformConnections, disconnectPlatformAccount,
  discoverWechatFeedAccounts, enableWechatFeedProvider, connectWechatFeedAccount,
  maimaiNativeConnection, beginMaimaiNative, answerMaimaiNativeChallenge, finishMaimaiNative,
  disconnectMaimaiNative, cancelMaimaiNative, completeMaimaiNativeWidget,
  appleNewsLocalConnection, connectAppleNewsLocal, disconnectAppleNewsLocal,
  appleNewsEditorialCacheConnection, connectAppleNewsEditorialCache, disconnectAppleNewsEditorialCache,
  appleNewsFollowingCacheConnection, connectAppleNewsFollowingCache, disconnectAppleNewsFollowingCache,
  appleNewsCacheConnection, connectAppleNewsCache, disconnectAppleNewsCache,
  lizhiNativeConnection, connectLizhiNative, disconnectLizhiNative,
  doubanNativeConnection, connectDoubanNative, disconnectDoubanNative,
  beRealNativeConnection, beginBeRealNative, completeBeRealNativeChallenge, finishBeRealNative, cancelBeRealNative, disconnectBeRealNative,
  yangshipinNativeConnection, beginYangshipinNative, answerYangshipinNativeChallenge, finishYangshipinNative,
  cancelYangshipinNative, disconnectYangshipinNative,
  listSubscriptions, upsertSubscription, removeSubscription, searchItems, readItem, askAgent, t,
}: FeedPageProps) {
  const lizhiVersion = useRef(0)
  const [lizhiAccount, setLizhiAccount] = useState<LizhiNativeConnection | null>(null)
  const doubanVersion = useRef(0)
  const [doubanAccount, setDoubanAccount] = useState<DoubanNativeConnection | null>(null)
  const beRealVersion = useRef(0)
  const yangshipinVersion = useRef(0)
  const appleNewsEditorialCacheVersion = useRef(0)
  const [appleNewsEditorialCacheStatus, setAppleNewsEditorialCacheStatus] = useState<AppleNewsEditorialCacheConnection>()
  const appleNewsFollowingCacheVersion = useRef(0)
  const [appleNewsFollowingCacheStatus, setAppleNewsFollowingCacheStatus] = useState<AppleNewsNativeConnection>()
  const appleNewsCacheVersion = useRef(0)
  const [beRealAccount, setBeRealAccount] = useState<BeRealNativeConnection | null>(null)
  const [yangshipinAccount, setYangshipinAccount] = useState<YangshipinNativeConnection | null>(null)
  const [appleNewsCacheStatus, setAppleNewsCacheStatus] = useState<AppleNewsNativeConnection>()
  const maimaiVersion = useRef(0)
  const [maimaiAccount, setMaimaiAccount] = useState<MaimaiNativeConnection | null>(null)
  const appleNewsVersion = useRef(0)
  const [appleNewsStatus, setAppleNewsStatus] = useState<AppleNewsNativeConnection>()
  const [issuers, setIssuers] = useState<IssuerConnection[]>([])
  const [issuerAuthorization, setIssuerAuthorization] = useState<{ source: FeedSourceId; attempt: IssuerAuthorization } | null>(null)
  const [mailboxStates, setMailboxStates] = useState<Partial<Record<MailboxProviderId, MailboxStatus>>>({})
  const mailboxVersions = useRef<Partial<Record<MailboxProviderId, number>>>({})
  const [mailboxAddress, setMailboxAddress] = useState('')
  const [mailboxPassword, setMailboxPassword] = useState('')
  const [mailboxReload, setMailboxReload] = useState(0)
  const [connection, setConnection] = useState<MastodonConnection | null>(null)
  const [authorization, setAuthorization] = useState<MastodonAuthorization | null>(null)
  const [platformAccounts, setPlatformAccounts] = useState<PlatformAccountConnection[]>([])
  const [site, setSite] = useState('')
  const [mastodonReconnect, setMastodonReconnect] = useState(false)
  const [issuerHandle, setIssuerHandle] = useState('')
  const [issuerReconnect, setIssuerReconnect] = useState(false)
  const [code, setCode] = useState('')
  const [authPending, setAuthPending] = useState(false)
  const authGeneration = useRef(0)
  const [authError, setAuthError] = useState<{ source: FeedSourceId; message: FeedKey }>()
  const pendingAccountLoads = () => ({ mastodon: true, issuer: Boolean(issuerConnections),
    platform: Boolean(platformConnections), maimai: Boolean(maimaiNativeConnection), appleNews: Boolean(appleNewsLocalConnection),
    appleNewsCache: Boolean(appleNewsCacheConnection), appleNewsFollowingCache: Boolean(appleNewsFollowingCacheConnection),
    appleNewsEditorialCache: Boolean(appleNewsEditorialCacheConnection),
    lizhi: Boolean(lizhiNativeConnection), douban: Boolean(doubanNativeConnection),
    beReal: Boolean(beRealNativeConnection), yangshipin: Boolean(yangshipinNativeConnection) })
  const noAccountLoadErrors = () => ({
    mastodon: false, issuer: false, platform: false, maimai: false, appleNews: false, appleNewsCache: false,
    appleNewsFollowingCache: false, appleNewsEditorialCache: false,
    lizhi: false, douban: false, beReal: false, yangshipin: false,
  })
  const [accountLoading, setAccountLoading] = useState(pendingAccountLoads)
  const [accountLoadError, setAccountLoadError] = useState(noAccountLoadErrors)
  const [accountReload, setAccountReload] = useState(0)
  useEffect(() => {
    let active = true
    setAccountLoading(pendingAccountLoads())
    setAccountLoadError(noAccountLoadErrors())
    function load<T>(
      method: keyof typeof accountLoading,
      query: () => Promise<T>, apply: (value: T) => void,
    ) {
      void query().then(
        (value) => { if (active) apply(value) },
        () => { if (active) setAccountLoadError(value => ({ ...value, [method]: true })) },
      ).finally(() => { if (active) setAccountLoading(value => ({ ...value, [method]: false })) })
    }
    load('mastodon', mastodonConnection, setConnection)
    if (issuerConnections) load('issuer', issuerConnections, setIssuers)
    if (platformConnections) load('platform', platformConnections, setPlatformAccounts)
    if (maimaiNativeConnection) {
      const version = maimaiVersion.current
      load('maimai', maimaiNativeConnection, (value) => { if (version === maimaiVersion.current) setMaimaiAccount(value) })
    }
    if (appleNewsLocalConnection) {
      const version = appleNewsVersion.current
      load('appleNews', appleNewsLocalConnection, (value) => { if (version === appleNewsVersion.current) setAppleNewsStatus(value) })
    }
    if (appleNewsEditorialCacheConnection) {
      const version = appleNewsEditorialCacheVersion.current
      load('appleNewsEditorialCache', appleNewsEditorialCacheConnection, (value) => {
        if (version === appleNewsEditorialCacheVersion.current) setAppleNewsEditorialCacheStatus(value)
      })
    }
    if (appleNewsFollowingCacheConnection) {
      const version = appleNewsFollowingCacheVersion.current
      load('appleNewsFollowingCache', appleNewsFollowingCacheConnection, (value) => {
        if (version === appleNewsFollowingCacheVersion.current) setAppleNewsFollowingCacheStatus(value)
      })
    }
    if (appleNewsCacheConnection) {
      const version = appleNewsCacheVersion.current
      load('appleNewsCache', appleNewsCacheConnection, (value) => { if (version === appleNewsCacheVersion.current) setAppleNewsCacheStatus(value) })
    }
    if (lizhiNativeConnection) {
      const version = lizhiVersion.current
      load('lizhi', lizhiNativeConnection, (value) => { if (version === lizhiVersion.current) setLizhiAccount(value) })
    }
    if (doubanNativeConnection) {
      const version = doubanVersion.current
      load('douban', doubanNativeConnection, (value) => { if (version === doubanVersion.current) setDoubanAccount(value) })
    }
    if (beRealNativeConnection) {
      const version = beRealVersion.current
      load('beReal', beRealNativeConnection, (value) => { if (version === beRealVersion.current) setBeRealAccount(value) })
    }
    if (yangshipinNativeConnection) {
      const version = yangshipinVersion.current
      load('yangshipin', yangshipinNativeConnection, (value) => { if (version === yangshipinVersion.current) setYangshipinAccount(value) })
    }
    return () => { active = false }
  }, [mastodonConnection, issuerConnections, platformConnections, maimaiNativeConnection, appleNewsLocalConnection,
    appleNewsCacheConnection, appleNewsFollowingCacheConnection, appleNewsEditorialCacheConnection,
    lizhiNativeConnection, doubanNativeConnection, beRealNativeConnection, yangshipinNativeConnection, accountReload])
  useEffect(() => () => { authGeneration.current++ }, [])
  function reportAuthError(message: FeedKey) {
    if (selected) setAuthError({ source: selected, message })
  }
  function updateAuth<T>(fallback: FeedKey, operation: () => Promise<T>, apply: (value: T) => void) {
    const generation = ++authGeneration.current
    setAuthPending(true)
    setAuthError(undefined)
    void operation().then(
      (value) => { if (authGeneration.current === generation) apply(value) },
      () => { if (authGeneration.current === generation) reportAuthError(fallback) },
    ).finally(() => { if (authGeneration.current === generation) setAuthPending(false) })
  }
  function applyAccount<T>(outcome: FeedAccountResult<T>, apply: (value: T) => void) {
    if (outcome.ok) apply(outcome.value)
    else reportAuthError(accountFailureCopy[outcome.code])
  }
  const [desktopSources, setDesktopSources] = useState<readonly DesktopFeedSource[]>([])
  const [desktopError, setDesktopError] = useState<FeedSourceId | 'catalog'>()
  useEffect(() => {
    let active = true
    if (desktop) void desktop.catalog().then(
      (value) => {
        if (!active) return
        setDesktopSources(value)
        setDesktopError(error => error === 'catalog' ? undefined : error)
      },
      () => { if (active) setDesktopError('catalog') },
    )
    return () => { active = false }
  }, [desktop])
  const subscriptionGeneration = useRef(0)
  useEffect(() => () => { subscriptionGeneration.current++ }, [])
  const [subscriptions, setSubscriptions] = useState<FeedSubscriptionList['items']>([])
  const [subscriptionError, setSubscriptionError] = useState(false)
  const [subscriptionPending, setSubscriptionPending] = useState(false)
  const [subscriptionReload, setSubscriptionReload] = useState(0)
  useEffect(() => {
    if (!listSubscriptions) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = () => {
      void listSubscriptions().then((value) => {
        if (!active) return
        setSubscriptions(value.items)
        setSubscriptionError(false)
        timer = setTimeout(load, value.refreshIntervalMs)
      }, () => { if (active) setSubscriptionError(true) })
    }
    load()
    return () => { active = false; if (timer) clearTimeout(timer) }
  }, [listSubscriptions, subscriptionReload])
  const [input, setInput] = useState('')
  const [syncedQuery, setSyncedQuery] = useState('')
  const [catalogResetCount, setCatalogResetCount] = useState(0)
  const [savedSelection, setSavedSelection] = useState<Pick<FeedSubscriptionRequest, 'resource'>>()
  const [sources, setSources] = useState<FeedSource[]>([])
  const [catalogState, setCatalogState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [reload, setReload] = useState(0)
  const [selected, setSelected] = useState<FeedSourceId>()
  const activeSource = useRef<FeedSourceId>()
  const [flow, setFlow] = useState<FeedFlow>()
  const [collectionGeneration, setCollectionGeneration] = useState(0)
  const [result, setResult] = useState<{ route: 'host' | 'desktop'; value: DesktopFeedReadResult }>()
  // One stable function: an opened item reads again whenever this one changes.
  const desktopReadItem = useMemo(() => desktop?.readItem?.bind(desktop), [desktop])
  const [reading, setReading] = useState(false)
  const readGeneration = useRef(0)
  const [desktopAccount, setDesktopAccount] = useState<{
    source: FeedSourceId
    resource: string | undefined
    flow: FeedFlow | undefined
    status: DesktopFeedConnection
  }>()
  const [desktopEvidence, setDesktopEvidence] = useState<{
    source: FeedSourceId
    resource: string | undefined
    flow: FeedFlow | undefined
    status: DesktopFeedConnection
  }[]>([])
  function rememberDesktop(
    source: FeedSourceId, resource: string | undefined, checkedFlow: FeedFlow | undefined, status: DesktopFeedConnection,
  ) {
    setDesktopEvidence(items => [...items.filter(item => item.source !== source || item.resource !== resource || item.flow !== checkedFlow),
      { source, resource, flow: checkedFlow, status }])
  }
  const [detailSection, setDetailSection] = useState<'read' | 'search' | 'collect' | 'about'>('read')
  const detailId = useId()
  const savedSearchRef = useRef<HTMLElement | null>(null)
  const [desktopPending, setDesktopPending] = useState<FeedSourceId>()
  const [desktopCheck, setDesktopCheck] = useState(0)
  const desktopActionGeneration = useRef(0)
  const source = sources.find(item => item.id === selected)
  const mailboxTarget = source?.mailboxProvider
  const mailboxProvider = mailboxProviderOf(source)
  const mailboxStatus = mailboxProvider ? mailboxStates[mailboxProvider] : undefined
  const mailboxAccount = mailboxStatus?.kind === 'ready' ? mailboxStatus.account : undefined
  useEffect(() => {
    if (!mailboxConnection || !mailboxProvider) return
    let active = true
    const version = mailboxVersions.current[mailboxProvider]
    const apply = (status: MailboxStatus) => {
      if (active && mailboxVersions.current[mailboxProvider] === version) {
        setMailboxStates(states => ({ ...states, [mailboxProvider]: status }))
      }
    }
    apply({ kind: 'loading' })
    const connection = mailboxTarget ? mailboxConnection(mailboxTarget) : mailboxConnection()
    void connection.then(
      (value) => { apply({ kind: 'ready', account: value?.account }) },
      () => { apply({ kind: 'error' }) },
    )
    return () => { active = false }
  }, [mailboxConnection, mailboxProvider, mailboxTarget, accountReload, mailboxReload])
  const desktopSource = desktopSources.find(item => item.id === selected)
  const desktopInstanceFlows = desktopSource?.instanceFlows
  const desktopNeedsInstance = Boolean(flow && desktopInstanceFlows?.includes(flow))
  const desktopInstance = desktopNeedsInstance ? desktopInstanceOrigin(input) : undefined
  const scholarAlertsAvailable = source?.name === 'Google Scholar' && desktopSource?.flows.includes('F2')
  const scholarF2 = source?.name === 'Google Scholar' && flow === 'F2'
  const scholarMailboxChoice = scholarAlertsAvailable && scholarF2
  const scholarGmail = Boolean(scholarF2 && (savedSelection
    ? savedSelection.resource === 'gmail' : input === 'gmail' || !input && scholarMailboxChoice))
  const desktopConnectionResource = scholarGmail ? 'gmail' : desktopInstance
  const desktopHasFixedFlow = desktopSource?.flows.some(item => !desktopInstanceFlows?.includes(item))
  const wechatSubscriptions = source?.name === '微信公众号订阅'
  const selectedLocalMessages = wechatSubscriptions && flow === 'F2'
  const selectedMailboxFlow = Boolean(mailboxTarget && flow && source.accountFlows?.includes(flow))
  const canConnectDesktop = Boolean(desktopSource && (desktopSource.canConnect ?? !desktop?.connection) &&
    !selectedLocalMessages && (!flow || !desktopSource.publicFlows?.includes(flow)) &&
    (!(selectedMailboxFlow || wechatSubscriptions) || flow && desktopSource.flows.includes(flow)) &&
    (desktopNeedsInstance || desktopHasFixedFlow || !desktopInstanceFlows?.length))
  const canVerifyPublic = Boolean(desktopSource?.canVerifyPublic && flow && desktopSource.publicFlows?.includes(flow))
  const needsPublicVerification = canVerifyPublic && result?.route === 'desktop' && result.value.status === 'verification-required'
  const platformConnection = platformAccounts.find(item => item.source === selected)
  const desktopStatus = (!desktopNeedsInstance || desktopInstance) &&
    desktopAccount?.source === selected && desktopAccount?.resource === desktopConnectionResource && desktopAccount?.flow === flow
    ? desktopAccount?.status : undefined
  useEffect(() => () => { readGeneration.current++; desktopActionGeneration.current++ }, [])
  useEffect(() => {
    let active = true
    setCatalogState('loading')
    void catalog().then(
      (value) => { if (active) { setSources(value); setCatalogState('ready') } },
      () => { if (active) setCatalogState('error') },
    )
    return () => { active = false }
  }, [catalog, reload])
  useEffect(() => {
    const connectionStatus = desktop?.connection?.bind(desktop)
    if (!selected || !connectionStatus || !canConnectDesktop || desktopNeedsInstance && !desktopInstance) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    function check(status: NonNullable<DesktopFeedBridge['connection']>, id: FeedSourceId) {
      const pending = flow ? status(id, desktopConnectionResource, flow)
        : desktopConnectionResource ? status(id, desktopConnectionResource) : status(id)
      void pending.then(
        (value) => {
          if (!active) return
          setDesktopAccount({ source: id, resource: desktopConnectionResource, flow, status: value })
          rememberDesktop(id, desktopConnectionResource, flow, value)
          if (value === 'signing-in') timer = setTimeout(() => { check(status, id) }, 2000)
        },
        () => { if (active) {
          setDesktopError(id)
          rememberDesktop(id, desktopConnectionResource, flow, 'unverified')
        } },
      )
    }
    if (desktopInstance) timer = setTimeout(() => { check(connectionStatus, selected) }, 350)
    else check(connectionStatus, selected)
    return () => { active = false; clearTimeout(timer) }
  }, [desktop, selected, canConnectDesktop, desktopCheck, desktopConnectionResource, desktopInstance, desktopNeedsInstance, flow])

  function clearRead() {
    readGeneration.current++
    setResult(undefined)
    setReading(false)
  }

  function editResource(value: string) {
    setSavedSelection(undefined)
    setInput(value)
    clearRead()
  }

  function chooseSource(id: FeedSourceId, chosenFlow?: FeedFlow, resource = '', saved?: Pick<FeedSubscriptionRequest, 'resource'>) {
    activeSource.current = id
    setSelected(id)
    setDetailSection(saved ? 'collect' : 'read')
    setFlow(chosenFlow)
    setSavedSelection(saved)
    setInput(resource)
    setCode('')
    setIssuerHandle('')
    setMailboxAddress('')
    setMailboxPassword('')
    setAuthError(undefined)
    setIssuerReconnect(false)
    setMastodonReconnect(false)
    setDesktopError(error => error === 'catalog' ? error : undefined)
    clearRead()
  }

  function clearSavedItems() {
    setCollectionGeneration(value => value + 1)
    setSubscriptions(items => items.map(({ snapshot: _snapshot, ...subscription }) => subscription))
    setSubscriptionReload(value => value + 1)
  }

  function accountChanged(provider?: MailboxProviderId) {
    clearSavedItems()
    const activeMailbox = provider && mailboxProviderOf(sources.find(item => item.id === activeSource.current))
    if (activeSource.current === selected || provider && activeMailbox === provider) clearRead()
  }

  function commitMailbox(provider: MailboxProviderId, account?: string) {
    // A lookup started before the credential change cannot replace its result.
    mailboxVersions.current[provider] = (mailboxVersions.current[provider] ?? 0) + 1
    setMailboxStates(states => ({ ...states, [provider]: { kind: 'ready', account } }))
    accountChanged(provider)
  }

  function commitMastodon(connected: MastodonConnection) {
    setConnection(connected)
    setAuthorization(null)
    setMastodonReconnect(false)
    accountChanged()
  }

  function commitIssuer(connected: IssuerConnection) {
    setIssuers(items => [...items.filter(item => item.provider !== connected.provider || item.mode !== connected.mode), connected])
    setIssuerAuthorization(null)
    setIssuerReconnect(false)
    accountChanged()
  }

  function desktopAction(id: FeedSourceId, action: () => Promise<void>, kind: 'sign-in' | 'disconnect' | 'public-verification' = 'sign-in') {
    const generation = ++desktopActionGeneration.current
    setDesktopError(error => error === 'catalog' ? error : undefined)
    setDesktopPending(id)
    void action().then(
      () => {
        if (desktopActionGeneration.current !== generation) return
        if (kind === 'public-verification') return
        if (kind === 'disconnect') {
          setDesktopAccount({ source: id, resource: desktopConnectionResource, flow, status: 'signed-out' })
          setDesktopEvidence(items => items.map(item => item.source === id && item.resource === desktopConnectionResource
            ? { ...item, status: 'signed-out' } : item))
        }
        accountChanged()
        setDesktopCheck(value => value + 1)
      },
      () => { if (desktopActionGeneration.current === generation) {
        setDesktopError(id)
        setDesktopEvidence(items => items.map(item => item.source === id && item.resource === desktopConnectionResource
          ? { ...item, status: 'unverified' } : item))
      } },
    ).finally(() => { if (desktopActionGeneration.current === generation) setDesktopPending(undefined) })
  }

  const isMastodon = Boolean(source?.mastodon)
  const nativeMaimai = Boolean(source?.nativeAccount === 'maimai' && source.nativeMaimaiFlows?.length
    && (!flow || source.nativeMaimaiFlows.includes(flow)))
  const nativeLizhi = Boolean(source?.nativeAccount === 'lizhi' && source.nativeLizhiFlows?.length
    && (!flow || source.nativeLizhiFlows.includes(flow)))
  const nativeDouban = Boolean(source?.nativeAccount === 'douban' && source.nativeDoubanFlows?.length
    && (!flow || source.nativeDoubanFlows.includes(flow)))
  const nativeAppleNewsEditorialCache = Boolean(flow && source?.nativeAppleNewsEditorialCacheFlows?.includes(flow))
  const nativeAppleNewsFollowingCache = Boolean(flow && source?.nativeAppleNewsFollowingCacheFlows?.includes(flow))
  const nativeAppleNewsCache = Boolean(flow && source?.nativeAppleNewsCacheFlows?.includes(flow))
  const nativeBeReal = Boolean(source?.nativeAccount === 'bereal' && source.nativeBeRealFlows?.length
    && (!flow || source.nativeBeRealFlows.includes(flow)))
  const nativeYangshipin = Boolean(source?.nativeAccount === 'yangshipin' && source.nativeYangshipinFlows?.length
    && (!flow || source.nativeYangshipinFlows.includes(flow)))
  const nativeAppleNews = source?.nativeAccount === 'apple-news-local' && (!flow || flow === 'F6')
  let authMethod: keyof typeof accountLoading | 'mailbox' | undefined
  if (nativeAppleNewsEditorialCache) authMethod = 'appleNewsEditorialCache'
  else if (nativeAppleNewsFollowingCache) authMethod = 'appleNewsFollowingCache'
  else if (nativeLizhi) authMethod = 'lizhi'
  else if (nativeDouban) authMethod = 'douban'
  else if (nativeAppleNewsCache) authMethod = 'appleNewsCache'
  else if (nativeBeReal) authMethod = 'beReal'
  else if (nativeYangshipin) authMethod = 'yangshipin'
  else if (nativeAppleNews) authMethod = 'appleNews'
  else if (nativeMaimai) authMethod = 'maimai'
  else if (!scholarGmail) {
    if (source?.mailbox) authMethod = 'mailbox'
    else if (source?.issuer) authMethod = 'issuer'
    else if (isMastodon) authMethod = 'mastodon'
  }

  const authLoadError = authMethod === 'mailbox'
    ? mailboxStatus?.kind === 'error'
    : authMethod && accountLoadError[authMethod]
  const authLoading = authMethod === 'mailbox'
    ? Boolean(mailboxConnection && (!mailboxStatus || mailboxStatus.kind === 'loading'))
    : authMethod && accountLoading[authMethod]
  const authBusy = authPending || Boolean(authLoading) || Boolean(authLoadError)
  const feishuWorkspace = source?.issuer === 'feishu' ? feishuWorkspaceScope(flow, input.trim()) : undefined
  const issuerMode = feishuWorkspace ? 'workspace' : undefined
  const issuerConnection = issuers.find(item => item.provider === source?.issuer && item.mode === issuerMode)
  const issuerScopeMissing = Boolean(feishuWorkspace && issuerConnection && !issuerConnection.workspaceAccess?.includes(feishuWorkspace))
  const issuerAttempt = issuerAuthorization && issuerAuthorization.source === selected
    && issuerAuthorization.attempt.provider === source?.issuer
    && issuerAuthorization.attempt.mode === issuerMode
    ? issuerAuthorization.attempt : undefined
  const issuerChanging = issuerReconnect || Boolean(issuerAttempt && issuerConnection)
  const mastodonAutomatic = authorization?.completion === 'automatic'
  const accountConnected = !authLoading && !authLoadError && Boolean(
    nativeAppleNewsEditorialCache ? appleNewsEditorialCacheStatus === 'connected'
      : nativeAppleNewsFollowingCache ? appleNewsFollowingCacheStatus === 'connected' : nativeLizhi ? lizhiAccount
        : nativeDouban ? doubanAccount : nativeAppleNewsCache ? appleNewsCacheStatus === 'connected'
          : nativeBeReal ? beRealAccount : nativeYangshipin ? yangshipinAccount
            : nativeAppleNews ? appleNewsStatus === 'connected' : nativeMaimai ? maimaiAccount : source?.mailbox ? mailboxAccount
              : source?.issuer ? issuerConnection && !issuerScopeMissing : isMastodon ? connection : undefined,
  )
  const hostInput = flow && source?.inputFlows?.includes(flow) ? (source.inputByFlow?.[flow] ?? source.input) : undefined
  const desktopAutoFlow = Boolean((!selectedMailboxFlow || scholarGmail) && flow && desktopSource?.autoFlows?.includes(flow))
  const desktopInput = flow && (desktopSource?.inputFlows?.[flow] ?? (desktopNeedsInstance ? 'site' : undefined))
  const optionalDesktopInput = flow !== undefined && desktopSource?.optionalInputFlows?.includes(flow) === true
  const desktopViews = flow && desktopSource?.inputChoices?.[flow]
  const defaultDesktopView = desktopViews?.[0]
  const desktopView = desktopViews?.find(choice => choice === input) ?? defaultDesktopView
  const explicitDefaultSubscription = source?.name === 'WhatsApp Channels' && flow === 'F2'
    && defaultDesktopView === 'followedUpdates' && !subscriptions.some(item =>
    item.source === selected && item.flow === flow && item.resource === undefined)
    && subscriptions.some(item => item.source === selected && item.flow === flow && item.resource === defaultDesktopView)
  const desktopViewResource = desktopView !== defaultDesktopView || explicitDefaultSubscription ? desktopView : undefined
  const kugouViews = source?.issuer === 'kugou' && flow === 'F6'
  const roboflowSubscription = source?.issuer === 'roboflow' && flow === 'F2'
  const kofiCreator = source?.name === 'Ko-fi' && flow === 'F5'
  const kofiMember = kofiCreator && input.startsWith('member:')
  const displayedInput = kofiMember ? input.slice('member:'.length) : input
  const selectedResource = scholarGmail ? 'gmail' : scholarF2 && input === 'gmx' ? '' : displayedInput.trim() ? input.trim() : ''
  const resource = scholarF2 || hostInput ? selectedResource
    : desktopAutoFlow ? desktopViewResource ?? (desktopInput ? (desktopNeedsInstance ? desktopInstance ?? '' : selectedResource) : '') : ''
  const subscriptionResource = savedSelection ? savedSelection.resource : resource || undefined
  const subscription = subscriptions.find(item => item.source === selected && item.flow === flow && item.resource === subscriptionResource)
  const hostAccess = flow && source && hostFeedAccess(source, flow, selectedResource)
  const hostAutoReady = (hostAccess === 'public' || hostAccess === 'account' && accountConnected)
    && (!hostInput || Boolean(flow && source?.fixedFlows?.includes(flow)) || Boolean(resource))
  const desktopAutoReady = desktopAutoFlow && (!desktopNeedsInstance || Boolean(desktopInstance))
    && (!desktopInput || optionalDesktopInput || Boolean(resource)) &&
    hostAccess !== 'publisher' &&
    (!flow || !desktopSource?.loginFlows?.includes(flow) || desktopStatus === 'saved-session') &&
    (hostAccess !== 'account' || source?.issuer !== 'discord' && !kugouViews && !roboflowSubscription
      || roboflowSubscription && !accountConnected && resource.startsWith('https://universe.roboflow.com/')
        && desktopSource?.publicFlows?.includes('F2'))
  const subscriptionRequest = selected && flow
    ? { source: selected, flow, ...(subscriptionResource !== undefined && { resource: subscriptionResource }), enabled: true } : undefined
  const routeFor = (currentSource: FeedSource, currentFlow: FeedFlow) => {
    const candidateInput = currentFlow === flow ? selectedResource : scholarAlertsAvailable && currentFlow === 'F2' ? 'gmail' : ''
    const connectionMatches = currentFlow === flow && Boolean(desktopInstanceFlows?.includes(currentFlow)) === desktopNeedsInstance
      && (currentSource.name !== 'Google Scholar' || (candidateInput === 'gmail') === scholarGmail)
    return feedRoute({ source: currentSource, desktop: desktopSource, flow: currentFlow, input: candidateInput,
      hostConnected: currentSource.nativeAppleNewsEditorialCacheFlows?.includes(currentFlow) ? appleNewsEditorialCacheStatus === 'connected'
        : currentSource.nativeAppleNewsFollowingCacheFlows?.includes(currentFlow) ? appleNewsFollowingCacheStatus === 'connected'
          : currentSource.nativeAppleNewsCacheFlows?.includes(currentFlow) ? appleNewsCacheStatus === 'connected'
            : currentSource.nativeAccount === 'apple-news-local' && currentFlow === 'F6' ? appleNewsStatus === 'connected' : accountConnected,
      desktopConnection: connectionMatches ? desktopStatus : undefined })
  }
  const route = source && flow ? routeFor(source, flow) : undefined
  const savedResourceUnsupported = savedSelection?.resource !== undefined
    && (route?.route === 'host' && !hostInput || route?.route === 'desktop' && !desktopInput && !desktopViews)
  const canStartCollection = !savedResourceUnsupported && subscriptionResource === (resource || undefined)
    && (hostAutoReady || desktopAutoReady)
  const feedViews = kugouViews ? ['favorites', 'history'] as const : desktopViews && (route?.route === 'desktop'
    || route?.route === 'unavailable' && route.reason === 'connectDesktop') ? desktopViews : undefined
  const feedView = kugouViews ? (input === 'history' ? 'history' : 'favorites') : desktopView
  const unavailableReason = flow && source?.unavailableReasons?.[flow]
  const nativeFlows = source?.nativeSearchFlows
  const nativeFlow = flow && nativeFlows?.includes(flow) ? flow : nativeFlows?.find(item => !source?.nativeSearchInputByFlow?.[item])
  const nativeHostSearch = source?.capabilities?.nativeSearch && (!nativeFlows || nativeFlow) ? searchItems : undefined
  const nativeSearchFlow = nativeHostSearch ? nativeFlow : desktopSource?.nativeSearchFlow
  const nativeInput = nativeHostSearch && nativeFlow ? source?.nativeSearchInputByFlow?.[nativeFlow] : undefined
  const nextdoorAuthorInput = source?.name === 'Nextdoor' && flow === 'F5' && source.available.includes(flow) ? hostInput : undefined
  const memberCreatorInput = kofiCreator || source?.name === 'Patreon' && flow === 'F5' ? hostInput : undefined
  const dualIssuerInput = source?.issuer === 'wordpress' || source?.issuer === 'eventbrite' || source?.issuer === 'discord'
    || source?.issuer === 'feishu' || roboflowSubscription ? hostInput : undefined
  const selectedInput = (route?.route !== 'unavailable' ? route?.input : nextdoorAuthorInput ?? memberCreatorInput ?? dualIssuerInput)
    ?? nativeInput ?? (desktopNeedsInstance ? 'site' : undefined)
  const inputLabel = source && selectedInput && !scholarMailboxChoice ? feedInputKey(source, flow, selectedInput, kofiMember) : undefined
  const hostAuthRequired = isMastodon ? 'authRequired' : mailboxProvider ? 'mailboxAuthRequired' : 'issuerAuthRequired'
  const desktopReadBlocked = route?.route === 'desktop' && (desktopPending === source?.id || desktopNeedsInstance && !desktopInstance)
  const readFailed = result?.value.status === 'failed'
  const mailboxExpired = readFailed && result.route === 'host' && selectedMailboxFlow && mailboxStatus?.kind === 'ready' && !mailboxAccount
  const localUnavailable = unavailableReason === 'local-source-unavailable'
  const localReadUnavailable = selectedLocalMessages && result?.value.status === 'unavailable'

  function chooseFlow(next: FeedFlow) {
    const usesInstance = (item: FeedFlow) => desktopInstanceFlows?.includes(item) || source?.nativeSearchInputByFlow?.[item] === 'site'
    if (next !== flow) {
      setSavedSelection(undefined)
      if (!(flow && usesInstance(flow) && usesInstance(next))) setInput('')
    }
    setFlow(next)
    setDetailSection('read')
    setDesktopError(error => error === 'catalog' ? error : undefined)
    clearRead()
  }

  function readFlow() {
    if (!source || !flow || !route || route.route === 'unavailable' || savedResourceUnsupported
      || route.route === 'desktop' && desktopPending === source.id) return
    const resource = selectedResource
    const usingDesktopInstance = route.route === 'desktop' && desktopNeedsInstance
    if (usingDesktopInstance ? !desktopInstance : route.needsInput && !resource) return
    const generation = ++readGeneration.current
    const via = route.route
    setReading(true)
    const desktopResource = savedSelection ? savedSelection.resource : usingDesktopInstance ? desktopInstance
      : desktopInput ? optionalDesktopInput && !resource ? undefined : resource : desktopViewResource
    const hostResource = savedSelection ? savedSelection.resource : resource || undefined
    const query = via === 'desktop' && desktop
      ? desktop.read(source.id, flow, desktopResource)
      : hostResource !== undefined && hostInput ? readInput(source.id, flow, hostResource) : read(source.id, flow)
    const complete = (value: DesktopFeedReadResult) => {
      if (readGeneration.current !== generation) return
      setResult({ route: via, value })
      if (value.status === 'auth-required') {
        setDesktopAccount({ source: source.id, resource: desktopConnectionResource, flow, status: 'signed-out' })
        if (via === 'desktop') setDesktopEvidence(items => items.map(item => item.source === source.id && item.resource === desktopConnectionResource
          ? { ...item, status: 'signed-out' } : item))
        clearSavedItems()
      } else if (via === 'host' && value.status !== 'ok' && (nativeAppleNews || nativeAppleNewsCache || nativeAppleNewsEditorialCache || nativeAppleNewsFollowingCache
        || nativeLizhi || nativeDouban || nativeBeReal || nativeYangshipin || selectedMailboxFlow || selectedLocalMessages || feishuWorkspace || source.issuer === 'kugou')) {
        if (selectedMailboxFlow) setMailboxReload(value => value + 1)
        if (nativeAppleNews || nativeAppleNewsCache || nativeAppleNewsEditorialCache || nativeAppleNewsFollowingCache
          || nativeLizhi || nativeDouban || nativeBeReal || nativeYangshipin || feishuWorkspace || source.issuer === 'kugou') setAccountReload(value => value + 1)
        clearSavedItems()
      }
    }
    void query.then(complete, () => { complete({ status: 'failed' }) })
      .finally(() => { if (readGeneration.current === generation) setReading(false) })
  }
  const publicSources = useMemo(() => {
    const ids = new Set(desktopSources.filter(item => item.publicFlows?.length).map(item => item.id))
    for (const item of sources) {
      if (item.available.some(flow => !(item.localWechatSetup && flow === 'F5') && hostFeedAccess(item, flow, '') === 'public')) {
        ids.add(item.id)
      }
    }
    return ids
  }, [sources, desktopSources])
  function catalogConnection(item: FeedSource): CatalogConnection {
    const native = item.nativeAccount
    const method = native === 'maimai' ? 'maimai' : native === 'bereal' ? 'beReal' : native === 'yangshipin' ? 'yangshipin'
      : native === 'douban' ? 'douban' : native === 'lizhi' ? 'lizhi' : native === 'apple-news-local' ? 'appleNews'
        : item.mailbox ? undefined : item.issuer ? 'issuer' : item.mastodon ? 'mastodon' : undefined
    if (method && accountLoading[method]) return 'checking'
    if (method && accountLoadError[method]) return 'unknown'
    if (method) {
      const connected = method === 'maimai' ? maimaiAccount : method === 'beReal' ? beRealAccount
        : method === 'yangshipin' ? yangshipinAccount : method === 'douban' ? doubanAccount
          : method === 'lizhi' ? lizhiAccount : method === 'appleNews' ? appleNewsStatus === 'connected'
            || appleNewsCacheStatus === 'connected' || appleNewsFollowingCacheStatus === 'connected'
            || appleNewsEditorialCacheStatus === 'connected'
            : method === 'issuer' ? issuers.some(account => account.provider === item.issuer) : connection
      return connected ? 'connected' : 'disconnected'
    }
    if (item.mailbox) {
      const provider = mailboxProviderOf(item)
      const state = provider && mailboxStates[provider]
      return state && state.kind === 'ready' ? state.account ? 'connected' : 'disconnected' : 'unknown'
    }
    const browser = desktopSources.find(candidate => candidate.id === item.id)
    const checked = desktopEvidence.filter(entry => entry.source === item.id)
    if (checked.some(entry => entry.status === 'saved-session')) return 'saved-session'
    if (checked.some(entry => entry.status === 'signing-in')) return 'checking'
    if (checked.length && checked.every(entry => entry.status === 'signed-out')) return 'disconnected'
    if (browser?.loginFlows?.length || item.accountFlows?.length || item.localWechatSetup) return 'unknown'
    return publicSources.has(item.id) ? 'public' : 'unknown'
  }
  const catalogConnections = Object.fromEntries(sources.map(item => [item.id, catalogConnection(item)]))
  const selectedConnectionKey: FeedKey = !flow ? 'sourceChooseFlow' : authLoading ? 'catalogChecking'
    : accountConnected ? 'catalogConnected' : desktopStatus === 'saved-session' ? 'sourceConnection'
      : route && route.route !== 'unavailable' && hostAccess === 'public' ? 'catalogPublic' : 'sourceConnection'
  const selectedConnectionHelp: FeedKey = !flow ? 'sourceChooseFlowHelp' : accountConnected ? 'sourceConnectedHelp'
    : desktopStatus === 'saved-session' ? 'sourceBrowserHelp'
      : selectedConnectionKey === 'catalogPublic' ? 'sourcePublicHelp' : 'sourceConnectionHelp'
  return <div className={css.page} data-feed-page="">
    {subscriptionError && <ErrorBar>
      {t('subscriptionError')} {listSubscriptions && <Button size="sm" variant="secondary" onClick={() => { setSubscriptionReload(value => value + 1) }}>{t('retry')}</Button>}
    </ErrorBar>}
    {desktopError && (desktopError === 'catalog' || desktopError === selected) &&
      <ErrorBar>{t(desktopError !== 'catalog' && canVerifyPublic ? 'desktopPublicVerificationError' : 'desktopError')}</ErrorBar>}
    {catalogState === 'loading' && <div role="status" aria-label={t('loading')} className={css.catalogSkeleton}>
      {Array.from({ length: 6 }, (_, index) => <div key={index} />)}
    </div>}
    {catalogState === 'error' && <ErrorState title={t('catalogErrorTitle')} desc={t('error')} retryLabel={t('retry')}
      onRetry={() => { setReload(value => value + 1) }} />}
    {catalogState === 'ready' && sources.length === 0 && <EmptyState illustration="signals" title={t('empty')} body={t('catalogEmptyBody')} />}
    <div className={css.columns}>
      <div hidden={Boolean(source)} className={css.catalogContainer}>
        {catalogState === 'ready' && !source && (
          <FeedDiscoveryBar
            sources={sources}
            subscriptions={subscriptions}
            searchItems={searchItems}
            desktop={desktop}
            readItem={readItem}
            askAgent={askAgent}
            read={read}
            readInput={readInput}
            upsertSubscription={upsertSubscription}
            resetSignal={catalogResetCount}
            onQueryChange={setSyncedQuery}
            onSubscriptionsChanged={() => { setSubscriptionReload(value => value + 1) }}
            t={t}
          />
        )}
        {catalogState === 'ready' && sources.length > 0 && <FeedSourceCatalog sources={sources} publicSources={publicSources} connections={catalogConnections} connectionScopes={Object.fromEntries(sources.map(item => [item.id,
          [...new Set(desktopEvidence.filter(entry => entry.source === item.id && entry.status === 'saved-session')
            .flatMap(entry => entry.flow ? [t(entry.flow)] : []))].join(', ')]))}
        externalQuery={syncedQuery} onResetExternalQuery={() => { setSyncedQuery(''); setCatalogResetCount(value => value + 1) }} active={!source} onSelect={chooseSource} t={t} />}
        {!searchItems && desktop?.search && <Button size="sm" variant="ghost" className={css.savedSearchLink} onClick={() => { savedSearchRef.current?.scrollIntoView() }}>{t('sourceSavedSearch')}</Button>}
      </div>
      {subscriptions.length > 0 && <div className={css.actions}>{subscriptions.map((item) => {
        const name = sources.find(value => value.id === item.source)?.name ?? item.source
        const scholarAlerts = name === 'Google Scholar' && item.flow === 'F2'
        const resource = scholarAlerts ? item.resource ?? 'gmx' : item.resource
        return <Button size="sm" key={JSON.stringify([item.source, item.flow, item.resource ?? ''])} variant="secondary" onClick={() => {
          chooseSource(item.source, item.flow, resource, { resource: item.resource })
        }}>{name} · {t(item.flow)} {scholarAlerts ? t(resource === 'gmail' ? 'scholarGmail' : 'scholarGmx') : resource}</Button>
      })}</div>}

      <section className={css.reader} hidden={!source && !subscription}>
        {source && <>
          <header className={css.detailHead}>
            <Button size="sm" variant="ghost" className={css.back} onClick={() => {
              activeSource.current = undefined; setSelected(undefined); setFlow(undefined); clearRead()
            }}><IconChevronLeftOutlineRegular size={16} />{t('sourceBack')}</Button>
            <div className={css.hero}><FeedSourceMark source={source} large />
              <div><h1>{source.name}</h1><div className={css.sourceDescription}>
                <span className={css.detailCategory}>{source.category.replace(/^\d+\s*/, '')}</span><p>{t('sourceIntro')}</p>
              </div></div>
            </div>
          </header>
          <div className={css.connectionPanel}>
            <div className={css.connectionSummary}>
              <span className={css.connectionSymbol} data-connected={accountConnected}>
                {accountConnected ? <IconCheckCircleOutlineRegular size={24} /> : <IconLinkOutlineRegular size={24} />}
              </span>
              <div><h2>{canConnectDesktop && desktopStatus ? <span role="status">{t(desktopStatus === 'saved-session' ? 'savedSession'
                : desktopStatus === 'signing-in' ? 'signingIn' : desktopStatus === 'signed-out' ? 'signedOut' : 'signInUnverified')}</span>
                : t(selectedConnectionKey)}</h2><p>{t(selectedConnectionHelp)}</p></div>
            </div>
            {source.localWechatSetup && discoverWechatFeedAccounts && enableWechatFeedProvider && connectWechatFeedAccount &&
            <WechatFeedConnect key={source.id} discover={discoverWechatFeedAccounts} enable={enableWechatFeedProvider}
              connect={connectWechatFeedAccount} t={t} onChanged={() => {
                accountChanged(); setReload(value => value + 1)
              }} />}
            {nativeAppleNewsEditorialCache && connectAppleNewsEditorialCache && disconnectAppleNewsEditorialCache &&
            <AppleNewsLocalConnect purpose="cached-editorial" status={appleNewsEditorialCacheStatus} disabled={authBusy}
              connect={connectAppleNewsEditorialCache} disconnect={disconnectAppleNewsEditorialCache} t={t} onUncertain={() => {
                appleNewsEditorialCacheVersion.current++; setAppleNewsEditorialCacheStatus(undefined)
                accountChanged(); setAccountReload(value => value + 1)
              }} onChange={(value) => {
                appleNewsEditorialCacheVersion.current++; setAppleNewsEditorialCacheStatus(value); accountChanged()
              }} />}
            {nativeAppleNewsFollowingCache && connectAppleNewsFollowingCache && disconnectAppleNewsFollowingCache &&
            <AppleNewsLocalConnect purpose="cached-following" status={appleNewsFollowingCacheStatus} disabled={authBusy}
              connect={connectAppleNewsFollowingCache} disconnect={disconnectAppleNewsFollowingCache} t={t} onUncertain={() => {
                appleNewsFollowingCacheVersion.current++; setAppleNewsFollowingCacheStatus(undefined)
                accountChanged(); setAccountReload(value => value + 1)
              }} onChange={(value) => {
                appleNewsFollowingCacheVersion.current++; setAppleNewsFollowingCacheStatus(value); accountChanged()
              }} />}
            {nativeAppleNewsCache && connectAppleNewsCache && disconnectAppleNewsCache &&
            <AppleNewsLocalConnect purpose="cached-channel" status={appleNewsCacheStatus} disabled={authBusy}
              connect={connectAppleNewsCache} disconnect={disconnectAppleNewsCache} t={t} onUncertain={() => {
                appleNewsCacheVersion.current++; setAppleNewsCacheStatus(undefined); accountChanged(); setAccountReload(value => value + 1)
              }} onChange={(value) => {
                appleNewsCacheVersion.current++; setAppleNewsCacheStatus(value); accountChanged()
              }} />}
            {nativeBeReal && beginBeRealNative && completeBeRealNativeChallenge && finishBeRealNative
            && cancelBeRealNative && disconnectBeRealNative &&
            <BeRealNativeLogin key={source.id} connection={beRealAccount} begin={beginBeRealNative}
              completeWidget={completeBeRealNativeChallenge}
              finish={finishBeRealNative} cancel={cancelBeRealNative} disconnect={disconnectBeRealNative} t={t} onUncertain={() => {
                beRealVersion.current++; setBeRealAccount(null); accountChanged(); setAccountReload(value => value + 1)
              }} onConnected={(value) => {
                beRealVersion.current++; setBeRealAccount(value); accountChanged()
              }} />}
            {nativeLizhi && connectLizhiNative && disconnectLizhiNative &&
            <LizhiNativeLogin key={source.id} connection={lizhiAccount} connect={connectLizhiNative}
              disconnect={disconnectLizhiNative} t={t} onUncertain={() => {
                lizhiVersion.current++; setLizhiAccount(null); accountChanged(); setAccountReload(value => value + 1)
              }} onConnected={(value) => {
                lizhiVersion.current++; setLizhiAccount(value); accountChanged()
              }} />}
            {nativeDouban && connectDoubanNative && disconnectDoubanNative &&
            <DoubanNativeLogin key={source.id} connection={doubanAccount} connect={connectDoubanNative}
              disconnect={disconnectDoubanNative} t={t} onUncertain={() => {
                doubanVersion.current++; setDoubanAccount(null); accountChanged(); setAccountReload(value => value + 1)
              }} onConnected={(value) => {
                doubanVersion.current++; setDoubanAccount(value); accountChanged()
              }} />}
            {nativeYangshipin && beginYangshipinNative && answerYangshipinNativeChallenge && finishYangshipinNative
            && cancelYangshipinNative && disconnectYangshipinNative &&
            <YangshipinNativeLogin key={source.id} connection={yangshipinAccount} begin={beginYangshipinNative}
              answer={answerYangshipinNativeChallenge} finish={finishYangshipinNative} cancel={cancelYangshipinNative}
              disconnect={disconnectYangshipinNative} t={t} onUncertain={() => {
                yangshipinVersion.current++; setYangshipinAccount(null); accountChanged(); setAccountReload(value => value + 1)
              }} onConnected={(value) => {
                yangshipinVersion.current++; setYangshipinAccount(value); accountChanged()
              }} />}
            {nativeAppleNews && connectAppleNewsLocal && disconnectAppleNewsLocal &&
            <AppleNewsLocalConnect key={source.id} status={appleNewsStatus} disabled={authBusy}
              connect={connectAppleNewsLocal} disconnect={disconnectAppleNewsLocal} t={t} onUncertain={() => {
                appleNewsVersion.current++; setAppleNewsStatus(undefined); accountChanged(); setAccountReload(value => value + 1)
              }} onChange={(value) => {
                appleNewsVersion.current++; setAppleNewsStatus(value); accountChanged()
              }} />}
            {nativeMaimai && beginMaimaiNative && answerMaimaiNativeChallenge && finishMaimaiNative
            && disconnectMaimaiNative && cancelMaimaiNative && completeMaimaiNativeWidget &&
            <MaimaiNativeLogin key={source.id} connection={maimaiAccount} begin={beginMaimaiNative} answer={answerMaimaiNativeChallenge}
              finish={finishMaimaiNative} disconnect={disconnectMaimaiNative} cancel={cancelMaimaiNative}
              completeWidget={completeMaimaiNativeWidget} t={t} onConnected={(value) => {
                maimaiVersion.current++; setMaimaiAccount(value); accountChanged()
              }} />}
            {source.issuer && !nativeLizhi && !nativeDouban && !nativeMaimai && !nativeBeReal && !nativeYangshipin
            && (source.name !== 'Nextdoor' || flow === 'F5') && beginIssuer && finishIssuer && disconnectIssuer && <div>
              {issuerConnection && <div className={css.actions}>
                <p>{t('connected')} {issuerConnection.account}</p>
                <Button size="sm" variant="ghost" disabled={authBusy || Boolean(issuerAttempt)} onClick={() => {
                  updateAuth('issuerAuthError', () => issuerMode ? disconnectIssuer(issuerConnection.provider, issuerMode) : disconnectIssuer(issuerConnection.provider), (ok) => {
                    if (ok) {
                      setIssuers(items => items.filter(item => item.provider !== issuerConnection.provider
                        || item.mode !== issuerConnection.mode))
                      accountChanged()
                    }
                    else reportAuthError('issuerAuthError')
                  })
                }}>{t('disconnect')}</Button>
                <Button size="sm" variant="secondary" disabled={authBusy} onClick={() => {
                  setIssuerReconnect(!issuerChanging); setIssuerAuthorization(null); setAuthError(undefined)
                }}>
                  {t(issuerChanging ? 'cancelReconnect' : 'reconnect')}
                </Button>
              </div>}
              {issuerScopeMissing && <p role="alert">{t('feishuWorkspaceScopeMissing')}</p>}
              {(!issuerConnection || issuerChanging) && <>
                {source.issuer === 'feishu' && <p>{t(feishuWorkspace ? issuerAttempt?.stage === 'consent' ? 'feishuWorkspaceConsent'
                  : 'feishuWorkspaceRegistration' : 'feishuConnectLocal')}</p>}
                {!issuerAttempt && source.issuerSites && <div className={css.actions}>
                  <p>{t('site')}</p>
                  {source.issuerSites.map(site => <Button size="sm" key={site} variant="secondary" disabled={authBusy} onClick={() => {
                    const provider = source.issuer
                    if (!provider) return
                    updateAuth('issuerAuthError', () => beginIssuer(provider, site, issuerReconnect), (value) => {
                      applyAccount(value, (attempt) => { setIssuerAuthorization({ source: source.id, attempt }) })
                    })
                  }}>{new URL(site).hostname}</Button>)}
                </div>}
                {!issuerAttempt && !source.issuerSites && <form className={css.form} onSubmit={(event) => {
                  event.preventDefault()
                  if (!source.issuer) return
                  const provider = source.issuer
                  setIssuerAuthorization(null)
                  updateAuth('issuerAuthError', () => beginIssuer(provider, source.issuerHint === 'handle' ? issuerHandle.trim() : issuerMode, issuerReconnect), (value) => {
                    applyAccount(value, (attempt) => { setIssuerAuthorization({ source: source.id, attempt }) })
                  })
                }}>
                  {source.issuerHint === 'handle' && <label className={css.field}>{t('issuerHandle')}
                    <Input value={issuerHandle} autoComplete="username" onChange={(event) => { setIssuerHandle(event.currentTarget.value) }} />
                  </label>}
                  <Button size="sm" type="submit" variant="secondary" disabled={authBusy || (source.issuerHint === 'handle' && !issuerHandle.trim())}>{t(issuerReconnect ? 'reauthorize' : source.issuer === 'aliexpress' ? 'connectSeller' : 'connect')}</Button>
                </form>}
                {issuerAttempt && <FeedAuthorizationLink
                  key={`${source.id}:${issuerAttempt.state}:${issuerAttempt.stage ?? ''}`}
                  url={issuerAttempt.url}
                  {...(issuerAttempt.qrImage && { qrImage: issuerAttempt.qrImage })}
                  expiresAt={issuerAttempt.expiresAt}
                  finish={async () => {
                    const result = await finishIssuer(issuerAttempt.state)
                    if (!result.ok && result.code === 'pending' && result.authorization) {
                      const next = result.authorization
                      setIssuerAuthorization(current => current?.source === source.id && current.attempt.url === issuerAttempt.url
                        ? { source: source.id, attempt: next } : current)
                    }
                    return result
                  }}
                  onConnected={commitIssuer}
                  onFailure={(reason) => { setIssuerAuthorization(null); reportAuthError(accountFailureCopy[reason]) }}
                  onClose={() => { setIssuerAuthorization(null); setAuthError(undefined) }}
                  t={t}
                />}
              </>}
            </div>}
            {isMastodon && <div>
              {connection && <div className={css.actions}>
                <p>{t('connected')} {connection.origin} · {connection.accountId}</p>
                <Button size="sm" variant="ghost" disabled={authBusy || Boolean(authorization)} onClick={() => { updateAuth('authError', disconnectMastodon, (ok) => {
                  if (ok) { setConnection(null); accountChanged() } else reportAuthError('authError')
                }) }}>{t('disconnect')}</Button>
                <Button size="sm" variant="secondary" disabled={authBusy} onClick={() => {
                  if (!mastodonReconnect) setSite(connection.origin)
                  setMastodonReconnect(value => !value)
                  setAuthorization(null)
                  setCode('')
                  setAuthError(undefined)
                }}>{t(mastodonReconnect ? 'cancelReconnect' : 'reconnect')}</Button>
              </div>}
              {(!connection || mastodonReconnect) && <>
                {!authorization && <form className={css.form} onSubmit={(event) => {
                  event.preventDefault()
                  setAuthorization(null)
                  setCode('')
                  updateAuth('authError', () => beginMastodon(site.trim(), mastodonReconnect), (value) => { setAuthorization(value); if (!value) reportAuthError('authError') })
                }}>
                  <label className={css.field}>{t('mastodonSite')}<Input type="url" value={site} onChange={(event) => { setSite(event.currentTarget.value) }} /></label>
                  <Button size="sm" type="submit" variant="secondary" disabled={authBusy || !site.trim()}>{t(mastodonReconnect ? 'reauthorize' : 'connect')}</Button>
                </form>}
                {authorization && mastodonAutomatic && <FeedAuthorizationLink
                  key={`${source.id}:${authorization.id}`}
                  url={authorization.url}
                  expiresAt={authorization.expiresAt}
                  finish={() => finishMastodonResult(authorization.id)}
                  onConnected={commitMastodon}
                  onFailure={(reason) => { setAuthorization(null); reportAuthError(accountFailureCopy[reason]) }}
                  onClose={() => { setAuthorization(null); setAuthError(undefined) }}
                  t={t}
                />}
                {authorization && !mastodonAutomatic && <form className={css.form} onSubmit={(event) => {
                  event.preventDefault()
                  const authorizationCode = code.trim()
                  setCode('')
                  updateAuth('authError', () => finishMastodon(authorization.id, authorizationCode), (value) => {
                    if (value) commitMastodon(value)
                    else reportAuthError('authError')
                  })
                }}>
                  <a href={webLink(authorization.url)} target="_blank" rel="noreferrer" data-external-link>{t('authorize')}</a>
                  <label className={css.field}>{t('authorizationCode')}
                    <Input type="password" autoComplete="off" value={code} onChange={(event) => { setCode(event.currentTarget.value) }} />
                  </label>
                  <Button size="sm" type="submit" variant="secondary" disabled={authBusy || !code.trim()}>{t('finish')}</Button>
                  <Button size="sm" variant="ghost" disabled={authBusy} onClick={() => { setAuthorization(null); setCode(''); setAuthError(undefined) }}>{t('closeAuthorization')}</Button>
                </form>}
              </>}
            </div>}
            {scholarMailboxChoice && <div className={css.views} role="group" aria-label={t('feedView')}>
              <Button size="sm" type="button" variant={scholarGmail ? 'secondary' : 'ghost'} aria-pressed={scholarGmail} disabled={reading}
                onClick={() => { editResource('gmail') }}>{t('scholarGmail')}</Button>
              {mailboxTarget === 'gmx' && source.accountFlows?.includes('F2') &&
              <Button size="sm" type="button" variant={!scholarGmail ? 'secondary' : 'ghost'} aria-pressed={!scholarGmail} disabled={reading}
                onClick={() => { editResource('gmx') }}>{t('scholarGmx')}</Button>}
            </div>}
            {mailboxProvider && !scholarGmail && connectMailbox && disconnectMailbox && <div>
              {authLoading && <p role="status">{t('mailboxChecking')}</p>}
              {mailboxAccount ? <div className={css.actions}>
                <p>{t('connected')} {mailboxAccount}</p>
                <Button size="sm" variant="ghost" disabled={authBusy} onClick={() => { updateAuth('mailboxAuthError', () => mailboxTarget ? disconnectMailbox(mailboxTarget) : disconnectMailbox(), (ok) => {
                  if (ok) commitMailbox(mailboxProvider)
                  else reportAuthError('mailboxAuthError')
                }) }}>{t('disconnect')}</Button>
              </div> : <form className={css.form} onSubmit={(event) => {
                event.preventDefault()
                const password = mailboxPassword
                setMailboxPassword('')
                const address = mailboxAddress.trim()
                const connect = () => mailboxTarget ? connectMailbox(address, password, mailboxTarget) : connectMailbox(address, password)
                updateAuth('mailboxAuthError', connect, (value) => {
                  if (value.ok) commitMailbox(mailboxProvider, value.value.account)
                  else reportAuthError(value.code === 'denied' ? 'mailboxDenied' : accountFailureCopy[value.code])
                })
              }}>
                <p>{t(mailboxHelp[mailboxProvider] ?? 'mailboxAppPasswordHelp')}</p>
                <label className={css.field}>{t('mailboxAddress')}
                  <Input type="email" autoComplete="username" value={mailboxAddress} onChange={(event) => { setMailboxAddress(event.currentTarget.value) }} />
                </label>
                <label className={css.field}>{t('mailboxPassword')}
                  <Input type="password" autoComplete="new-password" value={mailboxPassword}
                    onChange={(event) => { setMailboxPassword(event.currentTarget.value) }} />
                </label>
                <Button size="sm" type="submit" variant="secondary" disabled={authBusy || !mailboxAddress.trim() || !mailboxPassword}>{t('connect')}</Button>
              </form>}
            </div>}
            {platformConnection && disconnectPlatformAccount && <div className={css.actions}>
              <p>{t('legacyPlatformCredentials')} {platformConnection.account}</p>
              <Button size="sm" variant="secondary" disabled={authPending} onClick={() => {
                updateAuth('legacyPlatformRemovalFailed', () => disconnectPlatformAccount(source.id), (ok) => {
                  if (ok) setPlatformAccounts(items => items.filter(item => item.source !== source.id))
                  else reportAuthError('legacyPlatformRemovalFailed')
                })
              }}>{t('removeLegacyPlatformCredentials')}</Button>
            </div>}
            {canConnectDesktop && desktop && (!scholarMailboxChoice || scholarGmail) && <>
              <div className={css.desktopConnectionActions}>
                <Button size="sm" variant="secondary" disabled={desktopPending === source.id || desktopNeedsInstance && !desktopInstance}
                  onClick={() => {
                    desktopAction(source.id, () => flow ? desktop.open(source.id, desktopConnectionResource, undefined, flow)
                      : desktopConnectionResource ? desktop.open(source.id, desktopConnectionResource) : desktop.open(source.id))
                  }}>
                  {t(scholarGmail ? 'scholarGmailLogin' : desktopStatus === 'saved-session' ? 'desktopReconnect' : 'desktopLogin')}
                </Button>
                {desktopStatus !== 'signed-out' && (!desktopNeedsInstance || desktopInstance) &&
              <Button size="sm" variant="secondary" disabled={desktopPending === source.id} onClick={() => {
                const disconnect = () => desktopConnectionResource
                  ? desktop.disconnect(source.id, desktopConnectionResource) : desktop.disconnect(source.id)
                desktopAction(source.id, disconnect, 'disconnect')
              }}>{t('desktopLogout')}</Button>}
              </div>
              {scholarGmail && <p>{t('scholarGmailScope')}</p>}
              {desktopNeedsInstance && !desktopInstance && <p>{t('desktopInstanceRequired')}</p>}
            </>}
            {needsPublicVerification && desktop && <div className={css.actions}>
              <Button size="sm" variant="secondary" disabled={desktopPending === source.id}
                onClick={() => { desktopAction(source.id, () => desktop.open(source.id, undefined, 'public-verification'), 'public-verification') }}>
                {t('desktopVerifyPublic')}
              </Button>
              <ErrorBar>{t('desktopPublicVerificationHint')}</ErrorBar>
            </div>}
            {authError && authError.source === selected && <ErrorBar>{t(authError.message)}</ErrorBar>}
            {(authLoadError || accountLoadError.platform) && <ErrorBar>
              {t('accountLoadError')} <Button size="sm" variant="secondary" disabled={authPending} onClick={() => { setAccountReload(value => value + 1) }}>{t('retry')}</Button>
            </ErrorBar>}
          </div>
          <h2 className={css.sectionTitle}>{t('sourceCapabilities')}</h2>
          <div className={css.flows} role="group" aria-label={t('flow')}>
            {allFlows.map((item) => {
              const FlowIcon = flowIcons[item]
              const declared = source.flows.includes(item) || desktopSource?.flows.includes(item)
              const choice = routeFor(source, item)
              const status = !declared ? 'unavailableLabel' : choice.route === 'unavailable'
                ? choice.reason === 'unavailable' ? 'unavailableLabel' : choice.reason === 'signingIn' ? 'signingIn' : 'authRequiredLabel'
                : choice.needsInput && !(flow === item && (desktopNeedsInstance ? desktopInstance : selectedResource)) ? 'resourceRequiredLabel'
                  : choice.needsVerification ? 'signInUnverified' : 'available'
              return <Button className={css.flowCard} key={item} variant="ghost" disabled={!declared}
                aria-label={`${t(item)} · ${t(status)}`}
                aria-pressed={flow === item} onClick={() => { chooseFlow(item) }}>
                <span className={css.flowIcon}><FlowIcon size={18} /></span>
                <span className={css.flowContent}>
                  <span className={css.flowHeading}><span className={css.flowName}>{t(item)}</span>
                    <span className={css.flowState} data-state={status}>{t(status)}</span></span>
                  <span className={css.flowDescription}>{t(flowHelp[item])}</span>
                </span>
              </Button>
            })}
          </div>
          <SegmentedTabs appearance="line" className={css.detailTabs} label={t('sourceSections')} value={detailSection}
            onChange={setDetailSection} items={[
              { value: 'read', label: t('sourceReadTab'), id: `${detailId}-read-tab`, panelId: `${detailId}-read` },
              { value: 'search', label: t('sourceSearchTab'), id: `${detailId}-search-tab`, panelId: `${detailId}-search` },
              { value: 'collect', label: t('sourceCollectSection'), id: `${detailId}-collect-tab`, panelId: `${detailId}-collect` },
              { value: 'about', label: t('sourceAboutTab'), id: `${detailId}-about-tab`, panelId: `${detailId}-about` },
            ]} />
          <section id={`${detailId}-read`} role="tabpanel" aria-labelledby={`${detailId}-read-tab`} hidden={detailSection !== 'read'} className={css.operationPanel}>
            <header className={css.operationHead}>
              <div><h2>{flow ? t(flow) : t('sourceReadSection')}</h2><p className={css.metadata}>{t(flow ? 'sourceReadHint' : 'sourceChooseFlowHelp')}</p></div>
              {route && route.route !== 'unavailable' &&
              <Button size="sm" type="submit" form={`${detailId}-read-form`} className={css.readPrimary} variant="primary"
                disabled={reading || desktopReadBlocked || savedResourceUnsupported || (route.needsInput && !selectedResource)}>
                <IconPlayOutlineRegular size={16} />{t(reading ? 'reading' : 'read')}
              </Button>}
            </header>
            {(localUnavailable || localReadUnavailable) &&
            <ErrorBar>
              {t(localUnavailable ? 'wechatSourceUnavailable' : 'wechatReadUnavailable')}{' '}
              <Button size="sm" variant="secondary" disabled={catalogState === 'loading'} onClick={() => {
                clearRead()
                setReload(value => value + 1)
              }}>{t('retry')}</Button>
            </ErrorBar>}
            {route?.route === 'unavailable' && !localUnavailable && !nativeAppleNews
            && !nativeAppleNewsCache && !nativeAppleNewsFollowingCache && !nativeAppleNewsEditorialCache && <EmptyState compact illustration="locked"
              title={t('flowBlockedTitle')} body={t(route.reason === 'connectHost' ? hostAuthRequired
                : route.reason === 'connectDesktop' ? 'desktopAuthRequired'
                  : route.reason === 'unavailable' && unavailableReason ? unavailableCopy[unavailableReason] : route.reason)} />}
            {(selectedInput || feedViews || route && route.route !== 'unavailable') && <form id={`${detailId}-read-form`} className={css.form} onSubmit={(event) => { event.preventDefault(); readFlow() }}>
              {kofiCreator && (desktopSource?.flows.includes('F5') || kofiMember) && <div className={css.views} role="group" aria-label={t('feedView')}>
                <Button size="sm" type="button" variant={!kofiMember ? 'secondary' : 'ghost'} aria-pressed={!kofiMember} disabled={reading}
                  onClick={() => { editResource(displayedInput) }}>{t('kofiPublicPosts')}</Button>
                <Button size="sm" type="button" variant={kofiMember ? 'secondary' : 'ghost'} aria-pressed={kofiMember} disabled={reading}
                  onClick={() => { editResource('member:' + displayedInput) }}>{t('kofiMemberPosts')}</Button>
              </div>}
              {feedViews && <div className={css.views} role="group" aria-label={t('feedView')}>
                {feedViews.map(view => <Button size="sm" key={view} type="button" variant={view === feedView ? 'secondary' : 'ghost'} aria-pressed={view === feedView}
                  disabled={reading} onClick={() => { editResource(view === feedViews[0] ? '' : view) }}>
                  {t(view)}
                </Button>)}
              </div>}
              {inputLabel && <label className={css.field}>{t(inputLabel)}
                <Input type={selectedInput === 'site' && inputLabel !== 'wordpressReaderSelection' ? 'url' : inputLabel === 'mailboxSender' ? 'email' : 'text'} value={displayedInput}
                  onChange={(event) => {
                    editResource(kofiMember ? 'member:' + event.currentTarget.value : event.currentTarget.value)
                    setDesktopError(error => error === 'catalog' ? error : undefined)
                  }} />
              </label>}
            </form>}
            {result?.value.status === 'auth-required' && route?.route !== 'unavailable' && <p>{t('desktopAuthRequired')}</p>}
            {result?.value.status === 'unavailable' && !selectedLocalMessages && <p>{t('unavailable')}</p>}
            {readFailed && <ErrorBar>{t(nativeAppleNewsEditorialCache ? 'appleNewsEditorialCacheReadFailed'
              : nativeAppleNewsFollowingCache ? 'appleNewsFollowingCacheReadFailed' : mailboxExpired ? 'mailboxExpired'
                : result.route === 'desktop' && desktopView === 'favorites' ? 'favoritesReadFailed' : 'failed')}</ErrorBar>}
            {result?.value.status === 'ok' && (result.value.items.length === 0 ? <EmptyState compact illustration="signals" title={t('noItems')} body={t('noItemsBody')} /> : <ul className={css.items}>
              {result.value.items.map(item => <li key={item.id} className={css.itemRow}><FeedItem item={item} readItem={result.route === 'desktop' ? desktopReadItem : readItem} askAgent={askAgent} t={t} /></li>)}
            </ul>)}
          </section>
          <section id={`${detailId}-search`} role="tabpanel" aria-labelledby={`${detailId}-search-tab`} hidden={detailSection !== 'search'} className={css.operationPanel}>
            <h2>{t('sourceSearchSection')}</h2>
            {searchItems || desktop?.search ? (
              <FeedSearch
                key={`all:${source.id}:${collectionGeneration}`}
                mode="all"
                search={searchItems}
                desktop={desktop}
                readItem={readItem}
                askAgent={askAgent}
                sources={sources}
                selected={source.id}
                flow={flow ?? nativeSearchFlow}
                resource={nativeInput ? input : undefined}
                selectWebSite={source.webSearch === 'site'}
                canSignInDesktop={canConnectDesktop && desktop?.open !== undefined}
                desktopStatus={desktopStatus}
                desktopPending={desktopPending === source.id}
                onDesktopSignIn={canConnectDesktop && desktop ? () => {
                  desktopAction(source.id, () => flow ? desktop.open(source.id, desktopConnectionResource, undefined, flow)
                    : desktopConnectionResource ? desktop.open(source.id, desktopConnectionResource) : desktop.open(source.id))
                } : undefined}
                t={t}
              />
            ) : (
              <p className={css.metadata}>{t('nativeUnsupported')}</p>
            )}
          </section>
          <section id={`${detailId}-about`} role="tabpanel" aria-labelledby={`${detailId}-about-tab`} hidden={detailSection !== 'about'} className={css.operationPanel}>
            <h2>{t('sourceAboutTab')}</h2><p className={css.metadata}>{t('sourceAboutScope')}</p>
            <dl className={css.capabilityList}>
              {([['sourceNativeSearch', source.capabilities?.nativeSearch || desktopSource?.nativeSearch],
                ['sourceNativeRead', source.capabilities?.nativeRead || desktopSource?.nativeDetail],
                ['sourceCollectedRead', source.capabilities?.collectedRead],
                ['sourcePublicArticle', source.capabilities?.publicArticleRead]] as const).map(([key, supported]) =>
                <div key={key}><dt>{t(key)}</dt><dd>{t(supported ? 'sourceSupported' : 'sourceUnsupported')}</dd></div>)}
            </dl>
          </section>
        </>}
        {(source || subscription) && <section id={`${detailId}-collect`} role="tabpanel" aria-labelledby={`${detailId}-collect-tab`} hidden={detailSection !== 'collect'} className={css.operationPanel}>
          <h2>{t('sourceCollectSection')}</h2>
          <p className={css.metadata}>{t(subscription || canStartCollection ? 'sourceCollectionHint' : 'sourceCollectionUnavailable')}</p>
          {(subscription || canStartCollection) && subscriptionRequest && upsertSubscription && removeSubscription &&
          <div className={css.actions}><Button size="sm" variant="secondary" disabled={subscriptionPending} onClick={() => {
            const generation = subscriptionGeneration.current
            setSubscriptionError(false)
            setSubscriptionPending(true)
            const action = subscription ? removeSubscription(subscriptionRequest) : upsertSubscription(subscriptionRequest)
            void action.then(
              () => { if (subscriptionGeneration.current === generation) setSubscriptionReload(value => value + 1) },
              () => { if (subscriptionGeneration.current === generation) setSubscriptionError(true) },
            ).finally(() => { if (subscriptionGeneration.current === generation) setSubscriptionPending(false) })
          }}>{t(subscription ? 'stopCollecting' : 'autoCollect')}</Button></div>}
          {subscription?.lastAttempt && <p className={css.metadata}>
            {t('lastAttempt')} <time dateTime={subscription.lastAttempt}>{formatFeedTime(subscription.lastAttempt, t('localeCode') === 'zh' ? 'zh' : 'en')}</time> · {t(subscription.lastStatus === 'ok' ? 'collectionOk' : 'collectionFailed')}
          </p>}
          {subscription?.snapshot && <>
            <p className={css.metadata}>{t('savedSnapshot')} <time dateTime={subscription.snapshot.fetchedAt}>{formatFeedTime(subscription.snapshot.fetchedAt, t('localeCode') === 'zh' ? 'zh' : 'en')}</time></p>
            <ul className={css.items}>{subscription.snapshot.items.map(item =>
              <li key={item.id} className={css.itemRow}><FeedItem item={item} readItem={readItem} askAgent={askAgent} t={t} /></li>)}</ul>
          </>}
        </section>}

      </section>
    </div>
    {!selected && !searchItems && desktop?.search && <section ref={savedSearchRef} className={css.collectedPanel}>
      <h2>{t('sourceSavedSearch')}</h2><p className={css.metadata}>{t('sourceSavedSearchHint')}</p>
      <FeedSearch key={collectionGeneration} mode="collected" search={searchItems} desktop={desktop} readItem={readItem}
        askAgent={askAgent} sources={sources} selected={selected} flow={flow} t={t} />
    </section>}
  </div>
}
