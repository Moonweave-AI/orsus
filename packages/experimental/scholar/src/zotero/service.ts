/**
 * `ctx.zotero`: reads of one Zotero library with incremental sync, and approval-bound writes.
 * @module @moonweaveai/cantilune-experimental-scholar/zotero/service
 */

import { randomUUID } from 'node:crypto'
import type { Clock } from '@moonweaveai/cantilune-util-time'
import { ZoteroClient } from './client.ts'
import type { ZoteroSpec } from './config.ts'
import { ZoteroError } from './errors.ts'
import { zoteroItemKey, type ZoteroItemKey } from './ids.ts'
import { parseCollections, parseDeleted, parseItem, parseItems, parseWrite } from './parse.ts'
import type {
  ZoteroApprovalRef,
  ZoteroChanges,
  ZoteroChangesCursor,
  ZoteroChangesRequest,
  ZoteroCollectionsRequest,
  ZoteroCollectionsResult,
  ZoteroItem,
  ZoteroItemsRequest,
  ZoteroItemsResult,
  ZoteroKeyReader,
  ZoteroPageCursor,
  ZoteroService,
  ZoteroTransport,
  ZoteroWriteRequest,
  ZoteroWriteResult,
} from './types.ts'
import { ApprovedWrites, prepareWrite } from './write.ts'

/** Same-process dependencies of {@link ZoteroServiceImpl}. */
export interface ZoteroServiceOptions {
  /** Resolved settings. */
  readonly spec: ZoteroSpec
  /** Network port. */
  readonly transport: ZoteroTransport
  /** Time source for spacing and backoff. */
  readonly clock: Clock
  /** Reads the current API key before each request. */
  readonly readKey: ZoteroKeyReader
  /** Makes the 32-character idempotency token of a create; defaults to a random UUID without dashes. */
  readonly newToken?: (() => string) | undefined
}

const ITEM_TYPE_FILTER = /^[A-Za-z0-9 |-]{1,100}$/

interface Page<T> {
  readonly rows: readonly T[]
  readonly total: number
  readonly version: number
  readonly notModified: boolean
  /** Offset after the last object read. */
  readonly end: number
  /** Where the read continues; absent when the last object was read. */
  readonly next?: ZoteroPageCursor | undefined
}

/** Options of {@link ZoteroServiceImpl}'s paged read. */
interface PageOptions {
  /** Library version to send as `If-Modified-Since-Version` on the first page. */
  readonly ifModifiedSince?: number | undefined
  /** Where an earlier truncated read stopped. */
  readonly cursor?: ZoteroPageCursor | undefined
}

function invalid(message: string): ZoteroError {
  return new ZoteroError(message, 'ZOTERO_INPUT_INVALID')
}

function withVersion(version: number | undefined): number {
  if (version === undefined) throw new ZoteroError('response lacks the Last-Modified-Version header', 'ZOTERO_RESPONSE_INVALID')
  return version
}

/** Implementation behind `ctx.zotero`. */
export class ZoteroServiceImpl implements ZoteroService {
  readonly library: ZoteroService['library']
  /** Approvals the gate recorded; only the tool gate of this package writes to it. */
  readonly approvals: ApprovedWrites
  /** Resolved settings. */
  readonly spec: ZoteroSpec
  private readonly client: ZoteroClient
  private readonly newToken: () => string
  private readonly lifetime = new AbortController()

  /**
   * @param options - settings, transport, clock, key reader, and token source.
   */
  constructor(options: ZoteroServiceOptions) {
    this.spec = options.spec
    this.approvals = new ApprovedWrites(options.spec.maxPendingApprovals)
    this.library = { type: options.spec.libraryType, id: options.spec.libraryId }
    this.client = new ZoteroClient(options.spec, options.transport, options.clock, options.readKey)
    this.newToken = options.newToken ?? (() => randomUUID().replaceAll('-', ''))
  }

  /**
   * Refuse later calls and abort waits and requests in flight.
   * @returns resolution once the service is closed.
   */
  dispose(): Promise<void> {
    this.lifetime.abort()
    return Promise.resolve()
  }

  collections(request: ZoteroCollectionsRequest = {}, signal?: AbortSignal): Promise<ZoteroCollectionsResult> {
    return this.guard(async () => {
      const limit = this.limitOf(request.limit)
      const path = request.parent === undefined ? '/collections' : `/collections/${request.parent}/collections`
      const page = await this.paged(path, {}, limit, parseCollections, this.join(signal), { cursor: this.pageCursor(request.cursor) })
      return { collections: page.rows, total: page.total, version: page.version, truncated: page.next !== undefined, next: page.next }
    })
  }

