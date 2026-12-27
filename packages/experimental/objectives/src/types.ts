/**
 * Objective records, key result bindings, and the `ctx.objectives` Service Definition.
 * @module @moonweaveai/orsus-experimental-objectives/types
 */

import type { Branded } from '@moonweaveai/orsus-brand'
import type { CircleId } from '@moonweaveai/orsus-experimental-org/types'
import type { MemberRef } from '@moonweaveai/orsus-experimental-resident/types'
import type { ObjectivesError } from './errors.ts'

export type { CircleId } from '@moonweaveai/orsus-experimental-org/types'
export type { MemberRef } from '@moonweaveai/orsus-experimental-resident/types'

/** Identifies one objective. */
export type ObjectiveId = Branded<'ObjectiveId'>

/**
 * Brand an objective id.
 * @param value - id minted by the service or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function ObjectiveId(value: string): ObjectiveId {
  return value as ObjectiveId
}

/** Identifies a Space project page that an objective links to. */
export type LinkedProjectId = Branded<'LinkedProjectId'>

/**
 * Brand a linked project id.
 * @param value - Space project page id.
 * @returns the same string with its compile-time brand.
 */
export function LinkedProjectId(value: string): LinkedProjectId {
  return value as LinkedProjectId
}

/** Identifies one goal-level check-in. */
export type CheckInId = Branded<'CheckInId'>

/**
 * Brand a check-in id.
 * @param value - id minted by the service or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function CheckInId(value: string): CheckInId {
  return value as CheckInId
}

/** Identifies one key result. */
export type KeyResultId = Branded<'KeyResultId'>

/**
 * Brand a key result id.
 * @param value - id minted by the service or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function KeyResultId(value: string): KeyResultId {
  return value as KeyResultId
}

/** Names a set of records a resolver can aggregate, such as a view or a record collection of a workspace. */
export type BindingSourceId = Branded<'BindingSourceId'>

/**
 * Brand a binding source id.
 * @param value - source name agreed with the resolver that serves it.
 * @returns the same string with its compile-time brand.
 */
export function BindingSourceId(value: string): BindingSourceId {
  return value as BindingSourceId
}

/** Points at a group of tasks, such as a project or a circle. The resolver that serves `task-rate` bindings defines the kinds. */
export interface ScopeRef {
  /** Kind of scope the resolver understands. */
  readonly kind: string
  /** Identifier of the scope inside its kind. */
  readonly id: string
}

/** Longest stored title, in characters. */
export const MAX_TITLE_CHARS = 200
/** Longest manual check-in note and longest goal check-in text. */
export const MAX_CHECK_IN_NOTE_CHARS = 1000
/** Longest objective description, in characters. */
export const MAX_DESCRIPTION_CHARS = 2000
/** Longest target unit, in characters. */
export const MAX_UNIT_CHARS = 32
/** Largest absolute value of a target bound, current value, or reading. It keeps progress arithmetic finite. */
export const MAX_MAGNITUDE = 1e12
/** Largest key result weight. */
export const MAX_WEIGHT = 1e6
/** Longest binding text (source, property, scope part, filter key or text value), in characters. */
export const MAX_BINDING_TEXT_CHARS = 200
/** Furthest a reading's `sampledAt` may lie ahead of the service clock, in milliseconds. */
export const MAX_SAMPLE_SKEW_MS = 24 * 60 * 60_000
/** Most entries one binding filter may hold. */
export const MAX_FILTER_ENTRIES = 16

/** Every aggregate a `record-aggregate` binding can compute. */
export const AGGREGATE_OPS = ['count', 'sum', 'avg', 'min', 'max'] as const

/** Aggregate over the records of a source. */
export type AggregateOp = (typeof AGGREGATE_OPS)[number]

/** Value a binding filter compares a record property with. */
export type FilterValue = string | number | boolean

/** Who may be accountable for an objective. */
export type ObjectiveOwner = MemberRef | { readonly kind: 'circle'; readonly circle: CircleId }

