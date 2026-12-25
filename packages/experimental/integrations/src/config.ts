/**
 * Configuration of the integrations plugin. The three values that members change on the Plugins settings page are
 * volatile, so a change applies without a restart; the rest are deployment limits.
 * @module @moonweaveai/orsus-experimental-integrations/config
 */

import type { Volatile } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'

/** Smallest interval between two questions for changes, in seconds. */
export const MIN_POLL_SECONDS = 30
/** Largest interval between two questions for changes, in seconds. */
export const MAX_POLL_SECONDS = 86_400
/** Smallest and largest number of days a receipt is kept. */
export const RECEIPT_DAYS_RANGE = { min: 1, max: 3650 } as const

/** Deployment limits of the plugin. */
export interface Limits {
  /** Deadline of one request to a connected server, in milliseconds. */
  readonly requestTimeoutMs: number
  /** Largest answer of a server in bytes. */
  readonly maxBodyBytes: number
  /** Most repeats of a read that a server asked to slow down. */
  readonly maxRetries: number
  /** Longest wait before a repeat, in milliseconds. */
  readonly maxWaitMs: number
  /** Most items one list operation returns. */
  readonly maxItems: number
  /** Most receipts kept. */
  readonly receiptCount: number
  /** Days a delivered change is remembered for de-duplication. */
  readonly deliveryDays: number
  /** Most remembered changes. */
  readonly deliveryCount: number
  /** Largest accepted delivery in bytes. */
  readonly maxDeliveryBytes: number
  /** Most events accepted in one webhook delivery. */
  readonly maxEventsPerDelivery: number
  /** Most offers of one change to a failing listener. */
  readonly deliveryAttempts: number
  /** Seconds before the second offer of a change. */
  readonly retrySeconds: number
  /** Longest pause after repeated failures, in seconds. */
  readonly maxBackoffSeconds: number
  /** Milliseconds after start before stored changes are offered. */
  readonly startDelayMs: number
  /** Milliseconds a started sign-in stays valid. */
  readonly signInTtlMs: number
  /** A token that ends within this many milliseconds is renewed before use. */
  readonly refreshBeforeMs: number
  /** Most operations one `connector_find` answer lists. */
  readonly findOperations: number
  /** Most characters of an operation result shown to the model. */
  readonly resultChars: number
  /** Most characters of content a person is asked to approve; a longer call is refused. */
  readonly approvalChars: number
}

/** Resolved configuration. */
export interface Config extends Limits {
  /** Refuse apps whose calls can produce a bill. */
  readonly freeOnly: Volatile<boolean>
  /** Seconds between two questions for changes. */
  readonly pollSeconds: Volatile<number>
  /** Days a receipt is kept. */
  readonly receiptDays: Volatile<number>
}

const count = (fallback: number, min: number, max: number) => z.number().step(1).min(min).max(max).default(fallback)

/** Schema of {@link Config}. */
export const Config = z.object({
  freeOnly: z.boolean().default(true).volatile(),
  pollSeconds: count(300, MIN_POLL_SECONDS, MAX_POLL_SECONDS).volatile(),
  receiptDays: count(90, RECEIPT_DAYS_RANGE.min, RECEIPT_DAYS_RANGE.max).volatile(),
  requestTimeoutMs: count(30_000, 1_000, 600_000),
  maxBodyBytes: count(5_000_000, 1_024, 100_000_000),
  maxRetries: count(2, 0, 10),
  maxWaitMs: count(20_000, 0, 600_000),
  maxItems: count(100, 1, 1_000),
  receiptCount: count(5_000, 1, 1_000_000),
  deliveryDays: count(14, 1, 365),
  deliveryCount: count(5_000, 1, 1_000_000),
  maxDeliveryBytes: count(1_000_000, 1_024, 20_000_000),
  maxEventsPerDelivery: count(100, 1, 10_000),
  deliveryAttempts: count(8, 1, 100),
  retrySeconds: count(30, 1, 3_600),
  maxBackoffSeconds: count(3_600, 1, 86_400),
  startDelayMs: count(2_000, 0, 600_000),
  signInTtlMs: count(600_000, 30_000, 3_600_000),
  refreshBeforeMs: count(60_000, 0, 3_600_000),
  findOperations: count(12, 1, 50),
  resultChars: count(20_000, 500, 500_000),
  approvalChars: count(20_000, 500, 200_000),
})
