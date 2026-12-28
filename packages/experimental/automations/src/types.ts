/**
 * Browser-safe automation vocabulary: rules, triggers, conditions, actions, runs, the ports a provider
 * plugs into, and the `ctx.automations` Service Definition.
 * @module @moonweaveai/orsus-experimental-automations/types
 */

import type { Branded } from '@moonweaveai/orsus-brand'
import type { AutonomyLevel, PrincipalId, ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { CronSchedule, IntervalSchedule, WeeklySchedule } from './next-fire.ts'

export type { AutonomyLevel, PrincipalId, ResidentId } from '@moonweaveai/orsus-experimental-resident/types'

/** Identifies one automation rule. */
export type AutomationId = Branded<'AutomationId'>

/**
 * Brand a rule id.
 * @param value - id minted by the service, or the `legacy:` id of an adapted Space trigger.
 * @returns the same string with its compile-time brand.
 */
export function AutomationId(value: string): AutomationId {
  return value as AutomationId
}

/** Space-scoped identity of one proposal in a Conversation log. */
export type AutomationProposalId = Branded<'AutomationProposalId'>

/** Outcome of the first committed review of a proposal by one principal. */
export type AutomationProposalDecision =
  | { readonly kind: 'enabled'; readonly ruleId: AutomationId }
  | { readonly kind: 'discarded' }

/** Identifies one stored run. */
export type AutomationRunId = Branded<'AutomationRunId'>

/**
 * Brand a run id.
 * @param value - id derived from a rule id and an event id.
 * @returns the same string with its compile-time brand.
 */
export function AutomationRunId(value: string): AutomationRunId {
  return value as AutomationRunId
}

/** Most characters of any single identifier or short name in a rule. */
export const MAX_NAME_CHARS = 200

/** A draft-only Orsus group trigger stores this prefix and the stable group id in its channel. */
export const REPLY_DRAFT_CHANNEL = 'orsus:reply-draft:'

/** Every trigger kind. */
export const TRIGGER_KINDS = [
  'record.created', 'record.status.changed', 'record.property.changed', 'record.due', 'record.button',
  'comment.created', 'mention', 'chat.message', 'form.submitted', 'signal', 'webhook', 'schedule', 'integration',
] as const

/** Name of a trigger or event kind. */
export type TriggerKind = (typeof TRIGGER_KINDS)[number]

/**
 * A trigger as a caller states it. A weekly or cron timing may leave `utcOffsetMinutes` out: with no `timeZone` either,
 * the engine reads the time in its own zone, or in the zone of the rule being replaced. A stated `0` is UTC.
 */
export type AutomationTriggerInput = OffsetOptional<AutomationTrigger>

type OffsetOptional<T> = T extends { readonly utcOffsetMinutes: number }
  ? Omit<T, 'utcOffsetMinutes'> & { readonly utcOffsetMinutes?: number | undefined }
  : T

/** What makes a rule start. Parameters narrow which events match. */
export type AutomationTrigger =
  | { readonly kind: 'record.created' }
  | { readonly kind: 'record.status.changed'; readonly from?: string | undefined; readonly to?: string | undefined }
  | { readonly kind: 'record.property.changed'; readonly propertyId: string }
  | { readonly kind: 'record.due'; readonly leadMinutes: number }
  | { readonly kind: 'record.button'; readonly propertyId: string }
  | { readonly kind: 'comment.created' }
  | { readonly kind: 'mention' }
  | { readonly kind: 'chat.message'; readonly channel?: string | undefined }
  | { readonly kind: 'form.submitted'; readonly formPageId?: string | undefined }
  | { readonly kind: 'signal'; readonly entity?: string | undefined }
  | { readonly kind: 'webhook'; readonly hook: string }
  /** A change that a connected app reported: the connection and one of the app's triggers. */
  | { readonly kind: 'integration'; readonly connection: string; readonly trigger: string }
  | ({ readonly kind: 'schedule' } & (IntervalSchedule | WeeklySchedule | CronSchedule))

/** What happens when a rule starts while an earlier run of it is still active. */
export const OVERLAP_POLICIES = ['allow', 'skip', 'queue', 'cancel'] as const

/**
 * Overlap policy of a rule. `allow` starts the run at once. `skip` records the new run as skipped. `queue` starts it
 * after earlier runs of the rule finish. `cancel` stops the earlier runs, then starts the new one. A run is active
 * while it dispatches actions or waits for an external-action approval.
 */
export type OverlapPolicy = (typeof OVERLAP_POLICIES)[number]

/** Comparison operators of a property condition. */
export const PROPERTY_OPS = ['eq', 'neq', 'contains', 'gt', 'gte', 'lt', 'lte', 'empty', 'not-empty'] as const

/** Operator of a property condition. `gt`, `gte`, `lt`, and `lte` compare numbers. */
export type PropertyOp = (typeof PROPERTY_OPS)[number]

/** Comparison operators of an event condition. `greater` and `less` compare numbers. */
export const EVENT_OPS = ['equals', 'contains', 'not-equals', 'greater', 'less'] as const

/** Operator of an event condition. */
export type EventOp = (typeof EVENT_OPS)[number]

/** Whose identity a member condition reads. */
export const MEMBER_FIELDS = ['assignee', 'actor', 'creator'] as const

/** Field of a member condition. */
export type MemberField = (typeof MEMBER_FIELDS)[number]

/** A test over the event's record and actor. Groups combine tests with `all` or `any`. */
export type AutomationCondition =
  | {
    readonly kind: 'property'
    readonly propertyId: string
    readonly op: PropertyOp
    readonly value?: string | number | undefined
  }
  /** A test over one value of the event's data. A missing value fails the test. */
  | { readonly kind: 'event'; readonly field: string; readonly op: EventOp; readonly value: string | number | boolean }
  | { readonly kind: 'member'; readonly field: MemberField; readonly in: readonly string[] }
  | { readonly kind: 'label'; readonly mode: 'any' | 'all' | 'none'; readonly labels: readonly string[] }
  | {
    readonly kind: 'time-window'
    readonly days: readonly number[]
    readonly fromMinute: number
    readonly toMinute: number
    readonly utcOffsetMinutes: number
  }
  | { readonly kind: 'all'; readonly of: readonly AutomationCondition[] }
  | { readonly kind: 'any'; readonly of: readonly AutomationCondition[] }

/** Every data action kind. */
export const DATA_ACTION_KINDS = ['set-property', 'move', 'create-record', 'assign', 'notify'] as const

/**
 * Every external action kind. This package executes `a2a-call`, and `app-call` through `ctx.integrations`; the
 * others need a registered provider.
 */
export const EXTERNAL_ACTION_KINDS = ['mcp-call', 'http', 'a2a-call', 'app-call'] as const

/** Every action kind, in the order a rule editor lists them. */
export const ACTION_KINDS = [...DATA_ACTION_KINDS, 'ask-resident', ...EXTERNAL_ACTION_KINDS] as const

/** JSON value allowed in `mcp-call` arguments. */
export type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue }

