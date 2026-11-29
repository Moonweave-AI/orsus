/**
 * Wire types for the automation editor. Drafts are flat records so a browser can edit them
 * without sending a nested condition tree. The Host compiles a draft before it calls the engine.
 */

import type { SessionId, SessionSeq } from '@moonweaveai/dsh-session/types'

/** One named choice offered to the editor. */
export interface NamedOption {
  readonly id: string
  readonly name: string
}

/** Agents, teams, and channels a rule can name. A missing list means its service is not composed. */
export interface AutomationDirectory {
  /** Agents an ask-resident action can run as. */
  readonly executors?: readonly NamedOption[]
  /** Organization teams a rule can be bound to. */
  readonly teams?: readonly NamedOption[]
  /** The member's chat channels a rule can be bound to. */
  readonly channels?: readonly NamedOption[]
}

/** The team or channel a rule works for. It does not change what the rule matches or where it runs. */
export interface BindingDraft {
  readonly kind: 'team' | 'channel'
  readonly id: string
}

/** A settled assistant reply from the rule creator's original Session, using its own sequence. */
export interface RuleProposalRequest {
  readonly sessionId: SessionId
  readonly seq: SessionSeq
}

/** The reviewer chooses a writable scope before enabling the exact proposal recorded in the Session. */
export type RuleProposalDecisionRequest = RuleProposalRequest & (
  | { readonly kind: 'enable'; readonly scopePage: string }
  | { readonly kind: 'discard' }
)

/** State of a proposal and the scopes the current member may choose. */
export type RuleProposalView =
  | { readonly kind: 'pending'; readonly draft: EditorDraft; readonly pages: readonly PageOption[]; readonly limits: EditorLimits }
  | { readonly kind: 'enabled'; readonly name: string; readonly ruleId?: string }
  | { readonly kind: 'discarded'; readonly name: string }

/** One editable row of a condition or an action. */
export interface RowDraft {
  /** Condition or action kind. */
  readonly kind: string
  /** Field values keyed by the vocabulary field name. */
  readonly fields: Readonly<Record<string, string>>
}

/** The form the page edits and sends back on save. */
export interface EditorDraft {
  /** Rule name. */
  readonly name: string
  /** Scope page id. An update must repeat the stored scope. */
  readonly scopePage: string
  /** Bound team or channel; absent for none. */
  readonly binding?: BindingDraft
  /** Whether the stored rule should be enabled. */
  readonly enabled: boolean
  /** Record the authorizer's approval of the current external actions. */
  readonly approveExternal: boolean
  /** Trigger kind. */
  readonly triggerKind: string
  /** Trigger parameters. */
  readonly triggerFields: Readonly<Record<string, string>>
  /** How the condition rows combine. */
  readonly combiner: 'all' | 'any'
  /** Flat condition rows. Ignored when `conditionsLocked` is true. */
  readonly conditions: readonly RowDraft[]
  /** Action rows, in order. */
  readonly actions: readonly RowDraft[]
  /** Keep the stored condition tree instead of the rows. */
  readonly conditionsLocked: boolean
  /** Overlap policy of the rule; absent keeps the engine default. */
  readonly overlap?: string
}

/** Counts the editor enforces. They are deployment settings, not protocol constants. */
export interface EditorLimits {
  /** Most actions in one draft. */
  readonly maxActions: number
  /** Most condition rows in one draft. */
  readonly maxConditions: number
  /** Most characters of one draft field. */
  readonly maxFieldChars: number
}

/** A page the caller can read, offered as a scope or a sample record. */
export interface PageOption {
  /** Page id. */
  readonly id: string
  /** Current title. */
  readonly title: string
  /** Whether the caller can write the page now. */
  readonly canWrite: boolean
}

/** Where a listed rule came from. */
export type RuleOrigin = 'native' | 'space-property-automation' | 'space-button'

/** One rule projected for the editor. */
export interface AutomationCard {
  /** Rule id. */
  readonly id: string
  /** Rule name. */
  readonly name: string
  /** Scope page id. */
  readonly scopePage: string
  /** Scope page title, when the page is still readable. */
  readonly scopeTitle: string
  /** Authorizer principal id. */
  readonly authorizer: string
  /** Whether the authorizer can write the scope page now. */
  readonly authorizerActive: boolean
  /** Whether the rule is enabled. */
  readonly enabled: boolean
  /** Whether the viewer owns and may edit this native rule. */
  readonly editable?: boolean
  /** Last recorded run that the viewer may read. */
  readonly latest?: Pick<RunCard, 'startedAt' | 'outcome'>
  /** Up to fourteen recent run outcomes whose records the viewer may read, newest first. */
  readonly recentRuns?: readonly Pick<RunCard, 'id' | 'startedAt' | 'outcome'>[]
  /** Stored revision. */
  readonly revision: number
  /** Rule source. */
  readonly origin: RuleOrigin
  /** Epoch milliseconds of the last store. */
  readonly updatedAt: number
  /** Whether the current external actions have a standing approval. */
  readonly externalApproved: boolean
  /** Form state for this rule. */
  readonly draft: EditorDraft
}

