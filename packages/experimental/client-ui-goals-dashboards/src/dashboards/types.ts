/** Dashboard page responses. Actor-only ledger details stay on the Host. */

/** One task status a dashboard metric may filter. */
export type DashboardTaskStatus =
  | 'draft' | 'queued' | 'running' | 'waiting' | 'paused' | 'failed' | 'rework' | 'review' | 'done' | 'cancelled'

/** Task statuses a metric card may count. Mirrors the ledger task statuses without importing that module. */
export const DASHBOARD_TASK_STATUSES = [
  'draft', 'queued', 'running', 'waiting', 'paused', 'failed', 'rework', 'review', 'done', 'cancelled',
] as const satisfies readonly DashboardTaskStatus[]

/** Chart series a line, bar, or pie card reads. */
export type DashboardChartSource = 'task-status' | 'objectives'

/** What a metric card counts or reads. */
export type DashboardMetricSource =
  | { readonly kind: 'tasks'; readonly status?: DashboardTaskStatus | undefined }
  | { readonly kind: 'objective'; readonly objectiveId: string }

/** One stored card. The `kind` tag selects the remaining fields. */
export type DashboardCard =
  | { readonly kind: 'metric'; readonly id: string; readonly title: string; readonly source: DashboardMetricSource }
  | { readonly kind: 'line'; readonly id: string; readonly title: string; readonly source: DashboardChartSource | 'goal-history' }
  | { readonly kind: 'bar' | 'pie'; readonly id: string; readonly title: string; readonly source: DashboardChartSource }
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
  /** Whether ordinary members inherit read access from the Space. */
  readonly shared?: boolean
  /** Visible metadata for the list card. */
  readonly cardKinds?: readonly DashboardCard['kind'][]
  /** Authorized values of the first populated chart at this head. */
  readonly preview?: { readonly kind: 'line' | 'bar' | 'pie'; readonly values: readonly number[] }
  /** Existing summary text, if the dashboard has a summary card. */
  readonly summary?: string
}

/** One authoring action. Existing source definitions stay on the Host. */
export type DashboardEdit =
  | { readonly kind: 'add'; readonly card: Exclude<DashboardCard, { readonly kind: 'agent-summary' }> }
  | { readonly kind: 'set-sharing'; readonly expectedShared: boolean; readonly shared: boolean }
  | { readonly kind: 'create-summary'; readonly id: string; readonly title: string; readonly body: string }
  | { readonly kind: 'rewrite'; readonly cardId: string; readonly body: string }
  | { readonly kind: 'move'; readonly cardId: string; readonly direction: 'earlier' | 'later' }
  | { readonly kind: 'remove'; readonly cardId: string }

/** Optimistic head and one card authoring action. */
export interface DashboardEditRequest {
  readonly pageId: string
  readonly expectedHeadId: string
  readonly edit: DashboardEdit
}

/** Trash or restore the same dashboard revision while the caller still has access. */
export interface DashboardTrashRequest {
  readonly pageId: string
  readonly expectedHeadId: string
  readonly trashed: boolean
}

/** Labeled number used by line, bar, and pie cards. */
export interface DashboardPoint {
  /** Sample timestamp for a historical series. */
  readonly at?: number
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
    /** Daily creation counts for the readable task sample over the most recent completed UTC days. */
    readonly recentCreations?: readonly DashboardPoint[]
    readonly status: 'ok' | 'missing' | 'unavailable'
  }
  | {
    readonly id: string
    readonly title: string
    readonly kind: 'line' | 'bar' | 'pie'
    /** Declared source distinguishes built-in status tokens from user-authored labels. */
    readonly source?: DashboardChartSource | 'goal-history'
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
    /** Display name when the author remains an active member of this Space. */
    readonly authorName?: string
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
  /** Whether the current viewer may modify the dashboard. */
  readonly canEdit?: boolean
  /** Whether this member may change the page's inherited audience. */
  readonly canShare?: boolean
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

/** Four current metrics and their first authorized source records. */
export interface DashboardPulse {
  readonly tasks: {
    readonly completed: number
    readonly total: number
    readonly open: number
    readonly rows: readonly { readonly id: string; readonly title: string; readonly status: string }[]
  }
  readonly spend: {
    readonly count: number
    readonly spentUsd: number
    readonly budgetUsd: number
    readonly rows: readonly { readonly id: string; readonly title: string; readonly spentUsd: number; readonly budgetUsd: number }[]
  } | null
  readonly goals: {
    readonly progress: number | null
    readonly total: number
    readonly missingMeasurements: number
    readonly signalRisks: number
    readonly rows: readonly { readonly id: string; readonly title: string; readonly progress: number }[]
  } | null
  readonly signals: {
    readonly urgent: number
    readonly total: number
    readonly converted: number
    readonly rows: readonly { readonly id: string; readonly title: string; readonly relevance: number }[]
  } | null
}