/** HTTP methods an `http` action may use. */
export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const

/** One step a rule performs. Steps run in order and stop at the first failure. */
export type AutomationAction =
  | { readonly kind: 'set-property'; readonly propertyId: string; readonly value: string }
  | { readonly kind: 'move'; readonly parentId: string | null }
  | {
    readonly kind: 'create-record'
    readonly title: string
    readonly recordKind: 'content' | 'task'
    readonly parentId?: string | undefined
  }
  | { readonly kind: 'assign'; readonly agentId: string | null }
  | { readonly kind: 'notify'; readonly to: readonly PrincipalId[]; readonly text: string }
  | {
    readonly kind: 'ask-resident'
    readonly resident: ResidentId
    readonly instruction: string
    /** Title of the page the agent writes its result to. Items the page already holds are not added again. */
    readonly page?: string | undefined
    /** Stored level of the step, kept with the rule; a run works under `permission`. */
    readonly autonomyCap: AutonomyLevel
    readonly budgetCap: number
    /** What the run may do, as chosen by the person: ask for approval, approve for me (default), or full access. */
    readonly permission?: 'ask' | 'auto' | 'full' | undefined
  }
  | { readonly kind: 'mcp-call'; readonly server: string; readonly tool: string; readonly args: { readonly [key: string]: JsonValue } }
  | { readonly kind: 'http'; readonly method: (typeof HTTP_METHODS)[number]; readonly url: string; readonly body?: string | undefined }
  | {
    readonly kind: 'a2a-call'
    /** Configured A2A peer name. */
    readonly peer: string
    /** Message text. The event actor is not copied into it. */
    readonly text: string
    /** Resident the run passes to the A2A client as `actor`. This is not the event actor. */
    readonly actor: ResidentId
    /** Continue a task the peer already created. */
    readonly taskId?: string | undefined
    /** Continue a conversation the peer already opened. */
    readonly contextId?: string | undefined
  }
  | {
    readonly kind: 'app-call'
    /** Connection of a connected app. The authorizer must be allowed to use it at creation and at every run. */
    readonly connection: string
    /** Operation of the app. */
    readonly operation: string
    /**
     * Operation input. `{{event.<field>}}` in a text is replaced by that value of the event, as a plain value; a text
     * that is one placeholder keeps the value's type.
     */
    readonly input: { readonly [key: string]: JsonValue }
  }

/** The external subset of {@link AutomationAction}. */
export type ExternalAction = Extract<AutomationAction, { readonly kind: (typeof EXTERNAL_ACTION_KINDS)[number] }>

/** Name of an action kind. */
export type AutomationActionKind = (typeof ACTION_KINDS)[number]

