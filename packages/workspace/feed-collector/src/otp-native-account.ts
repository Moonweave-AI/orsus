/** SMS one-time-password attempt lifecycle shared by the native mobile accounts. */
import { randomUUID } from 'node:crypto'
import type { CredentialRecord } from '@moonweaveai/dsh-credentials'
import { FeedAccountError } from './account-errors.ts'
import {
  nativeRevision, NativeGrantAccount, type NativeAttempt, type NativeGrantSource,
} from './native-grant-account.ts'

/** Stored OTP grant generation bound to a stable device identifier. */
export interface OtpStoredGrant {
  revision: string
  deviceId: string
  grant?: { account: string } | undefined
}

/** Attempt fields the shared OTP lifecycle creates. */
export interface OtpAttemptBase {
  readonly mobile: string
  readonly deviceId: string
  readonly previous: string | undefined
  readonly deadline: number
  readonly signal: AbortSignal
  readonly abort: AbortController
  committing: boolean
}

/** A pending attempt whose view reports the delivery or challenge step. */
export type OtpAttempt<Challenge> = NativeAttempt & OtpAttemptBase & {
  view: { readonly state: string; readonly expiresAt: string; readonly status: string; readonly challenge?: Challenge }
}

/** Provider settlement of a delivered code: a grant to store, or a rejection returned to the owner unchanged. */
export type OtpVerification<Grant, Rejected> = { grant: Grant } | { rejected: Rejected }

/** One native account connected through an owner-entered SMS code. */
export abstract class OtpNativeAccount<
  Challenge, SendResult, Rejected, Stored extends OtpStoredGrant, Pending extends OtpAttempt<Challenge>,