/** Every objective state. */
export const OBJECTIVE_STATES = ['draft', 'active', 'achieved', 'dropped'] as const

/** Lifecycle of an objective. */
export type ObjectiveState = (typeof OBJECTIVE_STATES)[number]

/** Human assessment of whether an objective is on course. */
export const OBJECTIVE_CONFIDENCES = ['on-track', 'at-risk', 'off-track'] as const

/** Owner's independent assessment of progress. */
export type ObjectiveConfidence = (typeof OBJECTIVE_CONFIDENCES)[number]

/** Time span an objective covers. */
export interface ObjectivePeriod {
  /** Epoch milliseconds the span starts. */
  readonly startsAt: number
  /** Epoch milliseconds the span ends. Later than `startsAt`. */
  readonly endsAt: number
}

/** One node of the objective tree. */
export interface Objective {
  readonly id: ObjectiveId
  /** Space that owns this objective; absent on legacy records created before per-Space scoping. */
  readonly spaceId?: string | undefined
  /** Parent objective. Absent for a top-level objective. */
  readonly parent?: ObjectiveId | undefined
  readonly title: string
  /** Free-text explanation of the aim. Absent when none was written. */
  readonly description?: string | undefined
  readonly owner: ObjectiveOwner | null
  /** Members who contribute besides the owner, each listed once. Absent when there are none. */
  readonly participants?: readonly MemberRef[] | undefined
  /** Space projects this objective is linked to, each listed once. Absent when there are none. */
  readonly projects?: readonly LinkedProjectId[] | undefined
  readonly period: ObjectivePeriod
  readonly state: ObjectiveState
  /** Owner confidence; absent on older objectives without an assessment. */
  readonly confidence?: ObjectiveConfidence | undefined
  /** Archived objectives and their results remain stored for recovery. */
  readonly archived?: true | undefined
  /** Who created it; absent on objectives stored before creators were recorded. */
  readonly createdBy?: MemberRef | undefined
  /** A tool created the objective under a human principal without a bound resident. */
  readonly agentAuthored?: true | undefined
  /** Human member on whose behalf an agent created the objective. */
  readonly forMember?: string | undefined
  /**
   * Epoch milliseconds the objective was moved to the trash; absent when it is not trashed. A trashed objective keeps all
   * its records until it is removed.
   */
  readonly trashedAt?: number | undefined
  readonly createdAt: number
  readonly updatedAt: number
}

/** Fields a caller supplies to create an objective. */
export interface NewObjective {
  /** Space that owns this objective. */
  readonly spaceId?: string | undefined
  readonly parent?: ObjectiveId | undefined
  readonly title: string
  /** Free-text explanation of the aim. A blank description is not stored. */
  readonly description?: string | undefined
  readonly owner: ObjectiveOwner | null
  /** Contributing members. The service drops repeats and the owner. */
  readonly participants?: readonly MemberRef[] | undefined
  /** Linked Space projects. The service drops repeats. */
  readonly projects?: readonly LinkedProjectId[] | undefined
  readonly period: ObjectivePeriod
  /** Defaults to `draft`. */
  readonly state?: ObjectiveState | undefined
  readonly confidence?: ObjectiveConfidence | undefined
  /** Who creates it. Recorded as `createdBy`. */
  readonly createdBy?: MemberRef | undefined
  /** A tool created the objective under a human principal without a bound resident. */
  readonly agentAuthored?: true | undefined
  /** Human member on whose behalf an agent created the objective. */
  readonly forMember?: string | undefined
  /**
   * Key results stored in the same transaction, in this order, with `createdBy` as their `setBy`; requires `createdBy`.
   * Nothing is stored when one of them is refused.
   */
  readonly keyResults?: readonly Omit<NewKeyResult, 'objectiveId'>[] | undefined
}

