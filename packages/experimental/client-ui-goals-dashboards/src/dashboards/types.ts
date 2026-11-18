/** Dashboard page responses. Actor-only ledger details stay on the Host. */

/** One task status a dashboard metric may filter. */
export type DashboardTaskStatus =
  | 'draft' | 'queued' | 'running' | 'waiting' | 'paused' | 'failed' | 'rework' | 'review' | 'done' | 'cancelled'

/** Chart series a line, bar, or pie card reads. */
export type DashboardChartSource = 'task-status' | 'objectives'

/** What a metric card counts or reads. */
export type DashboardMetricSource =
  | { readonly kind: 'tasks'; readonly status?: DashboardTaskStatus | undefined }
  | { readonly kind: 'objective'; readonly objectiveId: string }

/** One stored card. The `kind` tag selects the remaining fields. */
export type DashboardCard =
  | { readonly kind: 'metric'; readonly id: string; readonly title: string; readonly source: DashboardMetricSource }
  | { readonly kind: 'line' | 'bar' | 'pie'; readonly id: string; readonly title: string; readonly source: DashboardChartSource }
  | { readonly kind: 'task-list' | 'burndown' | 'workload' | 'workforce' | 'signal-radar'; readonly id: string; readonly title: string }
  | {
    readonly kind: 'agent-summary'
    readonly id: string
    readonly title: string
    readonly body: string
    readonly authorId: string
    readonly generatedAt: string
    readonly sources: readonly string[]
  }
  | { readonly kind: 'embedded-page'; readonly id: string; readonly title: string; readonly pageId: string }

/** Card document stored in one revision. */
export interface DashboardDocument {
  readonly cards: readonly DashboardCard[]
}

/** Arguments of `rewriteSummary`. */
export interface RewriteRequest {
  readonly pageId: string
  readonly expectedHeadId: string
  readonly cardId: string
  readonly body: string
  readonly sources: readonly string[]
}

/** One dashboard page the caller can currently read. */
export interface DashboardPageSummary {
  readonly id: string
  readonly title: string
  readonly headRevisionId: string
}

/** Labeled number used by line, bar, and pie cards. */
export interface DashboardPoint {
  readonly label: string
  readonly value: number
}

/** Whether a referenced page can be shown to this caller. */
export type DashboardPageAccess = 'visible' | 'denied' | 'missing'

/** A source page named by an agent-summary card, after a fresh access check. */
export interface DashboardSourceView {
  readonly id: string
  readonly access: DashboardPageAccess
  readonly title?: string
}

/** One card after read-only aggregation. Denied targets omit their titles. */
export type DashboardCardView =
  | {
    readonly id: string
    readonly title: string
    readonly kind: 'metric'
    readonly value: number | null
    readonly status: 'ok' | 'missing' | 'unavailable'
  }
  | {
    readonly id: string
    readonly title: string
    readonly kind: 'line' | 'bar' | 'pie'
    readonly points: readonly DashboardPoint[]
    readonly status: 'ok' | 'unavailable'
    readonly truncated: boolean
  }
  | {
    readonly id: string
    readonly title: string
    readonly kind: 'task-list'
    readonly tasks: readonly { readonly id: string; readonly title: string; readonly status: string; readonly assignee: string | null }[]
    readonly truncated: boolean
  }
  | {
    readonly id: string
    readonly title: string
    readonly kind: 'burndown'
    readonly remaining: number
    readonly done: number
    readonly truncated: boolean
  }
  | {
    readonly id: string
    readonly title: string
    readonly kind: 'workload'
    readonly lanes: readonly { readonly id: string; readonly name: string; readonly open: number; readonly unassigned?: boolean }[]
    readonly truncated: boolean
  }
  | {
    readonly id: string
    readonly title: string
    readonly kind: 'workforce'
    readonly counts: readonly { readonly state: string; readonly count: number }[]
    readonly status: 'ok' | 'unavailable'
  }
  | {
    readonly id: string
    readonly title: string
    readonly kind: 'signal-radar'
    readonly stories: readonly {
      readonly id: string
      readonly title: string
      readonly relevance: number
      readonly cosine: number
      readonly credibility: number
      readonly novelty: number
      readonly routedResidents: readonly string[]
    }[]
    readonly status: 'ok' | 'unavailable'
    readonly truncated: boolean
  }
  | {
    readonly id: string
    readonly title: string
    readonly kind: 'agent-summary'
    readonly body: string
    readonly authorId: string
    readonly generatedAt: string
    readonly sources: readonly DashboardSourceView[]
  }
  | {
    readonly id: string
    readonly title: string
    readonly kind: 'embedded-page'
    readonly pageId: string
    readonly access: DashboardPageAccess
    readonly pageTitle?: string
  }

/** Cards of one dashboard page. */
export interface DashboardView {
  /** Existing Space page reference. It inherits the page's access policy. */
  readonly reference?: string
  readonly page: DashboardPageSummary
  readonly cards: readonly DashboardCardView[]
}

declare module '@moonweaveai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** A live verified Space member is required. */
    'dashboard/unauthenticated': { readonly reason: string }
    /** The member cannot perform this operation. */
    'dashboard/forbidden': { readonly reason: string }
    /** The page is absent, outside this Space, or not readable. */
    'dashboard/not-found': { readonly reason: string }
    /** The revision text is not a dashboard document. */
    'dashboard/invalid-document': { readonly reason: string }
    /** The page head moved before the write. */
    'dashboard/conflict': {}
    /** A Space write refused the operation. */
    'dashboard/refused': { readonly reason: string }
  }
}
