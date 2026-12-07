/** Per-resident feed subscriptions: poll, cluster items about one event, and admit one cited event per cluster. */

import { createHash } from 'node:crypto'
import type { Clock, TimerHandle } from '@moonweaveai/cantilune-util-time'
import { HarnessError } from '@moonweaveai/cantilune-llm'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { canonicalizeSubject, createCloudEventParser, type CloudEventParser } from '../cloud-event.ts'
import type { TriggerEvent, TriggerSource } from '../types.ts'
import {
  bestCluster, extractEntities, extractLinks, type ClusterMember, type ClusterRules, type DutyFeedItem,
} from './feed-cluster.ts'

export type { DutyFeedItem } from './feed-cluster.ts'

/**
 * Stable failure taxonomy of the feed and page sources.
 * - `DUTY_FEED_OWNERSHIP`: the resident is unknown or the owner does not hold the subscription; nothing was read.
 * - `DUTY_FEED_EMBEDDING`: the embedding function returned a wrong count, empty, or non-finite vectors; the poll's items stay unseen.
 * - `DUTY_FEED_CLUSTER_LIMIT`: `maxOpenClusters` clusters are open; the item stays unseen for the next poll.
 * - `DUTY_PAGE_FETCH`: the page fetcher failed or returned a non-success status.
 */
export type DutyFeedErrorCode =
  | 'DUTY_FEED_OWNERSHIP'
  | 'DUTY_FEED_EMBEDDING'
  | 'DUTY_FEED_CLUSTER_LIMIT'
  | 'DUTY_PAGE_FETCH'

/** Typed failure of a feed or page source with a {@link DutyFeedErrorCode}. Messages never include producer content or credentials. */
export class DutyFeedError extends HarnessError {
  declare readonly code: DutyFeedErrorCode
}

/** Subscription identity as the feed collector stores it. */
export interface FeedSubscriptionRef {
  /** Catalog source id. */
  readonly source: string
  /** Flow `F1` to `F6`. */
  readonly flow: string
  /** Selected resource such as a feed URL. */
  readonly resource?: string | undefined
}

/** Assignment of one subscription to one resident, as written in configuration. */
export interface FeedAssignmentInput extends FeedSubscriptionRef {
  /** Resident that consumes the subscription. */
  readonly resident: string
}

/** Feed source settings as written in `cordis.yml`; omitted tunables are filled by {@link resolveFeedSourceConfig}. */
export interface FeedSourceConfigInput {
  /** Adapter instance name; it is the CloudEvents source instance. */
  readonly instance: string
  /** Subscriptions and the residents that consume them. */
  readonly subscriptions: readonly FeedAssignmentInput[]
  /** Seconds between polls. */
  readonly pollSeconds?: number | undefined
  /** Smallest cosine similarity in (0, 1] for two items to describe one event. */
  readonly similarity?: number | undefined
  /** Seconds a cluster stays open, and the largest publication-time distance inside it. */
  readonly windowSeconds?: number | undefined
  /** Seconds after a cluster opens before its one event is admitted; at most `windowSeconds`. */
  readonly settleSeconds?: number | undefined
  /** Smallest count of shared entities plus shared links. */
  readonly minSharedSignals?: number | undefined
  /** Largest count of new items one subscription contributes to one poll. */
  readonly maxItemsPerPoll?: number | undefined
  /** Largest count of simultaneously open clusters. */
  readonly maxOpenClusters?: number | undefined
  /** Largest count of items one cluster cites; later items join without a citation. */
  readonly maxClusterItems?: number | undefined
  /** Largest size in UTF-8 bytes of one event's serialized `data`. */
  readonly maxDataBytes?: number | undefined
}

/** Input fields with `undefined` removed from every value. */
export type Resolved<T> = { readonly [K in keyof T]-?: Exclude<T[K], undefined> }

/** Validated feed source settings with every tunable present. */
export interface FeedSourceConfig extends Resolved<Omit<FeedSourceConfigInput, 'subscriptions'>> {
  /** Subscriptions and the residents that consume them. */
  readonly subscriptions: readonly (FeedSubscriptionRef & { readonly resident: ResidentId })[]
}

