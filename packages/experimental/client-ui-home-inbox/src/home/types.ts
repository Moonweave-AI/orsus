/**
 * Wire types and error mappings of the Home Remote namespace. The file has no value imports, so the browser bundle
 * and the Host controller share it.
 * @module @moonweaveai/dsh-experimental-client-ui-home-inbox/types
 */

/** Authorization state the Home page derives for one resident from live Host services. */
export type ResidentHeartbeat = 'running' | 'idle' | 'warning'

/** Why a resident is in the `warning` heartbeat state. */
export type ResidentWarning = 'paused' | 'budget-exceeded' | 'budget-near'

/** Lifecycle state of a listed resident; archived residents are not listed. */
export type HomeResidentState = 'probation' | 'active' | 'dormant'

/** Item kinds that a human settles with an approve or reject decision. */
export type HomeAwaitingKind = 'approval' | 'draft' | 'requisition' | 'proposal'

/** One task of the viewer that is overdue or due within the Host's due window. */
export interface HomeDueTask {
  /** Task page id. */
  readonly id: string
  /** Task title. */
  readonly title: string
  /** Epoch milliseconds of the due time. */
  readonly dueAt: number
  /** Whether the due time has passed. */
  readonly overdue: boolean
}

/** One open inbox item that waits for the viewer's decision. */
export interface HomeAwaitingItem {
  /** Inbox item id. */
  readonly id: string
  /** What the item asks the viewer to settle. */
  readonly kind: HomeAwaitingKind
  /** Item title. */
  readonly title: string
  /** Display name of the posting member when the Host can resolve it; otherwise the member id. */
  readonly from: string
  /** Whether the poster is an agent. */
  readonly fromAgent: boolean
  /** Epoch milliseconds when the item was posted. */
  readonly createdAt: number
}

/** The newest brief addressed to the viewer. */
export interface HomeBrief {
  /** Inbox item id. */
  readonly id: string
  /** Brief title. */
  readonly title: string
  /** Brief body text. */
  readonly body: string
  /** Epoch milliseconds when the brief was posted. */
  readonly createdAt: number
  /** Whether the viewer has not marked the brief done yet. */
  readonly unread: boolean
}

/** Daily budget of one resident. */
export interface HomeResidentBudget {
  /** Daily cost limit in US dollars from the charter, when set. */
  readonly limitUsd?: number
  /** Daily token limit from the charter, when set. */
  readonly limitTokens?: number
  /** Sum of the cost recorded in the duty ledger since the start of the Host's day, in US dollars. */
  readonly spentUsd: number
}

/** One resident row of the activity grid. */
export interface HomeResident {
  /** Resident id. */
  readonly id: string
  /** Resident name. */
  readonly name: string
  /** Role title from the charter. */
  readonly role: string
  /** Lifecycle state. */
  readonly state: HomeResidentState
  /** Running when a thread has a live running Agent; warning when admissions are paused or the daily budget is exhausted. */
  readonly heartbeat: ResidentHeartbeat
  /** Present exactly when `heartbeat` is `warning`. */
  readonly warning?: ResidentWarning
  /** Epoch milliseconds of the most recent thread activity; absent when the resident has no thread. */
  readonly lastActivityAt?: number
  /** Duty activations admitted since the start of the Host's day. */
  readonly activationsToday: number
  /** Daily budget. */
  readonly budget: HomeResidentBudget
}

/** Everything the Home page shows for the signed-in member. */
export interface HomeView {
  /** Epoch milliseconds when the Host assembled the view. */
  readonly generatedAt: number
  /** Overdue and soon due tasks of the viewer, earliest due first. */
  readonly dueTasks: readonly HomeDueTask[]
  /** Open decision items, newest first, limited to the page size. */
  readonly awaiting: readonly HomeAwaitingItem[]
  /** Number of open decision items, including those beyond the listed ones. */
  readonly awaitingTotal: number
  /** Newest brief, when one exists. */
  readonly brief?: HomeBrief
  /** Non-archived residents whose persona page the viewer may read, in registry order. */
  readonly residents: readonly HomeResident[]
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
  }
}
