/**
 * CloudEvents 1.0 normalization for external trigger sources. One parser turns webhook deliveries, channel
 * messages, connector pushes, and feed items into a {@link CloudEvent} with `source`, `type`, `subject`, `time`,
 * a trust label, and the `dedupkey` and `clusterkey` extensions, then into the {@link TriggerEvent} that duty
 * admission accepts.
 * @module @moonweaveai/cantilune-experimental-duty/cloud-event
 */

import { createHash, randomUUID } from 'node:crypto'
import { HarnessError } from '@moonweaveai/cantilune-llm'
import { isJsonValue, type JsonValue } from '@moonweaveai/cantilune-util-values'
import { admissionTrustFor, triggerSourceKindOf } from './trust.ts'
import { TriggerEventId, type TriggerEvent, type TriggerTrust } from './types.ts'

/** Source kinds that produce CloudEvents. Each is `untrusted` at admission. */
export type CloudEventSourceKind = 'webhook' | 'channel' | 'connector' | 'feed' | 'page'

/**
 * Stable failure taxonomy of the CloudEvents parser.
 * - `CLOUDEVENT_NOT_OBJECT`: the envelope is not a JSON object.
 * - `CLOUDEVENT_SPECVERSION`: `specversion` is not `1.0`.
 * - `CLOUDEVENT_ATTRIBUTE`: a required context attribute is missing or invalid; `attribute` names it.
 * - `CLOUDEVENT_EXTENSION`: an extension attribute has an invalid name or value type.
 * - `CLOUDEVENT_DATA`: `data` is not JSON, uses `data_base64`, or `datacontenttype` is not JSON.
 * - `CLOUDEVENT_SOURCE_MISMATCH`: the envelope `source` differs from the adapter binding.
 * - `CLOUDEVENT_TOO_LARGE`: serialized `data` exceeds the configured limit.
 */
export type CloudEventErrorCode =
  | 'CLOUDEVENT_NOT_OBJECT'
  | 'CLOUDEVENT_SPECVERSION'
  | 'CLOUDEVENT_ATTRIBUTE'
  | 'CLOUDEVENT_EXTENSION'
  | 'CLOUDEVENT_DATA'
  | 'CLOUDEVENT_SOURCE_MISMATCH'
  | 'CLOUDEVENT_TOO_LARGE'

/** Context for a {@link CloudEventError}. Messages never include producer-supplied values. */
export interface CloudEventErrorOptions extends ErrorOptions {
  /** Context attribute the failure concerns. */
  readonly attribute?: string | undefined
  /** Serialized `data` size in UTF-8 bytes for `CLOUDEVENT_TOO_LARGE`. */
  readonly bytes?: number | undefined
  /** Configured byte limit for `CLOUDEVENT_TOO_LARGE`. */
  readonly limit?: number | undefined
}

/** Typed refusal of a malformed or untrusted-shaped envelope. The event never reaches duty admission. */
export class CloudEventError extends HarnessError {
  declare readonly code: CloudEventErrorCode
  /** Context attribute the failure concerns; `undefined` when it concerns the whole envelope. */
  readonly attribute: string | undefined
  /** Serialized size in bytes; set for `CLOUDEVENT_TOO_LARGE`. */
  readonly bytes: number | undefined
  /** Configured limit in bytes; set for `CLOUDEVENT_TOO_LARGE`. */
  readonly limit: number | undefined

  /**
   * @param message - description that names attributes, never producer-supplied values.
   * @param code - stable taxonomy code.
   * @param options - attribute name and size context.
   */
  constructor(message: string, code: CloudEventErrorCode, options?: CloudEventErrorOptions) {
    super(message, code, options)
    this.attribute = options?.attribute
    this.bytes = options?.bytes
    this.limit = options?.limit
  }
}

