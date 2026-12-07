/**
 * Records, requests, the transport port, and the `ctx.zotero` service interface.
 * @module @moonweaveai/cantilune-experimental-scholar/zotero/types
 */

import type {} from '@moonweaveai/cordis'
import type { ToolCallId } from '@moonweaveai/cantilune-llm'
import type { SessionId } from '@moonweaveai/cantilune-session'
import type { ZoteroCollectionKey, ZoteroItemKey } from './ids.ts'

/** Metadata of one attachment; the file itself is never downloaded. */
export interface ZoteroAttachment {
  /** How Zotero stores the file: `imported_file`, `imported_url`, `linked_file`, or `linked_url`. */
  readonly linkMode: string
  /** MIME type of the file. */
  readonly contentType?: string | undefined
  /** File name. Host paths of linked files are not reported. */
  readonly filename?: string | undefined
  /** MD5 of the stored file, when Zotero has it. */
  readonly md5?: string | undefined
  /** Address a link attachment points to. */
  readonly url?: string | undefined
}

/** One library item, normalized from the Zotero item JSON. Every text field is data from the library and untrusted. */
export interface ZoteroItem {
  /** Item key. */
  readonly key: ZoteroItemKey
  /** Library version at which the item last changed. */
  readonly version: number
  /** Zotero item type, such as `journalArticle`, `attachment`, or `note`. */
  readonly itemType: string
  /** Title; absent for notes. */
  readonly title?: string | undefined
  /** Creator display names in library order. */
  readonly creators: readonly string[]
  /** Publication date as the library records it. */
  readonly date?: string | undefined
  /** DOI as the library records it. */
  readonly doi?: string | undefined
  /** Address of the work. */
  readonly url?: string | undefined
  /** Abstract text. */
  readonly abstract?: string | undefined
  /** Tag names. */
  readonly tags: readonly string[]
  /** Collections that hold the item. */
  readonly collections: readonly ZoteroCollectionKey[]
  /** Parent of an attachment or note. */
  readonly parentItem?: ZoteroItemKey | undefined
  /** Creation time as Zotero reports it. */
  readonly dateAdded?: string | undefined
  /** Last modification time as Zotero reports it. */
  readonly dateModified?: string | undefined
  /** Number of child attachments and notes, when Zotero reports it. */
  readonly numChildren?: number | undefined
  /** Attachment metadata, present when `itemType` is `attachment`. */
  readonly attachment?: ZoteroAttachment | undefined
  /** Note body as the library stores it (HTML), present when `itemType` is `note`. */
  readonly note?: string | undefined
  /** `true` when the item is in the library trash; only a `changes` read reports trashed items. */
  readonly deleted?: true | undefined
}

/** One collection. */
export interface ZoteroCollection {
  /** Collection key. */
  readonly key: ZoteroCollectionKey
  /** Library version at which the collection last changed. */
  readonly version: number
  /** Collection name. */
  readonly name: string
  /** Parent collection; absent for a top-level collection. */
  readonly parentCollection?: ZoteroCollectionKey | undefined
  /** Number of items, when Zotero reports it. */
  readonly numItems?: number | undefined
  /** Number of subcollections, when Zotero reports it. */
  readonly numCollections?: number | undefined
  /** `true` when the collection is in the library trash; only a `changes` read reports trashed collections. */
  readonly deleted?: true | undefined
}

/** Where a paged list read continues, taken from the `next` of a truncated result. */
export interface ZoteroPageCursor {
  /** Library version the earlier pages observed; the read fails with `ZOTERO_CONFLICT` when the library has changed since. */
  readonly version: number
  /** Number of objects already read. */
  readonly start: number
}

/** Request for collections. */
export interface ZoteroCollectionsRequest {
  /** List the subcollections of this collection instead of every collection. */
  readonly parent?: ZoteroCollectionKey | undefined
  /** Most collections to return; defaults to the configured `maxResults` and is capped by it. */
  readonly limit?: number | undefined
  /** Continue a truncated read from the `next` of its result. */
  readonly cursor?: ZoteroPageCursor | undefined
}

