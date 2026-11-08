/** Host-only browser collection service and the private Electron process messages that carry it. */
import type {} from '@moonweaveai/cordis'
import { feedCatalog } from './catalog.ts'
import type { DesktopFeedReadResult, DesktopFeedSource } from './desktop-types.ts'
import { desktopFeedViews } from './desktop-types.ts'
import { isDoubanNativeAuthorizationUrl } from './audio-douban-native-protocol.ts'
import type { FeedFlow, FeedInputKind, FeedSourceId, ParsedFeedItem } from './types.ts'

export { readExpediaFanRecommendations } from './platform-batches/wave6/expedia-fan-recommendations.ts'
export {
  parseYelpCollectionDocument, parseYelpFeaturedCollections, resolveYelpCollection, resolveYelpDiscoverCity,
  qyerBiuActor, qyerBiuFollows, readQyerBiuCreator, resolveQyerBiuCreator,
} from './platform-batches/wave7/travel-social.ts'
export { AP_MOST_READ_API, parseApNativeMostRead } from './platform-batches/wave7/ap-native-ranking.ts'
export { parseTencentSecurityQuote, tencentQuoteUrl, tencentSecuritySymbol } from './tencent-quotes.ts'
export { parseTripadvisorRecommendations, resolveTripadvisorArticle, parseTripadvisorArticle } from './platform-batches/wave6/global-commerce.ts'
export { hostMailboxSupersedesLegacy } from './mailbox-ownership.ts'
export { DOUBAN_NATIVE_CALLBACK, isDoubanNativeAuthorizationUrl, parseDoubanNativeCallback } from './audio-douban-native-protocol.ts'
export { parseYcCompanyJobs } from './platform-batches/wave4/d13-job-discovery.ts'
export { parseRoboflowUniversePage, resolveRoboflowWorkspace } from './platform-batches/wave4/d10-roboflow.ts'
export { parseSsrnAuthorRss, resolveSsrnAuthorRss } from './platform-batches/wave4/d10-ssrn.ts'
export { AP_HOME, EXPEDIA_ISLANDS, apMostRead, expediaIslandRanking } from './platform-batches/wave4/d11-public-rankings.ts'

/** Native command credential scope, distinct from a scheduled feed of the same flow. */
export type DesktopFeedNativeScope = 'search' | 'detail'

/** Fields from a Host-retained item that a fixed-origin detail adapter may use as selectors. */
export type DesktopFeedDetailItem = Pick<ParsedFeedItem, 'id' | 'url'>

/** Desktop Host collection and explicit native authorization. Only the Electron shell opens sign-in windows. */
export interface DesktopFeedProvider {
  /** Open a dedicated trusted Douban login window and observe its first-party callback.
   * @param url - Exact bundled native public-client authorization URL.
   * @param signal - Owner cancellation and authorization deadline.
   * @returns Callback navigation observed by that window, or null when it closes without authorization.
   */
  authorizeDouban?(url: string, signal?: AbortSignal): Promise<string | null>
  /**
   * List operations that the shell can run for this Host generation.
   * @returns The shell's advertised sources and capabilities.
   */
  catalog(): readonly DesktopFeedSource[]
  /**
   * Identify the retained browser session that authorizes an operation.
   * @param source - Source advertised by the shell.
   * @param flow - Read operation whose session authorizes access.
   * @param signal - Cancellation of the lookup. Omission uses the provider lifetime.
   * @param scope - Native command whose credential authorizes access. Omission selects the flow reader.
   * @param resource - Selected instance origin for an instance flow. Omit for fixed providers.
   * @returns Opaque account scope, or null when this flow has no verified browser identity.
   */
  accountKey(source: FeedSourceId, flow: FeedFlow, signal?: AbortSignal, scope?: DesktopFeedNativeScope,
    resource?: string): Promise<string | null>
  /**
   * Collect the selected feed through a shell adapter.
   * @param source - Source advertised by the shell.
   * @param flow - Read operation advertised for the source.
   * @param input - Resource required by the operation, omitted for fixed feeds.
   * @param signal - Cancellation of the read. Omission uses the provider lifetime.
   * @param expectedAccountKey - Account scope already selected by the Host, when the flow is private.
   * @returns The collected snapshot or a collection status. Cancellation rejects.
   */
  read(source: FeedSourceId, flow: FeedFlow, input?: string, signal?: AbortSignal,
    expectedAccountKey?: string): Promise<DesktopFeedReadResult>
  /**
   * Search the provider through the shell adapter.
   * @param source - Source with an advertised native search.
   * @param query - Text submitted to the source's fixed search operation.
   * @param signal - Cancellation of the search. Omission uses the provider lifetime.
   * @param expectedAccountKey - Account scope selected by the Host for private search.
   * @returns Raw bounded items for Host retention, or a collection status. Cancellation rejects.
   */
  search(source: FeedSourceId, query: string, signal?: AbortSignal, expectedAccountKey?: string): Promise<DesktopFeedReadResult>
  /**
   * Retrieve a Host-retained item through its provider detail adapter.
   * @param source - Source of the Host-retained item.
   * @param flow - Flow that supplied the retained item.
   * @param item - Trusted selector fields from the retained result.
   * @param signal - Cancellation of the read. Omission uses the provider lifetime.
   * @param expectedAccountKey - Account scope of the retained item for private detail.
   * @returns Detail returned by the fixed source operation, or a collection status. Cancellation rejects.
   */
  readItem(source: FeedSourceId, flow: FeedFlow, item: DesktopFeedDetailItem, signal?: AbortSignal,
    expectedAccountKey?: string): Promise<DesktopFeedReadResult>
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Desktop shell access in the Desktop Host profile. */
    desktopFeedProvider: DesktopFeedProvider
  }
}

