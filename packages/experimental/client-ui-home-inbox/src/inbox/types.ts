/**
 * Wire types of the Inbox Remote namespace. The file imports no other package, so the browser bundle and the Host
 * controller share it. The package root re-exports them.
 * @module @moonweaveai/dsh-experimental-client-ui-home-inbox/inbox/types
 */

import type { InboxRisk, PlainApproval } from './risk.ts'

/** Wire sections, in the order the Host places items. The page shows `important` as Priority and every other section as Other. */
export const INBOX_SECTIONS = ['important', 'other', 'later', 'cleared'] as const

/** One visible section. */
export type InboxSection = (typeof INBOX_SECTIONS)[number]

/**
 * Kinds a human settles with approve or reject. Mention, assignment, reminder, brief, and alert are acknowledged
 * with done.
 */
export const DECISION_KINDS = ['approval', 'draft', 'requisition', 'proposal'] as const

/** Decisions `humanInbox.decide` accepts. */
export const INBOX_DECISIONS = ['approved', 'rejected', 'done'] as const

/** A decision the page can send. */
export type InboxDecisionName = (typeof INBOX_DECISIONS)[number]

/**
 * How long an approval applies, in the order the Allow menu lists them: this call only, the rest of the call's
 * Session, one hour, or always (a charter permission change from `ask` to `write`).
 */
export const INBOX_ALLOWANCE_SCOPES = ['once', 'session', 'hour', 'always'] as const

/** One approval reach. */
export type InboxAllowanceScope = (typeof INBOX_ALLOWANCE_SCOPES)[number]

/** One choice of a question the agent asked. */
export interface InboxQuestionOptionView {
  /** Label the answer echoes. */
  readonly label: string
  /** Supporting text, when the asker gave one. */
  readonly description?: string
}

/** One question of a `question` item. */
export interface InboxQuestionItemView {
  /** Id the answer echoes. */
  readonly id: string
  /** The question text. */
  readonly question: string
  /** Supporting detail kept out of the option labels. */
  readonly detail?: string
  /** Short heading of the question. */
  readonly header?: string
  /** Offered choices; absent asks for free text. */
  readonly options?: readonly InboxQuestionOptionView[]
  /** Whether more than one option may be chosen. */
  readonly multiSelect?: boolean
}

/** The answer to one question. */
export interface InboxQuestionAnswerItem {
  /** Question id. */
  readonly id: string
  /** Chosen option labels. */
  readonly selected: readonly string[]
  /** Free-text answer. */
  readonly custom?: string
}

/** The content of a `question` item and, once answered, the answers. */
export interface InboxQuestionView {
  /** Questions in the order the agent asked them. */
  readonly questions: readonly InboxQuestionItemView[]
  /** Present once a member answered. */
  readonly answers?: readonly InboxQuestionAnswerItem[]
}

/** A task the item asks the viewer to review. */
export interface InboxReviewView {
  /** Space that holds the task. */
  readonly spaceId: string
  /** Task page id; Accept and Request changes act on it. */
  readonly taskId: string
}

/**
 * An action the viewer can run from an alert. `retry` runs the failed schedule again on the Host and is sent to
 * `act` with its `index`. `reauth` names the provider whose sign-in expired; the page opens the sign-in surface and
 * sends nothing, because the human-guided authorization flow runs where the member can answer its prompts.
 */
export type InboxActionView =
  | {
    /** Position in the item's action list; `act` takes it. */
    readonly index: number
    /** Runs the failed schedule again. */
    readonly kind: 'retry'
  }
  | {
    /** Position in the item's action list. */
    readonly index: number
    /** Opens the sign-in surface. */
    readonly kind: 'reauth'
    /** Provider whose credential needs signing in again. */
    readonly provider: string
  }

/** Who decided a settled item and how far the approval reaches. */
export interface InboxDecisionView {
  /** Display name of the decider. */
  readonly by: string
  /** Epoch milliseconds of the decision. */
  readonly at: number
  /** Reach of an approved tool approval. */
  readonly scope?: InboxAllowanceScope
}

/** Evidence the poster stored on an item. Absent fields were empty. */
export interface InboxBasisView {
  /** Trigger description, when the poster recorded one. */
  readonly trigger?: string
  /** Triage verdict, when the poster recorded one. */
  readonly triage?: string
  /** Fact ids the item relies on, when any were recorded. */
  readonly facts?: readonly string[]
  /** Unified diff, when the poster recorded one. */
  readonly diff?: string
}

export type { InboxRisk }

