/** Wire and service types of the shared work metrics. The file has no value imports, so the browser bundle and the Host share it. */

/** Progress of the Space's objectives. */
export interface WorkMetricsGoals {
  /** Objectives in the `active` state, at every level of the tree. */
  readonly active: number
  /** Objectives in the `achieved` state. */
  readonly achieved: number
  /** Active objectives whose owner marked them `at-risk` or `off-track`. */
  readonly atRisk: number
  /** Active objectives with a key result that has no usable reading. */
  readonly unmeasured: number
  /** Mean progress, from 0 to 1, of the active and achieved objectives; null when there are none. */
  readonly progress: number | null
}

/** Open dated tasks the member may read. */
export interface WorkMetricsDue {
  /** Tasks whose deadline has passed. A date-only deadline passes at the end of its UTC day. */
  readonly overdue: number
  /** Tasks due within `workMetrics.dueWindowHours` from now. */
  readonly upcoming: number
}

/** One open dated task of the Space that the member may read. */
export interface WorkMetricsDueTask {
  /** Task page id. */
  readonly id: string
  /** Task title. */
  readonly title: string
  /** Stored ISO-8601 deadline. Midnight UTC names a calendar date without a time of day. */
  readonly due: string
  /** Whether the member owns it as human work: no agent assignee and no run. */
  readonly mine: boolean
}

/** The counts shown by Home, Inbox, and Goals for one verified Space member. */
export interface WorkMetrics {
  /** Epoch milliseconds when the counts were read. */
  readonly generatedAt: number
  /** Open approval, draft, requisition, proposal, and question inbox items that wait for the member and are not deferred. */
  readonly pendingDecisions: number
  /** Overdue and upcoming open tasks the member can read. */
  readonly due: WorkMetricsDue
  /** Residents the member can read that have a running thread. */
  readonly runningAgents: number
  /** Objective progress; null when the member's Space is not the Space the goals are bound to. */
  readonly goals: WorkMetricsGoals | null
}
