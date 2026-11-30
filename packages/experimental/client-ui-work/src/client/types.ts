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
  readonly due: number | null
  readonly trashed?: boolean
  readonly archived?: boolean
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
}

declare module '@moonweaveai/dsh-experimental-client-workspace-store/client' {
  interface WorkspaceKinds {
    /** Work area projects. */
    project: ProjectEntity
    /** Work area tasks. */
    task: TaskEntity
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
