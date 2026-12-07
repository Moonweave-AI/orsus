/**
 * Load-time check of the stored `resident_thread` records.
 * @module @moonweaveai/cantilune-experimental-resident/src/threads-integrity
 */

import type { SessionId } from '@moonweaveai/cantilune-session'
import type { KvTable } from '@moonweaveai/cantilune-storage-domain'
import type { ResidentRecord } from './schema.ts'
import type { ResidentId } from './types.ts'
import type { ResidentThreadRecord } from './threads-types.ts'
import type { ThreadStoreIssue } from './threads-errors.ts'
import { classifyTopicKey } from './threads-schema.ts'

/**
 * Find every stored thread record that breaks a thread invariant: a key other
 * than its Session id, an unknown resident, a kind its topic key does not name,
 * a second record for one resident and topic key, or a closed `main`
 * thread. Reads only.
 * @param residents - lookup by resident id.
 * @param threads - thread rows keyed by Session id.
 * @returns the issues ordered by resident id, topic key, storage key, and kind; empty when consistent.
 */
export function findThreadStoreIssues(
  residents: Pick<KvTable<ResidentId, ResidentRecord>, 'get'>,
  threads: Pick<KvTable<SessionId, ResidentThreadRecord>, 'entries'>,
): ThreadStoreIssue[] {
  const issues: ThreadStoreIssue[] = []
  const threadKeys = new Set<string>()
  for (const [key, record] of threads.entries()) {
    const at = { key, residentId: record.residentId, topicKey: record.topicKey }
    if (key !== record.sessionId) issues.push({ kind: 'key-mismatch', ...at })
    if (residents.get(record.residentId) === undefined) issues.push({ kind: 'unknown-resident', ...at })
    const topic = classifyTopicKey(record.topicKey)
    if (!topic.valid || topic.kind !== record.kind) issues.push({ kind: 'kind-mismatch', ...at })
    if (record.kind === 'main' && record.state === 'closed') issues.push({ kind: 'main-closed', ...at })
    const threadKey = JSON.stringify([record.residentId, record.topicKey])
    if (threadKeys.has(threadKey)) issues.push({ kind: 'duplicate-topic', ...at })
    threadKeys.add(threadKey)
  }
  return issues.sort((a, b) =>
    compareText(a.residentId, b.residentId) || compareText(a.topicKey, b.topicKey)
    || compareText(a.key, b.key) || compareText(a.kind, b.kind))
}

/** Locale-independent ordering for stable issue reports. */
function compareText(a: string, b: string): number {
  if (a < b) return -1
  return a > b ? 1 : 0
}
