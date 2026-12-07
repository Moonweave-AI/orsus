/**
 * Thread vocabulary: kinds, lifecycle states, and the stored thread record.
 * Values here are plain JSON data; nothing imports the Host runtime.
 * @module @moonweaveai/cantilune-experimental-resident/src/threads-types
 */

import type { SessionId } from '@moonweaveai/cantilune-session'
import type { ResidentId, TopicKey } from './types.ts'

/** Every thread kind. */
export const THREAD_KINDS = ['main', 'work', 'triage', 'maintenance'] as const

/**
 * Role of a resident thread, fixed by its topic key:
 * - `main`: topic key `main`; one per resident, for direct human conversation; never closes idle.
 * - `triage`: topic key `triage:YYYY-MM-DD`; one per resident and day.
 * - `maintenance`: topic key `maintenance:YYYY-MM-DD`; one per resident and day.
 * - `work`: every other topic key; one per topic key, closed after the idle time and resumed on the same Session.
 */
export type ThreadKind = (typeof THREAD_KINDS)[number]

/** Every thread lifecycle state. */
export const THREAD_STATES = ['open', 'closed'] as const

/** `openThread` returns only `open` threads; a `closed` thread retains its Session for reopening. */
export type ThreadState = (typeof THREAD_STATES)[number]

/** One stored thread, keyed by its Session id in the `resident_thread` table. */
export interface ResidentThreadRecord {
  /** Resident that owns the thread. */
  readonly residentId: ResidentId
  /** Topic key the thread works; it determines {@link kind}. */
  readonly topicKey: TopicKey
  /** Session and Agent id of the thread. */
  readonly sessionId: SessionId
  /** Role of the thread. */
  readonly kind: ThreadKind
  /** Lifecycle state. */
  readonly state: ThreadState
  /** Epoch milliseconds of the last `openThread` call or the last time the thread's Agent became idle. */
  readonly lastActivityAt: number
}