> extends NativeGrantAccount<Stored, Pending> {
  private beginning: AbortController | undefined
  private busy = false
  private readonly attemptTimeoutMs: number

  constructor(source: NativeGrantSource<Stored>, lifetime: AbortSignal,
    timeouts: { requestTimeoutMs: number; attemptTimeoutMs: number }) {
    super(source, lifetime, timeouts.requestTimeoutMs)
    this.attemptTimeoutMs = timeouts.attemptTimeoutMs
  }

  /** Read an owner-safe connection view.
   * @returns Current display name, or undefined after disconnection, a replaced read, or service disposal.
   */
  async connection(): Promise<{ account: string } | undefined> {
    const epoch = this.readEpoch.signal
    if (!this.readActive(epoch)) return undefined
    const stored = await this.stored()
    return this.readActive(epoch) && stored?.grant ? { account: stored.grant.account } : undefined
  }

  /** Resolve the current grant generation for account-scoped collected data.
   * @returns Opaque revision, or null after disconnection, a replaced read, or service disposal.
   */
  async accountKey(): Promise<string | null> {
    const epoch = this.readEpoch.signal
    if (!this.readActive(epoch)) return null
    const stored = await this.stored()
    return this.readActive(epoch) && stored?.grant ? stored.revision : null
  }

  /** Cancel an uncommitted OTP attempt while retaining the connected account.
   * @param state - Exact local attempt returned by begin.
   * @returns True only when the matching attempt was cancelled. False means stale state or a credential commit that must settle first.
   */
  cancelAttempt(state: string): boolean {
    const pending = this.pending
    if (!pending || pending.view.state !== state || pending.committing) return false
    this.clear()
    return true
  }

  /** Verify an owner-entered OTP and atomically replace the private grant.
   * @param state - Active attempt returned by begin.
   * @param code - Numeric SMS code; it is neither persisted nor logged.
   * @returns Connection or first-party registration/verification requirement. A denied code leaves the current grant intact.
   * Cancellation after a completed credential write settles as connected; a storage failure requires rereading connection state
   * before retrying. A grant replaces the stored record only if the generation the attempt started from is still stored.
   */
  async finish(state: string, code: string): Promise<Rejected | { kind: 'connected'; connection: { account: string } }> {
    const pending = this.idleAttempt(state)
    if (pending.view.status !== 'otp-sent') throw new FeedAccountError('invalid-input')
    this.busy = true
    try {
      const reply = await this.verifyCode(pending, code, this.timed(pending.signal))
      pending.signal.throwIfAborted()
      if ('rejected' in reply) {
        this.clear()
        return reply.rejected
      }
      const nextRevision = nativeRevision()
      pending.committing = true
      const saved = await this.modify(current => new Promise<CredentialRecord | undefined>((resolve) => {
        if (pending.signal.aborted || this.disconnecting || Date.now() >= pending.deadline
          || this.parseRecord(current)?.revision !== pending.previous) {
          resolve(undefined)
          return
        }
        resolve({ kind: 'grant', payload: { version: 1, revision: nextRevision, deviceId: pending.deviceId, grant: reply.grant } })
      }))
      if (this.parseRecord(saved)?.revision !== nextRevision) throw new FeedAccountError('expired')
      const epoch = this.readEpoch.signal
      const current = await this.stored()
      if (!this.grantCurrent(epoch) || current?.revision !== nextRevision) throw new FeedAccountError('expired')
      this.cancelReads()
      this.clear()
      return { kind: 'connected', connection: { account: reply.grant.account } }
    } finally { pending.committing = false; this.busy = false }
  }

  /** Cancel pending work and erase the private grant locally; no speculative provider revocation endpoint is called.
   * @returns Whether the saved local grant is absent. Storage failures reject without claiming disconnection.
   */
  async disconnect(): Promise<boolean> {
    if (this.disconnecting) throw new FeedAccountError('busy')
    this.beginning?.abort()
    return this.eraseGrant(current => ({
      version: 1, revision: nativeRevision(), deviceId: this.parseRecord(current)?.deviceId ?? randomUUID(),
    }))
  }

  /** Apply a delivery or challenge reply to the attempt's view. */
  protected abstract setSendResult(pending: Pending, result: SendResult): void

  /** Ask the provider to settle the delivered code. */
  protected abstract verifyCode(
    pending: Pending, code: string, signal: AbortSignal,
  ): Promise<OtpVerification<{ account: string }, Rejected>>

  /** Create an attempt, request delivery, and publish it only after the provider replies. */
  protected async startAttempt(
    mobile: string, reconnect: boolean, create: (attempt: OtpAttemptBase) => Pending,
    send: (pending: Pending, signal: AbortSignal) => Promise<SendResult>,
  ): Promise<Pending['view']> {
    if (this.busy || this.disconnecting || this.beginning) throw new FeedAccountError('busy')
    const abort = new AbortController()
    this.beginning = abort
    try {
      const stored = await this.stored()
      if (stored?.grant && !reconnect) throw new FeedAccountError('already-connected')
      this.clear()
      const deadline = Date.now() + this.attemptTimeoutMs
      const signal = AbortSignal.any([this.lifetime, abort.signal, AbortSignal.timeout(this.attemptTimeoutMs)])
      const pending = create({ mobile, deviceId: stored?.deviceId ?? randomUUID(), previous: stored?.revision, deadline,
        signal, abort, committing: false })
      const reply = await send(pending, this.timed(signal))
      signal.throwIfAborted()
      this.setSendResult(pending, reply)
      this.pending = pending
      return structuredClone(pending.view)
    } finally {
      if (this.beginning === abort) this.beginning = undefined
    }
  }

  /** Resend after the owner completed the attempt's current challenge. */
  protected async resendAttempt(
    state: string, send: (pending: Pending, challenge: Challenge, signal: AbortSignal) => Promise<SendResult>,
  ): Promise<Pending['view']> {
    const pending = this.idleAttempt(state)
    if (pending.view.status !== 'challenge' || !pending.view.challenge) throw new FeedAccountError('invalid-input')
    this.busy = true
    try {
      const reply = await send(pending, pending.view.challenge, this.timed(pending.signal))
      pending.signal.throwIfAborted()
      this.setSendResult(pending, reply)
      return structuredClone(pending.view)
    } finally { this.busy = false }
  }

  /** Whether a read started in this epoch may still publish its result. */
  protected readActive(epoch: AbortSignal, signal?: AbortSignal): boolean {
    return this.grantCurrent(epoch) && !this.lifetime.aborted && !signal?.aborted
  }

  private idleAttempt(state: string): Pending {
    const pending = this.attempt(state)
    if (this.busy || this.disconnecting || this.beginning) throw new FeedAccountError('busy')
    return pending
  }

  private grantCurrent(epoch: AbortSignal): boolean { return !epoch.aborted && !this.disconnecting }
}
