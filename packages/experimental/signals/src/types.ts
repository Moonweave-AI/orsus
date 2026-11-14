/**
 * Signal records, adapter inputs, and the `ctx.signals` Service Definition.
 * @module @moonweaveai/dsh-experimental-signals/types
 */

import type { Branded } from '@moonweaveai/dsh-brand'
import { brandString } from '@moonweaveai/dsh-brand'
import type { TriggerTrust } from '@moonweaveai/dsh-experimental-duty'
import type { DutyId, ResidentId } from '@moonweaveai/dsh-experimental-resident'
import type { JsonValue } from '@moonweaveai/dsh-util-values'

export type { DutyId, ResidentId } from '@moonweaveai/dsh-experimental-resident'
export type { TriggerTrust } from '@moonweaveai/dsh-experimental-duty'

/** Storage identity of one normalized signal. */
export type SignalId = Branded<'SignalId'>

/**
 * Brand a signal id.
 * @param value - id minted by the pipeline or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function SignalId(value: string): SignalId {
  return brandString<SignalId>(value)
}

/** Storage identity of one signal story. */
export type StoryId = Branded<'StoryId'>

/**
 * Brand a story id.
 * @param value - id minted by the pipeline or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function StoryId(value: string): StoryId {
  return brandString<StoryId>(value)
}

/** Kinds of description text the relevance score may be compared with. */
export const DESCRIPTION_KINDS = ['objective', 'key-result', 'project'] as const

/** Whether a description is an objective, a key result, or a project. */
export type DescriptionKind = (typeof DESCRIPTION_KINDS)[number]

/**
 * Text the caller supplies for the relevance cosine.
 * This package does not read an objectives service.
 */
export interface ScoreDescription {
  /** Stable id. A watch duty lists the same id in `objectives` to subscribe. */
  readonly id: string
  readonly kind: DescriptionKind
  /** Description text embedded locally. Blank text is rejected. */
  readonly text: string
}

/** Optional descriptions used while ingesting or rescoring. */
export interface ScoreContext {
  readonly descriptions?: readonly ScoreDescription[]
}

/** One feed item already fetched by the caller. No network read happens here. */
export interface FeedSignalInput {
  /** Feed source id. The stored source is `feed:` plus this id. */
  readonly sourceId: string
  /** Source item id. Combined with the source into the dedupe key. */
  readonly id: string
  readonly title: string
  readonly url?: string
  /** ISO-8601 time or epoch milliseconds. Omission uses the pipeline clock. */
  readonly publishedAt?: string | number
  readonly summary?: string
  readonly contentText?: string
  /** Ignored: feed content is always untrusted. */
  readonly trust?: TriggerTrust
  /** Validated for size; only body hashtags and mentions become entities. */
  readonly entities?: readonly string[]
}

/**
 * One message observation.
 * The pipeline stores it only when a non-archived resident charter grants
 * `read` or `write` on `accountId` or `conversationId`.
 */
export interface MessageSignalInput {
  readonly platform: string
  readonly accountId: string
  readonly conversationId: string
  readonly nativeId: string
  readonly senderId: string
  /** ISO-8601 time of the message. */
  readonly occurredAt: string
  readonly content: string
  /** Stable dedupe key from the message stream. */
  readonly sourceEventKey: string
  readonly entities?: readonly string[]
}

/** One authenticated webhook delivery reduced to the fields the pipeline stores. */
export interface WebhookSignalInput {
  readonly kind: string
  readonly source: string
  readonly deliveryId: string
  /** Provider JSON. It is flattened before it can be framed for a model. */
  readonly event: JsonValue
  /** Host receipt time in epoch milliseconds. */
  readonly receivedAt: number
  readonly entities?: readonly string[]
}

