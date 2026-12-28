/**
 * Browser-safe vocabulary of the workspace domain: branded ids, the action `Result`, entity patches, activity entries,
 * and the `ctx.workspaceDomain` Service Definition. Nothing here imports a Host package.
 * @module @moonweaveai/orsus-experimental-workspace-domain/types
 */

import type { Branded } from '@moonweaveai/orsus-brand'
import type { JsonValue } from '@moonweaveai/orsus-util-values'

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
  /** A tool wrote the entry under a human principal without a bound resident. */
  readonly agentAuthored?: true | undefined
  /** Human member on whose behalf an agent performed the action. */
  readonly forMember?: string | undefined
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
  /** Who may read the entity changed too: the Remote sends a viewer who may not read it now a `drop` instead of nothing. */
  readonly access?: true
  readonly value?: WorkspaceEntity
}

/** Handle of the undo an applied action offers. */
export interface UndoHandle {
  /** Pass to `undo`. */
  readonly id: ActivityId
  readonly label: I18nText
}

/** Self-healing guidance attached to invalid or unknown action errors. */
export interface ActionRemediation {
  /** Concise actionable correction hint. */
  readonly hint: string
  /** Canonical field names accepted by the action. */
  readonly expectedFields?: readonly string[]
  /** Unknown or rejected field names passed by the caller. */
  readonly unknownFields?: readonly string[]
  /** Closest registered action names or redirected sibling actions. */
  readonly suggestedActions?: readonly string[]
  /** Minimal valid JSON example payload. */
  readonly example?: Readonly<Record<string, JsonValue>>
}

/** Structured schema description for one input field of a workspace action. */
export interface ActionFieldSchemaInfo {
  readonly name: string
  readonly type: string
  readonly required: boolean
  readonly nullable?: boolean
  readonly aliases?: readonly string[]
  readonly enumValues?: readonly (string | number)[]
  readonly refKind?: string
  readonly description?: string
  readonly fields?: readonly ActionFieldSchemaInfo[]
}

/** Structured schema description for an action's input payload. */
export interface ActionInputSchemaInfo {
  readonly description?: string
  readonly fields: readonly ActionFieldSchemaInfo[]
  readonly example?: Readonly<Record<string, JsonValue>>
}

/** Introspection metadata returned by `workspace_schema` for one action. */
export interface ActionSchemaInfo {
  readonly name: string
  readonly authority: AuthKind
  readonly aliases: readonly string[]
  readonly summary?: string
  readonly area?: string
  readonly kind?: string
  readonly input?: ActionInputSchemaInfo
}

/** Normalized human-facing presentation summary of one entity (never a bare opaque ID). */
export interface EntitySummary {
  /** Human-readable display title. */
  readonly title: string
  /** Optional secondary metadata line (e.g. project name, status, or path). */
  readonly subtitle?: string | undefined
  /** Optional compact badge text (e.g. `CAN-42`, `db`, `In Progress`). */
  readonly badge?: string | undefined
  /** Optional semantic icon identifier (e.g. `task`, `doc`, `db`, `goal`, `file`). */
  readonly icon?: string | undefined
  /** Optional status tone for chip/card accents. */
  readonly statusTone?: 'neutral' | 'info' | 'success' | 'warning' | 'danger' | undefined
  /** Canonical `orsus://<kind>/<id>` URI. */
  readonly href: string
}

/** Disambiguation result returned by a kind descriptor's `resolveRef`. */
export type EntityRefResolution =
  | { readonly status: 'exact'; readonly id: EntityId; readonly summary: EntitySummary }
  | {
    readonly status: 'ambiguous'
    readonly candidates: readonly { readonly id: EntityId; readonly summary: EntitySummary }[]
  }
  | { readonly status: 'none' }

/** Declarative metadata and pure presentation/disambiguation hooks for one registered entity kind. */
export interface KindDescriptor {
  /** Human-readable summary of what this kind represents. */
  readonly summary?: string
  /** Entity fields matched by text search queries. */
  readonly searchableFields?: readonly string[]
  /**
   * Project one entity record into a human-readable {@link EntitySummary}.
   * @param entity - entity returned by `list` or `get`.
   * @returns human-readable summary with canonical `orsus://` href.
   */
  summarize(entity: WorkspaceEntity): EntitySummary
  /**
   * Resolve a user/model query string (ID, slug, key, or title) to an exact or ambiguous entity match.
   * @param query - raw reference string.
   * @param actor - viewer.
   * @returns exact match, ambiguous candidate list, or none.
   */
  resolveRef?(query: string, actor: WorkspaceActor): EntityRefResolution
}