/** A normalized CloudEvents 1.0 envelope in JSON format. */
export interface CloudEvent {
  /** Always `1.0`. */
  readonly specversion: '1.0'
  /** Identity assigned by the producing system; unique within `source`. */
  readonly id: string
  /** `cantilune:<kind>/<instance>` URI-reference of the adapter instance. */
  readonly source: string
  /** Reverse-DNS event type, `ai.moonweave.cantilune.<kind>.<name>`, or the type of an accepted raw envelope. */
  readonly type: string
  /** What the event is about; it determines `clusterkey`. */
  readonly subject: string
  /** RFC 3339 UTC instant at which the event occurred. */
  readonly time: string
  /** Always `application/json`. */
  readonly datacontenttype: 'application/json'
  /** Producer content. Untrusted. */
  readonly data: JsonValue
  /** Trust label assigned from the source kind; content never raises it. */
  readonly trust: TriggerTrust
  /** Stable identity of one delivery across redeliveries: JSON of `[type, source, id]`. */
  readonly dedupkey: string
  /** Stable key that groups events about one subject across sources. */
  readonly clusterkey: string
}

/** A normalized envelope together with the trigger event that carries it into duty admission. */
export interface NormalizedTrigger {
  /** The CloudEvents envelope. */
  readonly cloudEvent: CloudEvent
  /** The event to pass to `DutyService.deliver`. */
  readonly trigger: TriggerEvent
}

/** Options of {@link createCloudEventParser}. */
export interface CloudEventParserOptions {
  /** Largest accepted size in UTF-8 bytes of the JSON-serialized `data`; larger events are refused. */
  readonly maxDataBytes: number
}

/** One authenticated webhook delivery. */
export interface WebhookCloudEventInput {
  /** Provider kind, lowercase segments such as `github`. It becomes the end of `type`. */
  readonly kind: string
  /** Configured adapter instance. */
  readonly source: string
  /** Provider delivery id. */
  readonly deliveryId: string
  /** What the delivery is about; defaults to the delivery id, which gives the event a cluster of its own. */
  readonly subject?: string | undefined
  /** Provider-normalized JSON. */
  readonly event: JsonValue
  /** Host receipt time in Unix epoch milliseconds. */
  readonly receivedAt: number
}

/** One verified channel message. */
export interface ChannelCloudEventInput {
  /** Configured channel adapter instance. */
  readonly source: string
  /** Platform message id. */
  readonly messageId: string
  /** Conversation or thread the message belongs to; it is the subject. */
  readonly conversationId: string
  /** Message content such as text and attachment references. */
  readonly content: JsonValue
  /** Platform send time in Unix epoch milliseconds. */
  readonly sentAt: number
}

/** One connector push. */
export interface ConnectorCloudEventInput {
  /** Configured connector instance. */
  readonly source: string
  /** Lowercase push name, such as `issue.opened`; it becomes the end of `type`. */
  readonly name: string
  /** Connector-assigned push id. */
  readonly pushId: string
  /** The resource the push concerns, such as a URL; it is the subject. */
  readonly resource: string
  /** Push content. */
  readonly data: JsonValue
  /** Time the change occurred in Unix epoch milliseconds. */
  readonly occurredAt: number
}

/** One feed item. */
export interface FeedCloudEventInput {
  /** Configured feed instance. */
  readonly source: string
  /** Feed item guid or a stable hash of its link. */
  readonly itemId: string
  /** Canonical item URL; it is the subject. */
  readonly url: string
  /** Item content such as title and summary. */
  readonly data: JsonValue
  /** Item publication time in Unix epoch milliseconds. */
  readonly publishedAt: number
}

/** One observed change of a watched page. */
export interface PageCloudEventInput {
  /** Configured page watcher instance. */
  readonly source: string
  /** Stable id of this change, such as the watch id with the new content hash. */
  readonly changeId: string
  /** Watched page URL; it is the subject. */
  readonly url: string
  /** Change content such as hashes and changed lines. */
  readonly data: JsonValue
  /** Time the change was observed in Unix epoch milliseconds. */
  readonly observedAt: number
}

/** Binding of an adapter instance to a raw envelope accepted by {@link CloudEventParser.parse}. */
export interface CloudEventBinding {
  /** Source kind of the adapter. */
  readonly kind: CloudEventSourceKind
  /** Configured adapter instance. */
  readonly source: string
}

