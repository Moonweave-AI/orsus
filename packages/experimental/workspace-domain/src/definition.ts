/**
 * Service Definition of `ctx.workspaceDomain`: the registries that kind owners fill, and the calls the Remote and
 * agent tools make. Providers register kinds and actions; consumers call `act`, `undo`, `query`, `activity`, and watch
 * the change stream.
 * @module @moonweaveai/orsus-experimental-workspace-domain/definition
 */

import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { SchemaKit } from './schema-kit.ts'
import type {
  ActionInverse, ActionSchemaInfo, ActivityFilter, ActivityPage, ActResult, AuthKind, BacklinkEntry,
  BatchActResult, BatchOperationInput, Binding, EntityFilter, EntityId, EntityPage, EntityPatch,
  EntityRef, EntityRefResolution, EntitySummary, I18nText, KindAdapter, KindSchemaInfo,
  WorkspaceActor, WorkspaceChange, WorkspaceEntity,
} from './types.ts'

/** Structural validator of an action input. A zod schema satisfies it. */
export interface InputValidator<I> {
  /**
   * Check an untrusted value.
   * @param value - input from the Remote, a tool call, or an approval replay.
   * @returns the parsed input, or the first problem as text.
   */
  safeParse(
    value: unknown,
  ): { readonly success: true; readonly data: I } | { readonly success: false; readonly error: { readonly message: string } }
}

/** What an applied plan reports back to the domain. */
export interface ApplyOutcome<R> {
  /** Value returned to the caller; plain JSON. */
  readonly value: R
  /** Every entity the plan changed, with the revision each has afterwards. */
  readonly patches: readonly EntityPatch[]
  /**
   * Entities the change touched as a side effect, such as an editor tab the change closed. They are published and returned
   * with `patches`, but an undo neither restores them nor checks their revisions, so a later change to them never makes it stale.
   */
  readonly effects?: readonly EntityPatch[]
  /** Entity the activity row names, when it did not exist at plan time. Replaces the plan's `target`. */
  readonly target?: EntityRef
}

/**
 * What an action will do, decided before anything changes. The domain reads `target`, `bindings`, and the texts to
 * decide authority; it calls `apply` only when the action may run.
 */
export interface ActionPlan<R = JsonValue> {
  /** Entity the activity row names. */
  readonly target: EntityRef
  /** Past-tense line for the activity log, without the actor ("renamed a label"). */
  readonly text: I18nText
  /** What the agent wants, for the approval ("rename a label"); defaults to `text`. */
  readonly ask?: I18nText
  /** One line on what approving causes; shown on the approval. */
  readonly consequence?: I18nText
  /**
   * Set when the action can never run for this actor, for example an agent deciding an approval. The domain logs a
   * `refused` row and returns `forbidden` with this reason; `apply` does not run.
   */
  readonly forbid?: I18nText
  /**
   * Marks a repeatable capability. An approval of this action may be allowed for a session or an hour, and the
   * `onSettled` observers receive the key.
   */
  readonly capability?: string
  /**
   * True when this call is sensitive although the action is routine, for example an agent inviting a person.
   * Only an agent's call is gated.
   */
  readonly sensitive?: boolean
  /**
   * Authority class this call needs when it is stricter than the action's registered class: a delete of an entity that
   * an agent does not own, or a publish of an agent's own draft. A lower class than the registered one is ignored.
   */
  readonly authority?: AuthKind
  /** What a delete or cancel would disturb. A non-empty list stops the action unless the caller passes `force`. */
  readonly bindings?: readonly Binding[]
  /**
   * View state such as an open editor tab: the change is applied and published but writes no activity row and has no
   * undo, and a read-only member may run it.
   */
  readonly silent?: boolean
  /**
   * The call changes nothing. Its answer, which may be a whole file, is not kept for a repeated request; the request
   * reads again.
   */
  readonly reads?: boolean
  /** The plan checked a grant that lets this Space viewer make exactly this change. */
  readonly viewerGrant?: boolean
  /**
   * Changes the entities through the owning service. It runs once, after authority passed.
   * @returns the value and the patches of the change.
   * @throws WorkspaceActionInvalid when the change turns out to be impossible; nothing may have changed then.
   */
  apply(): Promise<ApplyOutcome<R>>
  /**
   * Name the action that reverses this one. Absent means the action cannot be undone.
   * @param outcome - what `apply` returned, so a create can name the id it made.
   * @returns the reversing action and input, or undefined when this call has no undo.
   */
  inverse?(outcome: ApplyOutcome<R>): ActionInverse | undefined
}