/** Private Host argument enabling the feed channel to its spawning shell. */
export const DESKTOP_FEED_IPC_ARGUMENT = '--feed-ipc'

/** A collection operation or explicitly requested native authorization on the Desktop shell. */
export type DesktopFeedOperation =
  | { operation: 'catalog' }
  | { operation: 'douban-authorize'; url: string }
  | { operation: 'account-key'; source: FeedSourceId; flow: FeedFlow; scope?: DesktopFeedNativeScope; resource?: string }
  | { operation: 'read'; source: FeedSourceId; flow: FeedFlow; input?: string; expectedAccountKey?: string }
  | { operation: 'search'; source: FeedSourceId; query: string; expectedAccountKey?: string }
  | { operation: 'detail'; source: FeedSourceId; flow: FeedFlow; item: DesktopFeedDetailItem; expectedAccountKey?: string }

/** Request or cancellation on the private Host-to-shell channel. */
export type DesktopFeedRequest =
  | ({ type: 'desktop-feed-request'; requestId: number } & DesktopFeedOperation)
  | { type: 'desktop-feed-cancel'; requestId: number }

/** Shell-to-Host result. Operation failures carry no browser diagnostics or credentials. */
export interface DesktopFeedReply {
  readonly type: 'desktop-feed-reply'
  readonly requestId: number
  readonly result: readonly DesktopFeedSource[] | DesktopFeedReadResult | string | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSourceId(value: unknown): value is FeedSourceId {
  return feedCatalog.some(source => source.id === value)
}

function isFlow(value: unknown): value is FeedFlow {
  return typeof value === 'string' && /^F[1-6]$/u.test(value)
}

const inputKinds = new Set<string>(['url', 'repository', 'channel', 'site', 'account', 'actor', 'community', 'query'] satisfies FeedInputKind[])

function isRequestId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isItemUrl(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 2048 && URL.canParse(value)
    && ['http:', 'https:'].includes(new URL(value).protocol)
}

function parseDetailItem(value: unknown): DesktopFeedDetailItem | undefined {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id.length || value.id.length > 2048) return
  if (value.url === undefined) return { id: value.id }
  if (isItemUrl(value.url)) return { id: value.id, url: value.url }
}

/**
 * Validate a Host request or cancellation before dispatching it in the shell.
 * @param value - Received Host IPC message.
 * @returns The validated message, or undefined for an unrelated or malformed message.
 */
export function parseDesktopFeedRequest(value: unknown): DesktopFeedRequest | undefined {
  if (!isRecord(value) || !isRequestId(value.requestId)) return
  const { requestId } = value
  if (value.type === 'desktop-feed-cancel') return { type: value.type, requestId }
  if (value.type !== 'desktop-feed-request') return
  const { operation, source, flow, input, query, scope, resource } = value
  if (operation === 'catalog') return { type: value.type, requestId, operation }
  if (operation === 'douban-authorize' && typeof value.url === 'string' && isDoubanNativeAuthorizationUrl(value.url)) {
    return { type: value.type, requestId, operation, url: value.url }
  }
  if (!isSourceId(source)) return
  const { expectedAccountKey } = value
  if (expectedAccountKey !== undefined && (typeof expectedAccountKey !== 'string' || !/^[0-9a-f]{64}$/u.test(expectedAccountKey))) return
  const account = expectedAccountKey === undefined ? {} : { expectedAccountKey }
  if (operation === 'search' && typeof query === 'string' && query.trim() && query.length <= 512) {
    return { type: value.type, requestId, operation, source, query, ...account }
  }
  if (!isFlow(flow)) return
  if (operation === 'account-key' && (scope === undefined || scope === 'search' || scope === 'detail')) {
    if (resource !== undefined && (scope !== undefined || typeof resource !== 'string' || !resource.trim() || resource.length > 2048)) return
    return { type: value.type, requestId, operation, source, flow,
      ...(scope === undefined ? {} : { scope }), ...(resource === undefined ? {} : { resource }) }
  }
  if (operation === 'read' && (input === undefined || (typeof input === 'string' && input.length <= 4096))) {
    return { type: value.type, requestId, operation, source, flow, ...(input === undefined ? {} : { input }), ...account }
  }
  if (operation === 'detail') {
    const item = parseDetailItem(value.item)
    if (item !== undefined) return { type: value.type, requestId, operation, source, flow, item, ...account }
  }
}