/** The agent window a rule was made in. Set for a rule an agent made; it never changes. */
export interface AutomationMadeBy {
  /** Session the agent made the rule in. */
  readonly sessionId?: string | undefined
  /** Resident that made the rule, when the Session is a resident's. */
  readonly residentId?: string | undefined
}

/** Restriction on {@link AutomationsService.list} by agent window. A rule matches when it matches either field. */
export interface RuleListFilter {
  /** Rules made in this Session. */
  readonly sessionId?: string | undefined
  /** Rules that this agent made, authorizes, or is asked by an action of. */
  readonly agentId?: string | undefined
}

/** What one action of a rule would do. */
export interface ActionDryRun {
  readonly index: number
  readonly kind: AutomationActionKind
  /** The action in words. */
  readonly description: string
  /** `run`, `approval` when a member is asked first, or `deny` when it is refused, with the reason in `detail`. */
  readonly outcome: 'run' | 'approval' | 'deny'
  readonly detail?: string | undefined
  /** Exact content a connected app would be sent, as the app describes it. */
  readonly preview?: string | undefined
}

/** Result of a dry run of a rule that need not be stored. Nothing is written, delivered, or sent. */
export interface AutomationDryRun {
  /** Whether the sample event matches the trigger; absent when no event was given. */
  readonly matched?: boolean | undefined
  /** Whether the conditions pass; absent when no event was given. */
  readonly conditionsPassed?: boolean | undefined
  /** Every action in order. */
  readonly actions: readonly ActionDryRun[]
}

/** Where a rule came from. Legacy rules are Space property automations and button triggers seen through the engine. */
export type AutomationOrigin =
  | ({ readonly kind: 'native' } & AutomationMadeBy)
  | {
    readonly kind: 'space-property-automation' | 'space-button'
    readonly triggerId: string
    /** Space AI member that Space mentions in a comment on the row when the trigger fires. */
    readonly agentId: string
  }

/** The authorizer's standing approval of a rule's external actions at one revision. */
export interface ExternalApproval {
  /** Digest of the external actions the authorizer approved. A change to any of them voids the approval. */
  readonly digest: string
  /** Authorizer who approved. */
  readonly by: PrincipalId
  /** Epoch milliseconds. */
  readonly at: number
}

/** The organization team (a circle id) or chat channel a rule works for. */
export interface AutomationBinding {
  readonly kind: 'team' | 'channel'
  readonly id: string
}

/** One stored automation rule. */
export interface AutomationRule {
  readonly id: AutomationId
  /** Space, database, or project page that owns the rule. Records inside it can start the rule. */
  readonly scopePage: string
  /** Principal whose current access is rechecked before every data action and who approves external actions. */
  readonly authorizer: PrincipalId
  readonly name: string
  readonly trigger: AutomationTrigger
  /** Tests that must pass. */
  readonly conditions: AutomationCondition
  readonly actions: readonly AutomationAction[]
  readonly enabled: boolean
  /** Starts at 1 and rises on every change. */
  readonly revision: number
  readonly externalApproval?: ExternalApproval | undefined
  /** Agent window the rule was made in; absent for a rule a member made. */
  readonly origin?: AutomationMadeBy | undefined
  /** Team or channel the rule is bound to. */
  readonly binding?: AutomationBinding | undefined
  /** Overlap policy. Absent means `queue`. */
  readonly overlap?: OverlapPolicy | undefined
  /** Optional linked project id stored with the rule. */
  readonly project?: string | undefined
  /** Whether to post failure alerts to Human Inbox (`false` suppresses them; absent defaults to `true`). */
  readonly notify?: boolean | undefined
  /** Why the engine paused the rule automatically; cleared when the rule is toggled. */
  readonly disabledReason?: string | undefined
  /** Epoch milliseconds. */
  readonly createdAt: number
  /** Epoch milliseconds. */
  readonly updatedAt: number
}

/** A rule as read from the service: stored rules plus adapted Space triggers. */
export interface AutomationRuleView extends Omit<AutomationRule, 'origin'> {
  readonly origin: AutomationOrigin
  /** The Space that holds the page `scopePage`; absent when `scopePage` is the Space itself and on older page triggers. */
  readonly spaceId?: string | undefined
  /** Why a rule that uses a connected app cannot run now; absent when nothing prevents it. */
  readonly unavailable?: string | undefined
  /** The agent step asks the person before what leaves the workspace, because the rule says "Ask for approval". */
  readonly holds?: 'rule' | undefined
  /**
   * Automation runs the agent of the step took today, and the most it takes in a day. `own` marks the limit of the
   * agent's own duty.
   */
  readonly today?: { readonly used: number; readonly limit: number; readonly own?: true | undefined } | undefined
}

