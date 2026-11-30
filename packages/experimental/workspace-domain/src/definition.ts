/**
 * Service Definition of `ctx.workspaceDomain`: the registries that kind owners fill, and the calls the Remote and
 * agent tools make. Providers register kinds and actions; consumers call `act`, `undo`, `query`, `activity`, and watch
 * the change stream.
 * @module @moonweaveai/dsh-experimental-workspace-domain/definition
 */

import type { JsonValue } from '@moonweaveai/dsh-util-values'
import type {
  ActionInverse, ActivityFilter, ActivityPage, ActResult, AuthKind, Binding, EntityFilter, EntityId, EntityPage, EntityPatch,
  EntityRef, I18nText, KindAdapter, WorkspaceActor, WorkspaceChange, WorkspaceEntity,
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
  /** What a delete or cancel would disturb. A non-empty list stops the action unless the caller passes `force`. */
  readonly bindings?: readonly Binding[]
  /**
   * View state such as an open editor tab: the change is applied and published but writes no activity row and has no
   * undo, and a read-only member may run it.
   */
  readonly silent?: boolean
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

/** One registered action. */
export interface ActionDefinition<I = JsonValue, R = JsonValue> {
  /** Authority class; `registerAction` fixes it for the life of the registration. */
  readonly authority: AuthKind
  /**
   * Action class of the product autonomy matrix that an agent's level is read from. Defaults to `write-domain`.
   * An agent whose standing level for it is 3 or higher counts as Full.
   */
  readonly actionClass?: 'write-domain' | 'task' | 'message-agent' | 'message-human' | 'external-send' | 'workforce'
  /** Validates the input before anything else runs. */
  readonly input: InputValidator<I>
  /**
   * Describe the action without changing anything.
   * @param input - validated input.
   * @param actor - who acts.
   * @returns the plan.
   * @throws WorkspaceActionInvalid when the input names something that does not exist or is not allowed.
   */
  plan(input: I, actor: WorkspaceActor): ActionPlan<R> | Promise<ActionPlan<R>>
}

/** Options of one `act` call. */
export interface ActOptions {
  /** Run although bindings exist ("Stop and delete"). */
  readonly force?: boolean
}

/** The workspace domain service. */
export interface WorkspaceDomainService {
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
}