/** Fields of an objective a caller may change. `parent: null` moves it to the top level. */
export interface ObjectivePatch {
  readonly parent?: ObjectiveId | null
  readonly title?: string
  /** Supply null or blank text to clear the description. */
  readonly description?: string | null
  readonly owner?: ObjectiveOwner | null
  /** Replaces the whole list; an empty list clears it. The service drops repeats and the owner. */
  readonly participants?: readonly MemberRef[]
  /** Replaces the whole list of linked projects; an empty list clears it. The service drops repeats. */
  readonly projects?: readonly LinkedProjectId[]
  readonly period?: ObjectivePeriod
  readonly state?: ObjectiveState | undefined
  /** Supply null to clear the stored assessment. */
  readonly confidence?: ObjectiveConfidence | null
  /** Hide this objective or restore it without changing its state. */
  readonly archived?: boolean
  /** Move this objective to the trash (`true`) or take it out again (`false`). Nothing is deleted. */
  readonly trashed?: boolean
}

/** Target of a key result. `boolean` and `task-rate` targets run from 0 to 1. */
export type KeyResultTarget =
  | { readonly kind: 'number'; readonly start: number; readonly goal: number; readonly unit?: string | undefined }
  | { readonly kind: 'currency'; readonly start: number; readonly goal: number; readonly currency: string }
  | { readonly kind: 'boolean' }
  | { readonly kind: 'task-rate' }

/** Where a key result gets its value. */
export type KeyResultBinding =
  | { readonly kind: 'manual' }
  | { readonly kind: 'task-rate'; readonly scope: ScopeRef }
  | {
    readonly kind: 'record-aggregate'
    readonly source: BindingSourceId
    readonly op: AggregateOp
    /** Record property to aggregate. Required for every op except `count`, rejected for `count`. */
    readonly property?: string | undefined
    /** Records must equal every entry to count. */
    readonly filter?: Readonly<Record<string, FilterValue>> | undefined
  }

/** Binding that a resolver computes. */
export type ResolvableBinding = Exclude<KeyResultBinding, { readonly kind: 'manual' }>

/** Kind of a binding a resolver can serve. */
export type ResolvableBindingKind = ResolvableBinding['kind']

/** Every key result state. */
export const KEY_RESULT_STATES = ['ok', 'source-missing', 'no-data'] as const

/**
 * `ok`: `current` is a real value. `source-missing`: the bound source is gone and `current` is the last value.
 * `no-data`: the binding has no value yet or its denominator is 0, and progress is 0.
 */
export type KeyResultState = (typeof KEY_RESULT_STATES)[number]

/** One value change of a key result. */
export interface HistoryPoint {
  /** A tool wrote the entry under a human principal without a bound resident. */
  readonly agentAuthored?: true | undefined
  /** Human member on whose behalf an agent recorded the value. */
  readonly forMember?: string | undefined
  /** Epoch milliseconds of the change. */
  readonly at: number
  readonly value: number
  readonly state: KeyResultState
  /** `binding` when a refresh wrote it, otherwise the member who recorded it. */
  readonly by: 'binding' | MemberRef
  /** Note supplied at a manual check-in. */
  readonly note?: string | undefined
}

/** A measurable result of an objective. */
export interface KeyResult {
  readonly id: KeyResultId
  readonly objectiveId: ObjectiveId
  readonly title: string
  readonly target: KeyResultTarget
  /** Positive share of this key result in the objective's progress. */
  readonly weight: number
  readonly binding: KeyResultBinding
  /** Last known value. */
  readonly current: number
  readonly state: KeyResultState
  /** Who last set the target, weight, or binding. An agent cannot change a human's. */
  readonly setBy: MemberRef
  /** Epoch milliseconds of the newest value reading a binding applied. Cleared when the binding changes. */
  readonly lastSampledAt?: number | undefined
  /** Service clock time at which the newest committed refresh started. Cleared when the binding changes. */
  readonly lastRefreshStartedAt?: number | undefined
  /** Start order of that refresh within the service run; breaks ties between refreshes that start in one millisecond. */
  readonly lastRefreshSeq?: number | undefined
  /** Value changes, oldest first, at most the configured `maxHistory`. */
  readonly history: readonly HistoryPoint[]
  readonly createdAt: number
  readonly updatedAt: number
  /**
   * Place among the key results of its objective, set by `moveKeyResult`. Rows without one follow the positioned
   * rows in creation order, so a store written before reordering existed opens unchanged.
   */
  readonly position?: number | undefined
}