/** Fields a caller supplies to create a rule. */
export interface NewAutomationRule {
  readonly scopePage: string
  readonly authorizer: PrincipalId
  readonly name: string
  readonly trigger: AutomationTriggerInput
  /** Defaults to a group that always passes. */
  readonly conditions?: AutomationCondition | undefined
  readonly actions: readonly AutomationAction[]
  /** Defaults to false so a new rule never fires before it is reviewed. */
  readonly enabled?: boolean | undefined
  /** Team or channel the new rule is bound to. */
  readonly binding?: AutomationBinding | undefined
  /** Agent window that makes the rule. */
  readonly origin?: AutomationMadeBy | undefined
  /** Overlap policy; defaults to `allow`. */
  readonly overlap?: OverlapPolicy | undefined
  /** Optional linked project id stored with the rule. */
  readonly project?: string | undefined
  /** Whether to post failure alerts to Human Inbox (`false` suppresses them; absent defaults to `true`). */
  readonly notify?: boolean | undefined
}

/** Fields of a rule that {@link AutomationsService.update} replaces. `scopePage` and `authorizer` never change. */
export interface AutomationRulePatch {
  readonly name?: string | undefined
  readonly trigger?: AutomationTriggerInput | undefined
  readonly conditions?: AutomationCondition | undefined
  readonly actions?: readonly AutomationAction[] | undefined
  readonly enabled?: boolean | undefined
  /** `null` removes the stored binding; undefined keeps it. */
  readonly binding?: AutomationBinding | null | undefined
  /** Replaces the overlap policy; undefined keeps it. */
  readonly overlap?: OverlapPolicy | undefined
  /** `null` removes the stored project link; undefined keeps it. */
  readonly project?: string | null | undefined
  /** `null` resets notification preference to default (absent); undefined keeps it. */
  readonly notify?: boolean | null | undefined
}

/** Who changes a rule and whether they approve its external actions. */
export interface AutomationEditor {
  /** The editing principal. Only the rule's authorizer can approve external actions. */
  readonly principal: PrincipalId
  /** Records the authorizer's approval of the rule's current external actions. */
  readonly approveExternal?: boolean | undefined
  /** Agents can save, edit or remove disabled rules. Only members can activate rules or approve external actions. */
  readonly byAgent?: boolean | undefined
  /** Space the caller is confined to, when acting from a Space-bound window. */
  readonly spaceId?: string | undefined
  /** Session the agent acts from, so its window connection choice applies. */
  readonly sessionId?: string | undefined
  /** Resident the agent acts as, when bound to one. */
  readonly residentId?: string | undefined
}

/** Trust of the input that produced an event. Matches the duty package's trigger trust. */
export type EventTrust = 'verified' | 'internal' | 'untrusted'

/** Scalar fields an event carries for matching and for the text an agent action receives. */
export type EventData = { readonly [key: string]: string | number | boolean | undefined }

/** One occurrence an automation may react to. */
export interface AutomationEvent {
  /** Stable id of the occurrence. Repeating an id for a rule starts no second run. */
  readonly id: string
  readonly kind: TriggerKind
  /** Record the event is about, when it has one. */
  readonly pageId?: string | undefined
  /** Scope the event is limited to, for events without a record. */
  readonly scopePage?: string | undefined
  /** The acting principal, or `system` for timers. */
  readonly actor: PrincipalId
  /** Epoch milliseconds. */
  readonly at: number
  readonly trust: EventTrust
  /**
   * `propertyId`, `from`, `to`, `channel`, `hook`, `entity`, `formPageId`, and `text` where the kind has them. An
   * `integration` event has `connection`, `trigger`, `title`, `subject`, `url`, `actor`, and the app's own fields.
   */
  readonly data: EventData
}

/** How an action ended. */
export type ReceiptStatus = 'done' | 'failed' | 'skipped' | 'denied' | 'pending-approval' | 'delivered' | 'deferred' | 'dropped'

/** The result of one action in one run. */
export interface ActionReceipt {
  /** Position of the action in the rule. */
  readonly index: number
  readonly kind: AutomationActionKind
  readonly status: ReceiptStatus
  /** Short explanation: an error message, the admission decision, or the created record id. */
  readonly detail?: string | undefined
  /** Inbox item that holds an external action until its authorizer approves it. */
  readonly inboxItem?: string | undefined
  /** Milliseconds the action took, from dispatch to receipt. */
  readonly durationMs?: number | undefined
  /** Session the resident activated or joined for an `ask-resident` action. */
  readonly sessionId?: string | undefined
  /** Record a `create-record` action created. */
  readonly createdPageId?: string | undefined
  /** The step states "Full access", which the rule's authorizer may not give, so it ran as "Approve for me". */
  readonly fullAccessRefused?: boolean | undefined
}

/** Overall result of a run. */
export type RunOutcome = 'running' | 'succeeded' | 'partial' | 'failed' | 'skipped' | 'denied' | 'pending-approval' | 'cancelled'

