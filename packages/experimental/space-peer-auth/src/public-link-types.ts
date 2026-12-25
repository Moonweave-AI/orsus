/** Wire fields for owner-authorized public document links. */

import type { TypertResource } from '@moonweaveai/orsus-typert-protocol'
import type { SpaceMemberSearchPageId } from './protocol.ts'

/** Page targeted by a link operation. */
export interface PublicPageLinkRequest {
  readonly pageId: string
}

/** Publish the exact revision the owner saw. */
export interface PublishPublicPageLinkRequest extends PublicPageLinkRequest {
  readonly expectedRevisionId: string
  readonly expectedTitle?: string
  /** Days the link opens the document; omitted for a link that stays until it is revoked. */
  readonly validDays?: 7 | 30
  /** Whether visitors may leave public comments; off when omitted. */
  readonly comments?: boolean
}

/** Turn public comments on or off for the open link of a page. */
export interface SetPublicPageLinkCommentsRequest extends PublicPageLinkRequest {
  readonly comments: boolean
}

/** Whether the URL is usable only on this machine or uses the listener or advertised deployment address. */
export type PublicPageLinkReachability = 'local-only' | 'configured'

/** Link state without the bearer. */
export interface PublicPageLinkStatus {
  readonly available: boolean
  readonly enabled: boolean
  /** Whether the open link takes public comments; false without an open link. */
  readonly comments?: boolean
  readonly reason?: 'no-http-server' | 'unsupported-document'
  readonly reachability?: PublicPageLinkReachability
  readonly revisionId?: string
  /** Epoch milliseconds after which the link opens nothing; absent when it does not expire. */
  readonly expiresAt?: number
}

/** Issued bearer URL and the document revision it opens. */
export interface PublishedPublicPageLink {
  readonly url: string
  readonly reachability: PublicPageLinkReachability
  readonly revisionId: string
  /** Epoch milliseconds after which the link opens nothing; absent when it does not expire. */
  readonly expiresAt?: number
}

declare module '@moonweaveai/orsus-typert-protocol' {
  interface TypertResourceMap {
    /** Stable Space page addressed by a publication operation. */
    'space-page': TypertResource<SpaceMemberSearchPageId>
  }
  interface RemoteErrorDetailsMap {
    /** Publication management refused the call before committing a change. */
    'space-public-link/refused': {
      readonly reason: 'forbidden' | 'unsupported-document' | 'no-http-server' | 'stale-revision'
    }
  }
}