/** Newest change of a key result: a value written by a binding or member, or the last definition edit. */
export interface KeyResultChange {
  /** Epoch milliseconds of the change. */
  readonly at: number
  /** `binding` when a refresh wrote it, otherwise the member. */
  readonly by: 'binding' | MemberRef
}

/** A key result with its computed progress between 0 and 1. */
export interface KeyResultView extends KeyResult {
  /** Progress between 0 and 1. The objective's progress weighs it by `weight`. */
  readonly progress: number
  /** Who changed the key result last and when. */
  readonly lastChange: KeyResultChange
}

/** One goal-level check-in: a member's written status of an objective with the confidence they assessed at that time. */
export interface ObjectiveCheckIn {
  /** A tool wrote the entry under a human principal without a bound resident. */
  readonly agentAuthored?: true | undefined
  /** Human member on whose behalf an agent wrote the check-in. */
  readonly forMember?: string | undefined
  readonly id: CheckInId
  readonly objectiveId: ObjectiveId
  /** Who wrote it. An agent writes a draft until a member publishes it. */
  readonly author: MemberRef
  readonly text: string
  /** Confidence the author assessed when writing. Publishing applies it to the objective. */
  readonly confidence: ObjectiveConfidence
  /** Epoch milliseconds of writing. */
  readonly at: number
  /** Present while the check-in awaits publication. A draft changes no confidence and is hidden from published views. */
  readonly draft?: true | undefined
}

/** Fields a caller supplies to post a goal-level check-in. */
export interface NewObjectiveCheckIn {
  /** A tool wrote the entry under a human principal without a bound resident. */
  readonly agentAuthored?: true | undefined
  /** Human member on whose behalf an agent wrote the check-in. */
  readonly forMember?: string | undefined
  readonly objectiveId: ObjectiveId
  readonly text: string
  readonly confidence: ObjectiveConfidence
  /** Store it as a draft that changes no confidence until published. */
  readonly draft?: boolean | undefined
}

/** Fields a caller supplies to create a key result. */
export interface NewKeyResult {
  /** A tool wrote the entry under a human principal without a bound resident. */
  readonly agentAuthored?: true | undefined
  /** Human member on whose behalf an agent created the key result. */
  readonly forMember?: string | undefined
  readonly objectiveId: ObjectiveId
  readonly title: string
  readonly target: KeyResultTarget
  /** Defaults to 1. */
  readonly weight?: number
  /** Defaults to `manual`. */
  readonly binding?: KeyResultBinding
  /** First value of a manual key result. Defaults to the target start. */
  readonly current?: number
}

/** Definition fields of a key result a caller may change. The target kind cannot change. */
export interface KeyResultPatch {
  readonly title?: string
  readonly target?: KeyResultTarget
  readonly weight?: number
  readonly binding?: KeyResultBinding
}

/** One objective with its progress, key results, and child objectives. */
export interface ObjectiveNode {
  readonly objective: Objective
  /** Weighted mean of the key result progress, between 0 and 1. 0 without key results. */
  readonly progress: number
  readonly keyResults: readonly KeyResultView[]
  readonly children: readonly ObjectiveNode[]
}

/** What a resolver read. */
export type BindingReading =
  | { readonly value: number; readonly sampledAt: number }
  | { readonly missing: true }
  | { readonly denominator: 0 }

