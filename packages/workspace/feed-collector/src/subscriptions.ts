/** Durable feed subscriptions and their last successful snapshots. */
import { z } from 'zod'
import { brandString } from '@moonweaveai/cantilune-brand'
import { defineDomain, domainTable, type DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import type { FeedReadResult, FeedSourceId, FeedSubscription, FeedSubscriptionRequest } from './types.ts'
export type { FeedSubscription, FeedSubscriptionRequest } from './types.ts'

const item = z.object({
  id: z.string(), title: z.string(), url: z.string().optional(),
  publishedAt: z.string().optional(), summary: z.string().optional(),
  mediaType: z.enum(['video', 'image', 'article']).optional(),
  author: z.string().optional(),
  sourceName: z.string().optional(),
  sourceIcon: z.string().optional(),
  coverUrl: z.string().optional(),
  images: z.array(z.string()).optional(),
  videoUrl: z.string().optional(),
  durationSeconds: z.number().optional(),
  durationText: z.string().optional(),
  excerpt: z.string().optional(),
  bodyText: z.string().optional(),
  bodyMarkdown: z.string().optional(),
  tags: z.array(z.string()).optional(),
  content: z.object({ text: z.string(), format: z.enum(['text', 'html']), truncated: z.literal(true).optional() }).optional(),
})
const subscription = z.object({
  source: z.string().min(1), flow: z.enum(['F1', 'F2', 'F3', 'F4', 'F5', 'F6']),
  resource: z.string().optional(), enabled: z.boolean(),
  snapshot: z.object({ items: z.array(item), fetchedAt: z.string(), accountKey: z.string().optional() }).optional(),
  lastStatus: z.enum(['ok', 'failed', 'unavailable']).optional(), lastAttempt: z.string().optional(),
})
const spec = defineDomain({ name: 'feed_subscriptions', version: 1, tables: { subscriptions: domainTable(subscription) } })
type RecordValue = z.infer<typeof subscription>
type VisibleSubscription = FeedSubscription & { accountKey?: string }

/** Options for restoring and refreshing subscriptions. */
export interface FeedSubscriptionOptions {
  intervalMs: number
  maxItems: number
  /** Collect under the account key resolved for this attempt, or undefined for a public feed. */
  collect(subscription: FeedSubscription, signal: AbortSignal, accountKey: string | undefined): Promise<FeedReadResult>
  /** undefined identifies a public feed, null identifies an unavailable account. */
  accountKey?(subscription: FeedSubscriptionRequest): Promise<string | null | undefined>
  now(): string
  onResult(value: FeedSubscription): void
  onError(value: FeedSubscription, reason: 'collect' | 'storage'): void
}

function keyOf(value: Pick<FeedSubscription, 'source' | 'flow' | 'resource'>): string {
  return JSON.stringify([value.source, value.flow, value.resource ?? null])
}

function project(value: RecordValue): FeedSubscription {
  const { snapshot, ...fields } = value
  return { ...fields, source: brandString<FeedSourceId>(value.source),
    ...(snapshot && { snapshot: { fetchedAt: snapshot.fetchedAt, items: snapshot.items.map(item => ({
      id: item.id, title: item.title, ...(item.url !== undefined && { url: item.url }),
      ...(item.publishedAt !== undefined && { publishedAt: item.publishedAt }),
      ...(item.summary !== undefined && { summary: item.summary }),
      ...(item.mediaType !== undefined && { mediaType: item.mediaType }),
      ...(item.author !== undefined && { author: item.author }),
      ...(item.sourceName !== undefined && { sourceName: item.sourceName }),
      ...(item.sourceIcon !== undefined && { sourceIcon: item.sourceIcon }),
      ...(item.coverUrl !== undefined && { coverUrl: item.coverUrl }),
      ...(item.images !== undefined && { images: [...item.images] }),
      ...(item.videoUrl !== undefined && { videoUrl: item.videoUrl }),
      ...(item.durationSeconds !== undefined && { durationSeconds: item.durationSeconds }),
      ...(item.durationText !== undefined && { durationText: item.durationText }),
      ...(item.excerpt !== undefined && { excerpt: item.excerpt }),
      ...(item.bodyText !== undefined && { bodyText: item.bodyText }),
      ...(item.bodyMarkdown !== undefined && { bodyMarkdown: item.bodyMarkdown }),
      ...(item.tags !== undefined && { tags: [...item.tags] }),
      ...(item.content !== undefined && { content: {
        text: item.content.text, format: item.content.format, ...(item.content.truncated && { truncated: true as const }),
      } }),
    })) } }),
  }
}

/** Lifecycle and durable operations for feed subscriptions. */
export interface FeedSubscriptionHandle {
  /** @returns Current persisted subscription records. */
  list(): FeedSubscription[]
  /**
   * @param source - Optional source filter before account lookup.
   * @param flow - Optional flow filter before account lookup.
   * @returns Persisted subscriptions with snapshots fenced to the current account identity.
   */
  visible(source?: FeedSourceId, flow?: FeedSubscription['flow']): Promise<VisibleSubscription[]>
  /** Persist a subscription and refresh it when enabled.
   * @param value - Subscription to save.
   * @returns Resolution after the subscription is durable.
   */
  upsert(value: FeedSubscriptionRequest): Promise<void>
  /** Remove a subscription.
   * @param value - Subscription identity.
   * @returns Whether a record was removed.
   */
  remove(value: FeedSubscriptionRequest): Promise<boolean>
  /**
   * Remove collected data while keeping the selected subscriptions.
   * @param source - Disconnected account source.
   * @param flows - Account-bound flows whose snapshots are removed.
   * @returns Resolution after retained snapshots have been erased.
   */
  clearSnapshots(source: FeedSourceId, flows: readonly FeedSubscription['flow'][]): Promise<void>
  /** Refresh one enabled subscription, sharing any in-flight refresh.
   * @param value - Subscription identity.
   * @returns Resolution after the refresh finishes.
   */
  refresh(value: FeedSubscription): Promise<void>
  /** Stop refreshes, await in-flight work, and close storage.
   * @returns Resolution after all owned work has stopped.
   */
  close(): Promise<void>
}

/** Open durable subscriptions and start refreshing enabled records.
 * @param storage - Mounted storage domain facility.
 * @param options - Refresh interval, item bound, collector, and failure reporter.
 * @returns A handle whose close method must be awaited at shutdown.
 */
export async function openFeedSubscriptions(storage: DomainFacility, options: FeedSubscriptionOptions): Promise<FeedSubscriptionHandle> {
  if (!Number.isSafeInteger(options.intervalMs) || options.intervalMs <= 0
    || !Number.isSafeInteger(options.maxItems) || options.maxItems <= 0) {
    throw new Error('Invalid feed subscription refresh configuration')
  }
  const domain = await storage.open(spec)
  const table = domain.table('subscriptions')
  const abort = new AbortController()
  const active = new Map<string, Promise<void>>()
  const generations = new Map<string, number>()
  const controllers = new Map<string, AbortController>()
  const discarding = new Set<string>()
  let queue: Promise<void> = Promise.resolve()
  const writes = new Set<Promise<unknown>>()
  let closed = false
  let closing: Promise<void> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const isClosed = () => closed

  const track = <T>(work: Promise<T>): Promise<T> => {
    writes.add(work)
    void work.then(() => { writes.delete(work) }, () => { writes.delete(work) })
    return work
  }

  const refresh = (value: FeedSubscription): Promise<void> => {
    const key = keyOf(value)
    if (closed) return Promise.reject(new Error('Feed subscriptions are closed'))
    const running = active.get(key)
    if (running) return running
    const stored = table.get(key)
    if (!stored?.enabled) return Promise.resolve()
    const generation = generations.get(key) ?? 0
    const controller = new AbortController()
    const isAborted = () => controller.signal.aborted
    controllers.set(key, controller)
    const work = queue.then(async () => {
      if (isClosed() || isAborted() || generation !== (generations.get(key) ?? 0)) return
      const attempt = options.now()
      let result: FeedReadResult
      let accountKey: string | null | undefined
      try {
        const projected = project(stored)
        if (options.accountKey) accountKey = await options.accountKey(projected)
        if (isClosed() || isAborted() || generation !== (generations.get(key) ?? 0)) return
        result = accountKey === null ? { status: 'unavailable' }
          : await options.collect(projected, AbortSignal.any([abort.signal, controller.signal]), accountKey)
        if (options.accountKey && accountKey !== await options.accountKey(projected)) result = { status: 'unavailable' }
      } catch {
        if (isClosed() || generation !== (generations.get(key) ?? 0)) return
        result = { status: 'failed' }
      }
      if (isClosed() || generation !== (generations.get(key) ?? 0)) return
      let updated: RecordValue
      try {
        updated = await table.update(key, record => record.enabled && !isClosed()
          && generation === (generations.get(key) ?? 0) ? {
            ...record, lastAttempt: attempt, lastStatus: result.status,
            ...(result.status === 'ok' && { snapshot: {
              items: result.items.slice(0, options.maxItems), fetchedAt: result.fetchedAt,
              ...(accountKey !== undefined && accountKey !== null && { accountKey }),
            } }),
          } : record)
        if (isClosed() || generation !== (generations.get(key) ?? 0)) return
      } catch {
        if (!isClosed() && generation === (generations.get(key) ?? 0)) options.onError(project(stored), 'storage')
        return
      }
      if (isClosed() || generation !== (generations.get(key) ?? 0)) return
      const projected = project(updated)
      options.onResult(projected)
      if (result.status !== 'ok') options.onError(projected, 'collect')
    }).finally(() => { active.delete(key); controllers.delete(key) })
    queue = work.catch((error: unknown) => { void error /* The caller receives the callback failure. */ })
    active.set(key, work)
    return work
  }
  const tick = async () => {
    for (const [, record] of table.entries()) {
      if (isClosed()) return
      if (record.enabled) await refresh(project(record))
    }
    if (!isClosed()) timer = setTimeout(() => { void tick() }, options.intervalMs)
  }
  void tick()
  return {
    list: (): FeedSubscription[] => [...table.entries()].map(([, value]) => project(value)),
    async visible(source?: FeedSourceId, flow?: FeedSubscription['flow']): Promise<VisibleSubscription[]> {
      const selected = [...table.entries()].filter(([, value]) =>
        (source === undefined || value.source === source) && (flow === undefined || value.flow === flow))
      return Promise.all(selected.map(async ([key, stored]) => {
        const accountKey = await options.accountKey?.(project(stored))
        const current = table.get(key)
        const { snapshot, ...value } = project(stored)
        return current === stored && accountKey !== null && accountKey === stored.snapshot?.accountKey && snapshot
          ? { ...value, snapshot, ...(accountKey !== undefined && { accountKey }) } : value
      }))
    },
    async upsert(value: FeedSubscriptionRequest): Promise<void> {
      if (closed) throw new Error('Feed subscriptions are closed')
      const key = keyOf(value)
      generations.set(key, (generations.get(key) ?? 0) + 1)
      controllers.get(key)?.abort()
      const previous = table.get(key)
      await track(table.put(key, {
        ...value, snapshot: discarding.has(key) ? undefined : previous?.snapshot,
        lastStatus: previous?.lastStatus, lastAttempt: previous?.lastAttempt,
      }))
      const previousRead = active.get(key)
      if (previousRead) await previousRead
      if (!isClosed() && value.enabled && table.get(key)?.enabled) void refresh(value)
    },
    async remove(value: FeedSubscriptionRequest): Promise<boolean> {
      if (closed) throw new Error('Feed subscriptions are closed')
      const key = keyOf(value)
      generations.set(key, (generations.get(key) ?? 0) + 1)
      controllers.get(key)?.abort()
      return track(table.delete(key))
    },
    async clearSnapshots(source, flows): Promise<void> {
      if (closed) throw new Error('Feed subscriptions are closed')
      const keys = [...table.entries()].filter(([, value]) => value.source === source && flows.includes(value.flow)).map(([key]) => key)
      await Promise.all(keys.map(async (key) => {
        discarding.add(key)
        generations.set(key, (generations.get(key) ?? 0) + 1)
        controllers.get(key)?.abort()
        try {
          await track(table.update(key, ({ snapshot: _snapshot, ...value }) => value))
        } catch (error) {
          if (table.get(key) !== undefined) throw error
        } finally {
          discarding.delete(key)
        }
      }))
    },
    refresh,
    async close(): Promise<void> {
      if (closing) return closing
      closed = true
      abort.abort()
      if (timer) clearTimeout(timer)
      closing = (async () => {
        await Promise.allSettled([...active.values(), ...writes])
        await domain.close()
      })()
      return closing
    },
  }
}