/** Result of a collections read. */
export interface ZoteroCollectionsResult {
  /** Collections in Zotero's order. */
  readonly collections: readonly ZoteroCollection[]
  /** Number of collections Zotero holds for the request. */
  readonly total: number
  /** Library version the read observed. */
  readonly version: number
  /** Whether the collections returned end before the last one; `next` then continues the read. */
  readonly truncated: boolean
  /** Cursor of the rest, present exactly when `truncated` is true. */
  readonly next?: ZoteroPageCursor | undefined
}

/** Request for items. */
export interface ZoteroItemsRequest {
  /** Restrict to one collection. */
  readonly collection?: ZoteroCollectionKey | undefined
  /** Quick-search text: title, creators, and year. */
  readonly query?: string | undefined
  /** Restrict to items with this tag. */
  readonly tag?: string | undefined
  /** Restrict to one item type, or `-attachment` style Zotero expressions. */
  readonly itemType?: string | undefined
  /** Include child attachments and notes; by default only top-level items are listed. */
  readonly includeChildren?: boolean | undefined
  /** Restrict to items modified after this library version. */
  readonly since?: number | undefined
  /** Most items to return; defaults to the configured `maxResults` and is capped by it. */
  readonly limit?: number | undefined
  /** Continue a truncated read from the `next` of its result. */
  readonly cursor?: ZoteroPageCursor | undefined
}

/** Result of an items read. */
export interface ZoteroItemsResult {
  /** Items in Zotero's order. */
  readonly items: readonly ZoteroItem[]
  /** Number of items Zotero holds for the request. */
  readonly total: number
  /** Library version the read observed. */
  readonly version: number
  /** Whether the items returned end before the last one; `next` then continues the read. */
  readonly truncated: boolean
  /** Cursor of the rest, present exactly when `truncated` is true; `children` never sets it. */
  readonly next?: ZoteroPageCursor | undefined
}

/** Request for the changes since a library version. */
export interface ZoteroChangesRequest {
  /** Library version of the previous sync, from the `version` of its result. */
  readonly since: number
  /** Most items and most collections to return per call; defaults to the configured `maxResults` and is capped by it. */
  readonly limit?: number | undefined
  /** Continue a truncated sync read from the `next` of its result; `since` stays the same. */
  readonly cursor?: ZoteroChangesCursor | undefined
}

/** Where a truncated sync read continues. */
export interface ZoteroChangesCursor {
  /** Library version the first call observed; the read fails with `ZOTERO_CONFLICT` when the library has changed since. */
  readonly version: number
  /** Number of changed items already read. */
  readonly itemsStart: number
  /** Number of changed collections already read. */
  readonly collectionsStart: number
}

/** Objects removed from the library since a version. */
export interface ZoteroDeleted {
  /** Keys of deleted items. */
  readonly items: readonly ZoteroItemKey[]
  /** Keys of deleted collections. */
  readonly collections: readonly ZoteroCollectionKey[]
}

/** Result of an incremental read. */
export interface ZoteroChanges {
  /** Library version to pass as `since` next time, once `next` is absent; equal to the request's `since` when nothing changed. */
  readonly version: number
  /** False when Zotero answered `304 Not Modified`. */
  readonly modified: boolean
  /** Items modified after `since`. */
  readonly items: readonly ZoteroItem[]
  /** Collections modified after `since`. */
  readonly collections: readonly ZoteroCollection[]
  /** Objects deleted after `since`; read on the first call only. Trashed objects stay in `items` and `collections`. */
  readonly deleted: ZoteroDeleted
  /** Whether any list was cut at the limit; advance the sync cursor to `version` only after a result with no `next`. */
  readonly truncated: boolean
  /** Cursor of the rest, present exactly when `truncated` is true. */
  readonly next?: ZoteroChangesCursor | undefined
}

