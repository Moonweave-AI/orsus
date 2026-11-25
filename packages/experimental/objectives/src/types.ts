/**
 * Objective records, key result bindings, and the `ctx.objectives` Service Definition.
 * @module @moonweaveai/dsh-experimental-objectives/types
 */

import type { Branded } from '@moonweaveai/dsh-brand'
import type { CircleId } from '@moonweaveai/dsh-experimental-org/types'
import type { MemberRef } from '@moonweaveai/dsh-experimental-resident/types'
import type { ObjectivesError } from './errors.ts'

export type { CircleId } from '@moonweaveai/dsh-experimental-org/types'
export type { MemberRef } from '@moonweaveai/dsh-experimental-resident/types'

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
/** Longest north star statement, in characters. */
export const MAX_STATEMENT_CHARS = 2000
/** Longest manual check-in note. */
export const MAX_CHECK_IN_NOTE_CHARS = 1000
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

/** The single purpose statement the objective tree hangs from. */
export interface NorthStar {
  /** Short name of the north star. */
  readonly title: string
  /** What the workspace is aiming at and why. */
  readonly statement: string
  /** Optional measure used to judge the north star. */
  readonly metric?: string | undefined
  /** Who last wrote it. An agent cannot overwrite a human's. */
  readonly setBy: MemberRef
  /** Epoch milliseconds of the last write. */
  readonly updatedAt: number
}

/** Text a caller supplies for the north star. */
export interface NewNorthStar {
  readonly title: string
  readonly statement: string
  /** Replace the metric, clear it with null, or keep it by leaving it absent. */
  readonly metric?: string | null
}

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
  /** Parent objective. Absent for a top-level objective under the north star. */
  readonly parent?: ObjectiveId | undefined
  readonly title: string
  readonly owner: ObjectiveOwner
  readonly period: ObjectivePeriod
  readonly state: ObjectiveState
  /** Owner confidence; absent on older objectives without an assessment. */
  readonly confidence?: ObjectiveConfidence | undefined
  /** Archived objectives and their results remain stored for recovery. */
  readonly archived?: true | undefined
  readonly createdAt: number
  readonly updatedAt: number
}

/** Fields a caller supplies to create an objective. */
export interface NewObjective {
  readonly parent?: ObjectiveId | undefined
  readonly title: string
  readonly owner: ObjectiveOwner
  readonly period: ObjectivePeriod
  /** Defaults to `draft`. */
  readonly state?: ObjectiveState | undefined
  readonly confidence?: ObjectiveConfidence | undefined
}

/** Fields of an objective a caller may change. `parent: null` moves it to the top level. */
export interface ObjectivePatch {
  readonly parent?: ObjectiveId | null
  readonly title?: string
  readonly owner?: ObjectiveOwner
  readonly period?: ObjectivePeriod
  readonly state?: ObjectiveState | undefined
  /** Supply null to clear the stored assessment. */
  readonly confidence?: ObjectiveConfidence | null
  /** Hide this objective or restore it without changing its state. */
  readonly archived?: boolean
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
}

/** A key result with its computed progress between 0 and 1. */
export interface KeyResultView extends KeyResult {
  readonly progress: number
}

/** Fields a caller supplies to create a key result. */
export interface NewKeyResult {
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
  readonly note?: string
  readonly authorize?: ObjectiveWriteCheck
}

/** Provides `ctx.objectives`: the north star, objective tree, and key results with bound values. */
export interface ObjectivesService {
  /**
   * Read the north star.
   * @returns the north star, or `undefined` before one is set.
   */
  northStar(): NorthStar | undefined
  /**
   * Write the north star.
   * @param input - title and statement.
   * @param actor - who writes. An agent cannot overwrite a north star a human set.
   * @returns the stored north star.
   * @throws ObjectivesInvalid for blank or oversized text, ObjectivesAuthorityDenied, ObjectivesClosed.
   */
  setNorthStar(input: NewNorthStar, actor: MemberRef): Promise<NorthStar>
  /**
   * Read one objective.
   * @param id - objective id.
   * @returns the objective, or `undefined`.
   */
  objective(id: ObjectiveId): Objective | undefined
  /**
   * List every objective in creation order.
   * @returns every objective.
   */
  objectives(): readonly Objective[]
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
   * Delete an objective that has no child objective and no key result.
   * @param id - objective id.
   * @param authorize - optional authorization against the current objective inside the transaction.
   * @throws ObjectiveNotFound, ObjectivesInvalid when it still has children or key results, ObjectivesClosed.
   */
  removeObjective(id: ObjectiveId, authorize?: ObjectiveWriteCheck): Promise<void>
  /**
   * Read one key result.
   * @param id - key result id.
   * @returns the key result with its progress, or `undefined`.
   */
  keyResult(id: KeyResultId): KeyResultView | undefined
  /**
   * List the key results of an objective.
   * @param objectiveId - objective id.
   * @returns its key results in creation order.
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
   * Build the objective trees with progress and key results.
   * @returns the top-level objectives, each with its children.
   */
  tree(): readonly ObjectiveNode[]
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
}
