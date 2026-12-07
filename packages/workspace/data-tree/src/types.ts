/** Source-neutral identities, versions, authorization, and adapter protocol for the Data Tree.
 * @module @moonweaveai/cantilune-data-tree/types
 */
import type { Branded } from '@moonweaveai/cantilune-brand'

/** Stable object identity in one authoritative source scope. */
export interface DataTarget {
  readonly sourceKind: string
  readonly scopeId: string
  readonly objectId: string
}
/** Immutable version identifier, owned by its adapter. */
export type DataVersionId = Branded<'DataVersionId'>
/** Durable snapshot identity. */
export type DataSnapshotId = Branded<'DataSnapshotId'>
/** Durable change receipt identity. */
export type DataChangeId = Branded<'DataChangeId'>
/** Trusted caller identity and the caller's explicitly granted source scopes. Never populated from model JSON. */
export interface DataAccess {
  readonly actorId: string
  readonly scopes: readonly { readonly sourceKind: string; readonly scopeId: string }[]
  readonly workingSet?: readonly DataTarget[] | undefined
  readonly sessionId?: string | undefined
  readonly runId?: string | undefined
  readonly workSetId?: string | undefined
  /** Trusted synchronous policy check for a provider's queued commit callback; throws on denial. */
  readonly authorizeSync?: ((target: DataTarget, action: 'read' | 'write') => void) | undefined
  /** Trusted synchronous statement by another Host owner, such as a page grant, that actorId may act on this source
   * target without the source's own role admission; throws on denial. Every other source check still applies.
   * Never populated from wire or model JSON. */
  readonly assertDelegatedGrant?: ((target: DataTarget, action: 'read' | 'write') => void) | undefined
  /** Trusted source-version selection, including explicitly reviewed input baselines; absence uses the source work set. */
  readonly selectVersion?: ((target: DataTarget, preferredVersionId?: string) => string | undefined) | undefined
  /** Fresh Host policy intersection; this callback is never accepted from JSON or persisted. */
  readonly authorize?: ((target: DataTarget, action: 'read' | 'write') => Promise<boolean>) | undefined
}
/** Exact historical content or the source's current version. */
export type DataSelection = { readonly mode: 'current' } | { readonly mode: 'pinned'; readonly versionId: string }
/** Portable logical reference; anchors are interpreted only by the owning source. */
export interface DataReference {
  readonly target: DataTarget
  readonly selection: DataSelection
  readonly anchor?: { readonly kind: string; readonly value: string } | undefined
}
/** Explicit failure states, including versions whose bytes were never retained. */
export type DataFailureCode = 'forbidden' | 'not_found' | 'version_unavailable' | 'source_unavailable' | 'ambiguous_identity' | 'conflict' | 'unsupported' | 'invalid_request' | 'unknown_outcome'
/** A source operation that did not return a usable value. */
export interface DataFailure { readonly status: DataFailureCode; readonly message: string }
/** Result with explicit source and permission failures. */
export type DataResult<T> = { readonly status: 'resolved'; readonly value: T } | DataFailure
/** Truthful storage capabilities; false never implies best-effort support. */
export interface DataCapabilities {
  readonly read: boolean
  readonly write: boolean
  readonly atomicReplace: boolean
  readonly conditionalWrite: boolean
  readonly rename: boolean
  readonly watch: boolean
  readonly historicalRead: boolean
  readonly contentSnapshot: boolean
  readonly stableIdentity: boolean
  readonly streaming: boolean
}
/** Metadata for an immutable observed or retained version. */
export interface DataVersion {
  readonly versionId: string
  readonly target: DataTarget
  readonly createdAt: number
  readonly availability: 'readable' | 'metadata-only' | 'unavailable'
  readonly retention: 'source' | 'retained' | 'observed'
  readonly digest?: string | undefined
  readonly byteLength?: number | undefined
  readonly parentVersionId?: string | undefined
}
/** Metadata for one source object. Paths are display locations, never identities. */
export interface DataObject {
  readonly target: DataTarget
  readonly name: string
  readonly kind: 'container' | 'document' | 'file' | 'session' | 'event' | 'database' | 'row' | 'link'
  readonly version: DataVersion
  readonly parent?: DataTarget | undefined
  readonly path?: string | undefined
  readonly mediaType?: string | undefined
  readonly deleted?: boolean | undefined
  /** The object supports child entries even when its own content is a document. */
  readonly canHaveChildren?: boolean | undefined
  /** Complete source metadata revision when the source separates body and tree history. */
  readonly stateRevision?: string | undefined
  /** Source guarantees, independent of the current caller permission to use each operation. */
  readonly sourceCapabilities?: DataCapabilities | undefined
  readonly identityConfidence?: 'confirmed' | 'observed' | 'ambiguous' | undefined
}
/** Bounded source content; text and base64 are never confused. */
export interface DataContent {
  readonly object: DataObject
  readonly content: string
  readonly encoding: 'utf8' | 'base64'
  readonly offset: number
  readonly totalBytes: number
  readonly truncated: boolean
}
/** Bounded adapter listing with an opaque adapter cursor and directory revision. */
export interface DataPage<T> {
  readonly items: readonly T[]
  readonly nextCursor?: string | undefined
  readonly revision?: string | undefined
  readonly completeness: 'complete' | 'partial'
  readonly sourceCapabilities?: DataCapabilities | undefined
  /** Source change observation cannot establish freshness; an explicit rescan is required. */
  readonly rescanRequired?: boolean | undefined
}
/** Explicit bounded read request, resolved by the caller before adapter invocation. */
export interface DataReadOptions { readonly offset: number; readonly maxBytes: number }
/** Bounded list/history request. */
export interface DataListOptions { readonly limit: number; readonly cursor?: string | undefined }
/** One conditionally applied source mutation. Restore creates a new current version. */
export interface DataOperation {
  readonly operationId: string
  readonly type: 'create' | 'edit' | 'move' | 'rename' | 'delete' | 'restore' | 'link' | 'unlink' | 'import'
  readonly target: DataTarget
  readonly expectedStateRevision?: string | undefined
  readonly expectedVersion?: string | undefined
  readonly destination?: DataTarget | undefined
  readonly name?: string | undefined
  readonly content?: string | undefined
  readonly encoding?: 'utf8' | 'base64' | undefined
  readonly restoreVersionId?: string | undefined
  readonly objectKind?: 'file' | 'container' | undefined
}
/** Durable source write result; unknown results require reconciliation before any retry. */
export interface DataOperationReceipt {
  readonly operationId: string
  readonly status: 'complete' | 'failed' | 'unknown_outcome'
  readonly object?: DataObject | undefined
  /** Exact output identity remains available when large object metadata is omitted from a receipt response. */
  readonly resultReference?: DataReference | undefined
  readonly failure?: DataFailure | undefined
}
/** Watch notifications only invalidate observations; consumers rescan before declaring deletion. */
export interface DataObservation {
  readonly target: DataTarget
  readonly kind: 'changed' | 'rescan-required'
  readonly sourceCursor?: string | undefined
}
/** Authoritative source provider. Every operation must recheck current authorization, including pinned reads.
 * An adapter owns its sourceKind; methods must not silently cross scopes or follow escaping links.
 */
