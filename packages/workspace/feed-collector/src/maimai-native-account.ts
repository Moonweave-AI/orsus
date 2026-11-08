/** Host-only Maimai OTP attempts and credential generations, independent of browser cookies and the issuer broker. */
import { randomBytes, randomUUID } from 'node:crypto'
import { credentialKey, type CredentialProvider, type CredentialRecord } from '@moonweaveai/dsh-credentials'
import { z } from 'zod'
import { FeedAccountError } from './account-errors.ts'
import { maimaiNativeClientSchema, maimaiNativeGrantSchema, maimaiNativeMobile, MaimaiNativeProtocol,
  type MaimaiNativeChallengeAnswer, type MaimaiNativeClient, type MaimaiNativeCollection,
  type MaimaiNativeSendResult } from './maimai-native-protocol.ts'
import type { MaimaiNativeAuthorization, MaimaiNativeAuthorizationState, MaimaiNativeCompletion, MaimaiNativeConnection } from './maimai-native-types.ts'
import { maimaiNativeFirstPage, parseMaimaiNativePage } from './maimai-native-collections.ts'
import type { ParsedFeedItem } from './types.ts'
export type { MaimaiNativeAuthorization, MaimaiNativeAuthorizationState, MaimaiNativeCompletion, MaimaiNativeConnection } from './maimai-native-types.ts'

const key = credentialKey('feed-collector', 'maimai-native')
const revisionSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const storedSchema = z.object({ version: z.literal(1), revision: revisionSchema, deviceId: z.uuid(),
  grant: maimaiNativeGrantSchema.optional() })
type Stored = z.infer<typeof storedSchema>
type Store = Pick<CredentialProvider, 'readRecord' | 'modifyRecord'>

interface Pending {
  mobile: string
  deviceId: string
  previous: string | undefined
  deadline: number
  signal: AbortSignal
  abort: AbortController
  view: MaimaiNativeAuthorization
  challengeToken: string | undefined
  committing: boolean
}

function revision(): string { return randomBytes(32).toString('base64url') }

function storedOf(record: CredentialRecord | undefined): Stored | undefined {
  if (!record) return undefined
  const parsed = record.kind === 'grant' && storedSchema.safeParse(record.payload)
  if (!parsed || !parsed.success) throw new FeedAccountError('storage')
  return parsed.data
}

/** Own one Maimai native grant. All network operations are bounded; reconnect preserves the previous grant until the new OTP succeeds. */
export class MaimaiNativeAccount {
  private readonly protocol: MaimaiNativeProtocol
  private pending: Pending | undefined
  private beginning: AbortController | undefined
  private busy = false
  private disconnecting = false
  private readEpoch = new AbortController()

  constructor(private readonly store: Store, private readonly lifetime: AbortSignal, client: MaimaiNativeClient,
    private readonly requestTimeoutMs: number, private readonly attemptTimeoutMs: number, fetcher: typeof fetch) {
    const parsed = maimaiNativeClientSchema.safeParse(client)
    if (!parsed.success || !Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs <= 0
      || !Number.isSafeInteger(attemptTimeoutMs) || attemptTimeoutMs <= 0) {
      throw new FeedAccountError('invalid-input')
    }
    this.protocol = new MaimaiNativeProtocol(parsed.data, fetcher)
  }

  /** Read an owner-safe connection view.
   * @returns Current display name, or undefined when disconnected or the credential read was invalidated.
   */
  async connection(): Promise<MaimaiNativeConnection | undefined> {
    const epoch = this.readEpoch.signal
    if (this.readCancelled(epoch)) return undefined
    const stored = await this.stored()
    return !this.readCancelled(epoch) && stored?.grant ? { account: stored.grant.account } : undefined
  }

  /** Resolve the current grant generation for account-scoped collected data.
   * @returns Opaque revision, or null when disconnected or the credential read was invalidated.
   */
  async accountKey(): Promise<string | null> {
    const epoch = this.readEpoch.signal
    if (this.readCancelled(epoch)) return null
    const stored = await this.stored()
    return !this.readCancelled(epoch) && stored?.grant ? stored.revision : null
  }

