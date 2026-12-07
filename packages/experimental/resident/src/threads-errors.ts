/**
 * Typed failures of resident threads.
 * @module @moonweaveai/cantilune-experimental-resident/src/threads-errors
 */

import { ResidentError } from './errors.ts'

/** The topic key names no valid thread. Nothing was written; correct the key and call again. */
export class ThreadTopicInvalid extends ResidentError {
  readonly code = 'topic-invalid'

  /**
   * @param topicKey - the rejected topic key.
   * @param reason - what the key violates.
   */
  constructor(readonly topicKey: string, readonly reason: string) {
    super(`Topic key '${topicKey}' is invalid: ${reason}.`)
  }
}

/** Daily triage threads are available only to the restricted Duty worker. */
export class ResidentTriageOwned extends ResidentError {
  readonly code = 'triage-owned'

  /** @param topicKey - daily triage topic named in an ordinary open request. */
  constructor(readonly topicKey: string) {
    super(`Resident triage thread '${topicKey}' opens only through Duty.`)
  }
}

/** One inconsistency in the stored `resident_thread` records. */
export interface ThreadStoreIssue {
  /**
   * `key-mismatch`: the storage key differs from the record's `sessionId`.
   * `unknown-resident`: the record names a resident that is not stored.
   * `kind-mismatch`: the record's kind differs from the kind its topic key names, or the topic key is invalid.
   * `duplicate-topic`: another record has the same resident and topic key.
   * `main-closed`: a `main` thread is stored as closed.
   */
  readonly kind: 'key-mismatch' | 'unknown-resident' | 'kind-mismatch' | 'duplicate-topic' | 'main-closed'
  /** Storage key of the record. */
  readonly key: string
  /** Resident id the record carries. */
  readonly residentId: string
  /** Topic key the record carries. */
  readonly topicKey: string
}

/**
 * Stored thread records are inconsistent, so the resident registry did not
 * start. The stored data is unchanged; repair or remove the listed records,
 * then start the plugin again.
 */
export class ThreadStoreInvalid extends ResidentError {
  readonly code = 'thread-store-invalid'

  /** @param issues - every inconsistency, ordered by resident id, topic key, storage key, and kind. */
  constructor(readonly issues: readonly ThreadStoreIssue[]) {
    super(
      `Stored resident threads are inconsistent (${issues.length} issue${issues.length === 1 ? '' : 's'}): `
      + issues.map(issue => `${issue.kind} for '${issue.key}' (resident '${issue.residentId}', topic '${issue.topicKey}')`).join('; ')
      + '. The registry did not start.',
    )
  }
}
