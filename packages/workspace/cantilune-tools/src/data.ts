/** Agent-scoped Data Tree operations and pure persisted tool summaries. @module dsh-cantilune-tools/data */

import type DataTree from '@moonweaveai/cantilune-data-tree'
import type { DataAccess, DataFailureCode } from '@moonweaveai/cantilune-data-tree'
import { snapshotJsonValue, type JsonValue } from '@moonweaveai/cantilune-util-values'
import type { NativeReadObserver } from './read-evidence.ts'
import type { CantiluneExecution } from './types.ts'

/** Trusted source service and live authorization for one exact Agent installation. */
export interface NativeDataContext {
  readonly dataTree: Pick<DataTree, 'query' | 'read' | 'resolve' | 'apply' | 'history' | 'snapshot' | 'observe'>
  /** Recover the Host-owned principal, grants, work set, and actual Session/run; never read these from tool arguments. */
  readonly access: () => DataAccess
  /** Persist actual successful reads under their trusted logged call identity. */
  readonly onRead?: NativeReadObserver
}

type DataExecution = Pick<CantiluneExecution, 'dataTreeQuery' | 'dataObjectRead' | 'dataReferenceResolve'
  | 'dataChangeApply' | 'dataHistoryQuery' | 'dataSnapshotCreate' | 'dataChangeObserve'>

/** Invalid bounded acquisition or mutation arguments; no source operation has started. */
export class NativeDataError extends Error {
  /** @param code - Stable failure category. @param message - Rejected request and correction. */
  constructor(readonly code: DataFailureCode, message: string) {
    super(message)
    this.name = 'NativeDataError'
  }
}

function json(value: unknown): JsonValue {
  const result = snapshotJsonValue(value)
  if (result === undefined) throw new Error('Data Tree result is not lossless JSON')
  return result as JsonValue
}

/**
 * Bind seven source-neutral operations to current trusted access. Current authorization
 * applies to pinned reads too; unavailable historical content remains an explicit failure.
 * Normal tool execution persists returned content and receipt identities in the Session.
 * @param context - Host-owned data service and fresh authorization factory.
 * @returns The seven callbacks installed by the content provider.
 */
export function createNativeDataExecution(context: NativeDataContext): DataExecution {
  return {
    async dataTreeQuery(args, signal) {
      signal.throwIfAborted()
      const options = { limit: args.limit ?? 50, ...(args.cursor === undefined ? {} : { cursor: args.cursor }) }
      return json(await context.dataTree.query(context.access(), args.target, options))
    },
    async dataObjectRead(args, signal, call) {
      signal.throwIfAborted()
      const options = { offset: args.offset ?? 0, maxBytes: args.maxBytes ?? 65536 }
      const result = await context.dataTree.read(context.access(), args.reference, options)
      if (result.status === 'resolved' && context.onRead !== undefined && call !== undefined) {
        const { object, content, encoding, offset, truncated } = result.value, version = object.version
        await context.onRead({ reference: { target: object.target, selection: { mode: 'pinned', versionId: version.versionId },
          ...(args.reference.anchor === undefined ? {} : { anchor: args.reference.anchor }) },
        digest: version.digest ?? null, range: { unit: 'bytes', start: offset,
          end: offset + Buffer.byteLength(content, encoding === 'base64' ? 'base64' : 'utf8') }, truncated,
        availability: version.availability, retention: version.retention }, call, 0)
      }
      return json(result)
    },
    async dataReferenceResolve(args, signal) {
      signal.throwIfAborted()
      return json(await context.dataTree.resolve(context.access(), args.reference))
    },
    async dataChangeApply(args, signal) {
      signal.throwIfAborted()
      return json(await context.dataTree.apply(context.access(), args))
    },
    async dataHistoryQuery(args, signal) {
      signal.throwIfAborted()
      const options = { limit: args.limit ?? 50, ...(args.cursor === undefined ? {} : { cursor: args.cursor }) }
      return json(await context.dataTree.history(context.access(), args.target, options))
    },
    async dataSnapshotCreate(args, signal) {
      signal.throwIfAborted()
      return json(await context.dataTree.snapshot(context.access(), args))
    },
    async dataChangeObserve(args, signal) {
      signal.throwIfAborted()
      const options = { after: args.after, limit: args.limit ?? 50 }
      return json(await context.dataTree.observe(context.access(), args.target, options))
    },
  }
}

