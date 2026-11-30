/**
 * Browser-safe vocabulary of the workspace domain: branded ids, the action `Result`, entity patches, activity entries,
 * and the `ctx.workspaceDomain` Service Definition. Nothing here imports a Host package.
 * @module @moonweaveai/dsh-experimental-workspace-domain/types
 */

import type { Branded } from '@moonweaveai/dsh-brand'
import type { JsonValue } from '@moonweaveai/dsh-util-values'

/** Id of one entity of any registered kind. */
export type EntityId = Branded<'WorkspaceEntityId'>

/**
 * Brand an entity id.
 * @param value - non-empty id issued by the kind's owner.
 * @returns the same string with its compile-time brand.
 */
export function EntityId(value: string): EntityId {
  return value as EntityId
}

/** Id of one activity entry; it is also the handle of the entry's undo. */
export type ActivityId = Branded<'WorkspaceActivityId'>

/**
 * Brand an activity id.
 * @param value - id of a row in the Space audit ledger.
 * @returns the same string with its compile-time brand.
 */
export function ActivityId(value: string): ActivityId {
  return value as ActivityId
}

/** Id of the human-inbox item that holds one pending approval. */
export type ApprovalItemId = Branded<'WorkspaceApprovalItemId'>

/**
 * Brand an approval item id.
 * @param value - id of an inbox item the domain posted.
 * @returns the same string with its compile-time brand.
 */
export function ApprovalItemId(value: string): ApprovalItemId {
  return value as ApprovalItemId
}

/** Scalar parameter of an {@link I18nText}. */
export type I18nParam = string | number | boolean

/**
 * Text the client renders from its own dictionaries. Hosts store and send the key and parameters, never a rendered
 * sentence, so one entry reads correctly in every viewer language.
 */
export interface I18nText {
  /** Dictionary key, for example `label.renamed`. */
  readonly key: string
  /** Values the dictionary entry interpolates. */
  readonly params?: Readonly<Record<string, I18nParam>>
}

/** The three authority classes of an action. */
export const AUTH_KINDS = ['routine', 'sensitive', 'never'] as const

/** Authority class: `routine` runs and can be undone, `sensitive` asks a person for an agent, `never` is refused for everyone. */
export type AuthKind = (typeof AUTH_KINDS)[number]

/** Who performs an action. The Host derives it from the authenticated transport, never from a request field. */
export interface WorkspaceActor {
  readonly kind: 'human' | 'agent'
  /** Space principal id for a human, resident id for an agent. */
  readonly id: string
  /** Space the action runs in. */
  readonly spaceId: string
}

/** A reference to one entity with the label an activity row shows. */
export interface EntityRef {
  readonly kind: string
  readonly id: EntityId
  /** Display name at the time of the operation. */
  readonly label?: string
}

/**
 * Something that blocks a delete or cancel until the member confirms ("Stop and delete").
 * `why` is a dictionary key such as `run`, `session`, or `schedule`.
 */
export interface Binding {
  readonly kind: string
  readonly id: EntityId
  readonly label?: string
  readonly why: string
}

/**
 * One change to an entity. `rev` is the entity's revision after the change; a `drop` carries the revision of the
 * removal. `value` is filled per viewer by the Remote when it hydrates a `put` and is absent inside the Host.
 */
export interface EntityPatch {
  readonly kind: string
  readonly id: EntityId
  readonly rev: number
  readonly op: 'put' | 'drop'
  readonly value?: WorkspaceEntity
}

/** Handle of the undo an applied action offers. */
export interface UndoHandle {
  /** Pass to `undo`. */
  readonly id: ActivityId
  readonly label: I18nText
}

/** Outcome of an action. It is plain JSON, so it crosses the Remote unchanged. */
export type ActResult<T = JsonValue> =
  | { readonly ok: true; readonly value: T; readonly id: ActivityId; readonly undo?: UndoHandle; readonly patches: readonly EntityPatch[] }
  | { readonly ok: false; readonly status: 'pending'; readonly reason: I18nText; readonly itemId: ApprovalItemId }
  | { readonly ok: false; readonly status: 'in-use'; readonly reason: I18nText; readonly bindings: readonly Binding[] }
  | { readonly ok: false; readonly status: 'refused' | 'invalid' | 'forbidden'; readonly reason: I18nText }