/** Internal execution context passed to `ActionDefinition.plan`. */
export interface ActionPlanContext {
  /** True strictly while `workspaceDomain.undo()` executes a stored inverse action. */
  readonly isUndo?: boolean
}

/** One registered action. */
export interface ActionDefinition<I = JsonValue, R = JsonValue> {
  /** Authority class; `registerAction` fixes it for the life of the registration. */
  readonly authority: AuthKind
  /**
   * Action class of the product autonomy matrix that an agent's level is read from. Defaults to `write-domain`.
   * An agent whose standing level for it is 3 or higher counts as Full.
   */
  readonly actionClass?: 'write-domain' | 'task' | 'message-agent' | 'message-human' | 'external-send' | 'workforce'
  /** Alternative action names routed directly to this action (replaces procedural alias tables). */
  readonly aliases?: readonly string[]
  /** Concise human/model description of what this action does. */
  readonly summary?: string
  /** Functional domain area (e.g. `work`, `knowledge`, `comms`, `people`, `goals`). */
  readonly area?: string
  /** Primary entity kind this action targets. */
  readonly kind?: string
  /**
   * Optional declarative entity mutex keys acquired before planning and applying, preventing lost updates
   * when multiple agents concurrently mutate the same entity.
   * @param input - validated input.
   * @param actor - acting member or agent.
   * @returns lock keys to acquire in sorted order.
   */
  readonly lockKeys?: (input: I, actor: WorkspaceActor) => readonly string[]
  /**
   * The action changes what only a Space owner or admin may change. An agent's call then waits for one of them,
   * whatever its autonomy or allowances, and no one else may decide that approval. It does not wait in a Full Session
   * while it works on a prompt typed at this Host by an owner or admin of the Space, who could run the action themself.
   */
  readonly managerDecides?: boolean
  /**
   * The input with each secret value replaced. A request that waits for approval stores and shows this version. The
   * Host keeps the full input in memory until the decision, so approving after a Host restart is refused. Absent when
   * the input never holds a secret.
   * @param input - validated input.
   * @returns the input that may be stored and shown.
   */
  readonly withoutSecrets?: (input: I) => I
  /** Validates the input before anything else runs. */
  readonly input: InputValidator<I>
  /**
   * Describe the action without changing anything.
   * @param input - validated input.
   * @param actor - who acts.
   * @param context - optional execution context (`isUndo` is true strictly during `undo()`).
   * @returns the plan.
   * @throws WorkspaceActionInvalid when the input names something that does not exist or is not allowed.
   */
  plan(input: I, actor: WorkspaceActor, context?: ActionPlanContext): ActionPlan<R> | Promise<ActionPlan<R>>
  /**
   * Check whether something other than the agent's autonomy already approves a sensitive call, such as a stored
   * allowance. It runs only for an agent's sensitive action without an approver.
   * @param input - validated input.
   * @param actor - the agent.
   * @returns the id of the member whose approval covers the call, or undefined when nothing does.
   */
  preapproval?(input: I, actor: WorkspaceActor): Promise<string | undefined>
}

/** One settled approval of a replayable action, delivered to `onSettled` observers before the action replays. */
export interface SettledApproval {
  /** Action the agent asked for. */
  readonly action: string
  /** The agent that asked. */
  readonly actor: WorkspaceActor
  /** Repeatable-capability key of the plan, when it had one. */
  readonly capability?: string
  /** Inbox item that held the approval. */
  readonly itemId: string
  /** Whether a human approved it. */
  readonly approved: boolean
  /** Human who decided, when a human did. */
  readonly decidedBy?: string
  /** Reach the decider chose: `once`, `session`, `hour`, or `always`. */
  readonly scope?: string
}

/** Options of one `act` call. */
export interface ActOptions {
  /** Run although bindings exist ("Stop and delete"). */
  readonly force?: boolean
  /** Originating agent Session id, stored when a sensitive action pends approval so approval can wake it. */
  readonly sessionId?: string
  /** Human principal who already approved this call in-flight so it applies immediately. */
  readonly approvedBy?: string
  /** Optional idempotency key so retried calls with the same key and payload return the first committed outcome. */
  readonly requestId?: string
}

