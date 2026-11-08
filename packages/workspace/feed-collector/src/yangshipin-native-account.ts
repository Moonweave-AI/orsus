/** Host-only Yangshipin OTP attempts and credential generations, independent of browser cookies and the issuer broker. */
import { randomBytes, randomUUID } from 'node:crypto'
import { credentialKey, type CredentialProvider, type CredentialRecord } from '@moonweaveai/dsh-credentials'
import { z } from 'zod'
import { FeedAccountError } from './account-errors.ts'
import { yangshipinNativeClientSchema, yangshipinNativeGrantSchema, yangshipinNativeMobile, YangshipinNativeProtocol,
  type YangshipinNativeClient,
  type YangshipinNativeSendResult } from './yangshipin-native-protocol.ts'
import type { YangshipinNativeChallengeAnswer, YangshipinNativeAuthorization, YangshipinNativeAuthorizationState, YangshipinNativeCompletion, YangshipinNativeConnection } from './yangshipin-native-types.ts'
import { parseYangshipinNativePage } from './yangshipin-native-collections.ts'
import type { ParsedFeedItem } from './types.ts'
export type { YangshipinNativeAuthorization, YangshipinNativeAuthorizationState, YangshipinNativeCompletion, YangshipinNativeConnection } from './yangshipin-native-types.ts'

const key = credentialKey('feed-collector', 'yangshipin-native')
const revisionSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const storedSchema = z.object({ version: z.literal(1), revision: revisionSchema, deviceId: z.uuid(),
  grant: yangshipinNativeGrantSchema.optional() })
type Stored = z.infer<typeof storedSchema>
type Store = Pick<CredentialProvider, 'readRecord' | 'modifyRecord'>

interface Pending {
  mobile: string
  deviceId: string
  previous: string | undefined
  deadline: number
  signal: AbortSignal
  abort: AbortController
  view: YangshipinNativeAuthorization
  committing: boolean
}

function revision(): string { return randomBytes(32).toString('base64url') }

function storedOf(record: CredentialRecord | undefined): Stored | undefined {
  if (!record) return undefined
  const parsed = record.kind === 'grant' && storedSchema.safeParse(record.payload)
  if (!parsed || !parsed.success) throw new FeedAccountError('storage')
  return parsed.data
}

/**
 * Own one Yangshipin native grant. All network operations are bounded; reconnect preserves the previous grant until the new OTP
 * succeeds.
 */
export class YangshipinNativeAccount {
  private readonly protocol: YangshipinNativeProtocol
  private pending: Pending | undefined
  private beginning: AbortController | undefined
  private busy = false
  private disconnecting = false
  private readEpoch = new AbortController()

  constructor(private readonly store: Store, private readonly lifetime: AbortSignal, client: YangshipinNativeClient,
    private readonly requestTimeoutMs: number, private readonly attemptTimeoutMs: number, fetcher: typeof fetch) {
    const parsed = yangshipinNativeClientSchema.safeParse(client)
    if (!parsed.success || !Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs <= 0
      || !Number.isSafeInteger(attemptTimeoutMs) || attemptTimeoutMs <= 0) {
      throw new FeedAccountError('invalid-input')
    }
    this.protocol = new YangshipinNativeProtocol(parsed.data, fetcher)
  }

  /** Read an owner-safe connection view.
   * @returns Current display name, or undefined after disconnection or service disposal.
   */
  async connection(): Promise<YangshipinNativeConnection | undefined> {
    const epoch = this.readEpoch.signal
    if (!this.readActive(epoch)) return undefined
    const stored = await this.stored()
    return this.readActive(epoch) && stored?.grant
      ? { account: stored.grant.account } : undefined
  }

  /** Resolve the current grant generation for account-scoped collected data.
   * @returns Opaque revision, or null after disconnection or service disposal.
   */
  async accountKey(): Promise<string | null> {
    const epoch = this.readEpoch.signal
    if (!this.readActive(epoch)) return null
    const stored = await this.stored()
    return this.readActive(epoch) && stored?.grant ? stored.revision : null
  }

