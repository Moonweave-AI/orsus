/**
 * Parsing and normalization of Zotero Web API v3 responses.
 * @module @moonweaveai/cantilune-experimental-scholar/zotero/parse
 */

import { z } from 'zod'
import { ZoteroError } from './errors.ts'
import { isZoteroKey, zoteroCollectionKey, zoteroItemKey } from './ids.ts'
import type { ZoteroCollection, ZoteroDeleted, ZoteroItem } from './types.ts'

const keySchema = z.string().refine(isZoteroKey, 'not a Zotero key')
const text = z.string().nullish()

const itemSchema = z.object({
  key: keySchema,
  version: z.number().int().nonnegative(),
  meta: z.object({ numChildren: z.number().int().nonnegative().nullish() }).nullish(),
  data: z.object({
    itemType: z.string(),
    title: text,
    creators: z.array(z.object({ firstName: text, lastName: text, name: text })).nullish(),
    date: text,
    DOI: text,
    url: text,
    abstractNote: text,
    tags: z.array(z.object({ tag: z.string() })).nullish(),
    collections: z.array(keySchema).nullish(),
    parentItem: z.union([keySchema, z.literal(false)]).nullish(),
    dateAdded: text,
    dateModified: text,
    note: text,
    linkMode: text,
    contentType: text,
    filename: text,
    md5: text,
    deleted: z.union([z.number(), z.boolean()]).nullish(),
  }),
})

const collectionSchema = z.object({
  key: keySchema,
  version: z.number().int().nonnegative(),
  meta: z.object({
    numItems: z.number().int().nonnegative().nullish(),
    numCollections: z.number().int().nonnegative().nullish(),
  }).nullish(),
  data: z.object({
    name: z.string(),
    parentCollection: z.union([keySchema, z.literal(false)]).nullish(),
    deleted: z.union([z.number(), z.boolean()]).nullish(),
  }),
})

const deletedSchema = z.object({
  items: z.array(keySchema).default([]),
  collections: z.array(keySchema).default([]),
})

const writeResponseSchema = z.object({
  successful: z.record(z.string(), z.object({ key: keySchema, version: z.number().int().nonnegative() })).default({}),
  failed: z.record(z.string(), z.object({ code: z.number().optional(), message: z.string().optional() })).default({}),
})

/**
 * Parse a JSON response body against a schema.
 * @param schema - fields the caller reads.
 * @param body - response body text.
 * @returns the parsed value.
 * @throws {@link ZoteroError} with `ZOTERO_RESPONSE_INVALID` when the body is not JSON or does not match; the error carries no body text.
 */
function parse<T>(schema: z.ZodType<T>, body: string): T {
  let value: unknown
  try {
    value = JSON.parse(body)
  } catch {
    // The parser's message quotes the body, so only that it failed is reported.
    throw new ZoteroError('response is not valid JSON', 'ZOTERO_RESPONSE_INVALID')
  }
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new ZoteroError('response fields do not match the documented format', 'ZOTERO_RESPONSE_INVALID')
  return parsed.data
}

function collapse(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed === undefined || trimmed === '' ? undefined : trimmed
}

function squash(value: string | null | undefined): string | undefined {
  return collapse(value?.replace(/\s+/g, ' '))
}

/** Zotero marks a trashed object with `deleted: 1`; an absent flag, `0`, or `false` means it is not in the trash. */
function trashed(flag: number | boolean | null | undefined): true | undefined {
  return flag === undefined || flag === null || flag === 0 || flag === false ? undefined : true
}

function toItem(raw: z.infer<typeof itemSchema>): ZoteroItem {
  const data = raw.data
  const attachment = data.itemType === 'attachment'
  return {
    key: zoteroItemKey(raw.key),
    version: raw.version,
    itemType: data.itemType,
    title: squash(data.title),
    creators: (data.creators ?? []).flatMap((creator) => {
      const name = collapse(creator.name) ?? [collapse(creator.lastName), collapse(creator.firstName)].filter(part => part !== undefined).join(', ')
      return name === '' ? [] : [name]
    }),
    date: collapse(data.date),
    doi: collapse(data.DOI),
    url: collapse(data.url),
    abstract: collapse(data.abstractNote),
    tags: (data.tags ?? []).map(entry => entry.tag),
    collections: (data.collections ?? []).map(zoteroCollectionKey),
    parentItem: typeof data.parentItem === 'string' ? zoteroItemKey(data.parentItem) : undefined,
    dateAdded: collapse(data.dateAdded),
    dateModified: collapse(data.dateModified),
    numChildren: raw.meta?.numChildren ?? undefined,
    attachment: attachment
      ? {
        linkMode: collapse(data.linkMode) ?? 'unknown',
        contentType: collapse(data.contentType),
        filename: collapse(data.filename),
        md5: collapse(data.md5),
        url: collapse(data.url),
      }
      : undefined,
    note: data.itemType === 'note' ? data.note ?? '' : undefined,
    deleted: trashed(data.deleted),
  }
}

function toCollection(raw: z.infer<typeof collectionSchema>): ZoteroCollection {
  const parent = raw.data.parentCollection
  return {
    key: zoteroCollectionKey(raw.key),
    version: raw.version,
    name: raw.data.name,
    parentCollection: typeof parent === 'string' ? zoteroCollectionKey(parent) : undefined,
    numItems: raw.meta?.numItems ?? undefined,
    numCollections: raw.meta?.numCollections ?? undefined,
    deleted: trashed(raw.data.deleted),
  }
}

/**
 * Parse a list of items.
 * @param body - response body text.
 * @returns the normalized items.
 * @throws {@link ZoteroError} with `ZOTERO_RESPONSE_INVALID` when the body does not match.
 */
export function parseItems(body: string): ZoteroItem[] {
  return parse(z.array(itemSchema), body).map(toItem)
}

/**
 * Parse one item.
 * @param body - response body text.
 * @returns the normalized item.
 * @throws {@link ZoteroError} with `ZOTERO_RESPONSE_INVALID` when the body does not match.
 */
export function parseItem(body: string): ZoteroItem {
  return toItem(parse(itemSchema, body))
}

/**
 * Parse a list of collections.
 * @param body - response body text.
 * @returns the normalized collections.
 * @throws {@link ZoteroError} with `ZOTERO_RESPONSE_INVALID` when the body does not match.
 */
export function parseCollections(body: string): ZoteroCollection[] {
  return parse(z.array(collectionSchema), body).map(toCollection)
}

/**
 * Parse the `/deleted` listing.
 * @param body - response body text.
 * @returns the deleted item and collection keys.
 * @throws {@link ZoteroError} with `ZOTERO_RESPONSE_INVALID` when the body does not match.
 */
export function parseDeleted(body: string): ZoteroDeleted {
  const deleted = parse(deletedSchema, body)
  return { items: deleted.items.map(zoteroItemKey), collections: deleted.collections.map(zoteroCollectionKey) }
}

/** The part of a write response the service reads. */
export interface ParsedWrite {
  /** Created objects by their index in the request. */
  readonly successful: Readonly<Record<string, { readonly key: string; readonly version: number }>>
  /** Refused objects by their index in the request. */
  readonly failed: Readonly<Record<string, { readonly code?: number | undefined; readonly message?: string | undefined }>>
}

/**
 * Parse the response of a multi-object write.
 * @param body - response body text.
 * @returns created and refused objects.
 * @throws {@link ZoteroError} with `ZOTERO_RESPONSE_INVALID` when the body does not match.
 */
export function parseWrite(body: string): ParsedWrite {
  return parse(writeResponseSchema, body)
}
