/** Read-only view of the owner's saved subscriptions for resident duty sources. */
import type { FeedSubscription } from './types.ts'

/** Subscription identity a resident duty source asks for. */
export interface DutySubscriptionRef {
  /** Catalog source id. */
  readonly source: string
  /** Flow `F1` to `F6`. */
  readonly flow: string
  /** Selected resource; omitted for sources without one. */
  readonly resource?: string | undefined
}

/** One retained item in the form a resident duty source consumes. All text comes from the publisher. */
export interface DutySubscriptionItem {
  /** Publisher-assigned item id. */
  readonly id: string
  /** Item URL, or `<source>#<id>` when the publisher gave none. */
  readonly url: string
  /** Headline. */
  readonly title: string
  /** Summary or excerpt. */
  readonly summary?: string | undefined
  /** Publication time in Unix epoch milliseconds; the snapshot time when the publisher gave none. */
  readonly publishedAt: number
  /** Outlet display name. */
  readonly outlet?: string | undefined
}

/** Reads saved subscriptions and their latest snapshots. */
export interface DutySubscriptionReader {
  /**
   * Check that the owner holds an enabled subscription.
   * @param ref - subscription identity.
   * @returns true only when an enabled saved subscription matches `ref`.
   */
  owns(ref: DutySubscriptionRef): Promise<boolean>
  /**
   * Read the items of the subscription's latest successful snapshot.
   * @param ref - subscription identity.
   * @returns the retained items; empty when no snapshot exists or the owner does not hold the subscription.
   */
  read(ref: DutySubscriptionRef): Promise<readonly DutySubscriptionItem[]>
}

/** Subscription listing a reader needs; `FeedSubscriptionHandle.visible` provides it. */
export interface DutySubscriptionSource {
  /**
   * @returns saved subscriptions with snapshots fenced to the current account identity.
   */
  visible(): Promise<readonly FeedSubscription[]>
}

function matches(subscription: FeedSubscription, ref: DutySubscriptionRef): boolean {
  return subscription.enabled && subscription.source === ref.source
    && subscription.flow === ref.flow && (subscription.resource ?? null) === (ref.resource ?? null)
}

function instant(value: string | undefined, fallback: number): number {
  const parsed = value === undefined ? Number.NaN : Date.parse(value)
  return Number.isNaN(parsed) ? fallback : parsed
}

/**
 * Build the reader a resident duty source uses over the owner's saved subscriptions.
 * @param source - listing of saved subscriptions.
 * @returns a reader whose items are untrusted publisher content.
 */
export function createDutySubscriptionReader(source: DutySubscriptionSource): DutySubscriptionReader {
  const find = async (ref: DutySubscriptionRef) => (await source.visible()).find(subscription => matches(subscription, ref))
  return {
    async owns(ref) {
      return (await find(ref)) !== undefined
    },
    async read(ref) {
      const subscription = await find(ref)
      const snapshot = subscription?.snapshot
      if (snapshot === undefined) return []
      const fetchedAt = instant(snapshot.fetchedAt, 0)
      return snapshot.items.map(item => ({
        id: item.id,
        url: item.url ?? `${ref.source}#${item.id}`,
        title: item.title,
        summary: item.summary ?? item.excerpt,
        publishedAt: instant(item.publishedAt, fetchedAt),
        outlet: item.sourceName,
      }))
    },
  }
}
