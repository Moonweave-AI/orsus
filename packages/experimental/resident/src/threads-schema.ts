/**
 * Stored form of resident threads: the record schema of the `resident_thread`
 * table and the mapping from topic key to thread kind.
 * @module @moonweaveai/cantilune-experimental-resident/src/threads-schema
 */

import { z } from 'zod'
import { SessionId } from '@moonweaveai/cantilune-session'
import { ThreadTopicInvalid } from './threads-errors.ts'
import { THREAD_KINDS, THREAD_STATES } from './threads-types.ts'
import type { ResidentThreadRecord, ThreadKind } from './threads-types.ts'
import { ResidentId, TopicKey } from './types.ts'

/** Topic key of the main thread. */
export const MAIN_TOPIC_KEY: TopicKey = TopicKey('main')

const DAILY_PREFIXES = ['triage', 'maintenance'] as const
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/** Result of {@link classifyTopicKey}. */
export type TopicKeyClass =
  | { readonly valid: true; readonly kind: ThreadKind }
  | { readonly valid: false; readonly reason: string }

/**
 * Determine the thread kind a topic key names.
 * @param topicKey - topic key passed to `openThread` or read from storage.
 * @returns `main` for `main`, `triage` or `maintenance` for `triage:YYYY-MM-DD` and
 *   `maintenance:YYYY-MM-DD`, otherwise `work`; invalid when the key is empty or has a daily prefix
 *   without a calendar day.
 */
export function classifyTopicKey(topicKey: TopicKey): TopicKeyClass {
  if (topicKey.length === 0) return { valid: false, reason: 'it is empty' }
  if (topicKey === MAIN_TOPIC_KEY) return { valid: true, kind: 'main' }
  for (const prefix of DAILY_PREFIXES) {
    if (!topicKey.startsWith(`${prefix}:`)) continue
    if (!isCalendarDay(topicKey.slice(prefix.length + 1))) {
      return { valid: false, reason: `a ${prefix} topic key is '${prefix}:YYYY-MM-DD' with a calendar day` }
    }
    return { valid: true, kind: prefix }
  }
  return { valid: true, kind: 'work' }
}

/**
 * Determine the thread kind a topic key names, as {@link classifyTopicKey} does.
 * @param topicKey - topic key passed to `openThread`.
 * @returns the kind.
 * @throws ThreadTopicInvalid when the key names no valid thread.
 */
export function threadKindOf(topicKey: TopicKey): ThreadKind {
  const result = classifyTopicKey(topicKey)
  if (!result.valid) throw new ThreadTopicInvalid(topicKey, result.reason)
  return result.kind
}

/** Whether `day` is `YYYY-MM-DD` naming a day that exists in the proleptic Gregorian calendar. */
function isCalendarDay(day: string): boolean {
  const match = DAY_RE.exec(day)
  if (match === null) return false
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const utc = new Date(Date.UTC(year, month - 1, date))
  return utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === date
}

/** Stored thread record; the table key is its `sessionId`. */
export const residentThreadRecordSchema: z.ZodType<ResidentThreadRecord> = z.object({
  residentId: z.string().min(1).transform(value => ResidentId(value)),
  topicKey: z.string().min(1).transform(value => TopicKey(value)),
  sessionId: z.string().min(1).transform(value => SessionId(value)),
  kind: z.enum(THREAD_KINDS),
  state: z.enum(THREAD_STATES),
  lastActivityAt: z.number().int().nonnegative(),
})
