/**
 * Entity vocabulary of the work area as the workspace store serves it, merged into the store's kind map.
 * Day fields count whole UTC days since 1970-01-01.
 * @module @moonweaveai/orsus-experimental-client-ui-work/types
 */

import type { EntityBase } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { EntityPage, WorkspaceQueryRequest } from '@moonweaveai/orsus-experimental-workspace-domain/types'

/** Task status in lifecycle order. */
export type TaskStatus = 'backlog' | 'todo' | 'progress' | 'review' | 'done' | 'canceled'

/** One project. */
export interface ProjectEntity extends EntityBase {
  readonly name: string
  readonly lead: string | null
  readonly members: readonly string[]
  readonly health: 'on' | 'risk' | 'off'
  readonly due: number
  readonly hue: string
  readonly status: 'active' | 'archived' | 'trashed'
  readonly description?: string
  readonly goalId?: string | null
  readonly goal?: string
  readonly kr?: string
  readonly taskCount?: number
  readonly doneTaskCount?: number
  readonly by?: string
  readonly byAgent?: boolean
  readonly forMember?: string
  readonly createdAt?: number
}

/** One task. */
export interface TaskEntity extends EntityBase {
  readonly title: string
  readonly status: TaskStatus
  readonly prio: number
  readonly assignee: string | null
  readonly project: string
  readonly labels: readonly string[]
  readonly start: number | null
  readonly due: number | null
  readonly est?: number
  readonly blocked?: boolean
  readonly blockedBy?: readonly string[]
  readonly relates?: readonly string[]
  readonly desc?: string
  readonly subs?: readonly { readonly title: string; readonly done: boolean }[]
  readonly recurring?: boolean
  readonly created: number
  /** Creation instant in epoch milliseconds; absent on records stored without it. */
  readonly createdAt?: number
  /** Instant the task was last finished in epoch milliseconds; absent while it is open and on records stored without it. */
  readonly completedAt?: number
  readonly milestone?: string
  readonly trashed?: boolean
  readonly archived?: boolean
  readonly by?: string
  readonly byAgent?: boolean
  readonly forMember?: string
  readonly lastBy?: string
  readonly lastByAgent?: boolean
  readonly lastForMember?: string
  readonly canceledReason?: string
  readonly sessionId?: string
  readonly sessionTurnSeq?: number
  readonly originChannelId?: string
  readonly originMessageId?: string
}

/** One saved view of the task list. */
export interface ViewEntity extends EntityBase {
  readonly name: string
  readonly owner: string
  readonly layout?: 'list' | 'board' | 'timeline' | 'calendar'
  readonly group?: string
  readonly filters?: Readonly<Record<string, readonly string[]>>
  readonly q?: string
}

/** One project milestone. */
export interface MilestoneEntity extends EntityBase {
  readonly project: string
  readonly title: string
  readonly at: number
  readonly trashed?: boolean
}

/** One calendar block. Hours are fractional hours of the day. */
export interface BlockEntity extends EntityBase {
  readonly title: string
  readonly day: number
  readonly from: number
  readonly to: number
  readonly who: string | null
  readonly kind: 'focus' | 'run' | 'meeting'
  readonly state?: 'planned' | 'running' | 'done' | 'canceled'
  readonly repeat?: 'weekly' | 'weekdays'
  readonly task?: string
  readonly project?: string
  readonly by?: string
  readonly byAgent?: boolean
  readonly forMember?: string
  readonly run?: string
  readonly session?: string
  readonly sessionTitle?: string
}

/** One execution log entry of a schedule or automation. */
export interface RunLogEntry {
  readonly id: string
  readonly at: number
  readonly status: 'ok' | 'failed'
  readonly by: string
  readonly manual?: boolean
}

/** What the Session turn that finished a run produced; absent fields were not recorded. */
export interface RunResult {
  readonly endedAt: number
  readonly summary?: string
  readonly files?: readonly { readonly path: string; readonly added?: number; readonly deleted?: number }[]
  readonly filesTotal?: number
  readonly tests?: { readonly passed: number; readonly failed: number; readonly skipped: number; readonly command?: string }
}