/** Every result of an action that did not apply. */
export type ActFailure = Exclude<ActResult, { readonly ok: true }>

/** Outcomes recorded on an activity row. */
export const ACTIVITY_RESULTS = ['applied', 'pending', 'denied', 'refused', 'undone'] as const

/** One row of the activity log, in the shape the client store holds it. */
export interface ActivityEntry {
  readonly id: ActivityId
  /** Epoch milliseconds. */
  readonly at: number
  readonly actor: { readonly kind: 'human' | 'agent' | 'system'; readonly id: string }
  /** Action name. */
  readonly op: string
  readonly kind: AuthKind
  readonly result: (typeof ACTIVITY_RESULTS)[number]
  readonly target: EntityRef
  /** What happened, past tense, without the actor. */
  readonly text: I18nText
  /** Member who approved a sensitive action, or the agent itself under Full autonomy. */
  readonly allowedBy?: string
  readonly undoable: boolean
  /** Inbox item that asked for approval. */
  readonly item?: ApprovalItemId
}

/** Selection of activity rows. Absent fields do not filter. */
export interface ActivityFilter {
  readonly op?: string
  readonly entityKind?: string
  readonly entityId?: EntityId
  readonly result?: ActivityEntry['result']
  readonly actorId?: string
  /** Most rows to return; the Host clamps it to its configured page size. */
  readonly limit?: number
  /** `nextCursor` of the previous page. */
  readonly cursor?: string
}

/** One page of activity, newest first. */
export interface ActivityPage {
  readonly items: readonly ActivityEntry[]
  /** Pass as `cursor` for the next page; null at the end. */
  readonly nextCursor: string | null
}

/** One entity as a kind owner serves it. Fields beyond `id` and `rev` are the kind's own JSON. */
export type WorkspaceEntity = { readonly id: EntityId; readonly rev: number } & { readonly [field: string]: JsonValue }

/** Selection of entities of one kind. `where` fields are the kind's own filters. */
export interface EntityFilter {
  readonly where?: Readonly<Record<string, JsonValue>>
  readonly limit?: number
  readonly cursor?: string
}

/** One page of entities. */
export interface EntityPage {
  readonly items: readonly WorkspaceEntity[]
  readonly nextCursor: string | null
}

/**
 * Reads one entity kind for one viewer. An adapter wraps the service that owns the data, so the domain never copies it,
 * and it hides what the viewer may not read. Both reads are synchronous, like the storage-domain reads they wrap, so
 * the undo staleness check can run before an undo is reserved.
 */
export interface KindAdapter {
  /**
   * List entities the viewer may read.
   * @param filter - selection and page.
   * @param actor - viewer.
   * @returns one page.
   */
  list(filter: EntityFilter, actor: WorkspaceActor): EntityPage
  /**
   * Read one entity.
   * @param id - entity id.
   * @param actor - viewer.
   * @returns the entity, or undefined when it does not exist or the viewer may not read it.
   */
  get(id: EntityId, actor: WorkspaceActor): WorkspaceEntity | undefined
}

/** One batch the change stream carries: every patch of one applied action or undo. */
export interface WorkspaceChange {
  readonly spaceId: string
  /** Identifies the Host process that numbered the batch; a different epoch means earlier batches were not seen. */
  readonly epoch: string
  /** Position in the Space's stream, starting at 1 for each epoch. A gap means a missed batch. */
  readonly seq: number
  /** Activity row that caused the batch. */
  readonly activityId?: ActivityId
  readonly patches: readonly EntityPatch[]
}

/** The action a stored undo runs, with its input. */
export interface ActionInverse {
  readonly action: string
  readonly input: JsonValue
}

/** Request of `workspace/query`. */
export interface WorkspaceQueryRequest {
  readonly kind: string
  readonly filter?: EntityFilter
}

/** Request of `workspace/get`. */
export interface WorkspaceGetRequest {
  readonly kind: string
  readonly id: EntityId
}

/** Request of `workspace/act`. */
export interface WorkspaceActRequest {
  readonly name: string
  readonly input: JsonValue
  /** Run although bindings exist ("Stop and delete"). */
  readonly force?: boolean
}

/** Request of `workspace/undo`. */
export interface WorkspaceUndoRequest {
  readonly activityId: string
  /** Makes a retry after a lost response return the first outcome. */
  readonly requestId?: string
}
