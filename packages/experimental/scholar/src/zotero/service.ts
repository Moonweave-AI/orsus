/**
 * `ctx.zotero`: reads of one Zotero library with incremental sync, and approval-bound writes.
 * @module @moonweaveai/dsh-experimental-scholar/zotero/service
 */

import { randomUUID } from 'node:crypto'
import type { Clock } from '@moonweaveai/dsh-util-time'
import { ZoteroClient } from './client.ts'
import type { ZoteroSpec } from './config.ts'
import { ZoteroError } from './errors.ts'
import { zoteroItemKey, type ZoteroItemKey } from './ids.ts'
import { parseCollections, parseDeleted, parseItem, parseItems, parseWrite } from './parse.ts'
import type {
  ZoteroApprovalRef,
  ZoteroChanges,
  ZoteroChangesRequest,
  ZoteroCollectionsRequest,
  ZoteroCollectionsResult,
  ZoteroItem,
  ZoteroItemsRequest,
  ZoteroItemsResult,
  ZoteroKeyReader,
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
  readonly approvals = new ApprovedWrites()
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
      const page = await this.paged(path, {}, limit, parseCollections, this.join(signal))
      return { collections: page.rows, total: page.total, version: page.version, truncated: page.total > page.rows.length }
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
      const page = await this.paged(path, query, limit, parseItems, this.join(signal))
      return { items: page.rows, total: page.total, version: page.version, truncated: page.total > page.rows.length }
    })
  }

  item(key: ZoteroItemKey, signal?: AbortSignal): Promise<ZoteroItem> {
    return this.guard(async () => parseItem((await this.client.send({ method: 'GET', path: `/items/${key}`, signal: this.join(signal) })).text))
  }

  children(key: ZoteroItemKey, signal?: AbortSignal): Promise<ZoteroItemsResult> {
    return this.guard(async () => {
      const page = await this.paged(`/items/${key}/children`, {}, this.spec.maxResults, parseItems, this.join(signal))
      return { items: page.rows, total: page.total, version: page.version, truncated: page.total > page.rows.length }
    })
  }

  changes(request: ZoteroChangesRequest, signal?: AbortSignal): Promise<ZoteroChanges> {
    return this.guard(async () => {
      const since = this.libraryVersion('since', request.since)
      const limit = this.limitOf(request.limit)
      const merged = this.join(signal)
      const items = await this.paged('/items', { since }, limit, parseItems, merged, since)
      if (items.notModified) {
        return {
          version: items.version, modified: false, items: [], collections: [], deleted: { items: [], collections: [] }, truncated: false,
        }
      }
      const collections = await this.paged('/collections', { since }, limit, parseCollections, merged)
      const deleted = parseDeleted((await this.client.send({ method: 'GET', path: '/deleted', query: { since }, signal: merged })).text)
      return {
        version: items.version,
        modified: true,
        items: items.rows,
        collections: collections.rows,
        deleted,
        truncated: items.total > items.rows.length || collections.total > collections.rows.length,
      }
    })
  }

  write(request: ZoteroWriteRequest, approval: ZoteroApprovalRef, signal?: AbortSignal): Promise<ZoteroWriteResult> {
    return this.guard(async () => {
      const prepared = prepareWrite(request, this.spec)
      // The approval is spent before the credential is read, so a refused write leaves no trace outside the Host.
      if (this.approvals.take(approval.callId) !== prepared.digest) {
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

  /**
   * Read pages until the limit, the end of the result, or a change of the library version.
   * @param ifModifiedSince - library version to send as `If-Modified-Since-Version` on the first page.
   */
  private async paged<T>(
    path: string,
    query: Readonly<Record<string, string | number>>,
    limit: number,
    parse: (text: string) => readonly T[],
    signal: AbortSignal,
    ifModifiedSince?: number,
  ): Promise<Page<T>> {
    const rows: T[] = []
    let version: number | undefined
    let total = 0
    for (let start = 0; ;) {
      const first = start === 0
      const reply = await this.client.send({
        method: 'GET',
        path,
        query: { ...query, limit: Math.min(this.spec.pageSize, limit - rows.length), start },
        headers: first && ifModifiedSince !== undefined ? { 'if-modified-since-version': String(ifModifiedSince) } : undefined,
        signal,
      })
      if (reply.status === 304) {
        if (!first || ifModifiedSince === undefined) throw new ZoteroError('Zotero answered 304 to an unconditional request', 'ZOTERO_RESPONSE_INVALID')
        return { rows: [], total: 0, version: reply.version ?? ifModifiedSince, notModified: true }
      }
      version ??= withVersion(reply.version)
      if (reply.version !== version) throw new ZoteroError('the library changed while the pages were read; read again', 'ZOTERO_CONFLICT')
      const page = parse(reply.text)
      rows.push(...page)
      start += page.length
      total = reply.total ?? start
      if (page.length === 0 || rows.length >= limit || start >= total) break
    }
    return { rows, total, version, notModified: false }
  }
}