/** Introspection metadata returned by `workspace_schema` for one entity kind. */
export interface KindSchemaInfo {
  readonly kind: string
  readonly summary?: string
  readonly searchableFields: readonly string[]
  readonly actions: readonly string[]
}

/** One inbound backlink entry pointing at a target entity. */
export interface BacklinkEntry {
  readonly fromKind: string
  readonly fromId: EntityId
  readonly fromTitle?: string
  readonly anchor?: string
  readonly updatedAt: number
}

/** Request of `workspace/backlinks`. */
export interface WorkspaceBacklinksRequest {
  readonly kind: string
  readonly id: EntityId
}

/** One step inside a `workspace_batch` atomic DAG request. */
export interface BatchOperationInput {
  /** Optional step identifier referenced by later steps via `$ops.<id>.<field>`. */
  readonly id?: string
  /** Registered action name (or alias). */
  readonly action: string
  /** Action input JSON (may contain `$ops.<step>.<path>` templates). */
  readonly input: JsonValue
  /** Optional force override for bindings. */
  readonly force?: boolean
}

/** Result of an atomic `workspace_batch` execution. */
export type BatchActResult =
  | {
    readonly ok: true
    readonly id: ActivityId
    readonly undoId?: ActivityId
    readonly results: readonly { readonly id?: string; readonly action: string; readonly value: JsonValue }[]
    readonly patches: readonly EntityPatch[]
  }
  | {
    readonly ok: false
    readonly failedIndex: number
    readonly failedId?: string
    readonly failure: ActFailure
    readonly rolledBackCount: number
  }

/** Outcome of an action. It is plain JSON, so it crosses the Remote unchanged. */
export type ActResult<T = JsonValue> =
  | { readonly ok: true; readonly value: T; readonly id: ActivityId; readonly undo?: UndoHandle; readonly patches: readonly EntityPatch[] }
  | { readonly ok: false; readonly status: 'pending'; readonly reason: I18nText; readonly itemId: ApprovalItemId }
  | { readonly ok: false; readonly status: 'in-use'; readonly reason: I18nText; readonly bindings: readonly Binding[] }
  | {
    readonly ok: false
    readonly status: 'refused' | 'invalid' | 'forbidden'
    readonly reason: I18nText
    readonly remediation?: ActionRemediation
  }

/** Every result of an action that did not apply. */
export type ActFailure = Exclude<ActResult, { readonly ok: true }>

/** Outcomes recorded on an activity row. */
export const ACTIVITY_RESULTS = ['applied', 'pending', 'denied', 'refused', 'undone'] as const

/** One row of the activity log, in the shape the client store holds it. */
export interface ActivityEntry {
  readonly id: ActivityId
  /** Epoch milliseconds. */
  readonly at: number
  readonly actor: {
    readonly kind: 'human' | 'agent' | 'system'
    readonly id: string
    /** Human member on whose behalf an agent performed the action. */
    readonly forMember?: string | undefined
  }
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
  /** Optional declarative descriptor providing human summaries, reference resolution, and search fields. */
  readonly descriptor?: KindDescriptor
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
  /**
   * Whether activity rows about one entity must not quote it now, for example while its content is deleted.
   * @param id - entity the row names.
   * @param actor - viewer of the row.
   * @returns true to serve the row without its label and excerpt.
   */
  withholds?(id: EntityId, actor: WorkspaceActor): boolean
  /** Serves one page of the client only: `listKinds()` leaves it out, so agents are not offered it. */
  readonly internal?: true
}

/** One applied change batch, or the Remote stream's initial subscription confirmation. */
export interface WorkspaceChange {
  readonly spaceId: string
  /** Identifies the Host process that numbered the batch. Empty on subscription confirmation. */
  readonly epoch: string
  /** Position starting at 1 for each epoch. A gap means a missed batch. The Remote uses 0 for confirmation. */
  readonly seq: number
  /** Activity row that caused the batch. */
  readonly activityId?: ActivityId
  readonly patches: readonly EntityPatch[]
  /** On the confirmation: the longest the Host stays quiet on an open stream before it sends a beat. */
  readonly heartbeatMs?: number
  /** A sign that the stream is alive, with no change; `epoch` and `seq` repeat the last batch. */
  readonly beat?: true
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