/**
 * Assert a configuration number is an integer in range.
 * @param name - setting name for the message.
 * @param value - candidate.
 * @param min - smallest accepted value.
 * @returns the value.
 * @throws TypeError when the value is not a safe integer of at least `min`.
 */
export function requireInteger(name: string, value: number, min: number): number {
  if (!Number.isSafeInteger(value) || value < min) throw new TypeError(`${name} must be an integer of at least ${min}`)
  return value
}

/**
 * Validate feed source settings and fill the tunables the owner left out.
 * @param input - settings from configuration.
 * @returns settings with every tunable present.
 * @throws TypeError when a setting is out of range, a resident has no subscription, an assignment repeats, or
 * `settleSeconds` exceeds `windowSeconds`.
 */
export function resolveFeedSourceConfig(input: FeedSourceConfigInput): FeedSourceConfig {
  if (input.instance.trim() === '') throw new TypeError('feed source instance must not be blank')
  const similarity = input.similarity ?? 0.8
  if (!(similarity > 0 && similarity <= 1)) throw new TypeError('feed source similarity must be in (0, 1]')
  const windowSeconds = requireInteger('feed source windowSeconds', input.windowSeconds ?? 21_600, 1)
  const settleSeconds = requireInteger('feed source settleSeconds', input.settleSeconds ?? 600, 1)
  if (settleSeconds > windowSeconds) throw new TypeError('feed source settleSeconds must not exceed windowSeconds')
  if (input.subscriptions.length === 0) throw new TypeError('feed source needs at least one subscription')
  const seen = new Set<string>()
  const subscriptions = input.subscriptions.map(({ resident, ...ref }) => {
    if (resident.trim() === '') throw new TypeError('feed subscription resident must not be blank')
    if (ref.source.trim() === '' || ref.flow.trim() === '') throw new TypeError('feed subscription needs a source and a flow')
    const key = JSON.stringify([resident, subscriptionKey(ref)])
    if (seen.has(key)) throw new TypeError('feed subscription is assigned to the same resident twice')
    seen.add(key)
    return { ...ref, resident: ResidentId(resident) }
  })
  return {
    instance: input.instance,
    subscriptions,
    pollSeconds: requireInteger('feed source pollSeconds', input.pollSeconds ?? 300, 1),
    similarity,
    windowSeconds,
    settleSeconds,
    minSharedSignals: requireInteger('feed source minSharedSignals', input.minSharedSignals ?? 1, 0),
    maxItemsPerPoll: requireInteger('feed source maxItemsPerPoll', input.maxItemsPerPoll ?? 100, 1),
    maxOpenClusters: requireInteger('feed source maxOpenClusters', input.maxOpenClusters ?? 200, 1),
    maxClusterItems: requireInteger('feed source maxClusterItems', input.maxClusterItems ?? 20, 1),
    maxDataBytes: requireInteger('feed source maxDataBytes', input.maxDataBytes ?? 262_144, 1),
  }
}

/**
 * Derive the stable key of a subscription.
 * @param ref - subscription identity.
 * @returns JSON of `[source, flow, resource]`.
 */
export function subscriptionKey(ref: FeedSubscriptionRef): string {
  return JSON.stringify([ref.source, ref.flow, ref.resource ?? null])
}

/** Reads the owner's feed subscriptions. The feed collector provides an implementation. */
export interface FeedReader {
  /**
   * Check that the owner holds an enabled subscription.
   * @param ref - subscription identity.
   * @returns true only when the owner holds it.
   */
  owns(ref: FeedSubscriptionRef): boolean | Promise<boolean>
  /**
   * Read the items of the subscription's latest snapshot.
   * @param ref - subscription identity.
   * @param signal - aborted when the source stops.
   * @returns items in any order.
   */
  read(ref: FeedSubscriptionRef, signal: AbortSignal): Promise<readonly DutyFeedItem[]>
}

/**
 * Embeds item texts. Implementations must not send resident content to a service the owner did not configure.
 * @param texts - one text per item.
 * @param signal - aborted when the source stops.
 * @returns one vector per text, all of the same length.
 */
export type EmbedTexts = (texts: readonly string[], signal: AbortSignal) => Promise<readonly (readonly number[])[]>

