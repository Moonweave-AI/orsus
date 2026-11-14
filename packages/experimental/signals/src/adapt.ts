/**
 * Pure adapters from feed items, message observations, webhook deliveries,
 * Space events, and A2A tasks into a normalized draft.
 * @module @moonweaveai/dsh-experimental-signals/adapt
 */

import type { JsonValue } from '@moonweaveai/dsh-util-values'
import type { ResidentView } from '@moonweaveai/dsh-experimental-resident'
import { SignalsInvalid, SignalsPayloadTooLarge } from './errors.ts'
import {
  boundedKey, embed, extractEntities, flattenText, normalizeEntities, textLength,
} from './normalize.ts'
import type { NormalizeLimits } from './normalize.ts'
import type {
  A2aSignalInput, FeedSignalInput, MessageSignalInput, SignalDraft, SpaceSignalInput, WebhookSignalInput,
} from './types.ts'

/**
 * Whether any non-archived resident may read this message.
 * A grant matches when its scope id equals the account id or the conversation id
 * and its access is `read` or `write`.
 * @param input - account and conversation being observed.
 * @param residents - current resident views.
 * @returns true when at least one charter allows the observation.
 */
export function messageAllowed(
  input: { readonly accountId: string; readonly conversationId: string },
  residents: readonly ResidentView[],
): boolean {
  for (const resident of residents) {
    if (resident.state === 'archived') continue
    for (const grant of resident.charter.scopes) {
      const id = grant.scope.id
      if (id === input.accountId || id === input.conversationId) return true
    }
  }
  return false
}

/**
 * Normalize one feed item.
 * @param input - fetched item.
 * @param limits - configured caps.
 * @param now - pipeline clock in epoch milliseconds, used when `publishedAt` is omitted.
 * @returns the draft.
 */
export function adaptFeed(input: FeedSignalInput, limits: NormalizeLimits, now: number): SignalDraft {
  const sourceId = token(input.sourceId, 'feed source id', limits.maxSourceChars)
  const itemId = token(input.id, 'feed item id', limits.maxDedupeChars)
  const url = optionalUrl(input.url, limits.maxUrlChars)
  const publishedAt = epochOf(input.publishedAt, now)
  const summary = input.summary ?? ''
  const content = input.contentText ?? ''
  checkSize(input.title.length + summary.length + content.length + 2, 2 * limits.maxSignalChars)
  return draft({
    source: `feed:${sourceId}`,
    ...(url === undefined ? {} : { url }),
    title: input.title,
    body: `${summary} ${content}`.trim(),
    publishedAt,
    trust: 'untrusted',
    dedupeKey: boundedKey(`feed:${sourceId}:${itemId}`, limits.maxDedupeChars),
    entities: input.entities ?? [],
    limits,
  })
}

/**
 * Normalize one message observation. The caller has already checked charter access.
 * @param input - observation fields.
 * @param limits - configured caps.
 * @param now - unused except as a fallback if the timestamp is missing; the field is required.
 * @returns the draft. Trust is `untrusted`.
 */
export function adaptMessage(input: MessageSignalInput, limits: NormalizeLimits, now: number): SignalDraft {
  const platform = token(input.platform, 'message platform', limits.maxSourceChars)
  const accountId = token(input.accountId, 'message account', limits.maxSourceChars)
  const conversationId = token(input.conversationId, 'message conversation', limits.maxSourceChars)
  token(input.nativeId, 'message id', limits.maxDedupeChars)
  token(input.senderId, 'message sender', limits.maxSourceChars)
  const key = token(input.sourceEventKey, 'message dedupe key', limits.maxSignalChars)
  const publishedAt = epochOf(input.occurredAt, now)
  return draft({
    source: `messages:${platform}:${accountId}`,
    title: '',
    body: input.content,
    publishedAt,
    trust: 'untrusted',
    dedupeKey: boundedKey(key, limits.maxDedupeChars),
    entities: input.entities ?? [],
    messageScope: { accountId, conversationId },
    limits,
  })
}