  /** Start an explicitly requested OTP delivery attempt. Calling this method may send an SMS; it is never invoked by feed refresh.
   * @param countryCode - Phone calling code without `+`.
   * @param phone - Owner-entered national phone number.
   * @param reconnect - Allow replacement of an existing account after a successful OTP.
   * @returns Expiring owner-safe OTP/challenge view. Provider failures preserve existing credentials; storage failures report
   * untrusted local state.
   */
  async begin(countryCode: string, phone: string, reconnect = false): Promise<YangshipinNativeAuthorization> {
    const mobile = yangshipinNativeMobile(countryCode, phone)
    if (this.busy || this.disconnecting || this.beginning) throw new FeedAccountError('busy')
    const abort = new AbortController()
    this.beginning = abort
    try {
      const stored = await this.stored()
      if (stored?.grant && !reconnect) throw new FeedAccountError('already-connected')
      this.clear()
      const deadline = Date.now() + this.attemptTimeoutMs
      const signal = AbortSignal.any([this.lifetime, abort.signal, AbortSignal.timeout(this.attemptTimeoutMs)])
      const pending: Pending = { mobile, deviceId: stored?.deviceId ?? randomUUID(), previous: stored?.revision,
        deadline, signal, abort, committing: false,
        view: { state: `yangshipin.${revision()}` as YangshipinNativeAuthorizationState, expiresAt: new Date(deadline).toISOString(),
          status: 'challenge' } }
      const reply = await this.protocol.send(mobile, pending.deviceId, this.timed(signal))
      signal.throwIfAborted()
      this.setSendResult(pending, reply)
      this.pending = pending
      return structuredClone(pending.view)
    } finally {
      if (this.beginning === abort) this.beginning = undefined
    }
  }

  /** Resubmit a provider challenge completed by the owner.
   * @param state - Active local attempt.
   * @param answer - Official Tencent widget's ticket and random string.
   * @returns Updated delivery/challenge view; transaction tokens remain private.
   */
  async answerChallenge(state: string, answer: YangshipinNativeChallengeAnswer): Promise<YangshipinNativeAuthorization> {
    const pending = this.attempt(state)
    if (this.busy || this.disconnecting || this.beginning) throw new FeedAccountError('busy')
    if (pending.view.status !== 'challenge' || !pending.view.challenge) throw new FeedAccountError('invalid-input')
    this.busy = true
    try {
      const reply = await this.protocol.send(pending.mobile, pending.deviceId, this.timed(pending.signal),
        answer)
      pending.signal.throwIfAborted()
      this.setSendResult(pending, reply)
      return structuredClone(pending.view)
    } finally { this.busy = false }
  }