export interface DataAdapter {
  readonly sourceKind: string
  readonly capabilities: DataCapabilities
  /** Check current object permission; write checks also validate destination parents in apply. */
  authorize(access: DataAccess, target: DataTarget, action: 'read' | 'write'): Promise<boolean>
  /** Resolve current or exact immutable metadata without substituting a newer version. */
  stat(access: DataAccess, reference: DataReference): Promise<DataResult<DataObject>>
  /** List one container level. Hidden or unobserved children make completeness partial; pagination uses nextCursor independently. */
  list(access: DataAccess, target: DataTarget, options: DataListOptions): Promise<DataResult<DataPage<DataObject>>>
  /** Read at most maxBytes after offset in the requested immutable version. */
  read(access: DataAccess, reference: DataReference, options: DataReadOptions): Promise<DataResult<DataContent>>
  /** Observe the object currently at a slash-separated path below a scope root, keeping the identity the source already
   * assigned to it and assigning one when untracked. Links among the parent names are refused. Missing means the
   * source addresses objects by identity only. */
  locate?(access: DataAccess, scope: DataTarget, path: string): Promise<DataResult<DataObject>>
  /** Query source-owned revisions and explicit metadata-only observations. */
  history(access: DataAccess, target: DataTarget, options: DataListOptions): Promise<DataResult<DataPage<DataVersion>>>
  /** Apply once, checking authorization and preconditions at the actual source write. */
  apply?(access: DataAccess, operation: DataOperation, requestId: string): Promise<DataOperationReceipt>
  /** Determine a previous ambiguous write's outcome without replaying its side effects. */
  reconcile?(access: DataAccess, operation: DataOperation, requestId: string): Promise<DataOperationReceipt>
  /** Retain exact bytes within maxBytes; omitted options use the source retention limit.
   * Missing retain means snapshots keep their own bytes only. */
  retain?(access: DataAccess, reference: DataReference, options?: { readonly maxBytes: number }): Promise<DataResult<DataObject>>
  /** Register reversible observation invalidation; the returned function releases all owned watchers. */
  observe?(listener: (observation: DataObservation) => void): () => void
}
/** Admission bounds that a Host caller states for content it has already bounded. Never populated from wire or model JSON. */
export interface DataChangeLimits {
  /** Maximum serialized request bytes; omission admits half the configured response budget. */
  readonly maxRequestBytes: number
}
/** A durable request consisting of ordered, individually receipted writes. */
export interface DataChangeRequest {
  readonly requestId: string
  readonly operations: readonly DataOperation[]
  readonly taskId?: string | undefined
  readonly projectId?: string | undefined
  readonly sessionEventSeq?: number | undefined
}
/** Durable multi-source receipt; completion never promises a cross-store atomic transaction. */
export interface DataChangeReceipt {
  readonly changeId: DataChangeId
  readonly request: DataChangeRequest
  readonly actorId: string
  readonly sessionId?: string | undefined
  readonly runId?: string | undefined
  readonly fingerprint: string
  readonly status: 'prepared' | 'source_write_started' | 'complete' | 'partial' | 'failed' | 'unknown_outcome'
  readonly operations: readonly DataOperationReceipt[]
  readonly createdAt: number
  readonly updatedAt: number
}
/** One exact snapshot member and the permission or source failure encountered while capturing it. */
export interface DataSnapshotEntry {
  readonly reference: DataReference
  readonly object?: DataObject | undefined
  readonly failure?: DataFailure | undefined
  readonly content?: DataContent | undefined
}
/** Durable explicitly bounded capture, verified only by re-reading every captured version after enumeration. */
export interface DataSnapshot {
  readonly snapshotId: DataSnapshotId
  readonly actorId: string
  readonly roots: readonly DataTarget[]
  readonly entries: readonly DataSnapshotEntry[]
  readonly coverage: 'complete' | 'partial'
  readonly consistency: 'verified' | 'observed'
  readonly recoverability: 'complete' | 'partial' | 'metadata-only'
  readonly createdAt: number
  readonly completedAt: number
}
/** Caller-selected finite snapshot budgets. */
export interface DataSnapshotRequest {
  readonly roots: readonly DataTarget[]
  readonly maxEntries: number
  readonly maxBytes: number
  readonly retainContent: boolean
  readonly requireVerified: boolean
}
/** Compare-and-swap named pointer. */
export interface DataRef {
  readonly refId: string
  readonly name: string
  readonly kind: 'current' | 'checkpoint' | 'candidate' | 'accepted' | 'bookmark'
  readonly reference?: DataReference | undefined
  readonly snapshotId?: DataSnapshotId | undefined
  readonly revision: number
  readonly updatedAt: number
  readonly updatedBy: string
}
/** Rebuildable backlink record; both endpoints are permission checked on query. */
export interface DataBacklink {
  readonly linkId: string
  readonly source: DataReference
  readonly target: DataReference
  readonly purpose: string
}
/** Durable scoped invalidation used for cursor-based observation. */
export interface DataChangeEvent { readonly sequence: number; readonly target: DataTarget; readonly kind: 'changed' | 'rescan-required'; readonly at: number }