/** One dispatch of one rule for one event. */
export interface AutomationRun {
  readonly id: AutomationRunId
  readonly ruleId: AutomationId
  readonly ruleRevision: number
  readonly eventId: string
  readonly eventKind: TriggerKind
  readonly pageId?: string | undefined
  /** Epoch milliseconds. */
  readonly startedAt: number
  /** Epoch milliseconds; absent while external actions wait for approval. */
  readonly finishedAt?: number | undefined
  readonly outcome: RunOutcome
  /** Why the run was skipped, denied, or cancelled. */
  readonly reason?: string | undefined
  /** Principal who started the run with `runNow`; absent for runs an event started. */
  readonly manualBy?: PrincipalId | undefined
  readonly receipts: readonly ActionReceipt[]
}

/** What a member confirms before {@link AutomationsService.runNow} starts a run. */
export interface RunNowPreview {
  /** Revision the preview describes; `runNow` refuses when the rule changed since. */
  readonly revision: number
  /** Actions that would run, in order. */
  readonly wouldRun: readonly AutomationActionKind[]
  /** Whether an external action would wait for the authorizer's approval. */
  readonly needsApproval: boolean
  /** Whether the rule is disabled; `runNow` still runs a disabled rule once. */
  readonly disabled: boolean
}

/** The record a rule's run created, so a surface can say "created by automation". */
export interface AutomationCreatingRun {
  readonly ruleId: AutomationId
  readonly runId: AutomationRunId
  /** Epoch milliseconds of the run start. */
  readonly at: number
}

/** Result of a dry run. Nothing is written, delivered, or sent. */
export interface AutomationTestResult {
  /** Whether the event matches the trigger and its scope. */
  readonly matched: boolean
  /** Whether the conditions pass; false when `matched` is false. */
  readonly conditionsPassed: boolean
  /** Actions that would run, in order. */
  readonly wouldRun: readonly AutomationActionKind[]
  /** Whether any external action would wait for the authorizer's approval. */
  readonly needsApproval: boolean
}

/** Stored fields of a record that conditions and data actions read. */
export interface RecordSnapshot {
  readonly id: string
  readonly spaceId: string
  readonly parentId: string | null
  readonly title: string
  readonly status: string | null
  readonly assignee: string | null
  readonly dueAt: number | null
  readonly labels: readonly string[]
  readonly creator: string | null
  readonly properties: Readonly<Record<string, string>>
}

/** A Space property automation or button trigger as stored by Space. */
export interface LegacyTrigger {
  readonly triggerId: string
  readonly databasePageId: string
  readonly propertyId: string
  readonly agentId: string
  /** Principal that authorized it; null when the authorization lapsed. */
  readonly authorizedBy: PrincipalId | null
  readonly kind: 'space-property-automation' | 'space-button'
}

/** Result of one data operation. */
export interface DataReceipt {
  /** Short explanation, such as the id of a created record. */
  readonly detail?: string | undefined
}

/** A data operation the engine asks Space to perform. */
export type DataOperation =
  | { readonly kind: 'set-property'; readonly pageId: string; readonly propertyId: string; readonly value: string }
  | { readonly kind: 'move'; readonly pageId: string; readonly parentId: string | null }
  | {
    readonly kind: 'create-record'
    readonly spaceId: string
    readonly title: string
    readonly recordKind: 'content' | 'task'
    readonly parentId: string | null
  }
  | { readonly kind: 'assign'; readonly pageId: string; readonly agentId: string | null }

/**
 * Space operations the engine uses. The Space adapter implements them with the same write queues and
 * access checks Space applies to its own callers.
 */
export interface AutomationSpacePort {
  /**
   * Read a record.
   * @param pageId - record page id.
   * @returns the snapshot, or undefined when the page does not exist.
   */
  record(pageId: string): RecordSnapshot | undefined
  /**
   * Whether `author` wrote new content to the page since `sinceMs`. A rename, an empty page, and another
   * author's edit do not count. `page` is its id or title.
   */
  pageChanged?(scopePage: string, page: string, sinceMs: number, author: string): boolean
  /**
   * Whether the principal may read or write the record now.
   * @param principal - the rule's authorizer.
   * @param pageId - record page id.
   * @param action - `read` for conditions, `write` for data actions.
   * @returns true when the access is current.
   */
  canAct(principal: PrincipalId, pageId: string, action: 'read' | 'write'): boolean
  /**
   * Perform a data operation as the authorizer. The implementation serializes it with other writes to the
   * same records and rechecks access inside its queue.
   * @param principal - the rule's authorizer.
   * @param operation - what to do.
   * @returns the receipt.
   * @throws the Space failure when the operation is refused or fails.
   */
  execute(principal: PrincipalId, operation: DataOperation): Promise<DataReceipt>
  /**
   * The current owners of the Space that holds a page. They receive the rule's pending approvals so they can reject them.
   * @param pageId - the rule's scope page.
   * @returns active owners; empty when the page does not exist.
   */
  owners(pageId: string): readonly PrincipalId[]
  /**
   * Whether a person may give a step "Full access": the owner of this computer, or an owner or admin of the Space that
   * holds the page.
   * @param pageId - the rule's scope page.
   * @param principal - the person.
   * @returns whether that person may.
   */
  mayGrantFullAccess(pageId: string, principal: PrincipalId): boolean
  /**
   * List Space property automations and button triggers, for adaptation into rules.
   * @returns every stored legacy trigger.
   */
  legacyTriggers(): readonly LegacyTrigger[]
  /**
   * List records under a scope page whose due time lies at or before a bound.
   * @param scopePage - page whose descendants are scanned.
   * @param beforeMs - latest due time, epoch milliseconds.
   * @returns matching records.
   */
  dueRecords(scopePage: string, beforeMs: number): readonly RecordSnapshot[]
}