/** Approval metadata returned when an agent call requires human confirmation before applying. */
export interface WorkspaceApprovalRequirement {
  /** Target entity the action would modify. */
  readonly target: EntityRef
  /** Prompt describing what the agent wants to do. */
  readonly ask: I18nText
  /** Optional one-line consequence summary. */
  readonly consequence?: I18nText
  /** Optional repeatable capability key. */
  readonly capability?: string
}

/** The workspace domain service. */
export interface WorkspaceDomainService {
  /** Declarative semantic input combinators shared with domain providers without extra package value imports. */
  readonly schemaKit: SchemaKit
  /**
   * Register the owner of one entity kind. An effect: pass the disposer to `ctx.effect`.
   * @param kind - kind name, unique across the Host.
   * @param adapter - reads the kind for a viewer.
   * @returns a disposer that removes the registration.
   * @throws Error when the kind is already registered.
   */
  registerKind(kind: string, adapter: KindAdapter): () => void

  /**
   * Register one action. An effect: pass the disposer to `ctx.effect`.
   * @param name - action name, unique across the Host, for example `label.rename`.
   * @param definition - authority, validator, and planner.
   * @returns a disposer that removes the registration.
   * @throws Error when the name is already registered.
   */
  registerAction<I, R>(name: string, definition: ActionDefinition<I, R>): () => void

  /**
   * Run an action as `actor`: validate, plan, check authority and bindings, apply, write the activity row with its
   * inverse, and publish the patches. Failures that belong to the request come back as a result.
   * @param name - registered action.
   * @param input - untrusted input.
   * @param actor - the acting member or agent.
   * @param options - `force`.
   * @returns the result.
   * @throws WorkspaceActivityLost when the change applied but its activity row could not be written.
   */
  act(name: string, input: unknown, actor: WorkspaceActor, options?: ActOptions): Promise<ActResult>

  /**
   * Reverse one applied activity entry by running its stored inverse as `actor`. A target that changed after the
   * entry refuses.
   * @param activityId - entry returned in the `undo` handle.
   * @param actor - the undoing member.
   * @param requestId - makes a retry return the first outcome.
   * @returns the result; `refused` with `undo.changed-since` when a touched entity moved on.
   */
  undo(activityId: string, actor: WorkspaceActor, requestId?: string): Promise<ActResult<null>>

  /**
   * List entities of a kind that `actor` may read.
   * @param kind - registered kind.
   * @param filter - selection and page.
   * @param actor - viewer.
   * @returns one page.
   * @throws WorkspaceKindUnknown when no owner registered the kind.
   */
  query(kind: string, filter: EntityFilter, actor: WorkspaceActor): EntityPage

  /**
   * Read one entity.
   * @param kind - registered kind.
   * @param id - entity id.
   * @param actor - viewer.
   * @returns the entity, or undefined when missing or hidden.
   * @throws WorkspaceKindUnknown when no owner registered the kind.
   */
  get(kind: string, id: EntityId, actor: WorkspaceActor): WorkspaceEntity | undefined

  /**
   * Read workspace activity of the actor's Space, newest first. Rows other packages wrote are not included.
   * @param filter - selection and page.
   * @param actor - viewer; must be a Space member.
   * @returns one page.
   */
  activity(filter: ActivityFilter, actor: WorkspaceActor): ActivityPage

  /**
   * Publish patches for entities that changed outside an action, such as an agent's chat message or a decision made
   * in the Inbox. The batch joins the Space's stream with the next sequence number.
   * @param spaceId - Space whose members observe the change.
   * @param patches - changed entities with the revision each has afterwards.
   */
  announce(spaceId: string, patches: readonly EntityPatch[]): void

  /**
   * Observe settled approvals of replayable actions. Observers run before the action replays, so a stored allowance
   * exists by the time the replay asks for one.
   * @param listener - receives each settlement; a rejection is logged and does not stop the replay.
   * @returns a function that stops the observation.
   */
  onSettled(listener: (settled: SettledApproval) => Promise<void>): () => void