  /** Start an explicitly requested OTP delivery attempt. Calling this method may send an SMS; it is never invoked by feed refresh.
   * @param countryCode - Phone calling code without `+`.
   * @param phone - Owner-entered national phone number.
   * @param reconnect - Allow replacement of an existing account after a successful OTP.
   * @returns Expiring owner-safe OTP/challenge view. Provider failures preserve existing credentials; storage failures report
   * untrusted local state.
   */
  async begin(countryCode: string, phone: string, reconnect = false): Promise<MaimaiNativeAuthorization> {
    const mobile = maimaiNativeMobile(countryCode, phone)
    if (this.busy || this.disconnecting || this.beginning) throw new FeedAccountError('busy')
    const abort = new AbortController()
    this.beginning = abort
    try {
      const stored = await this.stored()
      if (stored?.grant && !reconnect) throw new FeedAccountError('already-connected')
      this.clear()
      const deadline = Date.now() + this.attemptTimeoutMs
      const signal = AbortSignal.any([this.lifetime, abort.signal, AbortSignal.timeout(this.attemptTimeoutMs)])
      const pending: Pending = { mobile, deviceId: stored?.deviceId ?? randomUUID(), previous: stored?.revision, deadline,
        signal, abort, challengeToken: undefined, committing: false,
        view: { state: `maimai.${revision()}` as MaimaiNativeAuthorizationState, expiresAt: new Date(deadline).toISOString(), status: 'challenge' } }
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
   * @param answer - Image text or the provider widget's validation result.
   * @returns Updated delivery/challenge view; transaction tokens remain private.
   */
  async answerChallenge(state: string, answer: MaimaiNativeChallengeAnswer): Promise<MaimaiNativeAuthorization> {
    const pending = this.attempt(state)
    if (this.busy || this.disconnecting || this.beginning) throw new FeedAccountError('busy')
    if (pending.view.status !== 'challenge' || !pending.view.challenge) throw new FeedAccountError('invalid-input')
    this.busy = true
    try {
      const reply = await this.protocol.send(pending.mobile, pending.deviceId, this.timed(pending.signal),
        { view: pending.view.challenge, answer, ...(pending.challengeToken && { token: pending.challengeToken }) })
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
  async finish(state: string, code: string): Promise<MaimaiNativeCompletion> {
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
      const saved = await this.modify(current => new Promise((resolve) => {
        if (pending.signal.aborted || this.disconnecting || Date.now() >= pending.deadline
          || storedOf(current)?.revision !== pending.previous) {
          resolve(undefined)
          return
        }
        resolve({ kind: 'grant', payload: { version: 1, revision: nextRevision, deviceId: pending.deviceId, grant: reply.grant } })
      }))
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

  /** Read one exact native collection using the local OTP grant.
   * @param collection - Publisher collection method.
   * @param parameters - Collection parser's pagination inputs.
   * @param signal - Caller cancellation.
   * @param expectedKey - Previously authorized account generation.
   * @returns Provider JSON for the owning parser, or null after replacement/disconnection. This method alone does not register a feed.
   */
  async read(collection: MaimaiNativeCollection, parameters: Readonly<Record<string, string>>, signal: AbortSignal,
    expectedKey?: string): Promise<Readonly<Record<string, unknown>> | null> {
    const epoch = this.readEpoch.signal
    if (this.readCancelled(epoch)) return null
    const stored = await this.stored()
    if (this.readCancelled(epoch) || !stored?.grant || expectedKey !== undefined && stored.revision !== expectedKey) return null
    const abort = this.timed(AbortSignal.any([signal, epoch]))
    try {
      const reply = await this.protocol.read(collection, parameters, stored.grant, stored.deviceId, abort)
      if (stored.revision !== await this.accountKey()) return null
      abort.throwIfAborted()
      return reply
    } catch (error) {
      if (epoch.aborted || this.disconnecting) return null
      throw error
    }
  }

  /** Collect one native page using the exact account generation selected by the Feed controller.
   * @param collection - Native Recommendation, Following, seeker recommendation or subscription collection.
   * @param signal - Caller cancellation.
   * @param expectedKey - Account generation authorized for this refresh.
   * @param maxItems - Existing Feed item bound.
   * @returns Parsed native cards, or null after account replacement/disconnection. Empty or unsupported native pages reject explicitly.
   */
  async collect(collection: MaimaiNativeCollection, signal: AbortSignal, expectedKey: string,
    maxItems: number): Promise<ParsedFeedItem[] | null> {
    if (collection === 'job-subscriptions') {
      const active = await this.subscriptionActive(signal, expectedKey)
      if (active === null) return null
      if (!active) throw new FeedAccountError('unavailable')
    }
    const reply = await this.read(collection, maimaiNativeFirstPage(collection, maxItems), signal, expectedKey)
    if (reply === null) return null
    const items = parseMaimaiNativePage(collection, reply, maxItems)
    if (collection === 'job-subscriptions') {
      const active = await this.subscriptionActive(signal, expectedKey)
      if (active === null) return null
      if (!active) throw new FeedAccountError('unavailable')
    }
    return items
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
      const saved = await this.modify(current => new Promise((resolve) => {
        resolve({ kind: 'grant', payload: {
          version: 1, revision: revision(), deviceId: storedOf(current)?.deviceId ?? randomUUID() } })
      }))
      return !storedOf(saved)?.grant
    } finally { this.disconnecting = false }
  }

  private async stored(): Promise<Stored | undefined> {
    try { return storedOf(await this.store.readRecord(key)) }
    catch (error) { void error; throw new FeedAccountError('storage') }
  }
  private async subscriptionActive(signal: AbortSignal, expectedKey: string): Promise<boolean | null> {
    const epoch = this.readEpoch.signal
    if (this.readCancelled(epoch)) return null
    const stored = await this.stored()
    if (this.readCancelled(epoch) || !stored?.grant || stored.revision !== expectedKey) return null
    const abort = this.timed(AbortSignal.any([signal, epoch]))
    try {
      const active = await this.protocol.hasJobSubscription(stored.grant, stored.deviceId, abort)
      if (expectedKey !== await this.accountKey()) return null
      abort.throwIfAborted()
      return active
    } catch (error) {
      if (epoch.aborted || this.disconnecting) return null
      throw error
    }
  }
  private async modify(update: (current: CredentialRecord | undefined) =>
  Promise<CredentialRecord | undefined>): Promise<CredentialRecord | undefined> {
    try { return await this.store.modifyRecord(key, update) }
    catch (error) { void error; throw new FeedAccountError('storage') }
  }
  private timed(signal: AbortSignal): AbortSignal { return AbortSignal.any([signal, this.lifetime,
    AbortSignal.timeout(this.requestTimeoutMs)]) }
  private attempt(state: string): Pending {
    const pending = this.pending
    if (!pending || pending.view.state !== state || pending.signal.aborted || Date.now() >= pending.deadline) {
      throw new FeedAccountError('expired')
    }
    return pending
  }
  private setSendResult(pending: Pending, result: MaimaiNativeSendResult): void {
    pending.challengeToken = result.kind === 'challenge' ? result.challengeToken : undefined
    pending.view = { state: pending.view.state, expiresAt: pending.view.expiresAt,
      ...(result.kind === 'sent' ? { status: 'otp-sent' } : { status: 'challenge', challenge: result.challenge }) }
  }
  private clear(): void { this.pending?.abort.abort(); this.pending = undefined }
  private grantCurrent(epoch: AbortSignal): boolean { return !epoch.aborted && !this.disconnecting }
  private readCancelled(epoch: AbortSignal): boolean { return !this.grantCurrent(epoch) || this.lifetime.aborted }
  private cancelReads(): void { this.readEpoch.abort(); this.readEpoch = new AbortController() }
}