/** An owner of records outside Space pages. It announces their changes through {@link AutomationsService.ingest}. */
export interface RecordSource {
  /**
   * Read one record.
   * @param id - the id its events carry.
   * @returns the record; undefined for an id of another owner or a deleted record.
   */
  record(id: string): RecordSnapshot | undefined
  /**
   * List the open records of a Space that are due.
   * @param spaceId - Space id; the id of a page lists nothing.
   * @param beforeMs - latest due time, epoch milliseconds.
   * @returns the records.
   */
  dueRecords(spaceId: string, beforeMs: number): readonly RecordSnapshot[]
}

/**
 * Executor of an external action. A provider registers one per kind. It receives only an action the
 * authorizer approved.
 */
export interface ExternalExecutor {
  /**
   * Check live service availability before saving a rule or dispatching an action. Omit for executors
   * without an availability check. The check has no side effects.
   * @returns the missing Cordis service key, or undefined when the executor's services are available.
   */
  missingService?(): string | undefined
  /**
   * Tell whether the target of an action has connected. The engine reads it only for approvals left from before a
   * restart, while other plugins still start. Omit when a mounted service is enough. The check has no side effects.
   * @param action - the approved action.
   * @returns false while the target is still missing.
   */
  connected?(action: ExternalAction): boolean
  /**
   * When true, an interrupted attempt may run again with the same {@link ExternalContext.idempotencyKey}.
   * Absent or false, the engine records the remote outcome as uncertain and does not send it again.
   */
  readonly idempotent?: boolean | undefined
  /**
   * Perform the call.
   * @param action - the approved action.
   * @param context - rule and run identity for the provider's audit.
   * @returns a short result for the receipt.
   * @throws when the call fails; the receipt records the message.
   */
  run(action: ExternalAction, context: ExternalContext): Promise<string | undefined>
}

/** Identity passed to an external executor. */
export interface ExternalContext {
  readonly ruleId: AutomationId
  readonly runId: AutomationRunId
  /** Principal recorded as the approver of record. */
  readonly approver: PrincipalId
  /**
   * Resident an `a2a-call` runs as. The run copies it from the action so the executor passes that
   * resident into the A2A client. Absent for other external actions.
   */
  readonly actor?: ResidentId | undefined
  /** Aborts when the service closes or the call exceeds its time limit. */
  readonly signal: AbortSignal
  /**
   * Stable key for this attempt. A retry of an idempotent executor receives the same key.
   * Absent on executors registered before the field existed.
   */
  readonly idempotencyKey?: string | undefined
  /** True when a member approved exactly this action, by saving the rule or in the Inbox. */
  readonly approved?: boolean | undefined
  /** Digest checked against a one-time Inbox decision for an operation requiring fresh confirmation. */
  readonly freshAppDigest?: string | undefined
}

/** Notice that a rule's run list changed. */
export interface AutomationRunChange {
  readonly runId: AutomationRunId
  readonly ruleId: AutomationId
}

/** Receives each stored run change. */
export type AutomationRunListener = (change: AutomationRunChange) => void

/** Restriction on {@link AutomationsService.runs}. */
export interface RunQuery {
  readonly ruleId?: AutomationId | undefined
  /** Only runs that started at or after this time, in epoch milliseconds. */
  readonly since?: number | undefined
  /** Only runs that started before this time, in epoch milliseconds. */
  readonly until?: number | undefined
  /** Only runs with this outcome. */
  readonly status?: RunOutcome | undefined
  /** Continue after the run that `runCursor` named: the last run of the previous answer. */
  readonly cursor?: string | undefined
  /** Most runs returned, newest first. Defaults to 50. */
  readonly limit?: number | undefined
}

/** Facts about one rule that stay correct after old runs are removed. */
export interface AutomationRuleStats {
  /** Number of committed run updates since tracking began, including settlement of existing runs. */
  readonly runRevision: number
  /** The run that started last. */
  readonly lastRun?: { readonly id: AutomationRunId; readonly at: number; readonly outcome: RunOutcome } | undefined
  /** Runs started in the last 30 days, counted by local calendar day. */
  readonly runs30d: number
  /** Runs started on each local calendar day of the host, keyed by days from 1970-01-01 to that date, in the last 30 days. */
  readonly days?: Readonly<Record<string, number>> | undefined
}