/**
 * Check model JSON bounds beyond the structural tool schema, before invoking trusted operations.
 * @param name - Registered model tool name.
 * @param args - Structurally validated JSON arguments.
 */
export function checkDataArguments(name: string, args: Record<string, JsonValue>): void {
  if (!name.startsWith('data_')) return
  const fail = (message: string): never => { throw new NativeDataError('invalid_request', message) }
  const bounded = (key: string, minimum: number, maximum: number): void => {
    const value = args[key]
    if (typeof value === 'number' && (!Number.isSafeInteger(value) || value < minimum || value > maximum)) {
      fail(`${key} must be an integer from ${minimum} to ${maximum}`)
    }
  }
  const nonempty = (value: JsonValue, key: string): void => {
    if (typeof value === 'string' && key !== 'content' && value.trim() === '') fail(`${key} must not be empty`)
    if (Array.isArray(value)) value.forEach((item) => { nonempty(item, key) })
    else if (value !== null && typeof value === 'object') Object.entries(value).forEach(([key, value]) => { nonempty(value, key) })
  }
  Object.entries(args).forEach(([key, value]) => { nonempty(value, key) })
  bounded('limit', 1, 100)
  bounded('offset', 0, Number.MAX_SAFE_INTEGER)
  bounded('after', 0, Number.MAX_SAFE_INTEGER)
  bounded('maxEntries', 1, 1000)
  bounded('maxBytes', 1, name === 'data_snapshot_create' ? 16777216 : 1048576)
  for (const key of ['operations', 'roots']) {
    const values = args[key]
    if (Array.isArray(values) && (values.length < 1 || values.length > 100)) fail(`${key} must contain from 1 to 100 items`)
  }
  const operations = args['operations']
  if (Array.isArray(operations)) {
    const ids = new Set<string>()
    for (const operation of operations) {
      if (operation === null || typeof operation !== 'object' || Array.isArray(operation)) continue
      const operationId = operation['operationId']
      if (typeof operationId === 'string') {
        if (ids.has(operationId)) fail('operationId must be unique within one change request')
        ids.add(operationId)
      }
      if (operation['type'] !== 'create' && operation['type'] !== 'import' && operation['expectedVersion'] === undefined) {
        fail('expectedVersion is required for an existing object; read its current version first')
      }
      if (operation['type'] === 'restore' && operation['restoreVersionId'] === undefined) fail('restoreVersionId is required for restore')
    }
  }
}

/**
 * Derive a short UI summary without querying live state or exposing content in titles.
 * @param value - Canonical persisted Data Tree result.
 * @returns Status, item count, or retained version information for a generic tool card.
 */
export function dataResultSummary(value: JsonValue): string {
  const label = (value: JsonValue | undefined, fallback: string): string => typeof value === 'string' ? value : fallback
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return 'Data Tree result'
  if (value['status'] !== 'resolved') return `Data Tree: ${label(value['status'], 'unavailable')}`
  const data = value['value']
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return 'Data Tree result'
  if (Array.isArray(data['items'])) return `${data['items'].length} data items · ${label(data['completeness'], 'complete')}${data['nextCursor'] === undefined ? '' : ' · more available'}`
  if (Array.isArray(data['entries'])) return `${data['entries'].length} snapshot entries · ${label(data['coverage'], 'unknown')} · ${label(data['recoverability'], 'unknown')}`
  if (Array.isArray(data['operations'])) return `${data['operations'].length} changes · ${label(data['status'], 'unknown')}`
  if (typeof data['totalBytes'] === 'number') return `${data['totalBytes']} content bytes${data['truncated'] === true ? ' · partial read' : ''}`
  const version = data['version']
  if (version !== null && typeof version === 'object' && !Array.isArray(version)) return `Data version · ${label(version['availability'], 'unknown')}`
  return 'Data Tree result'
}