/** One Space change reduced to text. Trust is always `internal`. */
export interface SpaceSignalInput {
  readonly spaceId: string
  readonly reason: string
  readonly title: string
  readonly body: string
  readonly pageId?: string
  /** Caller identity. Omission derives the dedupe key from the other fields. */
  readonly eventId?: string
  readonly publishedAt?: number
  readonly entities?: readonly string[]
}

/** One external A2A task reduced to text. Trust is always `untrusted`. */
export interface A2aSignalInput {
  readonly taskId: string
  readonly title: string
  readonly body: string
  readonly url?: string
  readonly publishedAt?: number
  readonly entities?: readonly string[]
}

/** Normalized signal fields before an id is assigned. */
export interface SignalDraft {
  /** Message authorization scope; absent on other sources. Missing scope on messages denies delivery. */
  readonly messageScope?: { readonly accountId: string; readonly conversationId: string }
  readonly source: string
  readonly url?: string
  readonly title: string
  readonly body: string
  readonly publishedAt: number
  readonly trust: TriggerTrust
  readonly dedupeKey: string
  readonly entities: readonly string[]
  readonly embedding: readonly number[]
}

/** One stored signal in domain `signal`. */
export interface SignalRecord {
  /** Required for message delivery; legacy message records without it cannot route. */
  readonly messageScope?: { readonly accountId: string; readonly conversationId: string }
  readonly id: SignalId
  readonly source: string
  readonly url?: string
  readonly title: string
  readonly body: string
  readonly publishedAt: number
  readonly trust: TriggerTrust
  readonly dedupeKey: string
  readonly entities: readonly string[]
  readonly embedding: readonly number[]
  /** Epoch milliseconds from the pipeline clock when the row was stored. */
  readonly receivedAt: number
}

/** Dedupe index row. The table key is the dedupe key. */
export interface DedupeRow {
  readonly signalId: SignalId
}

/** Components of `cosine * credibility * novelty`, stored on the story. */
export interface StoredScore {
  readonly relevance: number
  readonly cosine: number
  readonly credibility: number
  readonly novelty: number
  /** Primary source whose body appears in the brief. */
  readonly credibilitySource: string
  /** Description ids that achieved the max cosine, plus any at least the similarity floor. */
  readonly matchedDescriptionIds: readonly string[]
  /** Epoch milliseconds from the pipeline clock. */
  readonly scoredAt: number
}

/**
 * One story in domain `signal_story`.
 * `anchorEntities` is fixed from the first signal and is the only entity set
 * later signals are compared with. `entities` is the capped union used for
 * watch-duty subscriptions.
 */
export interface SignalStory {
  readonly id: StoryId
  readonly title: string
  readonly signals: readonly SignalId[]
  readonly firstSeen: number
  readonly lastSeen: number
  readonly anchorEntities: readonly string[]
  readonly entities: readonly string[]
  readonly embedding: readonly number[]
  /** How many signals have been blended into `embedding`. */
  readonly embeddingCount: number
  readonly overflow: number
  readonly trust: TriggerTrust
  readonly sources: readonly string[]
  readonly score: StoredScore
  /** `${residentId}\\u001f${dutyId}` keys reserved before delivery; unknown outcomes remain reserved. */
  readonly routedDuties: readonly string[]
}

/** How an ingest call related to stored rows. */
export type IngestDisposition = 'created' | 'clustered' | 'duplicate' | 'suppressed'

/** One duty that was given a `signal` trigger. */
export interface RouteReceipt {
  readonly residentId: ResidentId
  readonly dutyId: DutyId
  readonly eventId: string
  /** Admission decision name. A resolved decision is not delivered again. */
  readonly decision: 'activated' | 'coalesced' | 'deferred' | 'dropped'
}

/** A delivery that rejected. The duty is already marked, so it is not retried. */
export interface RouteFailure {
  readonly residentId: ResidentId
  readonly dutyId: DutyId
  readonly message: string
}