/** Lifecycle states the human inbox stores. */
export type InboxItemStateName = 'open' | 'approved' | 'rejected' | 'done' | 'expired'

/** The one tool call an approval item decides, as the page shows it before Approve. */
export interface InboxToolCallView {
  /** Tool the agent will run. */
  readonly toolName: string
  /** Plugin whose permission requires the approval, when the requesting policy described the call. */
  readonly pluginId?: string
  /** Complete stored argument JSON text; absent when the requesting policy did not describe the call. */
  readonly arguments?: string
  /**
   * Lifetimes the Allow menu offers for this call. Absent means every scope. A sensitive call, such as a command or an
   * outside send, lists only `once` and `always`: the Host takes `once` for any other choice.
   */
  readonly allowanceScopes?: readonly InboxAllowanceScope[]
}

/**
 * What the viewer may decide on one open decision item, as the Host's decision check computed it when the view was
 * assembled. The Host checks again when it decides.
 */
export interface InboxDecisionAuthority {
  /** Whether the viewer may approve. */
  readonly canApprove: boolean
  /** Whether the viewer may reject. */
  readonly canReject: boolean
  /**
   * Why an action is refused. `owner`: it needs the current owner of the deciding Space. `authorizer`: approving an
   * automation request needs its current authorizer with write access to the rule page.
   */
  readonly limit?: 'owner' | 'authorizer'
}

/** One inbox item as the page lists and opens it. */
export interface InboxRow {
  /** Present on an open decision item. */
  readonly authority?: InboxDecisionAuthority
  /** Inbox item id. */
  readonly id: string
  /** Stored kind. */
  readonly kind: string
  /** Item title. */
  readonly title: string
  /** Item body. The list clamps it to two lines; the detail shows it in full. */
  readonly body: string
  /** Visible section derived from the kind, state, and stored section. */
  readonly section: InboxSection
  /** Section string stored on the item. */
  readonly storedSection: string
  /** Whether the viewer can return this item from their Later queue. */
  readonly deferred?: boolean
  /** Epoch milliseconds when the viewer's timed Later entry ends. */
  readonly snoozedUntil?: number
  /** Current acknowledgement sequence when the viewer can reopen it. */
  readonly completion?: number
  /** Whether the original sender can receive the viewer's reply in this Space. */
  readonly canReply?: boolean
  /** Lifecycle state. */
  readonly state: InboxItemStateName
  /** Display name of the poster, or the member id when the Host cannot resolve a name. */
  readonly from: string
  /** Whether the poster is an agent. */
  readonly fromAgent: boolean
  /** Epoch milliseconds when the item was posted. */
  readonly createdAt: number
  /** Epoch milliseconds after which an open item expires, when the poster set one. */
  readonly expiresAt?: number
  /** Evidence shown in the basis panel. */
  readonly basis: InboxBasisView
  /** Whether the viewer has read the item. */
  readonly read: boolean
  /** The sandbox-derived risk sentence the Host stored with the approval. */
  readonly riskNote?: string
  /** Present on a `question` item. */
  readonly question?: InboxQuestionView
  /** Structured draft the item asks the viewer to approve. */
  readonly draft?: { readonly to: readonly string[]; readonly subject?: string; readonly body: string }
  /** Present on a task-review row; its decision accepts the task or asks for changes. */
  readonly review?: InboxReviewView
  /** Actions of an alert that the Host can perform. */
  readonly actions?: readonly InboxActionView[]
  /** Set when an ordinary Session answers this request; the Inbox shows it and cannot decide it. */
  readonly mirrored?: true
  /** Who decided the item, once it is settled. */
  readonly decision?: InboxDecisionView
  /** Present when approving the item runs a tool call. */
  readonly toolCall?: InboxToolCallView
  /** The call the item is about, in words; absent when the item names no tool. */
  readonly plain?: PlainApproval
  /** Risk class of an open decision, assigned by the Host; absent on other items. */
  readonly risk?: InboxRisk
  /** Service that raised a system alert, such as `automations` or `watchdog`. Absent for other items. */
  readonly alertSource?: string
  /**
   * Present when the row is a Space notice instead of a stored inbox item. It accepts only `done`; `from` is empty and
   * the notice cannot be deferred, replied to, or reopened.
   */
  readonly notice?: {
    /** Space that holds the page. */
    readonly spaceId: string
    /** Page the notice is about. */
    readonly pageId: string
    /** Whether that page is a task. */
    readonly task: boolean
  }
}