/** Creator of a new item. */
export interface ZoteroNewCreator {
  /** Given name; use with `lastName`. */
  readonly firstName?: string | undefined
  /** Family name; use with `firstName`. */
  readonly lastName?: string | undefined
  /** Single-field name, for an organization or a mononym; exclusive with `firstName` and `lastName`. */
  readonly name?: string | undefined
}

/** A new library item. */
export interface ZoteroNewItem {
  /** Zotero item type, such as `journalArticle` or `preprint`; Zotero rejects an unknown type or a field the type lacks. */
  readonly itemType: string
  /** Title. */
  readonly title: string
  /** Authors. */
  readonly creators?: readonly ZoteroNewCreator[] | undefined
  /** Publication date. */
  readonly date?: string | undefined
  /** DOI. */
  readonly doi?: string | undefined
  /** Address of the work. */
  readonly url?: string | undefined
  /** Abstract text. */
  readonly abstract?: string | undefined
  /** Tag names. */
  readonly tags?: readonly string[] | undefined
}

/** Fields an update may change; at least one is required. */
export interface ZoteroItemFields {
  /** New title. */
  readonly title?: string | undefined
  /** New abstract. */
  readonly abstract?: string | undefined
  /** New publication date. */
  readonly date?: string | undefined
  /** New address. */
  readonly url?: string | undefined
  /** New DOI. */
  readonly doi?: string | undefined
  /** Replacement tag list. */
  readonly tags?: readonly string[] | undefined
}

/** A change to the library. Every write is a `publish`-class action and needs an approval. */
export type ZoteroWriteRequest =
  | {
    /** Create one item. */
    readonly kind: 'add-item'
    /** The item. */
    readonly item: ZoteroNewItem
    /** Collections to place the item in. */
    readonly collections?: readonly ZoteroCollectionKey[] | undefined
  }
  | {
    /** Attach a child note to an item. */
    readonly kind: 'add-note'
    /** Item that receives the note. */
    readonly parentItem: ZoteroItemKey
    /** Note text; the service stores it as escaped HTML paragraphs. */
    readonly note: string
    /** Tag names of the note. */
    readonly tags?: readonly string[] | undefined
  }
  | {
    /** Change fields of one item. */
    readonly kind: 'update-item'
    /** Item to change. */
    readonly key: ZoteroItemKey
    /** Library version of the item the caller read; Zotero refuses the write when the item changed since. */
    readonly version: number
    /** Fields to set. */
    readonly fields: ZoteroItemFields
  }

/** Result of a write. */
export interface ZoteroWriteResult {
  /** Kind of the write that ran. */
  readonly kind: ZoteroWriteRequest['kind']
  /** Item that was created or changed. */
  readonly key: ZoteroItemKey
  /** Library version after the write. */
  readonly version: number
}

/** Names the approved call a write belongs to. */
export interface ZoteroApprovalRef {
  /** Session whose tool call the approval gate recorded the write's content digest for. */
  readonly sessionId: SessionId
  /** Tool call id the approval gate recorded the write's content digest for. */
  readonly callId: ToolCallId
}

