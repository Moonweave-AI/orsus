/**
 * Shared types of the Home capture command, the resident budget row, and the Remote errors of the Inbox and Planner
 * namespaces. The file has no value imports, so the browser bundle and the Host share it.
 * @module @moonweaveai/dsh-experimental-client-ui-home-inbox/types
 */

/** Daily budget of one resident. */
export interface HomeResidentBudget {
  /** Daily cost limit in US dollars from the charter, when set. */
  readonly limitUsd?: number
  /** Daily token limit from the charter, when set. */
  readonly limitTokens?: number
  /** Spend since the start of the Host's day, from the payer ledger when connected, in US dollars. */
  readonly spentUsd: number
}

/** File an unassigned task in the current Space's reserved Inbox project. */
export interface HomeCaptureRequest {
  /** Title entered by the member. */
  readonly title: string
  /** Stable per-submission request ID. Reuse it with the same title when retrying. */
  readonly requestId: string
  /** Localized name to store when first creating the reserved project. */
  readonly inboxProjectTitle: string
  /** Active project that holds the task; absent files it in the Space's reserved Inbox project. */
  readonly projectId?: string
  /** Human member or agent that owns the task; absent leaves it unassigned. */
  readonly assignee?: { readonly kind: 'person' | 'agent'; readonly id: string }
  /**
   * Canonical ISO-8601 due instant (`Date.toISOString()` text). Midnight UTC names a date without a time of day. A due
   * task with no assignee belongs to the capturing member.
   */
  readonly due?: string
}

/** A durably filed task and its project. */
export interface HomeCaptureResult {
  /** Task page ID. */
  readonly id: string
  /** Reserved Inbox project page ID. */
  readonly projectId: string
  /** Space containing the stored task. Older Hosts may omit this field. */
  readonly spaceId?: string
  /** Page revision right after capture. `undoCapture` accepts it only while the task still has this revision. */
  readonly revision?: string
}

/** Inbox wire types, re-exported from the package `./types` entry. */
export type * from '../inbox/types.ts'

/** Planner wire types, re-exported from the package `./types` entry. */
export type * from '../planner/types.ts'

declare module '@moonweaveai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The call lacked a verified Space member Peer. */
    'home/unauthenticated': {
      readonly reason: string
    }
    /** The Space registry refused to file the task. */
    'home/capture-denied': {
      readonly reason: string
    }
    /** The Space registry refused a task change from a Home row menu. */
    'home/task-denied': {
      readonly reason: string
    }
    /** This Host stores no member preferences, so the Home layout and visits cannot be saved. */
    'home/preferences-unavailable': {}
  }
}
