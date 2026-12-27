/**
 * Public vocabulary of the workspace store: the kind map areas extend, per-kind views, store state, results, and the
 * Remote port the store reads. Everything here is JSON-compatible data, callbacks, or types.
 * @module @moonweaveai/orsus-experimental-client-workspace-store/client
 */

import type {
  ActFailure, ActivityFilter, ActivityId, ActivityPage, ActResult, EntityId, EntityPage, EntityPatch, I18nText, WorkspaceChange,
  WorkspaceEntity, WorkspaceGetRequest, WorkspaceQueryRequest, WorkspaceActRequest, WorkspaceUndoRequest,
} from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { RemoteResult } from '@moonweaveai/orsus-typert-protocol'

/** Fields every cached entity carries. Each kind's own fields extend it. */
export interface EntityBase {
  readonly id: EntityId
  /** Revision after the last change; the store keeps the highest revision it has seen. */
  readonly rev: number
}

/** One `label` entity as the Host serves it. */
export interface LabelEntity extends EntityBase {
  readonly name: string
  readonly color?: string
}

/**
 * Entity kinds the store can cache, each mapped to its entity type. A product area adds its kinds by merging into this
 * interface from its own package:
 *
 * ```ts ignore-check
 * declare module '@moonweaveai/orsus-experimental-client-workspace-store/client' {
 *   interface WorkspaceKinds { goal: GoalEntity }
 * }
 * ```
 */
export interface WorkspaceKinds {
  /** The example kind of the workspace domain. */
  label: LabelEntity
}

/** Name of a registered entity kind. */
export type KindName = Extract<keyof WorkspaceKinds, string>

/** The entity type of one kind, with the fields every cached entity carries. */
export type EntityOf<K extends KindName> = WorkspaceKinds[K] & EntityBase

/** Lifecycle of one kind's cache. `error` keeps the last items so a view can show them beside the failure. */
export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error'

/** A failed read or stream, reduced to data a view can render. */
export interface StoreFailure {
  /** Remote error code such as `workspace/unknown-kind` or `gateway/internal`. */
  readonly code: string
  /** Host message, English, for logs; views render their own copy from `code`. */
  readonly message: string
}

/** The cache of one kind. */
export interface KindView<E extends EntityBase = EntityBase> {
  readonly status: LoadStatus
  /** True while a reload runs over items that are already shown. */
  readonly refreshing: boolean
  /** Why the last load failed; absent unless `status` is `error`. */
  readonly error?: StoreFailure
  /** Entities in the order the Host listed them, followed by entities that arrived on the stream. */
  readonly items: readonly E[]
  /** The same entities by id. */
  readonly byId: ReadonlyMap<string, E>
}

/** State of the change stream. */
export type LinkStatus = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'closed'

/** Immutable store state; every change publishes a new object. */
export interface WorkspaceState {
  readonly link: LinkStatus
  /** Why the stream stopped for good; present only when `link` is `closed` after a failure. */
  readonly linkError?: StoreFailure
  /** Kinds the store has started to load; a kind that was never requested is absent. */
  readonly kinds: { readonly [K in KindName]?: KindView<EntityOf<K>> }
}

/** A bare observable source: hand it to the `hooks` compartment of a registration and the renderer binds the hook. */
export interface Source<T> {
  /** @returns the cached value; the same reference until the value changes. */
  getSnapshot(): T
  /**
   * Observe changes.
   * @param listener - called after the value changed.
   * @returns unsubscribe.
   */
  subscribe(listener: () => void): () => void
}

/** Undo of one applied action, bound to `workspace.undo`. */
export interface StoreUndo {
  /** Activity entry the undo reverses. */
  readonly id: ActivityId
  /** What the entry did, for the toast or button label. */
  readonly label: I18nText
  /**
   * Reverse the action. Calling it again returns the first outcome.
   * @returns `undo.changed-since` as a `refused` result when a touched entity moved on.
   */
  undo(): Promise<StoreResult<null>>
}

/** The Remote or the store could not complete the call; nothing is known to have changed. */
export interface Unavailable {
  readonly ok: false
  readonly status: 'unavailable'
  readonly reason: I18nText
  readonly error: StoreFailure
}

/**
 * Outcome of `act` and `undo`: the lab `Result` shape. An applied result carries the entity patches and an undo handle;
 * `pending` names the inbox approval, `in-use` lists the bindings to confirm, `refused`, `invalid`, and `forbidden` carry
 * a localizable reason, and `unavailable` means the call did not reach a decision.
 */
export type StoreResult<T = JsonValue> =
  | { readonly ok: true; readonly value: T; readonly id: ActivityId; readonly undo?: StoreUndo; readonly patches: readonly EntityPatch[] }
  | ActFailure
  | Unavailable

/** Per-call options of `act`. */
export interface ActOptions {
  /** Run although bindings exist ("Stop and delete"). */
  readonly force?: boolean
  /** Edits shown until the call settles. Omit it unless the action cannot fail for a reason the member can see. */
  readonly optimistic?: readonly OptimisticEdit[]
}

/** One entity change shown before the Host confirms it. A failed call removes it; a settled call replaces it with the Host's view. */
export type OptimisticEdit = {
  [K in KindName]: { readonly kind: K; readonly id: EntityId; readonly value: EntityOf<K> | null }
}[KindName]

/** Result of a read that is not an action: the value, or why it could not be read. */
export type ReadResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: StoreFailure }

/** A reconnecting single-consumer stream the Remote supervises. */
export interface SupervisedStream<Item> extends AsyncIterable<{ readonly value: Item; accept(): void }> {
  /**
   * Stop the stream for good.
   * @returns once the active generation and the consumer iterator are closed.
   */
  dispose(): Promise<void>
  /** Drop the active generation and open a new one at once. */
  restart?(): void
}

/** What a supervised stream needs from its owner. */
export interface SupervisedStreamOptions<Item> {
  /** Diagnostic owner name. */
  readonly name: string
  /** Open one physical generation; `signal` aborts it. */
  readonly open: (signal: AbortSignal) => AsyncIterable<Item>
  /** The error a generation's normal end amounts to. */
  readonly ended: (accepted: boolean) => Error
  /** Called when the carrier dropped and a replacement generation will follow. */
  readonly carrierFailed?: (error: Error) => void
}

/** The `workspace` namespace methods the store calls, as the generated Remote declares them. */
export interface WorkspaceNamespace {
  query(request: WorkspaceQueryRequest, signal?: AbortSignal): Promise<RemoteResult<EntityPage>>
  get(request: WorkspaceGetRequest, signal?: AbortSignal): Promise<RemoteResult<WorkspaceEntity | null>>
  act(request: WorkspaceActRequest, signal?: AbortSignal): Promise<RemoteResult<ActResult>>
  undo(request: WorkspaceUndoRequest, signal?: AbortSignal): Promise<RemoteResult<ActResult<null>>>
  activity(request: ActivityFilter, signal?: AbortSignal): Promise<RemoteResult<ActivityPage>>
  watch(signal: AbortSignal): AsyncIterable<WorkspaceChange>
}

/** The Client Remote as the store sees it. */
export interface WorkspaceRemote {
  /**
   * Create one reconnecting stream.
   * @param options - opener and end classification.
   * @returns the supervised stream, unstarted until iterated.
   */
  $stream<Item>(options: SupervisedStreamOptions<Item>): SupervisedStream<Item>
  /** The `workspace` namespace. */
  readonly workspace: WorkspaceNamespace
}
