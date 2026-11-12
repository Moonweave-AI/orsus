/**
 * Wire types of the Planner Remote namespace. The file imports no other package, so the browser bundle and the
 * Host controller share it. The package root re-exports them.
 * @module @moonweaveai/dsh-experimental-client-ui-home-inbox/planner/types
 */

/** One task the member may place on the planner. */
export interface PlannerTask {
  /** Task page id. */
  readonly id: string
  /** Task title. */
  readonly title: string
  /**
   * Epoch milliseconds of the start property when both stored values are instants and the end is later.
   * Absent when the task is not on the grid.
   */
  readonly start?: number
  /**
   * Epoch milliseconds of the end property when both stored values are instants and the end is later.
   * Absent when the task is not on the grid.
   */
  readonly end?: number
  /** Stored start text, or null when that property is empty. */
  readonly startText: string | null
  /** Stored end text, or null when that property is empty. */
  readonly endText: string | null
}

/** Daily budget of one resident, as the lane draws it. */
export interface PlannerBudget {
  /** Daily cost limit in US dollars from the charter, when set. */
  readonly limitUsd?: number
  /** Daily token limit from the charter, when set. */
  readonly limitTokens?: number
  /** Sum of the cost recorded in the duty ledger since the start of the Host's day, in US dollars. */
  readonly spentUsd: number
}

/** One resident capacity lane. */
export interface PlannerLane {
  /** Resident id. */
  readonly id: string
  /** Resident name. */
  readonly name: string
  /** Role title from the charter. */
  readonly role: string
  /** Daily budget. */
  readonly budget: PlannerBudget
  /** Open work threads. Main, triage, and maintenance threads are not counted. */
  readonly openThreads: number
  /** Duty `maxConcurrentThreads` when that plugin is mounted with a positive integer. Absent otherwise. */
  readonly concurrencyLimit?: number
}

/** Tasks and capacity lanes for the signed-in member. */
export interface PlannerView {
  /** Epoch milliseconds when the Host assembled the view. */
  readonly generatedAt: number
  /** The member's active tasks, title order. */
  readonly tasks: readonly PlannerTask[]
  /** Residents in the member's Space whose persona page the member may read, in registry order. */
  readonly lanes: readonly PlannerLane[]
  /** Whether the two configured property ids are non-empty and distinct. */
  readonly propertiesConfigured: boolean
}

/** One drag onto a time block. The texts are the values the page displayed. */
export interface PlannerPlaceRequest {
  /** Task page id. */
  readonly pageId: string
  /** ISO-8601 instant for the block start. */
  readonly start: string
  /** ISO-8601 instant for the block end. */
  readonly end: string
  /** Stored start text the page displayed, or null when the property was empty. */
  readonly expectedStart: string | null
  /** Stored end text the page displayed, or null when the property was empty. */
  readonly expectedEnd: string | null
}

/** The two instants written for one task. */
export interface PlannerPlacement {
  /** Task page id. */
  readonly pageId: string
  /** Canonical ISO-8601 start written to the start property. */
  readonly start: string
  /** Canonical ISO-8601 end written to the end property. */
  readonly end: string
}

declare module '@moonweaveai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The call lacked a verified Space member Peer. */
    'planner/unauthenticated': {
      readonly reason: string
    }
    /** The place request failed the page's checks, so nothing was written. */
    'planner/invalid-request': {
      readonly reason: string
    }
    /** The Space registry refused the property write. `message` is that error's message. */
    'planner/place-failed': {
      readonly message: string
    }
    /** The registry asked for confirmation and did not store the value. */
    'planner/not-stored': {
      readonly previewId: string
    }
  }
}