/** Resolver that computes bindings of one kind. */
export interface ObjectiveBindingResolver {
  /**
   * Read the current value of a binding.
   * @param binding - the binding to compute.
   * @param ctx - `signal` aborts when the read exceeds its time limit or the service closes.
   * @returns a value with its sample time, `missing` when the source no longer exists, or `denominator: 0` for a rate over nothing.
   */
  resolve(binding: ResolvableBinding, ctx: { readonly signal: AbortSignal }): Promise<BindingReading>
}

/** Which bindings a change in the outside world affects. */
export type BindingChange =
  | { readonly kind: 'source'; readonly source: BindingSourceId }
  | { readonly kind: 'scope'; readonly scope: ScopeRef }

/** What a refresh did to one key result. */
export interface RefreshOutcome {
  readonly id: KeyResultId
  /** `changed`: value or state written. `unchanged`: reading equal. `superseded`: the key result changed or a newer reading exists. */
  readonly status: 'changed' | 'unchanged' | 'superseded' | 'failed'
  /** Present when `status` is `failed`. The key result kept its last value. */
  readonly error?: ObjectivesError
}

/** Authorize a write against the objective as read within its transaction. */
export type ObjectiveWriteCheck = (current: Objective) => void

/** Optional context and transaction-time authorization for a manual check-in. */
export interface CheckInOptions {
  /** A tool wrote the entry under a human principal without a bound resident. */
  readonly agentAuthored?: true | undefined
  /** Human member on whose behalf an agent recorded the value. */
  readonly forMember?: string | undefined
  readonly note?: string
  readonly authorize?: ObjectiveWriteCheck
}

/** Committed objective mutation observed through {@link ObjectivesService.onChange}. */
export type ObjectiveChange =
  | { readonly type: 'created'; readonly objective: Objective }
  | { readonly type: 'updated'; readonly before: Objective; readonly after: Objective }
  | { readonly type: 'removed'; readonly objective: Objective }

/** Listener notified after an objective is created, updated, or removed. */
export type ObjectiveChangeListener = (change: ObjectiveChange) => void