/** Signed-in member of one Space. */
export interface InboxViewer {
  /** Space the member signed in to. */
  readonly spaceId: string
  /** The member's principal id. */
  readonly principalId: string
}

/** The member's scanned inbox. */
export interface InboxView {
  /** Epoch milliseconds when the Host assembled the view. */
  readonly generatedAt: number
  /** Member the view was assembled for. */
  readonly viewer: InboxViewer
  /** Scanned items, newest first, each placed in one visible section. */
  readonly items: readonly InboxRow[]
  /** True when `home.inboxScanLimit` left rows out. Open decisions are never left out. */
  readonly truncated: boolean
}

/** One `decide` call. The page sends only ids that accept the decision. */
export interface InboxDecisionRequest {
  /** Item ids, in the order to settle them. */
  readonly ids: readonly string[]
  /** Decision to apply to every id. */
  readonly decision: InboxDecisionName
  /** Note stored on each audit row, when the member wrote one. */
  readonly note?: string
  /** Reach of an approval of one tool call; the Host takes `once` when absent. Only an approval takes one. */
  readonly scope?: InboxAllowanceScope
  /**
   * Member who made the decision, for a call sent some time after the click. The Host refuses the whole call with
   * `inbox/identity-changed` when another member is signed in by then.
   */
  readonly viewer?: InboxViewer
}

/** Answer an open question item. */
export interface InboxAnswerRequest {
  /** Question item id. */
  readonly id: string
  /** One answer per question of the item. */
  readonly answers: readonly InboxQuestionAnswerItem[]
}

/** Search every stored item of the viewer, past the rows `list` returns. */
export interface InboxSearchRequest {
  /** Text to find in an item's title, body or sender name, ignoring case. At most 200 characters. */
  readonly query: string
}

/** Stored items that match a search. */
export interface InboxSearchResult {
  /** Matching items, newest first, in the same form `list` returns. Space notices and task reviews are not searched. */
  readonly items: readonly InboxRow[]
  /** True when `home.inboxSearchLimit` left older items unread. */
  readonly truncated: boolean
}

/** Run one listed action of an alert. */
export interface InboxActRequest {
  /** Alert item id. */
  readonly id: string
  /** `index` of the action from the row. */
  readonly index: number
}

/** Set the viewer's read flag. */
export interface InboxReadRequest {
  /** Item ids; Space notice rows are refused because they carry their own read state. */
  readonly ids: readonly string[]
  /** Whether the viewer has read them. */
  readonly read: boolean
}

/** Update the viewer’s Later queue. */
export interface InboxLaterRequest {
  readonly ids: readonly string[]
  readonly later: boolean
}

/** Snooze open items until the requested Host timestamp. */
export interface InboxSnoozeRequest {
  readonly ids: readonly string[]
  readonly until: number
}

/** Restore the same personal acknowledgement the viewer saw. */
export interface InboxReopenRequest {
  readonly id: string
  readonly completion: number
}

/** Reply to the active human sender of an item. */
export interface InboxReplyRequest {
  readonly id: string
  readonly body: string
}

/**
 * Per-item refusal. Missing items and items outside the recipient's Inbox share `not-found`.
 * `role-required` reports a recipient who no longer holds the role or page access that deciding the item needs.
 * `forbidden` remains accepted by the wire codec for older clients and servers. `question-closed`: the asking Session
 * no longer waits for this answer. `action-failed`: the Host started the action and it failed.
 */
export type InboxDecisionFailureCode =
  'not-found' | 'not-open' | 'forbidden' | 'invalid' | 'closed' | 'role-required' | 'question-closed' | 'action-failed'

/** One id the service refused. */
export interface InboxDecisionFailure {
  /** Item id from the request. */
  readonly id: string
  /** Refusal reported by `humanInbox.decide`. */
  readonly code: InboxDecisionFailureCode
}

/** Result of applying an operation to one or more Inbox items. */
export interface InboxDecisionReport {
  /** Ids for which the operation succeeded, including idempotent requests. */
  readonly settled: readonly string[]
  /** Ids the service refused. Settled ids are not listed here. */
  readonly failed: readonly InboxDecisionFailure[]
}

declare module '@moonweaveai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The call lacked a verified Space member Peer. */
    'inbox/unauthenticated': {
      readonly reason: string
    }
    /** The decision request failed the page's checks, so nothing was sent to the inbox. */
    'inbox/invalid-request': {
      readonly reason: string
    }
    /** A delayed decision arrived while another member was signed in; nothing was decided. */
    'inbox/identity-changed': {}
  }
}