/** Rules and sample pages for the signed-in member. */
export interface AutomationList extends AutomationDirectory {
  /** Rules the caller can read, newest update first. */
  readonly rules: readonly AutomationCard[]
  /** Readable pages in the caller's Space. */
  readonly pages: readonly PageOption[]
  /** True when more readable rules exist than `maxListedRules`. */
  readonly truncated: boolean
  /** Limits the page uses while editing. */
  readonly limits: EditorLimits
  /** A local product Session can supply logged rule proposals to this member. */
  readonly canReviewProposals?: true
}

/** Save a new rule, or replace a stored native rule. */
export interface SaveRequest {
  /** Stored rule id. Absent when creating. */
  readonly id?: string
  /** Revision the editor last read. Required when `id` is set. */
  readonly expectedRevision?: number
  /** The form. */
  readonly draft: EditorDraft
}

/** Delete a stored native rule. */
export interface RemoveRequest {
  /** Stored rule id. */
  readonly id: string
  /** Revision the editor last read. */
  readonly expectedRevision: number
}

/** Read the run history of one rule. */
export interface HistoryRequest {
  /** Stored rule id. */
  readonly id: string
}

/** Dry-run a stored rule against one sample record. */
export interface TestRequest {
  /** Stored rule id. */
  readonly id: string
  /** Record page the sample event is about. */
  readonly samplePageId: string
}

/** Ask what Run now would do before confirming it. */
export interface RunNowRequest {
  /** Stored rule id. */
  readonly id: string
  /** Revision the member confirmed. Absent when only previewing. */
  readonly confirmedRevision?: number
}

/** What Run now would do. */
export interface RunNowView {
  /** Revision the preview describes. */
  readonly revision: number
  /** Action kinds that would run, in order. */
  readonly wouldRun: readonly string[]
  /** Whether an external action would wait for approval. */
  readonly needsApproval: boolean
  /** Whether the rule is disabled. Run now still runs it once. */
  readonly disabled: boolean
}

/** What a dry run would do. No action is performed. */
export interface TestView {
  /** Whether the sample matches the trigger and the rule's scope. */
  readonly matched: boolean
  /** Whether the conditions pass. False when `matched` is false. */
  readonly conditionsPassed: boolean
  /** Action kinds that would run, in order. */
  readonly wouldRun: readonly string[]
  /** Whether an external action would wait for approval. */
  readonly needsApproval: boolean
}

/** One stored receipt, without inbox identifiers. */
export interface ReceiptCard {
  /** Position in the rule. */
  readonly index: number
  /** Action kind. */
  readonly kind: string
  /** Receipt status. */
  readonly status: string
  /** Short engine detail, when one was stored. */
  readonly detail?: string
  /** Milliseconds the action took, when the engine measured it. */
  readonly durationMs?: number
  /** Session the action started, for an ask-resident action. */
  readonly sessionId?: string
}

/** One stored run projected for the page. */
export interface RunCard {
  /** Run id. */
  readonly id: string
  /** Overall outcome. */
  readonly outcome: string
  /** Epoch milliseconds. */
  readonly startedAt: number
  /** Epoch milliseconds, when the run finished. */
  readonly finishedAt?: number
  /** Why the run was skipped or denied, when the engine stored a reason. */
  readonly reason?: string
  /** Principal who started the run with Run now; absent for runs an event started. */
  readonly manualBy?: string
  /** Action receipts. */
  readonly receipts: readonly ReceiptCard[]
}

/** Run history of one rule. */
export interface HistoryView {
  /** Whether the authorizer can write the scope page now. */
  readonly authorizerActive: boolean
  /** Newest runs first. */
  readonly runs: readonly RunCard[]
}

/* jscpd:ignore-start -- the browser face does not load Host automations types; no signal trigger here. */
/** A trigger the Host can store. */
export type CompiledTrigger =
  | { readonly kind: 'record.created' }
  | { readonly kind: 'record.status.changed'; readonly from?: string; readonly to?: string }
  | { readonly kind: 'record.property.changed'; readonly propertyId: string }
  | { readonly kind: 'record.due'; readonly leadMinutes: number }
  | { readonly kind: 'record.button'; readonly propertyId: string }
  | { readonly kind: 'comment.created' }
  | { readonly kind: 'mention' }
  | { readonly kind: 'chat.message'; readonly channel?: string }
  | { readonly kind: 'form.submitted'; readonly formPageId?: string }
  | { readonly kind: 'webhook'; readonly hook: string }
  | { readonly kind: 'schedule'; readonly everyMinutes: number }
  | {
    readonly kind: 'schedule'
    readonly weekly: { readonly days: readonly number[]; readonly minute: number }
    readonly utcOffsetMinutes: number
  }
  | { readonly kind: 'schedule'; readonly cron: string; readonly utcOffsetMinutes: number }