/** Who an external-action approval acts for, and the page that person must still be able to write. */
export interface AutomationApprovalAuthority {
  readonly authorizer: PrincipalId
  readonly scopePage: string
}

/**
 * Space automation engine Service Definition. Providers store rules and runs and dispatch actions;
 * consumers edit rules, feed events, and read run history.
 */
export interface AutomationsService {
  /**
   * Let rules read the records of another owner.
   * @param source - the owner.
   * @returns a disposer that detaches it.
   */
  attachRecords(source: RecordSource): () => void
  /**
   * Create the secret with which programs outside Orsus start the webhook rules of a Space.
   * @param space - Space id.
   * @param editor - the member who asks. Only a manager of the Space may replace a secret.
   * @param renew - replace an existing secret; its callers lose access.
   * @returns the secret when this call created it, otherwise nothing. It is never shown again.
   */
  webhookSecret(space: string, editor: AutomationEditor, renew?: boolean): Promise<string | undefined>
  /**
   * Show what a rule would do without storing it. App calls are prepared, never made.
   * @param rule - the rule as it would be created.
   * @param editor - the editing principal; it must be the authorizer.
   * @param event - sample event; without it no match or condition is tested.
   * @returns the effect of every action.
   * @throws AutomationInvalid when a field violates the rule limits.
   * @throws AutomationForbidden when the editor is not the authorizer or lacks write access to the scope page.
   */
  dryRun(rule: NewAutomationRule, editor: AutomationEditor, event?: AutomationEvent): Promise<AutomationDryRun>
  /**
   * Create a rule. A new rule is disabled unless `enabled` is true.
   * @param input - rule fields.
   * @param editor - the editing principal; it must be the authorizer.
   * @param proposalId - optional logged proposal to resolve atomically with the creation.
   * @returns the new rule, or the current rule previously created for the same proposal and reviewer.
   * @throws AutomationInvalid when a field violates the rule limits.
   * @throws AutomationServiceUnavailable when a required service is unavailable. `a2a-call` needs `a2aPeers`
   * and `mcp-call` needs `tools`. Nothing is written.
   * @throws AutomationForbidden when the editor is not the authorizer or lacks write access to the scope page.
   * @throws AutomationLimitExceeded when a configured count is reached.
   */
  create(input: NewAutomationRule, editor: AutomationEditor, proposalId?: AutomationProposalId): Promise<AutomationRule>
  /**
   * Read a proposal decision for one reviewer.
   * @param proposalId - identity of the logged proposal.
   * @param principal - authenticated reviewer.
   * @returns the committed decision, or undefined while undecided.
   */
  proposalDecision(proposalId: AutomationProposalId, principal: PrincipalId): AutomationProposalDecision | undefined
  /**
   * Find the authority behind an open external-action approval, so a decision surface can recheck it.
   * @param itemId - Inbox approval item.
   * @returns the rule's current authorizer and scope page; undefined when the item is not a pending approval of this
   * service, its rule is gone, or the rule was reassigned after the request.
   */
  approvalAuthority(itemId: string): AutomationApprovalAuthority | undefined
  /**
   * Discard an undecided proposal for one reviewer.
   * @param proposalId - identity of the logged proposal.
   * @param principal - authenticated reviewer.
   * @returns the first committed decision, including one made by a concurrent request.
   */
  discardProposal(proposalId: AutomationProposalId, principal: PrincipalId): Promise<AutomationProposalDecision>

  /**
   * Replace fields of a stored rule. Changing an external action voids the stored approval.
   * @param id - stored rule id.
   * @param patch - fields to replace.
   * @param editor - the editing principal; it must be the authorizer.
   * @param expectedRevision - revision the caller read before editing. Defaults to the revision observed at call time.
   * @returns the stored rule at its next revision.
   * @throws AutomationNotFound when no stored rule has the id, including a legacy id.
   * @throws AutomationInvalid when a field violates the rule limits.
   * @throws AutomationServiceUnavailable when a resulting action requires an unavailable service. `a2a-call`
   * needs `a2aPeers` and `mcp-call` needs `tools`. Nothing is written.
   * @throws AutomationRevisionConflict when the stored rule revision differs.
   * @throws AutomationForbidden when the editor is not the authorizer or lacks write access to the scope page.
   */
  update(id: AutomationId, patch: AutomationRulePatch, editor: AutomationEditor, expectedRevision?: number): Promise<AutomationRule>

