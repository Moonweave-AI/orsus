/** Browser-safe desktop feed operations. */
import type { FeedFlow, FeedInputKind, FeedItemRef, FeedItemResult, FeedReadResult, FeedSearchRequest, FeedSearchResult, FeedSourceId } from './types.ts'

/** Named account views shared by desktop readers and their localized selector. */
export const desktopFeedViews = [
  'favorites', 'history', 'followedChannels', 'followedUpdates', 'sharedTrips', 'connections', 'authorReleases', 'followedAccounts', 'creatorUpdates', 'forumPosts',
] as const

/** One named account view. */
export type DesktopFeedView = typeof desktopFeedViews[number]

/** A source and flows available through the desktop runtime. */
export interface DesktopFeedSource {
  id: FeedSourceId
  flows: readonly FeedFlow[]
  inputFlows?: Partial<Record<FeedFlow, FeedInputKind>>
  /** Flows with an input kind that also accept an omitted resource for their default stream. */
  optionalInputFlows?: readonly FeedFlow[]
  /** Optional view choices. Each flow uses the first choice when the read omits its resource. */
  inputChoices?: Partial<Record<FeedFlow, readonly DesktopFeedView[]>>
  /** Flows that can run without access to a signed-in browser partition. */
  publicFlows?: readonly FeedFlow[]
  /** Flows supported by the Host background collector on desktop. */
  autoFlows?: readonly FeedFlow[]
  /** Flows declared to require a signed-in browser session. */
  loginFlows?: readonly FeedFlow[]
  /** Flows whose login and resource are scoped to one selected HTTPS instance. */
  instanceFlows?: readonly FeedFlow[]
  canConnect?: boolean
  /** Allows an owner to verify a public flow in the source's temporary anonymous browser. */
  canVerifyPublic?: boolean
  nativeSearch?: boolean
  nativeSearchFlow?: FeedFlow
  nativeSearchPublic?: boolean
  nativeDetail?: boolean
  nativeDetailPublic?: boolean
}

/** Browser-local connection evidence. A saved session still requires provider acceptance. */
export type DesktopFeedConnection = 'unverified' | 'signing-in' | 'saved-session' | 'signed-out'

/** Browser reads can pause for sign-in or temporary public-site verification. */
export type DesktopFeedReadResult = FeedReadResult | { status: 'auth-required' } | { status: 'verification-required' }

/** Operations exposed by the desktop preload. */
export interface DesktopFeedBridge {
  catalog(): Promise<readonly DesktopFeedSource[]>
  /** Open sign-in for the selected flow and resource, or verify the pending public read without a flow. */
  open(source: FeedSourceId, resource?: string, purpose?: 'public-verification', flow?: FeedFlow): Promise<void>
  connection?(source: FeedSourceId, resource?: string, flow?: FeedFlow): Promise<DesktopFeedConnection>
  read(source: FeedSourceId, flow: FeedFlow, input?: string): Promise<DesktopFeedReadResult>
  search?(request: FeedSearchRequest): Promise<FeedSearchResult>
  readItem?(ref: FeedItemRef): Promise<FeedItemResult>
  disconnect(source: FeedSourceId, resource?: string): Promise<void>
}