/** Options for {@link createDutyFeedSource}. */
export interface DutyFeedSourceOptions {
  /** Validated settings from {@link resolveFeedSourceConfig}. */
  readonly config: FeedSourceConfig
  readonly clock: Clock
  readonly reader: FeedReader
  readonly embed: EmbedTexts
  /** Current non-archived residents; read at every poll. */
  residents(): readonly ResidentId[]
  /** Replace entity extraction; the default is {@link extractEntities} over the title and summary. */
  readonly entities?: ((item: DutyFeedItem) => readonly string[]) | undefined
  /**
   * Report a failed poll step. The step is skipped and the next poll runs. A throw is swallowed.
   * @param error - the failure.
   */
  onError(error: unknown): void
}

/** The feed trigger source. */
export interface DutyFeedSource extends TriggerSource {
  /** @returns the count of clusters whose window has not ended. */
  openClusters(): number
}

interface Cluster {
  readonly id: string
  readonly resident: ResidentId
  readonly members: ClusterMember[]
  omitted: number
  emitted: boolean
  settle: TimerHandle | undefined
  close: TimerHandle | undefined
}

function textOf(item: DutyFeedItem): string {
  return item.summary === undefined ? item.title : `${item.title}\n${item.summary}`
}

/**
 * Create the feed source for registration with `ctx.duties.registerSource`. Items are polled from the owner's
 * subscriptions per resident and are untrusted. Items that describe one event become one cluster; the cluster's
 * one event cites every source that joined before `settleSeconds` passed. A later item joins the open cluster
 * without a new event, and the cluster closes after `windowSeconds`. Cluster state is in memory: a restart
 * forgets open clusters, and items published before the window are not admitted.
 * @param options - settings, clock, reader, embedding function, and error sink.
 * @returns a trigger source of kind `feed`.
 */
