/**
 * Planner Remote request and response types shared by the browser and Host.
 * @module @moonweaveai/dsh-experimental-client-ui-home-inbox/planner/types
 */

import { brandString, type Branded } from '@moonweaveai/dsh-brand'

/** Identifier of a persisted planner block. */
export type PlannerBlockId = Branded<'PlannerBlockId'>

/** Brand a validated Planner block identifier.
 * @param id - validated identifier.
 * @returns the Planner block identifier.
 */
export const PlannerBlockId = brandString<PlannerBlockId>

/** One task the member may place on the planner. */
export interface PlannerTask {
  /** Task page id. */
  readonly id: string
  /** Task title. */
  readonly title: string
  /**
   * Epoch milliseconds of the block start when both values are instants and the end is later. With the property
   * ids configured the values are those properties; otherwise they are the standard Start property and the due
   * date. Absent when the task is not on the grid.
   */
  readonly start?: number
  /**
   * Epoch milliseconds of the block end under the same conditions as `start`.
   * Absent when the task is not on the grid.
   */
  readonly end?: number
  /** Stored start text, or null when that property is empty. */
  readonly startText: string | null
  /** Stored end text, or null when that property is empty. */
  readonly endText: string | null
  /** Points stored in the standard Estimate property. It is shown beside the title and never read as a time. */
  readonly estimate?: number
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

/** One task the member may read, as a calendar shows or previews it. */
export interface PlannerTaskSummary {
  /** Task page id. */
  readonly id: string
  /** Space that holds the task page. */
  readonly spaceId: string
  /** Task title. */
  readonly title: string
  /** Stored task status. */
  readonly status: string
  /** Canonical ISO-8601 due instant. Absent when the task has no readable due date. */
  readonly due?: string
  /** Primary project's title. Absent for a task outside a project or captured to the Inbox project. */
  readonly projectTitle?: string
  /** Display name of the responsible person, when assigned. */
  readonly ownerName?: string
  /** Primary project id, absent under the same conditions as `projectTitle`. Lets the calendar filter by project identity. */
  readonly projectId?: string
  /** Whether the responsible owner is a person or an agent, when an owner is assigned. */
  readonly ownerKind?: 'person' | 'agent'
}

/** A readable task with a due instant. */
export interface PlannerDueTask extends PlannerTaskSummary {
  readonly due: string
}

/** One project milestone that has a date. */
export interface PlannerMilestone {
  /** Milestone identity within its project's active plan. */
  readonly id: string
  /** Owning project. */
  readonly projectId: string
  /** Owning project's title. */
  readonly projectTitle: string
  /** Milestone title. */
  readonly title: string
  /** Canonical ISO-8601 instant the calendar shows it on. */
  readonly date: string
  /** `accepted` when `date` is the acceptance instant; `due` when it is the latest due date of its linked tasks. */
  readonly basis: 'accepted' | 'due'
  /** Linked tasks counted by the plan. */
  readonly total: number
  /** Linked tasks the plan counts as completed. */
  readonly completed: number
  /** Linked task pages the member may read. */
  readonly tasks: readonly { readonly id: string; readonly title: string }[]
}

/** Tasks and capacity lanes for the signed-in member. */
export interface PlannerView {
  /** Epoch milliseconds when the Host assembled the view. */
  readonly generatedAt: number
  /** The member's active tasks, title order. */
  readonly tasks: readonly PlannerTask[]
  /** Every dated task the member may read, due-date then title order. */
  readonly dueTasks: readonly PlannerDueTask[]
  /** Dated milestones of the projects the member may read, date then title order. */
  readonly milestones: readonly PlannerMilestone[]
  /** Residents in the member's Space whose persona page the member may read, in registry order. */
  readonly lanes: readonly PlannerLane[]
  /** Whether the two configured property ids are non-empty and distinct. */
  readonly propertiesConfigured: boolean
  /** Tasks use member-owned calendar blocks when neither date property is configured. */
  readonly personalTaskBlocks?: boolean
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

/** Kind of a member-owned planner time block. */
export type PlannerBlockKind = 'task' | 'event' | 'focus' | 'proposal'

/** One hour-level time block on the planner grid. */
export interface PlannerBlock {
  /** Stable identifier of the time block. */
  readonly id: PlannerBlockId
  /** Display title of the block. */
  readonly title: string
  /** Block category. */
  readonly kind: PlannerBlockKind
  /** Canonical ISO-8601 start instant. */
  readonly start: string
  /** Canonical ISO-8601 end instant. */
  readonly end: string
  /** Linked task page id, when this block schedules a task. */
  readonly taskId?: string | undefined
  /** Native Space Agent identifier when an authorized work set produced the proposal. */
  readonly proposedBy?: string | undefined
  /** Display name of the proposing Agent when its persona is visible. */
  readonly proposedByName?: string
  /** Increases with every stored change; an update names the revision it was based on. */
  readonly revision: number
}

/** Input to create a planner time block. */
export interface PlannerCreateBlockRequest {
  /** Display title of the block. */
  readonly title: string
  /** Block category. */
  readonly kind: Exclude<PlannerBlockKind, 'proposal'>
  /** ISO-8601 start instant. */
  readonly start: string
  /** ISO-8601 end instant. */
  readonly end: string
  /** Optional linked task page id. */
  readonly taskId?: string | undefined
}

/** Input to update an existing planner time block. */
export interface PlannerUpdateBlockRequest {
  /** Identifier of the block to update. */
  readonly id: PlannerBlockId
  /** Revision the caller edited; any other stored revision refuses the update. */
  readonly expectedRevision: number
  /** Updated display title. */
  readonly title?: string
  /** Updated ISO-8601 start instant. */
  readonly start?: string
  /** Updated ISO-8601 end instant. */
  readonly end?: string
  /** Updated block category (for example promoting `proposal` to `task` or `focus`). */
  readonly kind?: Exclude<PlannerBlockKind, 'proposal'>
}

/** Input to delete a planner time block. */
export interface PlannerDeleteBlockRequest {
  /** Identifier of the block to remove. */
  readonly id: PlannerBlockId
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
    /** The block changed after the caller read it, so nothing was written. `current` is the stored block. */
    'planner/block-conflict': {
      readonly current: PlannerBlock
    }
    /** No readable task has the requested page id. */
    'planner/not-found': {
      readonly pageId: string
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