/** One agent run. */
export interface RunEntity extends EntityBase {
  readonly agent: string
  readonly title: string
  readonly task?: string
  readonly project?: string
  readonly session?: string
  readonly sessionTitle?: string
  readonly status: 'planned' | 'running' | 'done' | 'stopped'
  readonly startedAt: number
  readonly result?: RunResult
  readonly acceptance?: string
}

/** One recurring schedule. */
export interface ScheduleEntity extends EntityBase {
  readonly title: string
  readonly owner: string
  readonly every: string
  readonly project?: string
  readonly paused: boolean
  readonly pausedBy?: 'retire' | 'user' | 'project'
  readonly instruction?: string
  readonly overlap?: 'skip' | 'queue' | 'allow'
  readonly notify?: boolean
  readonly history?: readonly RunLogEntry[]
}

/** One event-driven automation. */
export interface AutomationEntity extends EntityBase {
  readonly title: string
  readonly owner: string
  readonly trigger: string
  readonly project?: string
  readonly on: boolean
  readonly pausedBy?: 'retire' | 'user' | 'project'
  readonly instruction?: string
  readonly overlap?: 'skip' | 'queue' | 'allow'
  readonly notify?: boolean
  readonly history?: readonly RunLogEntry[]
}

/** One attachment on a task, doc, or goal. */
export interface AttachmentEntity extends EntityBase {
  readonly on: { readonly kind: 'doc' | 'task' | 'goal'; readonly id: string }
  readonly name: string
  readonly size: number
  readonly content?: string
  readonly mediaType?: string
  readonly by: string
  readonly at: number
}

/** Server-computed per-status task counts served by the `work_task_board` kind. */
export interface WorkTaskCountsEntity extends EntityBase {
  readonly counts: Readonly<Record<TaskStatus, number>>
  /** Per column, a number that changes when the cards of the column change. */
  readonly stamps: Readonly<Record<TaskStatus, number>>
  readonly total: number
}

/** Page-by-page workspace query capability used by the Board view to fetch server counts and task pages on demand. */
export interface BoardPager {
  /** Execute a `workspace/query` call against the existing workspace service. */
  query(
    request: WorkspaceQueryRequest,
    signal?: AbortSignal,
  ): Promise<
    | { readonly ok: true; readonly value: EntityPage }
    | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }
  >
}

declare module '@moonweaveai/orsus-experimental-client-workspace-store/client' {
  interface WorkspaceKinds {
    /** Work area projects. */
    project: ProjectEntity
    /** Work area tasks. */
    task: TaskEntity
    /** Server-side task counts per status. */
    work_task_board: WorkTaskCountsEntity
    /** Work area saved views. */
    view: ViewEntity
    /** Work area milestones. */
    milestone: MilestoneEntity
    /** Work area calendar blocks. */
    block: BlockEntity
    /** Work area agent runs. */
    run: RunEntity
    /** Work area recurring schedules. */
    schedule: ScheduleEntity
    /** Work area event-driven automations. */
    automation: AutomationEntity
    /** Attachments on tasks, docs, and goals. */
    attachment: AttachmentEntity
  }
}

/** Page load state a container derives from the store. */
export type PageState = 'loading' | 'error' | 'ready'

/** A one-line notice with an optional undo. */
export interface Notice {
  readonly text: string
  readonly undo?: () => void
}

/** Optional navigation and deep-link subscriptions shared by Work containers and {@link ProjectsPageProps}. */
export interface WorkNavigationProps {
  /** Optional external subscription to open the New Task or New Project dialog. */
  readonly onCreateRequest?: ((listener: (kind: 'task' | 'project') => void) => () => void) | undefined
  /** Optional external subscription to focus a task inside the Projects page. */
  readonly onFocusTask?: ((listener: (taskId: string) => void) => () => void) | undefined
  /** Optional external subscription to focus a project inside the Projects page. */
  readonly onFocusProject?: ((listener: (projectId: string) => void) => () => void) | undefined
  /** Optional callback updating the active project breadcrumb segment. */
  readonly onProjectCrumb?: ((projectName: string | null) => void) | undefined
  /** Optional callback to open a workspace document by id or title. */
  readonly openDoc?: ((ref: string) => void) | undefined
}
