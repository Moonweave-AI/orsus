/** Wire fields for owner-authorized public document links. */

import type { TypertResource } from '@moonweaveai/cantilune-typert-protocol'
import type { SpaceMemberSearchPageId } from './protocol.ts'

/** Page targeted by a link operation. */
export interface PublicPageLinkRequest {
  readonly pageId: string
}

/** Publish the exact revision the owner saw. */
export interface PublishPublicPageLinkRequest extends PublicPageLinkRequest {
  readonly expectedRevisionId: string
  readonly expectedTitle?: string
}

/** Whether the URL is usable only on this machine or uses the listener or advertised deployment address. */
export type PublicPageLinkReachability = 'local-only' | 'configured'

/** Link state without the bearer. */
export interface PublicPageLinkStatus {
  readonly available: boolean
  readonly enabled: boolean
  readonly reason?: 'no-http-server' | 'unsupported-document'
  readonly reachability?: PublicPageLinkReachability
  readonly revisionId?: string
}

/** Issued bearer URL and the document revision it opens. */
export interface PublishedPublicPageLink {
  readonly url: string
  readonly reachability: PublicPageLinkReachability
  readonly revisionId: string
}

declare module '@moonweaveai/cantilune-typert-protocol' {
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