  /**
   * Observe the change stream.
   * @param listener - receives every batch of every Space, after the change committed.
   * @returns a function that stops the observation.
   */
  watch(listener: (change: WorkspaceChange) => void): () => void

  /**
   * Resolve when every approval replay in flight has finished.
   * @returns a promise that never rejects.
   */
  flush(): Promise<void>

  /**
   * Run or await the pending replay of a settled approval item idempotently.
   * @param itemId - inbox item id of the approval.
   * @param actor - member settling the approval.
   * @returns the replayed action result, or undefined when the item is not a pending workspace action or was denied.
   */
  settlePending(itemId: string, actor: WorkspaceActor): Promise<ActResult | undefined>

  /**
   * Names of the currently registered entity kinds without the internal ones, sorted alphabetically.
   * @returns registered kind names.
   */
  listKinds(): readonly string[]

  /**
   * Names of all currently registered actions, sorted alphabetically.
   * @returns registered action names.
   */
  listActions(): readonly string[]

  /**
   * Dry-run authority check for an agent action: returns approval metadata when the call would pend human
   * approval, or undefined when it can proceed, fail validation/authority, or is already preapproved/full.
   * @param name - registered action name.
   * @param input - untrusted input object.
   * @param actor - acting member or agent.
   * @param options - optional `force`, `sessionId`, and `approvedBy`.
   * @returns approval details when interactive confirmation is needed, otherwise undefined.
   */
  inspectApproval?(
    name: string,
    input: unknown,
    actor: WorkspaceActor,
    options?: ActOptions,
  ): Promise<WorkspaceApprovalRequirement | undefined>

  /**
   * Describe one registered action (or alias) including its fields, aliases, enum options, and JSON example.
   * @param name - action name or alias.
   * @returns schema metadata, or undefined when unknown.
   */
  describeAction(name: string): ActionSchemaInfo | undefined

  /**
   * Describe one registered entity kind including its searchable fields and associated actions.
   * @param kind - entity kind name.
   * @returns kind schema metadata, or undefined when unknown.
   */
  describeKind(kind: string): KindSchemaInfo | undefined

  /**
   * Project one entity into a normalized human-readable {@link EntitySummary} via its kind descriptor.
   * @param kind - registered entity kind.
   * @param id - entity identifier.
   * @param actor - viewer.
   * @returns summary, or undefined when the entity is missing or hidden.
   */
  summarizeEntity(kind: string, id: EntityId, actor: WorkspaceActor): EntitySummary | undefined

  /**
   * Resolve a user or model reference query (id, key, or title) within one kind.
   * @param kind - registered entity kind.
   * @param query - raw query string.
   * @param actor - viewer.
   * @returns exact match, ambiguous candidates, or none.
   */
  resolveEntityRef(kind: string, query: string, actor: WorkspaceActor): EntityRefResolution

  /**
   * Execute an ordered batch of operations atomically with `$ops.<step>.<path>` substitution and reverse-order rollback.
   * @param operations - ordered batch steps.
   * @param actor - acting human or agent.
   * @param options - optional force/session/approval context.
   * @returns committed step results or rollback summary.
   */
  actBatch(operations: readonly BatchOperationInput[], actor: WorkspaceActor, options?: ActOptions): Promise<BatchActResult>

  /**
   * Serialize an async critical section over one or more entity lock keys using the domain's keyed mutex.
   * @param keys - single lock key or array of lock keys.
   * @param fn - critical section.
   * @returns result of `fn`.
   */
  withEntityLock<T>(keys: string | readonly string[], fn: () => Promise<T>): Promise<T>

  /**
   * Extract and persist outbound entity references from one entity's text fields to keep the backlink graph fresh.
   * @param spaceId - Space identifier.
   * @param from - source entity identity and optional title.
   * @param texts - prose/Markdown fields to scan.
   */
  indexEntityRefs(
    spaceId: string,
    from: { readonly kind: string; readonly id: string; readonly title?: string },
    texts: readonly string[],
  ): Promise<void>

  /**
   * Read inbound backlinks pointing at one target entity visible to `actor`.
   * @param target - referenced entity kind and id.
   * @param actor - viewer whose Space scopes the query.
   * @returns inbound backlink entries sorted newest first.
   */
  backlinksOf(target: { readonly kind: string; readonly id: EntityId }, actor: WorkspaceActor): readonly BacklinkEntry[]
}