/** Provides `ctx.objectives`: the objective tree and key results with bound values. */
export interface ObjectivesService {
  /**
   * Read one objective.
   * @param id - objective id.
   * @returns the objective, or `undefined`.
   */
  objective(id: ObjectiveId): Objective | undefined
  /**
   * List objectives in creation order, optionally restricted to one Space.
   * @param spaceId - optional Space id filter; when provided, only objectives with matching `spaceId` are returned.
   * @returns matching objectives.
   */
  objectives(spaceId?: string): readonly Objective[]
  /**
   * Create an objective.
   * @param input - fields of the new objective.
   * @returns the stored objective.
   * @throws ObjectivesInvalid, ObjectiveNotFound for a missing parent, ObjectiveDepthExceeded, ObjectivesLimitExceeded, ObjectivesClosed.
   */
  createObjective(input: NewObjective): Promise<Objective>
  /**
   * Change an objective.
   * @param id - objective id.
   * @param patch - fields to change.
   * @param authorize - optional authorization against the current objective inside the transaction.
   * @returns the stored objective.
   * @throws ObjectiveNotFound, ObjectivesInvalid, ObjectiveCycle, ObjectiveDepthExceeded, ObjectivesClosed.
   */
  updateObjective(id: ObjectiveId, patch: ObjectivePatch, authorize?: ObjectiveWriteCheck): Promise<Objective>
  /**
   * Link a project to an objective atomically and emit an objective change notification.
   * @param id - objective id.
   * @param projectId - project id to add to the objective's linked projects.
   * @param authorize - optional authorization against the current objective inside the transaction.
   * @returns the stored objective.
   * @throws ObjectiveNotFound, ObjectivesInvalid, ObjectivesLimitExceeded, ObjectivesClosed.
   */
  linkProject(id: ObjectiveId, projectId: LinkedProjectId, authorize?: ObjectiveWriteCheck): Promise<Objective>
  /**
   * Unlink a project from an objective atomically and emit an objective change notification.
   * @param id - objective id.
   * @param projectId - project id to remove from the objective's linked projects.
   * @param authorize - optional authorization against the current objective inside the transaction.
   * @returns the stored objective.
   * @throws ObjectiveNotFound, ObjectivesClosed.
   */
  unlinkProject(id: ObjectiveId, projectId: LinkedProjectId, authorize?: ObjectiveWriteCheck): Promise<Objective>
  /**
   * Delete an objective that has no child objective and no key result.
   * @param id - objective id.
   * @param authorize - optional authorization against the current objective inside the transaction.
   * @throws ObjectiveNotFound, ObjectivesInvalid when it still has children or key results, ObjectivesClosed.
   */
  removeObjective(id: ObjectiveId, authorize?: ObjectiveWriteCheck): Promise<void>
  /**
   * Read one check-in.
   * @param id - check-in id.
   * @returns the check-in, or `undefined`.
   */
  checkIn(id: CheckInId): ObjectiveCheckIn | undefined
  /**
   * List the check-ins of an objective, newest first.
   * @param objectiveId - objective id.
   * @returns published and draft check-ins.
   * @throws ObjectiveNotFound.
   */
  checkIns(objectiveId: ObjectiveId): readonly ObjectiveCheckIn[]
  /**
   * Post a check-in. A published check-in sets the objective's confidence to the one it assessed, in the same transaction.
   * @param input - objective, text, confidence, and whether it is a draft.
   * @param author - who writes it.
   * @param authorize - optional authorization against the current objective inside the transaction.
   * @returns the stored check-in.
   * @throws ObjectiveNotFound, ObjectivesInvalid, ObjectivesLimitExceeded, ObjectivesClosed.
   */
  postCheckIn(input: NewObjectiveCheckIn, author: MemberRef, authorize?: ObjectiveWriteCheck): Promise<ObjectiveCheckIn>
  /**
   * Publish a draft check-in and apply its confidence to the objective.
   * @param id - check-in id.
   * @param authorize - optional authorization against the current objective inside the transaction.
   * @returns the published check-in.
   * @throws CheckInNotFound, ObjectivesInvalid when it is not a draft, ObjectivesClosed.
   */
  publishCheckIn(id: CheckInId, authorize?: ObjectiveWriteCheck): Promise<ObjectiveCheckIn>
  /**
   * Delete a published check-in or discard a draft. The objective's confidence stays as it is.
   * @param id - check-in id.
   * @param actor - who deletes it. An agent cannot delete a check-in a human wrote.
   * @param authorize - optional authorization against the current objective inside the transaction.
   * @throws CheckInNotFound, ObjectivesAuthorityDenied, ObjectivesClosed.
   */
  removeCheckIn(id: CheckInId, actor: MemberRef, authorize?: ObjectiveWriteCheck): Promise<void>
  /**
   * Read one key result.
   * @param id - key result id.
   * @returns the key result with its progress, or `undefined`.
   */
  keyResult(id: KeyResultId): KeyResultView | undefined
  /**
   * List the key results of an objective.
   * @param objectiveId - objective id.
   * @returns its key results in the order `moveKeyResult` left them, otherwise in creation order.
   * @throws ObjectiveNotFound.
   */
  keyResults(objectiveId: ObjectiveId): readonly KeyResultView[]
  /**
   * Create a key result.
   * @param input - fields of the new key result.
   * @param actor - who defines it. Recorded as `setBy`.
   * @param authorize - optional authorization against the current objective inside the transaction.
   * @returns the stored key result.
   * @throws ObjectivesInvalid, ObjectiveNotFound, ObjectivesLimitExceeded, ObjectivesClosed.
   */
  createKeyResult(input: NewKeyResult, actor: MemberRef, authorize?: ObjectiveWriteCheck): Promise<KeyResultView>
  /**
   * Change the definition of a key result.
   * @param id - key result id.
   * @param patch - fields to change.
   * @param actor - who changes it. An agent cannot change the target, weight, or binding a human set.
   * @returns the stored key result.
   * @throws KeyResultNotFound, ObjectivesInvalid, ObjectivesAuthorityDenied, ObjectivesClosed.
   */
  updateKeyResult(id: KeyResultId, patch: KeyResultPatch, actor: MemberRef): Promise<KeyResultView>
  /**
   * Record the value of a manual key result.
   * @param id - key result id.
   * @param value - new value. A boolean key result takes 0 or 1.
   * @param actor - who measured it.
   * @param options - optional authorization and note. A note records a point even when the value did not change.
   * @returns the stored key result.
   * @throws KeyResultNotFound, KeyResultBound for a bound key result, ObjectivesInvalid, ObjectivesClosed.
   */
  recordValue(id: KeyResultId, value: number, actor: MemberRef, options?: CheckInOptions): Promise<KeyResultView>
  /**
   * Move a key result one place among the key results of its objective. A move past either end changes nothing.
   * @param id - key result id.
   * @param direction - `up` toward the first place, `down` toward the last.
   * @param authorize - optional authorization against the current objective inside the transaction.
   * @returns the key results of the objective in their new order.
   * @throws KeyResultNotFound, ObjectiveNotFound, ObjectivesClosed.
   */
  moveKeyResult(id: KeyResultId, direction: 'up' | 'down', authorize?: ObjectiveWriteCheck): Promise<readonly KeyResultView[]>
  /**
   * Delete a key result.
   * @param id - key result id.
   * @param actor - who deletes it. An agent cannot delete a key result a human defined.
   * @param authorize - optional authorization against the current objective inside the transaction.
   * @throws KeyResultNotFound, ObjectivesAuthorityDenied, ObjectivesClosed.
   */
  removeKeyResult(id: KeyResultId, actor: MemberRef, authorize?: ObjectiveWriteCheck): Promise<void>
  /**
   * Compute the progress of an objective from its key results.
   * @param id - objective id.
   * @returns a number between 0 and 1.
   * @throws ObjectiveNotFound.
   */
  progress(id: ObjectiveId): number
  /**
   * Build the objective trees with progress and key results, optionally restricted to one Space.
   * @param spaceId - optional Space id filter; when provided, only objectives with matching `spaceId` are included.
   * @returns the top-level objectives, each with its children.
   */
  tree(spaceId?: string): readonly ObjectiveNode[]
  /**
   * Register the resolver for one binding kind.
   * @param kind - binding kind the resolver serves.
   * @param resolver - the resolver.
   * @returns a disposer that removes it.
   * @throws ObjectivesInvalid when the kind already has a resolver.
   */
  registerResolver(kind: ResolvableBindingKind, resolver: ObjectiveBindingResolver): () => void
  /**
   * Recompute one bound key result. A resolver failure is reported in the outcome, not thrown.
   * @param id - key result id.
   * @returns what the refresh did.
   * @throws KeyResultNotFound, ObjectivesClosed.
   */
  refresh(id: KeyResultId): Promise<RefreshOutcome>
  /**
   * Recompute every bound key result.
   * @returns one outcome per bound key result.
   * @throws ObjectivesClosed.
   */
  refreshAll(): Promise<readonly RefreshOutcome[]>
  /**
   * Recompute the key results that a change in records affects. Adapters call it when matching records change.
   * @param change - source or scope that changed.
   * @returns one outcome per affected key result.
   * @throws ObjectivesClosed.
   */
  notifyChanged(change: BindingChange): Promise<readonly RefreshOutcome[]>
  /**
   * Subscribe to committed objective creations, updates (including linked project changes), and removals.
   * @param listener - callback invoked after each objective transaction commits.
   * @returns a disposer that removes the listener.
   */
  onChange(listener: ObjectiveChangeListener): () => void
}