  items(request: ZoteroItemsRequest = {}, signal?: AbortSignal): Promise<ZoteroItemsResult> {
    return this.guard(async () => {
      const limit = this.limitOf(request.limit)
      const query: Record<string, string | number> = {}
      if (request.query !== undefined) query['q'] = this.text('query', request.query)
      if (request.tag !== undefined) query['tag'] = this.text('tag', request.tag)
      if (request.itemType !== undefined) {
        if (!ITEM_TYPE_FILTER.test(request.itemType)) throw invalid('"itemType" must be a Zotero item type expression')
        query['itemType'] = request.itemType
      }
      if (request.since !== undefined) query['since'] = this.libraryVersion('since', request.since)
      const scope = request.collection === undefined ? '' : `/collections/${request.collection}`
      const path = `${scope}/items${request.includeChildren === true ? '' : '/top'}`
      const page = await this.paged(path, query, limit, parseItems, this.join(signal), { cursor: this.pageCursor(request.cursor) })
      return { items: page.rows, total: page.total, version: page.version, truncated: page.next !== undefined, next: page.next }
    })
  }

  item(key: ZoteroItemKey, signal?: AbortSignal): Promise<ZoteroItem> {
    return this.guard(async () => parseItem((await this.client.send({ method: 'GET', path: `/items/${key}`, signal: this.join(signal) })).text))
  }

  children(key: ZoteroItemKey, signal?: AbortSignal): Promise<ZoteroItemsResult> {
    return this.guard(async () => {
      const page = await this.paged(`/items/${key}/children`, {}, this.spec.maxResults, parseItems, this.join(signal))
      return { items: page.rows, total: page.total, version: page.version, truncated: page.next !== undefined }
    })
  }

  changes(request: ZoteroChangesRequest, signal?: AbortSignal): Promise<ZoteroChanges> {
    return this.guard(async () => {
      const since = this.libraryVersion('since', request.since)
      const limit = this.limitOf(request.limit)
      const cursor = this.changesCursor(request.cursor)
      const merged = this.join(signal)
      // Trashed objects are in neither `/deleted` nor the default listing, so a mirror needs them requested.
      const query = { since, includeTrashed: 1 }
      const items = await this.paged('/items', query, limit, parseItems, merged, {
        ifModifiedSince: cursor === undefined ? since : undefined,
        cursor: cursor === undefined ? undefined : { version: cursor.version, start: cursor.itemsStart },
      })
      if (items.notModified) {
        return {
          version: items.version, modified: false, items: [], collections: [], deleted: { items: [], collections: [] }, truncated: false,
        }
      }
      const collections = await this.paged('/collections', query, limit, parseCollections, merged, {
        cursor: { version: items.version, start: cursor?.collectionsStart ?? 0 },
      })
      const deleted = cursor === undefined
        ? parseDeleted((await this.client.send({ method: 'GET', path: '/deleted', query: { since }, signal: merged })).text)
        : { items: [], collections: [] }
      const next = items.next === undefined && collections.next === undefined
        ? undefined
        : { version: items.version, itemsStart: items.end, collectionsStart: collections.end }
      return {
        version: items.version,
        modified: true,
        items: items.rows,
        collections: collections.rows,
        deleted,
        truncated: next !== undefined,
        next,
      }
    })
  }

  write(request: ZoteroWriteRequest, approval: ZoteroApprovalRef, signal?: AbortSignal): Promise<ZoteroWriteResult> {
    return this.guard(async () => {
      const prepared = prepareWrite(request, this.spec)
      // The approval is spent before the credential is read, so a refused write leaves no trace outside the Host.
      if (this.approvals.take(approval.sessionId, approval.callId) !== prepared.digest) {
        throw new ZoteroError('no approval was recorded for this exact write, or it was already used', 'ZOTERO_APPROVAL_REQUIRED')
      }
      const reply = await this.client.send({
        method: prepared.method,
        path: prepared.path,
        body: prepared.body,
        headers: prepared.unmodifiedSince === undefined
          ? { 'zotero-write-token': this.newToken() }
          : { 'if-unmodified-since-version': String(prepared.unmodifiedSince) },
        signal: this.join(signal),
      })
      if (request.kind === 'update-item') return { kind: request.kind, key: request.key, version: withVersion(reply.version) }
      const written = parseWrite(reply.text)
      const refused = Object.values(written.failed)[0]
      if (refused !== undefined) {
        throw new ZoteroError(`Zotero refused the object (code ${refused.code ?? 'unknown'}): ${(refused.message ?? 'no reason given').slice(0, 200)}`, 'ZOTERO_WRITE_REJECTED')
      }
      const created = written.successful['0']
      if (created === undefined) throw new ZoteroError('write response names no created object', 'ZOTERO_RESPONSE_INVALID')
      return { kind: request.kind, key: zoteroItemKey(created.key), version: created.version }
    })
  }