/** The CloudEvents parser; each method refuses with {@link CloudEventError} or {@link TypeError}. */
export interface CloudEventParser {
  /**
   * Normalize an authenticated webhook delivery.
   * @param input - delivery fields.
   * @returns the envelope and trigger event.
   * @throws CloudEventError when a field is invalid or `data` exceeds `maxDataBytes`.
   */
  webhook(input: WebhookCloudEventInput): NormalizedTrigger
  /**
   * Normalize a verified channel message.
   * @param input - message fields.
   * @returns the envelope and trigger event.
   * @throws CloudEventError when a field is invalid or `data` exceeds `maxDataBytes`.
   */
  channel(input: ChannelCloudEventInput): NormalizedTrigger
  /**
   * Normalize a connector push.
   * @param input - push fields.
   * @returns the envelope and trigger event.
   * @throws CloudEventError when a field is invalid or `data` exceeds `maxDataBytes`.
   */
  connector(input: ConnectorCloudEventInput): NormalizedTrigger
  /**
   * Normalize a feed item.
   * @param input - item fields.
   * @returns the envelope and trigger event.
   * @throws CloudEventError when a field is invalid or `data` exceeds `maxDataBytes`.
   */
  feed(input: FeedCloudEventInput): NormalizedTrigger
  /**
   * Normalize an observed page change.
   * @param input - change fields.
   * @returns the envelope and trigger event.
   * @throws CloudEventError when a field is invalid or `data` exceeds `maxDataBytes`.
   */
  page(input: PageCloudEventInput): NormalizedTrigger
  /**
   * Validate a received CloudEvents JSON envelope and normalize it.
   * Context attributes are checked against CloudEvents 1.0; extension names must be lowercase alphanumeric.
   * A claimed `trust` must be a trust level and never raises the label. Claimed `dedupkey` and `clusterkey`
   * are discarded and recomputed. Other extensions and `dataschema` are discarded.
   * @param raw - the parsed JSON value of the envelope.
   * @param binding - adapter kind and instance; `source` must equal the instance's source URI.
   * @returns the envelope and trigger event.
   * @throws CloudEventError when the envelope is malformed, bound to another source, or too large.
   */
  parse(raw: unknown, binding: CloudEventBinding): NormalizedTrigger
}

const TYPE_PREFIX = 'ai.moonweave.cantilune'
const TYPE_NAME = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/
const EXTENSION_NAME = /^[a-z0-9]+$/
const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/
const JSON_MEDIA_TYPE = /^application\/([a-z0-9!#$&^_.+-]+\+)?json\s*(;.*)?$/i
const KNOWN_ATTRIBUTES: ReadonlySet<string> = new Set([
  'specversion', 'id', 'source', 'type', 'subject', 'time', 'datacontenttype', 'dataschema', 'data', 'data_base64',
])
const TRACKING_PARAMETER = /^(utm_.*|fbclid|gclid|mc_cid|mc_eid)$/i

function attributeError(attribute: string, problem: string): CloudEventError {
  return new CloudEventError(`CloudEvents attribute '${attribute}' ${problem}`, 'CLOUDEVENT_ATTRIBUTE', { attribute })
}

function requireText(attribute: string, value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') throw attributeError(attribute, 'must be a non-empty string')
  return value
}

function requireInstant(attribute: string, epochMs: number): string {
  const date = new Date(epochMs)
  if (!Number.isFinite(epochMs) || Number.isNaN(date.getTime())) throw attributeError(attribute, 'must be a valid instant')
  return date.toISOString()
}

function requireTypeName(attribute: string, value: string): string {
  if (!TYPE_NAME.test(value)) throw attributeError(attribute, 'must be lowercase dot-separated segments')
  return value
}

/**
 * Derive the URI-reference of an adapter instance.
 * @param kind - source kind.
 * @param instance - configured adapter instance.
 * @returns `cantilune:<kind>/<instance>` with the instance percent-encoded.
 */
export function cloudEventSourceUri(kind: CloudEventSourceKind, instance: string): string {
  return `cantilune:${kind}/${encodeURIComponent(requireText('source', instance))}`
}

/**
 * Canonicalize a subject so the same thing named by different sources yields one cluster key.
 * `http` and `https` URLs lose fragments, tracking parameters, default ports, and a trailing path slash, and keep
 * sorted query parameters; other subjects are Unicode-normalized, lowercased, and whitespace-collapsed.
 * @param subject - subject text.
 * @returns the canonical subject.
 */
export function canonicalizeSubject(subject: string): string {
  const text = subject.normalize('NFKC').trim()
  const url = URL.parse(text)
  if (url !== null && (url.protocol === 'http:' || url.protocol === 'https:')) {
    url.hash = ''
    const kept = [...url.searchParams].filter(([name]) => !TRACKING_PARAMETER.test(name))
    kept.sort(([a, x], [b, y]) => compareText(a, b) || compareText(x, y))
    url.search = ''
    for (const [name, value] of kept) url.searchParams.append(name, value)
    if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '')
    return url.href
  }
  return text.replace(/\s+/gu, ' ').toLowerCase()
}

/**
 * Derive the cluster key of a subject.
 * @param subject - subject text.
 * @returns a stable lowercase hex key; equal canonical subjects give equal keys.
 */
export function clusterKeyOf(subject: string): string {
  return createHash('sha256').update(canonicalizeSubject(subject)).digest('hex').slice(0, 32)
}

/**
 * Derive the dedup key of one delivery.
 * @param type - event type.
 * @param source - envelope source URI.
 * @param id - producer-assigned event id.
 * @returns JSON of `[type, source, id]`, equal for every redelivery of the same event.
 */
export function dedupKeyOf(type: string, source: string, id: string): string {
  return JSON.stringify([type, source, id])
}

function parseInstant(value: unknown): string {
  const text = requireText('time', value)
  const match = RFC3339.exec(text)
  const date = new Date(text)
  if (match === null || Number.isNaN(date.getTime())) throw attributeError('time', 'must be an RFC 3339 timestamp')
  return date.toISOString()
}

function extensionValueIsValid(value: unknown): boolean {
  return typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isSafeInteger(value))
}