/**
 * Normalize one webhook delivery.
 * @param input - authenticated delivery.
 * @param limits - configured caps.
 * @param now - fallback clock; `receivedAt` is the published time.
 * @returns the draft. Trust is `untrusted`.
 */
export function adaptWebhook(input: WebhookSignalInput, limits: NormalizeLimits, now: number): SignalDraft {
  const kind = token(input.kind, 'webhook kind', limits.maxSourceChars)
  const source = token(input.source, 'webhook source', limits.maxSourceChars)
  const deliveryId = token(input.deliveryId, 'webhook delivery', limits.maxDedupeChars)
  const publishedAt = epochOf(input.receivedAt, now)
  return draft({
    source: `webhook:${kind}:${source}`,
    title: eventTitle(input.event),
    body: boundedJson(input.event, limits.maxSignalChars),
    publishedAt,
    trust: 'untrusted',
    dedupeKey: boundedKey(`webhook:${kind}:${source}:${deliveryId}`, limits.maxDedupeChars),
    entities: input.entities ?? [],
    limits,
  })
}

/**
 * Normalize one Space event. Trust is `internal`.
 * @param input - Space text.
 * @param limits - configured caps.
 * @param now - pipeline clock when `publishedAt` is omitted.
 * @returns the draft.
 */
export function adaptSpace(input: SpaceSignalInput, limits: NormalizeLimits, now: number): SignalDraft {
  const spaceId = token(input.spaceId, 'space id', limits.maxSourceChars)
  const reason = token(input.reason, 'space reason', limits.maxSourceChars)
  const pageId = input.pageId === undefined ? '' : token(input.pageId, 'space page', limits.maxSourceChars)
  const eventId = input.eventId === undefined
    ? ''
    : token(input.eventId, 'space event', limits.maxDedupeChars)
  const publishedAt = epochOf(input.publishedAt, now)
  const dedupe = eventId === ''
    ? `space:${spaceId}:${reason}:${pageId}:${publishedAt}`
    : `space:${eventId}`
  return draft({
    source: `space:${spaceId}`,
    title: input.title,
    body: input.body,
    publishedAt,
    trust: 'internal',
    dedupeKey: boundedKey(dedupe, limits.maxDedupeChars),
    entities: input.entities ?? [],
    limits,
  })
}

/**
 * Normalize one A2A task. Trust is `untrusted` regardless of any caller claim.
 * @param input - external task text.
 * @param limits - configured caps.
 * @param now - pipeline clock when `publishedAt` is omitted.
 * @returns the draft.
 */
export function adaptA2a(input: A2aSignalInput, limits: NormalizeLimits, now: number): SignalDraft {
  const taskId = token(input.taskId, 'a2a task', limits.maxDedupeChars)
  const url = optionalUrl(input.url, limits.maxUrlChars)
  return draft({
    source: 'a2a',
    ...(url === undefined ? {} : { url }),
    title: input.title,
    body: input.body,
    publishedAt: epochOf(input.publishedAt, now),
    trust: 'untrusted',
    dedupeKey: boundedKey(`a2a:${taskId}`, limits.maxDedupeChars),
    entities: input.entities ?? [],
    limits,
  })
}

interface DraftParts {
  readonly source: string
  readonly url?: string
  readonly title: string
  readonly body: string
  readonly publishedAt: number
  readonly trust: SignalDraft['trust']
  readonly dedupeKey: string
  readonly entities: readonly string[]
  readonly limits: NormalizeLimits
  readonly messageScope?: { readonly accountId: string; readonly conversationId: string }
}