export function createDutyFeedSource(options: DutyFeedSourceOptions): DutyFeedSource {
  const { config, clock, reader } = options
  const windowMs = config.windowSeconds * 1000
  const rules: ClusterRules = { similarity: config.similarity, windowMs, minSharedSignals: config.minSharedSignals }
  const parser: CloudEventParser = createCloudEventParser({ maxDataBytes: config.maxDataBytes })
  const clusters = new Map<string, Cluster>()
  /** Items already placed, by resident, subscription, and item id, with their publication time for pruning. */
  const seen = new Map<string, number>()
  let pollTimer: TimerHandle | undefined
  let controller = new AbortController()
  let generation = 0

  function report(error: unknown): void {
    try {
      options.onError(error)
    } catch (sinkError) {
      // The error sink itself failed; the poll chain must keep running.
      void sinkError
    }
  }

  function emitCluster(cluster: Cluster, emit: (event: TriggerEvent) => void): void {
    cluster.settle = undefined
    cluster.emitted = true
    const members = [...cluster.members].sort((a, b) => a.item.publishedAt - b.item.publishedAt)
    const [lead] = members
    if (lead === undefined) return
    const cited = new Map<string, ClusterMember>()
    for (const member of members) {
      const url = canonicalizeSubject(member.item.url)
      if (!cited.has(url)) cited.set(url, member)
    }
    try {
      const { trigger } = parser.feed({
        source: config.instance,
        itemId: cluster.id,
        url: lead.item.url,
        publishedAt: lead.item.publishedAt,
        data: {
          headline: lead.item.title,
          sources: [...cited.values()].map(member => ({
            subscription: member.subscription,
            outlet: member.item.outlet ?? null,
            title: member.item.title,
            url: member.item.url,
            publishedAt: new Date(member.item.publishedAt).toISOString(),
          })),
          omitted: cluster.omitted,
        },
      })
      emit({ ...trigger, targets: [cluster.resident] })
    } catch (error) {
      report(error)
    }
  }

  function open(resident: ResidentId, member: ClusterMember, emit: (event: TriggerEvent) => void): void {
    const id = createHash('sha256').update(JSON.stringify([resident, member.subscription, member.item.id])).digest('hex').slice(0, 32)
    const cluster: Cluster = { id, resident, members: [member], omitted: 0, emitted: false, settle: undefined, close: undefined }
    cluster.settle = clock.setTimeout(() =>{  emitCluster(cluster, emit) }, config.settleSeconds * 1000)
    cluster.close = clock.setTimeout(() => {
      clusters.delete(id)
    }, windowMs)
    clusters.set(id, cluster)
  }

  function place(resident: ResidentId, member: ClusterMember, emit: (event: TriggerEvent) => void): boolean {
    const candidates = new Map<string, readonly ClusterMember[]>()
    for (const cluster of clusters.values()) if (cluster.resident === resident) candidates.set(cluster.id, cluster.members)
    const joined = bestCluster(member, candidates, rules)
    if (joined !== undefined) {
      const cluster = clusters.get(joined)
      if (cluster === undefined) return false
      if (cluster.members.length < config.maxClusterItems) cluster.members.push(member)
      else cluster.omitted += 1
      return true
    }
    if (clusters.size >= config.maxOpenClusters) {
      report(new DutyFeedError(`feed source ${JSON.stringify(config.instance)} has ${config.maxOpenClusters} open clusters`, 'DUTY_FEED_CLUSTER_LIMIT'))
      return false
    }
    open(resident, member, emit)
    return true
  }

  async function pollSubscription(
    resident: ResidentId, ref: FeedSubscriptionRef, emit: (event: TriggerEvent) => void, run: number,
  ): Promise<void> {
    const key = subscriptionKey(ref)
    if (!options.residents().includes(resident) || !await reader.owns(ref)) {
      report(new DutyFeedError(
        `feed source ${JSON.stringify(config.instance)} refused a subscription its resident does not own`, 'DUTY_FEED_OWNERSHIP',
      ))
      return
    }
    const items = await reader.read(ref, controller.signal)
    const horizon = clock.now().getTime() - windowMs
    const fresh = items
      .filter(item => item.publishedAt >= horizon && !seen.has(JSON.stringify([resident, key, item.id])))
      .sort((a, b) => a.publishedAt - b.publishedAt)
      .slice(0, config.maxItemsPerPoll)
    if (fresh.length === 0) return
    const vectors = await options.embed(fresh.map(textOf), controller.signal)
    if (run !== generation) return
    const valid = vectors.length === fresh.length
      && vectors.every(vector => vector.length > 0 && vector.length === vectors[0]?.length && vector.every(Number.isFinite))
    if (!valid) {
      report(new DutyFeedError('embedding function returned unusable vectors', 'DUTY_FEED_EMBEDDING'))
      return
    }
    for (const [index, item] of fresh.entries()) {
      const named = options.entities?.(item) ?? item.entities ?? extractEntities(textOf(item))
      const entities = new Set(named.map(value => value.toLowerCase()))
      const member: ClusterMember = {
        subscription: key, item, vector: vectors[index] ?? [], entities, links: extractLinks(item),
      }
      if (place(resident, member, emit)) seen.set(JSON.stringify([resident, key, item.id]), item.publishedAt)
    }
  }

  async function poll(emit: (event: TriggerEvent) => void, run: number): Promise<void> {
    for (const { resident, ...ref } of config.subscriptions) {
      if (run !== generation) return
      try {
        await pollSubscription(resident, ref, emit, run)
      } catch (error) {
        if (run === generation) report(error)
      }
    }
    const horizon = clock.now().getTime() - windowMs
    for (const [key, publishedAt] of seen) if (publishedAt < horizon) seen.delete(key)
  }

  function arm(emit: (event: TriggerEvent) => void, run: number): void {
    pollTimer = clock.setTimeout(async () => {
      pollTimer = undefined
      await poll(emit, run)
      if (run === generation) arm(emit, run)
    }, config.pollSeconds * 1000)
  }

  return {
    kind: 'feed',
    describe: () => `Feed ${JSON.stringify(config.instance)}: ${config.subscriptions.length} subscriptions every ${config.pollSeconds} s, clusters over ${config.windowSeconds} s`,
    openClusters: () => clusters.size,
    start(emit) {
      generation += 1
      controller = new AbortController()
      arm(emit, generation)
      return () => {
        generation += 1
        controller.abort()
        if (pollTimer !== undefined) clock.clearTimeout(pollTimer)
        pollTimer = undefined
        for (const cluster of clusters.values()) {
          if (cluster.settle !== undefined) clock.clearTimeout(cluster.settle)
          if (cluster.close !== undefined) clock.clearTimeout(cluster.close)
        }
        clusters.clear()
        seen.clear()
      }
    },
  }
}
