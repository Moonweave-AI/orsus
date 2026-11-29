/**
 * Wire types and error mappings of the Home Remote namespace. The file has no value imports, so the browser bundle
 * and the Host controller share it.
 * @module @moonweaveai/dsh-experimental-client-ui-home-inbox/types
 */

import type { InboxRisk, PlainApproval } from '../inbox/risk.ts'
import type { InboxDecisionAuthority } from '../inbox/types.ts'

/** Authorization state the Home page derives for one resident from live Host services. */
export type ResidentHeartbeat = 'running' | 'idle' | 'warning'

/** Why a resident is in the `warning` heartbeat state. */
export type ResidentWarning = 'paused' | 'budget-exceeded' | 'budget-near'

/** Lifecycle state of a listed resident; archived residents are not listed. */
export type HomeResidentState = 'probation' | 'active' | 'dormant'

/** Item kinds that a human settles with an approve or reject decision. */
export type HomeAwaitingKind = 'approval' | 'draft' | 'requisition' | 'proposal'

/** Home sections the member can reorder and hide, in the default order. */
export const HOME_SECTIONS = ['away', 'setup', 'needs', 'today'] as const

/** One Home section. */
export type HomeSectionId = (typeof HOME_SECTIONS)[number]

/** Manual step the viewer may take on a human-owned task without a run. */
export type HomeTaskAction = 'start' | 'submit' | 'accept'

/** One open dated task of the Space that the viewer may read. */
export interface HomeDueCandidate {
  /** Task page id. */
  readonly id: string
  /** Task title. */
  readonly title: string
  /** Stored ISO-8601 deadline. Midnight UTC names a calendar date without a time of day. */
  readonly due: string
  /** Whether the viewer owns it as human work: no agent assignee and no run. Only these rows are listed. */
  readonly mine: boolean
  /** Manual steps the Space offers the viewer now. Absent when the Host did not check or none applies. */
  readonly actions?: readonly HomeTaskAction[]
}

/**
 * The Space's due work and the viewer's share of it. The browser decides what is overdue or due today,
 * because a date without a time of day belongs to the viewer's local day.
 */
export interface HomeDue {
  /** Overdue tasks and tasks that can fall on the viewer's local today in any time zone. */
  readonly candidates: readonly HomeDueCandidate[]
  /** `home.dueTaskLimit`. */
  readonly limit: number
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
  /** What the viewer may decide now. */
  readonly authority?: InboxDecisionAuthority
  /** The call the item is about, in words; absent when the item names no tool. */
  readonly plain?: PlainApproval
  /** Present when approving runs a tool call. Home does not show the call, so it offers no Approve for the item. */
  readonly runsToolCall?: true
  /** Risk class the Host assigned from the sandbox policy and tool, as the Inbox shows it. */
  readonly risk?: InboxRisk
}

/** Why a task needs the viewer. */
export type HomeAttentionReason = 'review' | 'blocked' | 'failed'

/** One task the viewer owns that is waiting for the viewer: a result to review, a blocked run, or a failed run. */
export interface HomeAttentionTask {
  /** Task page id. */
  readonly id: string
  /** Task title. */
  readonly title: string
  /** `review`: a result awaits acceptance. `blocked`: a run waits for input. `failed`: the latest run failed. */
  readonly reason: HomeAttentionReason
}