/** The `ctx.zotero` service for one configured library. */
export interface ZoteroService {
  /** The library the service reads and writes. */
  readonly library: { readonly type: 'user' | 'group'; readonly id: number }
  /**
   * List collections.
   * @param request - optional parent, limit, and cursor.
   * @param signal - aborts waits and requests.
   * @returns the collections with the library version.
   * @throws {@link ZoteroError} on invalid input or a failed request.
   */
  collections(request?: ZoteroCollectionsRequest, signal?: AbortSignal): Promise<ZoteroCollectionsResult>
  /**
   * List items, following Zotero's pagination up to the limit.
   * @param request - filters, limit, and cursor.
   * @param signal - aborts waits and requests.
   * @returns the items with the library version.
   * @throws {@link ZoteroError} with `ZOTERO_CONFLICT` when the library changes between pages.
   */
  items(request?: ZoteroItemsRequest, signal?: AbortSignal): Promise<ZoteroItemsResult>
  /**
   * Read one item.
   * @param key - item key.
   * @param signal - aborts waits and requests.
   * @returns the item.
   * @throws {@link ZoteroError} with `ZOTERO_NOT_FOUND` when the library has no such item.
   */
  item(key: ZoteroItemKey, signal?: AbortSignal): Promise<ZoteroItem>
  /**
   * List the attachments and notes of an item. Attachment results are metadata only.
   * @param key - parent item key.
   * @param signal - aborts waits and requests.
   * @returns the child items.
   * @throws {@link ZoteroError} with `ZOTERO_NOT_FOUND` when the library has no such item.
   */
  children(key: ZoteroItemKey, signal?: AbortSignal): Promise<ZoteroItemsResult>
  /**
   * Read what changed since a library version, with `If-Modified-Since-Version` so an unchanged library costs one request.
   * @param request - the previous version, the limit, and the cursor of a truncated earlier call.
   * @param signal - aborts waits and requests.
   * @returns changed items and collections (trashed ones included), deleted keys, and the version to continue from.
   * @throws {@link ZoteroError} with `ZOTERO_CONFLICT` when the library changed since the cursor, or on invalid input or a failed request.
   */
  changes(request: ZoteroChangesRequest, signal?: AbortSignal): Promise<ZoteroChanges>
  /**
   * Change the library. The write runs only when the approval gate recorded this call's exact content; otherwise it is
   * refused before the credential is read and before any request is made.
   * @param request - the change.
   * @param approval - the approved call.
   * @param signal - aborts waits and requests.
   * @returns the item that was created or changed.
   * @throws {@link ZoteroError} with `ZOTERO_APPROVAL_REQUIRED` without a matching approval, `ZOTERO_CONFLICT` on a stale
   *   `version`, or `ZOTERO_WRITE_REJECTED` when Zotero refuses the object.
   */
  write(request: ZoteroWriteRequest, approval: ZoteroApprovalRef, signal?: AbortSignal): Promise<ZoteroWriteResult>
}

/** One HTTP request the transport performs. */
export interface ZoteroHttpRequest {
  /** HTTP method. */
  readonly method: 'GET' | 'POST' | 'PATCH'
  /** Absolute URL on `origin`. */
  readonly url: string
  /** Request headers, including the API key. Never logged. */
  readonly headers: Readonly<Record<string, string>>
  /** JSON body of a write. */
  readonly body?: string | undefined
  /** The one origin the request may reach; redirects are not followed. */
  readonly origin: string
  /** Largest body, in bytes, the transport reads before failing with `ZOTERO_TOO_LARGE`. */
  readonly maxBytes: number
  /** Milliseconds before the request is abandoned. */
  readonly timeoutMs: number
}

/** Response of one {@link ZoteroHttpRequest}. */
export interface ZoteroHttpResponse {
  /** HTTP status code. */
  readonly status: number
  /** Response headers with lowercase names. */
  readonly headers: Readonly<Record<string, string>>
  /** Response body. */
  readonly body: Uint8Array
}

/**
 * Port through which every Zotero request leaves the Host. The default uses the runtime `fetch`; tests substitute their own.
 * @param request - the request.
 * @param signal - aborts the request.
 * @returns the response, including non-2xx statuses.
 * @throws {@link ZoteroError} with `ZOTERO_TRANSPORT_FAILED`, `ZOTERO_TOO_LARGE`, or `ZOTERO_ABORTED`.
 */
export type ZoteroTransport = (request: ZoteroHttpRequest, signal?: AbortSignal) => Promise<ZoteroHttpResponse>

/**
 * Reads the current API key. It runs on every request so a rotated key applies to the next one.
 * @returns the key.
 * @throws {@link ZoteroError} with `ZOTERO_CREDENTIAL_MISSING` when the reference has no value.
 */
export type ZoteroKeyReader = () => Promise<string>

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Zotero Web API connector for one configured library; writes need an approval. */
    zotero: ZoteroService
  }
}