/**
 * Read the request identity from a shell reply.
 * @param value - Received shell IPC message.
 * @returns The reply envelope, or undefined when invalid. The caller validates the operation result separately.
 */
export function parseDesktopFeedReply(value: unknown): { requestId: number; result: unknown } | undefined {
  if (!isRecord(value) || value.type !== 'desktop-feed-reply' || !isRequestId(value.requestId)) return
  return { requestId: value.requestId, result: value.result }
}

function isOptionalFlowSubset(value: unknown, flows: readonly FeedFlow[]): value is readonly FeedFlow[] | undefined {
  return value === undefined || (Array.isArray(value) && value.every((flow: unknown) => isFlow(flow) && flows.includes(flow)))
}

function isOptionalBoolean(value: unknown): boolean {
  return value === undefined || typeof value === 'boolean'
}

/**
 * Validate the shell's advertised sources, flows, and capabilities.
 * @param value - Received catalog result.
 * @returns Whether the catalog contains recognized sources and valid capability declarations.
 */
export function isDesktopFeedCatalog(value: unknown): value is readonly DesktopFeedSource[] {
  return Array.isArray(value) && value.length <= feedCatalog.length && value.every((source: unknown) => {
    if (!isRecord(source) || !isSourceId(source.id) || !Array.isArray(source.flows) || !source.flows.every(isFlow)) return false
    const flows: FeedFlow[] = source.flows
    const { inputFlows, optionalInputFlows, instanceFlows, loginFlows, publicFlows } = source
    return isOptionalFlowSubset(publicFlows, flows) && isOptionalFlowSubset(source.autoFlows, flows)
      && isOptionalFlowSubset(loginFlows, flows) && isOptionalFlowSubset(instanceFlows, flows)
      && isOptionalBoolean(source.canConnect) && isOptionalBoolean(source.canVerifyPublic)
      && (source.canVerifyPublic !== true || (Boolean(publicFlows?.length)
        && !publicFlows?.some(flow => loginFlows?.includes(flow))
        && (source.canConnect === true || (source.canConnect === false && flows.every(flow => publicFlows?.includes(flow))
          && !loginFlows?.length && !instanceFlows?.length))))
      && isOptionalBoolean(source.nativeSearch) && isOptionalBoolean(source.nativeDetail)
      && isOptionalBoolean(source.nativeSearchPublic) && isOptionalBoolean(source.nativeDetailPublic)
      && (source.nativeSearchFlow === undefined || isFlow(source.nativeSearchFlow))
      && (inputFlows === undefined || (isRecord(inputFlows) && Object.entries(inputFlows).every(([flow, kind]) =>
        isFlow(flow) && flows.includes(flow) && typeof kind === 'string' && inputKinds.has(kind))))
      && isOptionalFlowSubset(optionalInputFlows, flows) && (optionalInputFlows === undefined
        || optionalInputFlows.every(flow => inputFlows?.[flow] !== undefined && !instanceFlows?.includes(flow)))
      && (source.inputChoices === undefined || (isRecord(source.inputChoices)
        && Object.entries(source.inputChoices).every(([flow, views]) =>
          isFlow(flow) && flows.includes(flow) && inputFlows?.[flow] === undefined && !instanceFlows?.includes(flow)
        && Array.isArray(views) && views.length > 0 && new Set(views).size === views.length
        && views.every((view: unknown) => desktopFeedViews.some(choice => choice === view)))))
      && (instanceFlows === undefined || instanceFlows.every(flow =>
        inputFlows?.[flow] === 'site' && loginFlows?.includes(flow) && !publicFlows?.includes(flow)))
  })
}

function isDesktopFeedItem(value: unknown): value is ParsedFeedItem {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.title !== 'string') return false
  if (value.url !== undefined && !isItemUrl(value.url)) return false
  if (value.publishedAt !== undefined && typeof value.publishedAt !== 'string') return false
  if (value.summary !== undefined && typeof value.summary !== 'string') return false
  if (value.ref !== undefined) return false
  const body = value.content
  return body === undefined || (isRecord(body) && (body.format === 'text' || body.format === 'html')
    && typeof body.text === 'string' && (body.truncated === undefined || body.truncated === true))
}

/**
 * Validate a shell read before retaining its snapshot or forwarding its status.
 * @param value - Received collection result.
 * @returns Whether the reply contains a valid snapshot or a recognized failure status.
 */
export function isDesktopFeedReadResult(value: unknown): value is DesktopFeedReadResult {
  if (!isRecord(value)) return false
  if (value.status === 'ok') {
    return typeof value.fetchedAt === 'string' && Number.isFinite(Date.parse(value.fetchedAt))
      && Array.isArray(value.items) && value.items.every(isDesktopFeedItem)
  }
  return value.status === 'unavailable' || value.status === 'failed' || value.status === 'auth-required' || value.status === 'verification-required'
}
