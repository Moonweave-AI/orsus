/**
 * Shared paging, webhook JSON decoding, and polling cursor helpers for integration app definitions.
 * @module
 */

import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppEvent, PageStyle, WebhookDelivery } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'

/**
 * Build a `page` / `per_page` pagination descriptor.
 * @param perPage - page size requested on each call.
 * @param first - starting page index when different from the default 1.
 * @returns page-number pagination descriptor.
 */
export function perPageStyle(perPage: number, first?: number): PageStyle {
  return {
    kind: 'page',
    page: 'page',
    size: 'per_page',
    ...first === undefined ? {} : { first },
    perPage,
  }
}

/**
 * Decode a UTF-8 JSON webhook delivery body and validate it against a Zod schema.
 * @param schema - expected webhook payload schema.
 * @param delivery - incoming webhook delivery.
 * @returns validated webhook payload.
 */
export function parseWebhookJson<T>(schema: z.ZodType<T>, delivery: WebhookDelivery): T {
  try {
    return schema.parse(JSON.parse(new TextDecoder().decode(delivery.body)))
  } catch (error: unknown) {
    throw new IntegrationError('The delivery is not in the expected format', 'INTEGRATION_BAD_ANSWER', {
      cause: error,
      problem: 'bad-answer',
    })
  }
}

/**
 * Parse a JSON-encoded string-array polling cursor into a lookup set, returning an empty set when malformed.
 * @param cursor - serialized JSON array of seen keys.
 * @returns set of previously observed keys.
 */
export function parseSeenCursor(cursor: string): ReadonlySet<string> {
  try {
    const parsed = z.array(z.string()).safeParse(JSON.parse(cursor))
    return parsed.success ? new Set(parsed.data) : new Set()
  } catch (error: unknown) {
    void error
    return new Set()
  }
}

/**
 * Seed or advance an ISO-8601 polling cursor using events loaded after the stored timestamp.
 * @param cursor - stored ISO-8601 timestamp, or `undefined` on the initial seed poll.
 * @param load - loads events occurring after `(sinceIso, sinceMs)`.
 * @returns events sorted ascending by timestamp and the updated ISO-8601 cursor.
 */
export async function pollSinceIsoCursor(
  cursor: string | undefined,
  load: (sinceIso: string, sinceMs: number) => Promise<readonly AppEvent[]>,
): Promise<{ readonly events: readonly AppEvent[]; readonly cursor: string }> {
  if (cursor === undefined) return { events: [], cursor: new Date().toISOString() }
  const events = [...await load(cursor, Date.parse(cursor))].sort((left, right) => left.at - right.at)
  const last = events.at(-1)
  return { events, cursor: last === undefined ? cursor : new Date(last.at).toISOString() }
}

/** Target metadata for a `comment.added` integration event. */
export interface CommentEventTarget {
  readonly title: string
  readonly subject: string
  readonly url?: string | undefined
}

/** Author, timestamp, and payload fields for a `comment.added` integration event. */
export interface CommentEventMeta {
  readonly author: string
  readonly at: number
  readonly data: Readonly<Record<string, string | number>>
}

/**
 * Construct a normalized `comment.added` integration event.
 * @param commentId - numeric provider comment identifier.
 * @param target - commented issue or merge/pull request metadata.
 * @param meta - comment author, timestamp, and structured payload data.
 * @returns normalized `comment.added` event.
 */
export function commentAddedEvent(commentId: number, target: CommentEventTarget, meta: CommentEventMeta): AppEvent {
  return {
    id: `comment.added/${commentId}`,
    trigger: 'comment.added',
    title: target.title,
    subject: target.subject,
    ...target.url === undefined ? {} : { url: target.url },
    at: meta.at,
    ...meta.author === '' ? {} : { actor: meta.author },
    data: meta.data,
  }
}