/** Result of storing or recognizing one signal. */
export interface IngestResult {
  /** Absent when a matching story was already at `maxSignalsPerStory` and nothing was stored. */
  readonly signal?: SignalRecord
  readonly story: SignalStory
  readonly disposition: IngestDisposition
  readonly score: StoredScore
  readonly routed: readonly RouteReceipt[]
  readonly routeFailures: readonly RouteFailure[]
}

/** Result of rescoring a story and delivering it to duties not yet triggered. */
export interface RouteResult {
  readonly story: SignalStory
  readonly score: StoredScore
  readonly routed: readonly RouteReceipt[]
  readonly routeFailures: readonly RouteFailure[]
}

/**
 * Signal pipeline provided at `ctx.signals`.
 * Feed, message, webhook, Space, and A2A inputs are normalized, clustered,
 * scored, and optionally delivered as one `signal` trigger per matching watch duty.
 */
export interface SignalsService {
  /**
   * Normalize and store one feed item, or return the row for its dedupe key.
   * @param input - a fetched feed item.
   * @param context - descriptions for the relevance cosine. Omission uses an empty set.
   * @returns the signal and the story it belongs to.
   */
  ingestFeed(input: FeedSignalInput, context?: ScoreContext): Promise<IngestResult>

  /**
   * Normalize and store one message observation when a charter grant allows it.
   * @param input - a read-only message observation.
   * @param context - descriptions for the relevance cosine.
   * @returns the signal and the story it belongs to.
   */
  ingestMessage(input: MessageSignalInput, context?: ScoreContext): Promise<IngestResult>

  /**
   * Normalize and store one webhook delivery.
   * @param input - an authenticated delivery.
   * @param context - descriptions for the relevance cosine.
   * @returns the signal and the story it belongs to.
   */
  ingestWebhook(input: WebhookSignalInput, context?: ScoreContext): Promise<IngestResult>

  /**
   * Normalize and store one Space event as an internal signal.
   * @param input - a Space change reduced to text.
   * @param context - descriptions for the relevance cosine.
   * @returns the signal and the story it belongs to.
   */
  ingestSpace(input: SpaceSignalInput, context?: ScoreContext): Promise<IngestResult>

  /**
   * Normalize and store one A2A task as an untrusted signal.
   * @param input - an external task reduced to text.
   * @param context - descriptions for the relevance cosine.
   * @returns the signal and the story it belongs to.
   */
  ingestA2a(input: A2aSignalInput, context?: ScoreContext): Promise<IngestResult>

  /**
   * Read one stored signal.
   * @param id - signal id.
   * @returns the signal, or `undefined` when none has that id.
   */
  signal(id: SignalId): SignalRecord | undefined

  /**
   * Read every stored signal.
   * @returns signals ordered by `publishedAt`, then id.
   */
  signals(): readonly SignalRecord[]

  /**
   * Read one story.
   * @param id - story id.
   * @returns the story, or `undefined` when none has that id.
   */
  story(id: StoryId): SignalStory | undefined

  /**
   * Read every story.
   * @returns stories ordered by `firstSeen`, then id.
   */
  stories(): readonly SignalStory[]

  /**
   * Rescore a story and deliver a `signal` trigger to each matching watch duty
   * that has not yet received one for this story.
   * @param id - story to route.
   * @param descriptions - description texts. Omission uses an empty set and a cosine of 0.
   * @returns the stored score and the deliveries attempted on this call.
   */
  route(id: StoryId, descriptions?: readonly ScoreDescription[]): Promise<RouteResult>

  /**
   * Prune expired records, attach orphan signals, and retry unfinished duty routes.
   * Signal and story writes commit separately. Orphans are scored with no descriptions;
   * existing stories keep their stored scores during routing recovery. Reserved duties are never retried.
   * @returns how many signals were attached.
   */
  recover(): Promise<number>

  /**
   * Reject later calls. The caller closes the domains after this resolves.
   * @returns when queued work has finished.
   */
  close(): Promise<void>
}