/** Order by UTF-16 code units, independent of the process locale. */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function isTrustLevel(value: unknown): value is TriggerTrust {
  return value === 'verified' || value === 'internal' || value === 'untrusted'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Create the shared CloudEvents parser for trigger source adapters.
 * @param options - validated limits.
 * @returns a parser whose methods normalize each source kind.
 * @throws TypeError when `maxDataBytes` is not a positive safe integer.
 */
export function createCloudEventParser(options: CloudEventParserOptions): CloudEventParser {
  const { maxDataBytes } = options
  if (!Number.isSafeInteger(maxDataBytes) || maxDataBytes < 1) {
    throw new TypeError('CloudEvents parser maxDataBytes must be a positive integer')
  }

  function assemble(
    kind: CloudEventSourceKind,
    instance: string,
    fields: { id: string; type: string; subject: string; time: string; data: JsonValue },
    claimedTrust: TriggerTrust,
  ): NormalizedTrigger {
    const bytes = Buffer.byteLength(JSON.stringify(fields.data))
    if (bytes > maxDataBytes) {
      throw new CloudEventError(`CloudEvents data is ${bytes} bytes; the limit is ${maxDataBytes}`, 'CLOUDEVENT_TOO_LARGE', {
        attribute: 'data', bytes, limit: maxDataBytes,
      })
    }
    const source = cloudEventSourceUri(kind, instance)
    const trust = admissionTrustFor(triggerSourceKindOf(kind), claimedTrust, undefined)
    const cloudEvent: CloudEvent = {
      specversion: '1.0',
      id: fields.id,
      source,
      type: fields.type,
      subject: fields.subject,
      time: fields.time,
      datacontenttype: 'application/json',
      data: fields.data,
      trust,
      dedupkey: dedupKeyOf(fields.type, source, fields.id),
      clusterkey: clusterKeyOf(fields.subject),
    }
    return {
      cloudEvent,
      trigger: {
        id: TriggerEventId(randomUUID()),
        kind,
        origin: { source: instance, ref: fields.id },
        trust,
        dedupeKey: cloudEvent.dedupkey,
        occurredAt: new Date(cloudEvent.time),
        payload: [{ type: 'text', text: JSON.stringify(cloudEvent) }],
      },
    }
  }

  return {
    webhook(input) {
      const id = requireText('id', input.deliveryId)
      return assemble('webhook', input.source, {
        id,
        type: `${TYPE_PREFIX}.webhook.${requireTypeName('type', input.kind)}`,
        subject: input.subject === undefined ? id : requireText('subject', input.subject),
        time: requireInstant('time', input.receivedAt),
        data: input.event,
      }, 'untrusted')
    },
    channel(input) {
      return assemble('channel', input.source, {
        id: requireText('id', input.messageId),
        type: `${TYPE_PREFIX}.channel.message`,
        subject: requireText('subject', input.conversationId),
        time: requireInstant('time', input.sentAt),
        data: input.content,
      }, 'untrusted')
    },
    connector(input) {
      return assemble('connector', input.source, {
        id: requireText('id', input.pushId),
        type: `${TYPE_PREFIX}.connector.${requireTypeName('type', input.name)}`,
        subject: requireText('subject', input.resource),
        time: requireInstant('time', input.occurredAt),
        data: input.data,
      }, 'untrusted')
    },
    feed(input) {
      return assemble('feed', input.source, {
        id: requireText('id', input.itemId),
        type: `${TYPE_PREFIX}.feed.item`,
        subject: requireText('subject', input.url),
        time: requireInstant('time', input.publishedAt),
        data: input.data,
      }, 'untrusted')
    },
    page(input) {
      return assemble('page', input.source, {
        id: requireText('id', input.changeId),
        type: `${TYPE_PREFIX}.page.changed`,
        subject: requireText('subject', input.url),
        time: requireInstant('time', input.observedAt),
        data: input.data,
      }, 'untrusted')
    },
    parse(raw, binding) {
      if (!isRecord(raw)) throw new CloudEventError('CloudEvents envelope must be a JSON object', 'CLOUDEVENT_NOT_OBJECT')
      if (raw['specversion'] !== '1.0') {
        throw new CloudEventError("CloudEvents attribute 'specversion' must be 1.0", 'CLOUDEVENT_SPECVERSION', { attribute: 'specversion' })
      }
      const id = requireText('id', raw['id'])
      const source = requireText('source', raw['source'])
      if (source !== cloudEventSourceUri(binding.kind, binding.source)) {
        throw new CloudEventError("CloudEvents attribute 'source' does not match the adapter instance", 'CLOUDEVENT_SOURCE_MISMATCH', { attribute: 'source' })
      }
      const type = requireText('type', raw['type'])
      const subject = requireText('subject', raw['subject'])
      const time = parseInstant(raw['time'])
      const contentType = raw['datacontenttype']
      if (contentType !== undefined && (typeof contentType !== 'string' || !JSON_MEDIA_TYPE.test(contentType))) {
        throw new CloudEventError("CloudEvents attribute 'datacontenttype' must be a JSON media type", 'CLOUDEVENT_DATA', { attribute: 'datacontenttype' })
      }
      if ('data_base64' in raw) {
        throw new CloudEventError("CloudEvents attribute 'data_base64' is not accepted; send JSON in 'data'", 'CLOUDEVENT_DATA', { attribute: 'data_base64' })
      }
      const data = raw['data'] === undefined ? null : raw['data']
      if (!isJsonValue(data)) {
        throw new CloudEventError("CloudEvents attribute 'data' must be JSON", 'CLOUDEVENT_DATA', { attribute: 'data' })
      }
      let claimedTrust: TriggerTrust = 'untrusted'
      for (const [name, value] of Object.entries(raw)) {
        if (KNOWN_ATTRIBUTES.has(name)) continue
        if (!EXTENSION_NAME.test(name)) {
          throw new CloudEventError('CloudEvents extension names must be lowercase alphanumeric', 'CLOUDEVENT_EXTENSION')
        }
        if (!extensionValueIsValid(value)) {
          throw new CloudEventError('CloudEvents extension values must be strings, booleans, or integers', 'CLOUDEVENT_EXTENSION')
        }
        if (name === 'trust') {
          if (!isTrustLevel(value)) {
            throw new CloudEventError("CloudEvents extension 'trust' must be a trust level", 'CLOUDEVENT_EXTENSION', { attribute: 'trust' })
          }
          claimedTrust = value
        }
      }
      return assemble(binding.kind, binding.source, { id, type, subject, time, data: data as JsonValue }, claimedTrust)
    },
  }
}