  /**
   * Delete a stored rule. Its runs stay.
   * @param id - stored rule id.
   * @param editor - the editing principal; it must be the authorizer.
   * @param expectedRevision - revision the caller approved for deletion. Defaults to the revision observed when deletion starts.
   * @throws AutomationNotFound when no stored rule has the id.
   * @throws AutomationRevisionConflict when the stored revision differs from the expected revision.
   * @throws AutomationForbidden when the editor is not the authorizer or lacks write access to the scope page.
   */
  remove(id: AutomationId, editor: AutomationEditor, expectedRevision?: number): Promise<void>

  /**
   * Read one rule, stored or adapted.
   * @param id - rule id, including `legacy:` ids.
   * @returns the rule, or undefined.
   */
  get(id: AutomationId): AutomationRuleView | undefined
  /**
   * Read the facts about a rule's runs that survive pruning.
   * @param id - rule id.
   * @returns the last run and the count of the last 30 days.
   */
  stats(id: AutomationId): AutomationRuleStats
  /** Read native revisions, newest first.
   * @param id - stored rule identity.
   * @returns durable rule snapshots with their editing principal.
   */
  revisions(id: AutomationId): readonly { rule: AutomationRule; savedBy: string }[]

  /**
   * List rules and adapted Space triggers.
   * @param scopePage - only the rules of this page or Space.
   * @param filter - only the rules of an agent window.
   * @returns the matching rules, oldest first.
   */
  list(scopePage?: string, filter?: RuleListFilter): readonly AutomationRuleView[]

  /**
   * Dispatch an event to every matching enabled stored rule. Legacy rules are skipped because Space runs them.
   * @param event - the occurrence.
   * @param only - when present, only these rule ids are considered.
   * @param authorize - when present, called with each matching rule id before it runs; false skips the rule.
   * @returns the runs started or recorded for it.
   * @throws AutomationInvalid when the event is malformed.
   * @throws AutomationClosed after the service closes.
   */
  ingest(
    event: AutomationEvent, only?: readonly AutomationId[], authorize?: (ruleId: AutomationId) => boolean,
  ): Promise<readonly AutomationRun[]>

  /**
   * Describe what {@link AutomationsService.runNow} would do, for the confirmation a member sees first.
   * @param id - stored rule id.
   * @returns the preview.
   * @throws AutomationNotFound when no stored rule has the id.
   */
  previewRunNow(id: AutomationId): RunNowPreview

  /**
   * Start one run of a stored rule now, with no trigger match and no conditions. The run goes through the same
   * authorization, overlap policy, receipts, and approvals as an event run, and records the editor as `manualBy`.
   * @param id - stored rule id.
   * @param editor - the starting principal; it must be the authorizer.
   * @param confirmedRevision - revision the member confirmed in the preview.
   * @param pageId - record the run is about, for rules whose actions read one.
   * @returns the stored run.
   * @throws AutomationNotFound when no stored rule has the id.
   * @throws AutomationRevisionConflict when the rule changed since the preview.
   * @throws AutomationForbidden when the editor is not the authorizer or lacks write access to the scope page.
   */
  runNow(id: AutomationId, editor: AutomationEditor, confirmedRevision: number, pageId?: string): Promise<AutomationRun>

  /**
   * Find the rule run that created a record.
   * @param pageId - record page id.
   * @returns the newest creating run, or undefined when no run created the record.
   */
  creatingRun(pageId: string): AutomationCreatingRun | undefined

  /**
   * Check what a rule would do for a sample event without writing, delivering, or sending anything.
   * @param id - rule id, stored or legacy.
   * @param event - sample occurrence.
   * @returns the dry-run result.
   * @throws AutomationNotFound when no rule has the id.
   */
  test(id: AutomationId, event: AutomationEvent): AutomationTestResult

  /**
   * Read run history, newest first.
   * @param query - optional rule filter and limit.
   * @returns matching runs.
   */
  runs(query?: RunQuery): readonly AutomationRun[]

  /**
   * Register the executor of one external action kind.
   * @param kind - `mcp-call`, `http`, or `a2a-call`. The plugin registers `a2a-call` itself.
   * @param executor - the provider.
   * @returns disposer that removes the executor.
   * @throws AutomationInvalid when the kind already has an executor.
   */
  registerExecutor(kind: (typeof EXTERNAL_ACTION_KINDS)[number], executor: ExternalExecutor): () => void

  /**
   * Observe stored run changes.
   * @param listener - receives each change after it is stored. A throwing listener is reported and skipped.
   * @returns disposer that removes the listener.
   */
  onRun(listener: AutomationRunListener): () => void
}

export { CronSyntaxError, cronProblem, firesBetween, nextFire, nextFires, parseCron } from './next-fire.ts'
export type { CronSchedule, IntervalSchedule, ParsedCron, ScheduleTiming, WeeklySchedule } from './next-fire.ts'
export { isRecurringTask, ownerAgentRule, recurringTaskRule } from './templates.ts'
export type { OwnerRuleSpec, RecurringTaskSpec } from './templates.ts'