/* jscpd:ignore-end */

/** A leaf condition the Host can store. */
export type CompiledLeaf =
  | {
    readonly kind: 'property'
    readonly propertyId: string
    readonly op: 'eq' | 'neq' | 'contains' | 'gt' | 'gte' | 'lt' | 'lte' | 'empty' | 'not-empty'
    readonly value?: string | number
  }
  | { readonly kind: 'member'; readonly field: 'assignee' | 'actor' | 'creator'; readonly in: readonly string[] }
  | { readonly kind: 'label'; readonly mode: 'any' | 'all' | 'none'; readonly labels: readonly string[] }
  | {
    readonly kind: 'time-window'
    readonly days: readonly number[]
    readonly fromMinute: number
    readonly toMinute: number
    readonly utcOffsetMinutes: number
  }

/** A one-level condition group. */
export interface CompiledGroup {
  /** Combiner. */
  readonly kind: 'all' | 'any'
  /** Leaf conditions. */
  readonly of: readonly CompiledLeaf[]
}

/** JSON value accepted in `mcp-call` arguments. */
export type DraftJson = string | number | boolean | null | readonly DraftJson[] | { readonly [key: string]: DraftJson }

/** An action the Host can store. Resident ids are plain strings until the Host brands them. */
export type CompiledAction =
  | { readonly kind: 'set-property'; readonly propertyId: string; readonly value: string }
  | { readonly kind: 'move'; readonly parentId: string | null }
  | { readonly kind: 'create-record'; readonly title: string; readonly recordKind: 'content' | 'task'; readonly parentId?: string }
  | { readonly kind: 'assign'; readonly agentId: string | null }
  | { readonly kind: 'notify'; readonly to: readonly string[]; readonly text: string }
  | {
    readonly kind: 'ask-resident'
    readonly resident: string
    readonly instruction: string
    readonly autonomyCap: 0 | 1 | 2 | 3 | 4
    readonly budgetCap: number
  }
  | { readonly kind: 'mcp-call'; readonly server: string; readonly tool: string; readonly args: { readonly [key: string]: DraftJson } }
  | {
    readonly kind: 'http'
    readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
    readonly url: string
    readonly body?: string
  }
  | { readonly kind: 'a2a-call'; readonly peer: string; readonly text: string; readonly actor: string; readonly taskId?: string; readonly contextId?: string }

/** A draft that passed the editor limits. */
export interface CompiledDraft {
  /** Trimmed rule name. */
  readonly name: string
  /** Scope page id. */
  readonly scopePage: string
  /** Bound team or channel; absent for none. */
  readonly binding?: BindingDraft
  /** Enabled flag. */
  readonly enabled: boolean
  /** Whether this save approves external actions. */
  readonly approveExternal: boolean
  /** Whether the Host must keep the stored condition tree. */
  readonly conditionsLocked: boolean
  /** Overlap policy; absent keeps the engine default. */
  readonly overlap?: 'allow' | 'skip' | 'queue' | 'cancel'
  /** Compiled trigger. */
  readonly trigger: CompiledTrigger
  /** Compiled flat group. Unused when `conditionsLocked` is true. */
  readonly conditions: CompiledGroup
  /** Compiled actions. */
  readonly actions: readonly CompiledAction[]
}

/** One historical snapshot of a rule stored on save. */
export interface AutomationRevisionView {
  /** Monotonic rule revision number recorded by the engine. */
  readonly revision: number
  /** Epoch milliseconds when this revision was captured. */
  readonly savedAt: number
  /** Principal who saved this revision. */
  readonly savedBy: string
  /** Rule name at this revision. */
  readonly name: string
  /** Enabled flag at this revision. */
  readonly enabled: boolean
}

/** Request for a rule's recorded revision history. */
export interface RevisionsRequest {
  /** Rule id to inspect. */
  readonly id: string
}

/** Request to restore a rule to a previously recorded revision. */
export interface RestoreRevisionRequest {
  /** Rule id to restore. */
  readonly id: string
  /** Revision number to restore from history. */
  readonly revision: number
  /** Current revision last read by the caller (optimistic concurrency check). */
  readonly expectedRevision: number
  /** Explicit approval to enable external actions from the restored revision. */
  readonly approveExternal?: boolean
}

declare module '@moonweaveai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** A live verified Space member is required. */
    'automationsPage/unauthenticated': { readonly reason: string }
    /** The member cannot perform this operation, or the authorizer's access lapsed. */
    'automationsPage/forbidden': { readonly reason: string }
    /** The rule or page is absent, outside this Space, or not readable. */
    'automationsPage/not-found': { readonly reason: string }
    /** The rule revision moved before the write. */
    'automationsPage/conflict': { readonly reason: string }
    /** The draft or the sample event is not acceptable. */
    'automationsPage/invalid': { readonly reason: string }
    /** The engine refused the operation and stored nothing further. */
    'automationsPage/refused': { readonly reason: string }
  }
}