function draft(parts: DraftParts): SignalDraft {
  checkSize(parts.title.length + parts.body.length + 1, 2 * parts.limits.maxSignalChars)
  if (parts.entities.length > parts.limits.maxEntities) throw new SignalsInvalid('too many entities')
  normalizeEntities(parts.entities, parts.limits.maxEntities)
  const raw = `${parts.title}\n${parts.body}`
  const chars = textLength(raw)
  if (chars > parts.limits.maxSignalChars) throw new SignalsPayloadTooLarge(chars, parts.limits.maxSignalChars)
  const title = flattenText(parts.title, parts.limits.maxTitleChars)
  const body = flattenText(parts.body, parts.limits.maxBodyChars)
  if (title.length === 0 && body.length === 0) throw new SignalsInvalid('signal text is empty')
  const entities = normalizeEntities(
    extractEntities(body),
    parts.limits.maxEntities,
  )
  return {
    source: parts.source,
    ...(parts.messageScope === undefined ? {} : { messageScope: parts.messageScope }),
    ...(parts.url === undefined ? {} : { url: parts.url }),
    title: title.length === 0 ? body.slice(0, parts.limits.maxTitleChars) : title,
    body,
    publishedAt: parts.publishedAt,
    trust: parts.trust,
    dedupeKey: parts.dedupeKey,
    entities,
    embedding: embed(`${title} ${body}`, parts.limits.embeddingDimensions),
  }
}

function token(value: string, label: string, max: number): string {
  checkSize(value.length, 2 * max)
  // Control characters are rejected on the raw value, including a newline that trim would drop.
  if (CONTROL_TEST.test(value)) throw new SignalsInvalid(`${label} contains a control character`)
  const trimmed = value.trim()
  if (trimmed.length === 0) throw new SignalsInvalid(`${label} is blank`)
  if (textLength(trimmed) > max) throw new SignalsInvalid(`${label} exceeds ${max} characters`)
  return trimmed
}

const CONTROL_TEST = /[\u0000-\u001F\u007F\u061C\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/

function optionalUrl(value: string | undefined, max: number): string | undefined {
  if (value === undefined) return undefined
  const trimmed = token(value, 'url', max)
  if (/\s/.test(trimmed)) throw new SignalsInvalid('url contains whitespace')
  return trimmed
}

/**
 * Parse a published time. Omission uses `now`.
 * @param value - ISO-8601 text, epoch milliseconds, or `undefined`.
 * @param now - fallback epoch milliseconds.
 * @returns epoch milliseconds.
 */
export function epochOf(value: string | number | undefined, now: number): number {
  if (value === undefined) return now
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) throw new SignalsInvalid('publishedAt must be a non-negative integer')
    return value
  }
  const parsed = Date.parse(value)
  if (Number.isNaN(parsed) || parsed < 0) throw new SignalsInvalid('publishedAt is not a valid time')
  return parsed
}

function eventTitle(event: JsonValue): string {
  if (typeof event !== 'object' || event === null || Array.isArray(event)) return ''
  if (typeof event.title === 'string') return event.title
  if (typeof event.subject === 'string') return event.subject
  if (typeof event.action === 'string') return event.action
  return ''
}

function checkSize(size: number, max: number): void {
  if (size > max) throw new SignalsPayloadTooLarge(size, max)
}

function boundedJson(value: JsonValue, max: number): string {
  const chunks: string[] = []
  let size = 0
  function append(text: string): void {
    size += text.length
    checkSize(size, max)
    chunks.push(text)
  }
  function visit(item: JsonValue, depth: number): void {
    if (depth > 64) throw new SignalsInvalid('webhook JSON nesting exceeds 64')
    if (typeof item === 'string') {
      checkSize(item.length, max - size)
      append(JSON.stringify(item))
    } else if (item === null || typeof item !== 'object') {
      append(JSON.stringify(item))
    } else if (Array.isArray(item)) {
      append('[')
      let separator = ''
      for (const child of item) {
        append(separator)
        visit(child, depth + 1)
        separator = ','
      }
      append(']')
    } else {
      append('{')
      let separator = ''
      for (const key in item) {
        if (!Object.hasOwn(item, key)) continue
        append(separator)
        checkSize(key.length, max - size)
        append(JSON.stringify(key))
        append(':')
        visit(item[key] as JsonValue, depth + 1)
        separator = ','
      }
      append('}')
    }
  }
  visit(value, 0)
  return chunks.join('')
}
