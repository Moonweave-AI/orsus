/**
 * Responses and requests of the signal radar. Story text is untrusted input from feeds, webhooks, and external agents,
 * so views carry plain strings that the page renders as text only.
 * @module @moonweaveai/dsh-experimental-client-ui-goals-dashboards/signals/types
 */

/** How a viewer's pending proposal for a story stands. `none` means no proposal addressed to the viewer links to it. */
export type SignalsProposalState = 'none' | 'pending' | 'accepted' | 'declined' | 'expired'

/** Origin trust of a story, as set by the pipeline. */
export type SignalsTrust = 'verified' | 'internal' | 'untrusted'

/** Components of `cosine * credibility * novelty`, each in `[0, 1]`. */
export interface SignalsRelevance {
  /** Product of the three components below. */
  readonly relevance: number
  /** Highest cosine against the supplied objective, key result, and project descriptions. */
  readonly cosine: number
  /** Weight of the primary source. */
  readonly credibility: number
  /** Distance from other stories of the novelty window. */
  readonly novelty: number
  /** Epoch milliseconds of the last scoring. */
  readonly scoredAt: number
}

/** A resident that received the story through one of its watch duties, visible to the viewer. */
export interface SignalsRoute {
  readonly residentId: string
  readonly residentName: string
  /** Duties of this resident that received the story. */
  readonly dutyIds: readonly string[]
}

/** The proposal addressed to the viewer that cites this story. */
export interface SignalsProposal {
  readonly state: SignalsProposalState
  /** Inbox item that carries the proposal; absent when `state` is `none`. */
  readonly inboxItemId?: string
  /** Title of that item; absent when `state` is `none`. */
  readonly title?: string
}

/** One signal shown under a story, reduced to display fields. */
export interface SignalsSignalView {
  readonly source: string
  readonly title: string
  readonly publishedAt: number
}

/** One row of the radar table. */
export interface SignalsStoryView {
  readonly id: string
  readonly title: string
  readonly firstSeen: number
  readonly lastSeen: number
  /** Stored signals plus those counted in `overflow`. */
  readonly signalCount: number
  readonly sources: readonly string[]
  readonly trust: SignalsTrust
  readonly score: SignalsRelevance
  /** Description ids that matched the story, as stored by the scorer. */
  readonly matched: readonly string[]
  readonly routes: readonly SignalsRoute[]
  readonly proposal: SignalsProposal
  /** The first stored signals, at most the configured preview size. */
  readonly signals: readonly SignalsSignalView[]
}

/** Optional filter of the radar list. */
export interface SignalsListRequest {
  /** Hide stories below this relevance. */
  readonly minRelevance?: number
}

/** Radar rows of the current week for one viewer. */
export interface SignalsRadarView {
  /** Stories ordered by relevance, then most recent activity. */
  readonly stories: readonly SignalsStoryView[]
  /** Visible stories first seen today in the Host’s time zone, before applying the row limit. */
  readonly newToday: number
  /** Stories of the window that the viewer may not see: message-derived or with no recorded source. */
  readonly withheld: number
  /** True when more stories matched than `storyLimit` returned. */
  readonly truncated: boolean
  /** Epoch milliseconds at which the window opened. */
  readonly since: number
}

declare module '@moonweaveai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** A live verified Space member is required. */
    'signalsPage/unauthenticated': { readonly reason: string }
    /** The caller is not an active human member of the configured Space. */
    'signalsPage/forbidden': { readonly reason: string }
  }
}