  /** Verify an owner-entered OTP and atomically replace the private grant.
   * @param state - Active attempt returned by begin.
   * @param code - Numeric SMS code; it is neither persisted nor logged.
   * @returns Connection or first-party registration/verification requirement. A denied code leaves the current grant intact.
   * Cancellation after a completed credential write settles as connected; a storage failure requires rereading connection state
   * before retrying.
   */
  async finish(state: string, code: string): Promise<YangshipinNativeCompletion> {
    const pending = this.attempt(state)
    if (this.busy || this.disconnecting || this.beginning) throw new FeedAccountError('busy')
    if (pending.view.status !== 'otp-sent') throw new FeedAccountError('invalid-input')
    this.busy = true
    try {
      const reply = await this.protocol.verify(pending.mobile, code, pending.deviceId, this.timed(pending.signal))
      pending.signal.throwIfAborted()
      if (reply.kind !== 'granted') {
        this.clear()
        return reply
      }
      const nextRevision = revision()
      pending.committing = true
      const saved = await this.modify((current) => {
        if (pending.signal.aborted || this.disconnecting || Date.now() >= pending.deadline
          || storedOf(current)?.revision !== pending.previous) return Promise.resolve(undefined)
        return Promise.resolve<CredentialRecord>({ kind: 'grant',
          payload: { version: 1, revision: nextRevision, deviceId: pending.deviceId, grant: reply.grant } })
      })
      if (storedOf(saved)?.revision !== nextRevision) throw new FeedAccountError('expired')
      const epoch = this.readEpoch.signal
      const current = await this.stored()
      if (!this.grantCurrent(epoch) || current?.revision !== nextRevision) throw new FeedAccountError('expired')
      this.cancelReads()
      this.clear()
      return { kind: 'connected', connection: { account: reply.grant.account } }
    } finally { pending.committing = false; this.busy = false }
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

  /** Collect the current native following page with exact actor and grant-generation checks.
   * @param signal - Caller cancellation.
   * @param expectedKey - Account generation authorized for this refresh.
   * @param maxItems - Existing Feed item bound.
   * @returns Supported native video summaries, or null after account replacement/disconnection. Unsupported templates and roster-
   * only pages fail explicitly.
   */
  async collect(signal: AbortSignal, expectedKey: string, maxItems: number): Promise<ParsedFeedItem[] | null> {
    if (!Number.isSafeInteger(maxItems) || maxItems <= 0) throw new FeedAccountError('invalid-input')
    const epoch = this.readEpoch.signal
    if (!this.readActive(epoch, signal)) return null
    const stored = await this.stored()
    if (!this.readActive(epoch, signal) || !stored?.grant || stored.revision !== expectedKey) return null
    const abort = this.timed(AbortSignal.any([signal, epoch]))
    try {
      const reply = await this.protocol.following(stored.grant, stored.deviceId, abort)
      if (expectedKey !== await this.accountKey()) return null
      abort.throwIfAborted()
      return parseYangshipinNativePage(reply, maxItems)
    } catch (error) {
      if (epoch.aborted) return null
      throw error
    }
  }

  /** Cancel pending work and erase the private grant locally; no speculative provider revocation endpoint is called.
   * @returns Whether the saved local grant is absent. Storage failures reject without claiming disconnection.
   */
  async disconnect(): Promise<boolean> {
    if (this.disconnecting) throw new FeedAccountError('busy')
    this.disconnecting = true
    this.beginning?.abort()
    this.clear()
    this.cancelReads()
    try {
      const saved = await this.modify(current => Promise.resolve({ kind: 'grant', payload: {
        version: 1, revision: revision(), deviceId: storedOf(current)?.deviceId ?? randomUUID() } }))
      return !storedOf(saved)?.grant
    } finally { this.disconnecting = false }
  }

  private async stored(): Promise<Stored | undefined> {
    try { return storedOf(await this.store.readRecord(key)) }
    catch (error) { void error; throw new FeedAccountError('storage') }
  }
  private async modify(
    update: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined> {
    try { return await this.store.modifyRecord(key, update) }
    catch (error) { void error; throw new FeedAccountError('storage') }
  }
  private timed(signal: AbortSignal): AbortSignal {
    return AbortSignal.any([signal, this.lifetime, AbortSignal.timeout(this.requestTimeoutMs)])
  }
  private grantCurrent(epoch: AbortSignal): boolean { return !epoch.aborted && !this.disconnecting }
  private readActive(epoch: AbortSignal, signal?: AbortSignal): boolean {
    return this.grantCurrent(epoch) && !this.lifetime.aborted && !signal?.aborted
  }
  private attempt(state: string): Pending {
    const pending = this.pending
    if (!pending || pending.view.state !== state || pending.signal.aborted || Date.now() >= pending.deadline) {
      throw new FeedAccountError('expired')
    }
    return pending
  }
  private setSendResult(pending: Pending, result: YangshipinNativeSendResult): void {
    pending.view = { state: pending.view.state, expiresAt: pending.view.expiresAt,
      ...(result.kind === 'sent' ? { status: 'otp-sent' } : { status: 'challenge', challenge: result.challenge }) }
  }
  private clear(): void { this.pending?.abort.abort(); this.pending = undefined }
  private cancelReads(): void { this.readEpoch.abort(); this.readEpoch = new AbortController() }
}