/** Choices offered by quick capture, read from the Space under the viewer's access. */
export interface HomeCaptureChoices {
  /** Active projects the viewer may file a task in. */
  readonly projects: readonly { readonly id: string; readonly title: string }[]
  /** Active non-guest human members, the viewer included. */
  readonly people: readonly { readonly id: string; readonly name: string }[]
  /** Active agents that may own tasks. `role` is the charter role title of a resident agent, when it has one. */
  readonly agents: readonly { readonly id: string; readonly name: string; readonly role?: string }[]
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
  /** Spend since the start of the Host's day, from the payer ledger when connected, in US dollars. */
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

/** Completed steps in the current member’s Space, from the authorized workspace snapshot. */
export interface HomeSetupProgress {
  /** Whether another human member is active. */
  readonly invite: boolean
  /** Whether a folder is mounted. */
  readonly folder: boolean
  /** Whether an active project exists. */
  readonly project: boolean
  /** Whether the member can read an existing resident. */
  readonly agent: boolean
  /** Whether a non-draft business task exists. */
  readonly task: boolean
}

/** Duty admissions on a calendar day in the Host's timezone. */
export interface HomeActivityDay {
  /** Epoch milliseconds at the start of the day. */
  readonly dayStart: number
  /** Admitted duty activations recorded on this day. */
  readonly activations: number
  /** USD recorded by the budget ledger for the readable residents with payer accounts. */
  readonly recordedSpendUsd?: number
}

/** The last seven Host-local days for the viewer's readable residents. */
export interface HomeActivityTrend {
  /** Oldest day first. */
  readonly days: readonly HomeActivityDay[]
  /** Whether the record limit omitted duty history in the window. */
  readonly truncated: boolean
}

/** The member's Home layout. */
export interface HomeSectionLayout {
  /** Every section id, in the member's order. */
  readonly order: readonly HomeSectionId[]
  /** Section ids the member hides; they stay in `order`. */
  readonly hidden: readonly HomeSectionId[]
  /** Whether this Host stores a layout. Without member preferences the page offers no Customize Home. */
  readonly customizable: boolean
}

/** One run that ended after the member's last visit. */
export interface HomeAwayRun {
  /** Run id. */
  readonly id: string
  /** Task page the run worked on. */
  readonly taskId: string
  /** Task title. */
  readonly title: string
  /** `finished`: the run submitted its result. `failed`: the run failed. */
  readonly outcome: 'finished' | 'failed'
  /** Epoch milliseconds when the run ended. */
  readonly endedAt: number
}

/** Runs of tasks the viewer can read that ended after the viewer's last Home visit. */
export interface HomeAway {
  /** Epoch milliseconds of the last visit the summary starts from. */
  readonly since: number
  /** Runs that submitted a result since then, including those beyond `items`. */
  readonly finished: number
  /** Runs that failed since then, including those beyond `items`. */
  readonly failed: number
  /** Newest runs first, limited to `home.awayRunLimit`. */
  readonly items: readonly HomeAwayRun[]
}

/** Everything the Home page shows for the signed-in member. */
export interface HomeView {
  /** Epoch milliseconds when the Host assembled the view. */
  readonly generatedAt: number
  /** Current authorized Space title. */
  readonly spaceName?: string
  /** Display name of the authenticated member, when available. */
  readonly viewerName?: string
  /** Recorded duty activity for the viewer's readable residents. */
  readonly activityTrend?: HomeActivityTrend
  /** Dated tasks of the viewer and the limits the page applies to them. */
  readonly due: HomeDue
  /** Open decision items, newest first, limited to the page size. */
  readonly awaiting: readonly HomeAwaitingItem[]
  /** Number of open decision items, including those beyond the listed ones. */
  readonly awaitingTotal: number
  /** Tasks owned by the viewer that wait for the viewer, newest page update first, limited to the page size. */
  readonly attention: readonly HomeAttentionTask[]
  /** Number of such tasks, including those beyond the listed ones. */
  readonly attentionTotal: number
  /** Projects and assignees quick capture offers. */
  readonly captureChoices: HomeCaptureChoices
  /** Currently open items first received since the start of the Host's day. */
  readonly awaitingToday?: number
  /** Newest brief, when one exists. */
  readonly brief?: HomeBrief
  /** Non-archived residents whose persona page the viewer may read, in registry order. */
  readonly residents: readonly HomeResident[]
  /** Setup steps in the current Space. */
  readonly setup?: HomeSetupProgress
  /** Whether this Space member has dismissed the setup checklist. */
  readonly checklistDismissed?: boolean
  /** Section order and visibility of this member. */
  readonly sections: HomeSectionLayout
  /** Epoch milliseconds when this member last left Home; absent before the first visit. */
  readonly lastVisitAt?: number
  /** Finished and failed runs since `lastVisitAt`; absent without a recorded visit. */
  readonly away?: HomeAway
}

/** Store the member's Home layout. */
export interface HomeSectionsRequest {
  /** Section ids in display order. */
  readonly order: readonly HomeSectionId[]
  /** Section ids to hide. */
  readonly hidden: readonly HomeSectionId[]
}

/** Change to one task from a Home row menu. */
export type HomeTaskChange =
  | {
    /** New due instant (`Date.toISOString()` text), or `null` for no due date. */
    readonly kind: 'due'
    readonly due: string | null
  }
  | {
    /** New owner, or `null` to clear it. */
    readonly kind: 'assign'
    readonly assignee: { readonly kind: 'person' | 'agent'; readonly id: string } | null
    /** Task agreement revision the change expects; a changed task refuses with `changed`. Absent uses the current one. */
    readonly expectedRevision?: number
  }
  | {
    /** A manual step the Space offered the viewer. `submit` and `accept` need a note. */
    readonly kind: 'advance'
    readonly action: HomeTaskAction
    readonly note?: string
  }
  /** Move the task to the trash. */
  | { readonly kind: 'trash' }
  /** Return a trashed task to the tree. */
  | { readonly kind: 'restore' }

/** One task change. */
export interface HomeTaskUpdateRequest {
  /** Task page id. */
  readonly id: string
  /** What to change. */
  readonly change: HomeTaskChange
}

/** Outcome of `updateTask`. `changed` means the task was edited after the page read it, so nothing was written. */
export interface HomeTaskUpdateResult {
  /** `updated`: the Space stored the change. `changed`: the task changed first. */
  readonly outcome: 'updated' | 'changed'
  /**
   * The inverse of a reassignment: the same change back to the previous owner, expecting the revision the
   * reassignment stored. Running it after anyone else touched the task answers `changed`.
   */
  readonly undo?: HomeTaskChange
}

/** Look for an open task with the same title. */
export interface HomeDuplicateRequest {
  /** Title the member is about to capture. */
  readonly title: string
}

/** Open task whose title equals the captured title. */
export interface HomeDuplicateResult {
  /** The first match the viewer can read; absent when none matches. */
  readonly match?: { readonly id: string; readonly title: string }
}

/** Record the member's last Home visit. */
export interface HomeVisitResult {
  /** Epoch milliseconds the Host stored. */
  readonly at: number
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

/** Take back a capture while the task is unchanged. */
export interface HomeUndoCaptureRequest {
  /** Task page id from the capture result. */
  readonly id: string
  /** Revision from the capture result. */
  readonly revision: string
}

/** Outcome of `undoCapture`. `changed` means the task was edited after capture, so it was left in place. */
export interface HomeUndoCaptureResult {
  /** `undone`: the task is in the trash. `changed`: the task changed since capture and stays. */
  readonly outcome: 'undone' | 'changed'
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
