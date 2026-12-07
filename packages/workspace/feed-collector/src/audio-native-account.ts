/** Verified-actor attempt and collection lifecycle shared by the native audio accounts. */
import type { CredentialRecord } from '@moonweaveai/cantilune-credentials'
import { FeedAccountError } from './account-errors.ts'
import {
  nativeRevision, NativeGrantAccount, type NativeAttempt, type NativeGrantSource,
} from './native-grant-account.ts'
import type { ParsedFeedItem } from './types.ts'

/** Stored audio grant generation with the display identity verified for it. */
export interface AudioStoredGrant<Connection, Grant> {
  revision: string
  grant?: Grant | undefined
  account?: Connection | undefined
}

/** Attempt fields the shared audio lifecycle creates. */
export interface AudioAttemptBase {
  readonly previous: string | undefined
  readonly deadline: number
  readonly abort: AbortController
  readonly signal: AbortSignal
  committing: boolean
}

/** One native audio account whose attempt commits a verified actor atomically. */
export abstract class AudioNativeAccount<
  Connection, Grant, Stored extends AudioStoredGrant<Connection, Grant>, Pending extends NativeAttempt & AudioAttemptBase,
> extends NativeGrantAccount<Stored, Pending> {
  private beginning = false
  private finishing = false
  private readonly attemptTimeoutMs: number

  constructor(source: NativeGrantSource<Stored>, lifetime: AbortSignal,
    timeouts: { requestTimeoutMs: number; attemptTimeoutMs: number }, maxResponseBytes: number) {
    if (![timeouts.requestTimeoutMs, timeouts.attemptTimeoutMs, maxResponseBytes]
      .every(value => Number.isSafeInteger(value) && value > 0)) throw new FeedAccountError('invalid-input')
    super(source, lifetime, timeouts.requestTimeoutMs)
    this.attemptTimeoutMs = timeouts.attemptTimeoutMs
  }

  /** Read the verified display identity without exposing credentials.
   * @returns Safe connection or undefined while disconnected.
   */
  async connection(): Promise<Connection | undefined> {
    const epoch = this.readEpoch.signal, stored = await this.stored()
    return !epoch.aborted && !this.lifetime.aborted && !this.disconnecting && !this.pending?.committing ? stored?.account : undefined
  }

  /** Resolve the generation used to isolate collected items and scheduled refresh.
   * @returns Opaque generation, or null without a grant.
   */
  async accountKey(): Promise<string | null> {
    const epoch = this.readEpoch.signal, stored = await this.stored()
    return !epoch.aborted && !this.lifetime.aborted && !this.disconnecting && !this.pending?.committing && stored?.grant
      ? stored.revision : null
  }

  /** Cancel only the matching uncommitted attempt.
   * @param state - Exact local attempt identifier.
   * @returns Whether the matching attempt was cancelled. A credential write must settle before cancellation.
   */
  cancelAttempt(state: Pending['view']['state']): boolean {
    if (!this.pending || this.pending.view.state !== state || this.pending.committing) return false
    this.clear()
    return true
  }

  /** Replace any pending attempt with the one `create` builds from the stored generation. */
  protected async beginAttempt(
    reconnect: boolean, create: (stored: Stored | undefined, attempt: AudioAttemptBase) => Pending,
  ): Promise<Pending['view']> {
    if (this.beginning || this.finishing || this.disconnecting) throw new FeedAccountError('busy')
    this.beginning = true
    try {
      const stored = await this.stored()
      if (stored?.grant && !reconnect) throw new FeedAccountError('already-connected')
      this.lifetime.throwIfAborted()
      this.clear()
      const abort = new AbortController(), deadline = Date.now() + this.attemptTimeoutMs
      const pending = create(stored, { previous: stored?.revision, deadline, abort, committing: false,
        signal: AbortSignal.any([abort.signal, this.lifetime, AbortSignal.timeout(this.attemptTimeoutMs)]) })
      this.pending = pending
      return structuredClone(pending.view)
    } finally { this.beginning = false }
  }

  /** Return the live attempt when no other transition is running. */
  protected idleAttempt(state: string): Pending {
    const pending = this.attempt(state)
    if (this.finishing || this.disconnecting || this.beginning) throw new FeedAccountError('busy')
    return pending
  }

  /** Verify an attempt and commit its grant only if the generation it started from is still stored. */
  protected async commitAttempt<Verified extends { account: Connection }>(
    pending: Pending, verify: (signal: AbortSignal) => Promise<Verified>,
    payload: (verified: Verified, revision: string) => unknown,
  ): Promise<Connection> {
    this.finishing = true
    try {
      const verified = await verify(this.timed(pending.signal))
      pending.signal.throwIfAborted()
      const nextRevision = nativeRevision()
      pending.committing = true
      this.cancelReads()
      const saved = await this.modifySync((current) => {
        if (pending.signal.aborted || this.disconnecting || Date.now() >= pending.deadline
          || this.parseRecord(current)?.revision !== pending.previous) return undefined
        return { kind: 'grant', payload: payload(verified, nextRevision) }
      })
      if (this.parseRecord(saved)?.revision !== nextRevision || (await this.stored())?.revision !== nextRevision
        || this.isDisconnecting()) throw new FeedAccountError('expired')
      return verified.account
    } finally { pending.committing = false; this.finishing = false; if (this.pending === pending) this.clear() }
  }

  /** Run one read against the expected generation, returning null once that generation is replaced or disconnected. */
  protected async readGrant(
    signal: AbortSignal, expectedKey: string,
    read: (stored: Stored, grant: Grant, abort: AbortSignal, epoch: AbortSignal) => Promise<readonly ParsedFeedItem[] | null>,
  ): Promise<readonly ParsedFeedItem[] | null> {
    const epoch = this.readEpoch.signal, stored = await this.stored()
    if (!stored?.grant || epoch.aborted || this.disconnecting || this.pending?.committing || stored.revision !== expectedKey) return null
    const abort = this.timed(AbortSignal.any([signal, epoch]))
    try {
      const items = await read(stored, stored.grant, abort, epoch)
      if (items === null || await this.accountKey() !== expectedKey) return null
      abort.throwIfAborted()
      return items
    } catch (error) {
      if (this.readCancelled(epoch)) return null
      throw error
    }
  }

  /** Reject a concurrent transition, then replace the grant with the grantless payload. */
  protected async disconnectGrant(payload: (current: CredentialRecord | undefined) => unknown): Promise<boolean> {
    if (this.disconnecting || this.beginning) throw new FeedAccountError('busy')
    return this.eraseGrant(payload)
  }

  /** Apply a synchronous record update under the provider's serialized modification. */
  protected modifySync(
    update: (current: CredentialRecord | undefined) => CredentialRecord | undefined,
  ): Promise<CredentialRecord | undefined> {
    return this.modify(current => Promise.resolve(update(current)))
  }

  protected readCancelled(epoch: AbortSignal): boolean { return epoch.aborted || this.disconnecting }
  private isDisconnecting(): boolean { return this.disconnecting }
}
