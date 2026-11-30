/**
 * Entity vocabulary of the work area as the workspace store serves it, merged into the store's kind map.
 * Day fields count whole UTC days since 1970-01-01.
 * @module @moonweaveai/dsh-experimental-client-ui-work/types
 */

import type { EntityBase } from '@moonweaveai/dsh-experimental-client-workspace-store/client'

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
  readonly milestone?: string
  readonly trashed?: boolean
  readonly archived?: boolean
  readonly by?: string
  readonly canceledReason?: string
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
  readonly run?: string
}

declare module '@moonweaveai/dsh-experimental-client-workspace-store/client' {
  interface WorkspaceKinds {
    /** Work area projects. */
    project: ProjectEntity
    /** Work area tasks. */
    task: TaskEntity
    /** Work area saved views. */
    view: ViewEntity
    /** Work area milestones. */
    milestone: MilestoneEntity
    /** Work area calendar blocks. */
    block: BlockEntity
  }
}

/** Page load state a container derives from the store. */
export type PageState = 'loading' | 'error' | 'ready'

/** A one-line notice with an optional undo. */
export interface Notice {
  readonly text: string
  readonly undo?: () => void
}
