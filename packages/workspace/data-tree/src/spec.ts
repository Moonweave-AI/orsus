/** Durable Data Tree catalog schemas. Source bytes remain authoritative in their adapters.
 * @module @moonweaveai/cantilune-data-tree/spec
 */
import { z } from 'zod'
import { brandString } from '@moonweaveai/cantilune-brand'
import { defineDomain, domainTable } from '@moonweaveai/cantilune-storage-domain'
import type { DataSnapshotId, DataChangeId, DataSnapshot, DataChangeReceipt, DataRef, DataBacklink, DataChangeEvent, DataVersion, DataObject } from './types.ts'

const target = z.object({ sourceKind: z.string(), scopeId: z.string(), objectId: z.string() })
const selection = z.discriminatedUnion('mode', [z.object({ mode: z.literal('current') }), z.object({ mode: z.literal('pinned'), versionId: z.string() })])
/** Durable portable reference, validated by its owning Data Tree schema. */
export const dataReference = z.object({ target, selection, anchor: z.object({ kind: z.string(), value: z.string() }).optional() })
const reference = dataReference
const failure = z.object({ status: z.enum(['forbidden', 'not_found', 'version_unavailable', 'source_unavailable', 'ambiguous_identity', 'conflict', 'unsupported', 'invalid_request', 'unknown_outcome']), message: z.string() })
const version = z.object({ versionId: z.string(), target, createdAt: z.number(), availability: z.enum(['readable', 'metadata-only', 'unavailable']), retention: z.enum(['source', 'retained', 'observed']), digest: z.string().optional(), byteLength: z.number().optional(), parentVersionId: z.string().optional() })
const capabilities = z.object({
  read: z.boolean(), write: z.boolean(), atomicReplace: z.boolean(),
  conditionalWrite: z.boolean(), rename: z.boolean(), watch: z.boolean(), historicalRead: z.boolean(),
  contentSnapshot: z.boolean(), stableIdentity: z.boolean(), streaming: z.boolean(),
})
const object = z.object({ target, name: z.string(), kind: z.enum(['container', 'document', 'file', 'session', 'event', 'database', 'row', 'link']), version, parent: target.optional(), path: z.string().optional(), mediaType: z.string().optional(), deleted: z.boolean().optional(), sourceCapabilities: capabilities.optional(), canHaveChildren: z.boolean().optional(), stateRevision: z.string().optional(), identityConfidence: z.enum(['confirmed', 'observed', 'ambiguous']).optional() })
const content = z.object({ object, content: z.string(), encoding: z.enum(['utf8', 'base64']), offset: z.number(), totalBytes: z.number(), truncated: z.boolean() })
const operation = z.object({ operationId: z.string(), type: z.enum(['create', 'edit', 'move', 'rename', 'delete', 'restore', 'link', 'unlink', 'import']), target, expectedStateRevision: z.string().optional(), expectedVersion: z.string().optional(), destination: target.optional(), name: z.string().optional(), content: z.string().optional(), encoding: z.enum(['utf8', 'base64']).optional(), restoreVersionId: z.string().optional(), objectKind: z.enum(['file', 'container']).optional() })
const operationReceipt = z.object({ operationId: z.string(), status: z.enum(['complete', 'failed', 'unknown_outcome']), object: object.optional(), resultReference: reference.optional(), failure: failure.optional() })
const snapshotId = z.string().transform(value => brandString<DataSnapshotId>(value))
const changeId = z.string().transform(value => brandString<DataChangeId>(value))
const snapshot = z.object({ snapshotId, actorId: z.string(), roots: z.array(target), entries: z.array(z.object({ reference, object: object.optional(), failure: failure.optional(), content: content.optional() })), coverage: z.enum(['complete', 'partial']), consistency: z.enum(['verified', 'observed']), recoverability: z.enum(['complete', 'partial', 'metadata-only']), createdAt: z.number(), completedAt: z.number() })
const receipt = z.object({ changeId, request: z.object({ requestId: z.string(), operations: z.array(operation), taskId: z.string().optional(), projectId: z.string().optional(), sessionEventSeq: z.number().optional() }), actorId: z.string(), sessionId: z.string().optional(), runId: z.string().optional(), fingerprint: z.string(), status: z.enum(['prepared', 'source_write_started', 'complete', 'partial', 'failed', 'unknown_outcome']), operations: z.array(operationReceipt), createdAt: z.number(), updatedAt: z.number() })
const ref = z.object({ refId: z.string(), name: z.string(), kind: z.enum(['current', 'checkpoint', 'candidate', 'accepted', 'bookmark']), reference: reference.optional(), snapshotId: snapshotId.optional(), revision: z.number(), updatedAt: z.number(), updatedBy: z.string() })
const backlink = z.object({ linkId: z.string(), source: reference, target: reference, purpose: z.string() })
const event = z.object({ sequence: z.number(), target, kind: z.enum(['changed', 'rescan-required']), at: z.number() })

/** Validated durable metadata and bounded retained snapshot bytes. Schema version is independent of Session format. */
export const dataTreeDomainSpec = defineDomain({
  name: 'data_tree', version: 1,
  tables: {
    scopes: domainTable<string, import('./types.ts').DataTarget>(target),
    objects: domainTable<string, DataObject>(object),
    versions: domainTable<string, DataVersion>(version),
    receipts: domainTable<string, DataChangeReceipt>(receipt),
    snapshots: domainTable<string, DataSnapshot>(snapshot),
    refs: domainTable<string, DataRef>(ref),
    backlinks: domainTable<string, DataBacklink>(backlink),
    events: domainTable<string, DataChangeEvent>(event),
  },
})