  private async guard<T>(run: () => Promise<T>): Promise<T> {
    if (this.lifetime.signal.aborted) throw new ZoteroError('the Zotero service is closed', 'ZOTERO_CLOSED')
    return await run()
  }

  private join(signal: AbortSignal | undefined): AbortSignal {
    return signal === undefined ? this.lifetime.signal : AbortSignal.any([signal, this.lifetime.signal])
  }

  private limitOf(requested: number | undefined): number {
    const limit = requested ?? this.spec.maxResults
    if (!Number.isInteger(limit) || limit < 1 || limit > this.spec.maxResults) throw invalid(`"limit" must be an integer from 1 to ${this.spec.maxResults}`)
    return limit
  }

  private text(field: string, value: string): string {
    const trimmed = value.trim()
    if (trimmed === '' || trimmed.length > 500) throw invalid(`"${field}" must be 1 to 500 characters`)
    return trimmed
  }

  private libraryVersion(field: string, value: number): number {
    if (!Number.isInteger(value) || value < 0) throw invalid(`"${field}" must be a non-negative integer library version`)
    return value
  }

  private pageCursor(cursor: ZoteroPageCursor | undefined): ZoteroPageCursor | undefined {
    if (cursor !== undefined) {
      this.libraryVersion('cursor.version', cursor.version)
      this.libraryVersion('cursor.start', cursor.start)
    }
    return cursor
  }

  private changesCursor(cursor: ZoteroChangesCursor | undefined): ZoteroChangesCursor | undefined {
    if (cursor !== undefined) {
      this.libraryVersion('cursor.version', cursor.version)
      this.libraryVersion('cursor.itemsStart', cursor.itemsStart)
      this.libraryVersion('cursor.collectionsStart', cursor.collectionsStart)
    }
    return cursor
  }

  /**
   * Read pages until the limit, the end of the result, or a change of the library version.
   * @param options - the conditional header of the first page and the cursor of a continued read.
   */
  private async paged<T>(
    path: string,
    query: Readonly<Record<string, string | number>>,
    limit: number,
    parse: (text: string) => readonly T[],
    signal: AbortSignal,
    options: PageOptions = {},
  ): Promise<Page<T>> {
    const rows: T[] = []
    let version: number | undefined
    let total = 0
    const origin = options.cursor?.start ?? 0
    let start = origin
    for (;;) {
      const first = start === origin
      const reply = await this.client.send({
        method: 'GET',
        path,
        query: { ...query, limit: Math.min(this.spec.pageSize, limit - rows.length), start },
        headers: first && options.ifModifiedSince !== undefined ? { 'if-modified-since-version': String(options.ifModifiedSince) } : undefined,
        signal,
      })
      if (reply.status === 304) {
        if (!first || options.ifModifiedSince === undefined) throw new ZoteroError('Zotero answered 304 to an unconditional request', 'ZOTERO_RESPONSE_INVALID')
        return { rows: [], total: 0, version: reply.version ?? options.ifModifiedSince, notModified: true, end: 0 }
      }
      version ??= withVersion(reply.version)
      if (reply.version !== version) throw new ZoteroError('the library changed while the pages were read; read again', 'ZOTERO_CONFLICT')
      if (first && options.cursor !== undefined && version !== options.cursor.version) {
        throw new ZoteroError('the library changed since the earlier page; read again from the start', 'ZOTERO_CONFLICT')
      }
      const page = parse(reply.text)
      rows.push(...page)
      start += page.length
      total = reply.total ?? start
      // An empty page before the promised total would make a caller continue from one offset forever.
      if (page.length === 0 && start < total) throw new ZoteroError('Zotero reported more results than it returned', 'ZOTERO_RESPONSE_INVALID')
      if (rows.length >= limit || start >= total) break
    }
    return { rows, total, version, notModified: false, end: start, next: start < total ? { version, start } : undefined }
  }
}
