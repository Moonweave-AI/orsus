/** BeReal native login attempts, atomic grant generations and account-scoped refresh reads. */
import { randomBytes, randomUUID } from 'node:crypto'
import { brandString } from '@moonweaveai/dsh-brand'
import { credentialKey, type CredentialProvider, type CredentialRecord } from '@moonweaveai/dsh-credentials'
import { z } from 'zod'
import { FeedAccountError } from './account-errors.ts'
import type { BeRealNativeAuthorization, BeRealNativeAuthorizationState, BeRealNativeCompletion, BeRealNativeConnection } from './bereal-native-types.ts'
import { beRealNativeGrantSchema, BeRealNativeProtocol } from './platform-batches/wave7/bereal-native-protocol.ts'
import type { BeRealNativeRpcTransport } from './platform-batches/wave7/bereal-native-rpc.ts'
import type { ParsedFeedItem } from './types.ts'

const key = credentialKey('feed-collector', 'bereal-native')
const storedSchema = z.object({ version: z.literal(1), revision: z.string().regex(/^[A-Za-z0-9_-]{43}$/u), deviceId: z.uuid().optional(),
  grant: beRealNativeGrantSchema.optional() })
type Stored = z.infer<typeof storedSchema>
type Store = Pick<CredentialProvider, 'readRecord' | 'modifyRecord'>

interface Pending {
  readonly phone: string
  readonly deviceId: string
  readonly previous: string | undefined
  readonly deadline: number
  readonly signal: AbortSignal
  readonly abort: AbortController
  view: BeRealNativeAuthorization
  requestId: string | undefined
}

function revision(): string { return randomBytes(32).toString('base64url') }
function storedOf(record: CredentialRecord | undefined): Stored | undefined {
  if (!record) return undefined
  const value = record.kind === 'grant' && storedSchema.safeParse(record.payload)
  if (!value || !value.success || value.data.deviceId && value.data.grant && value.data.deviceId !== value.data.grant.deviceId) {
    throw new FeedAccountError('storage')
  }
  if (value.data.deviceId !== undefined || value.data.grant === undefined) return value.data
  return { ...value.data, deviceId: value.data.grant.deviceId }
}

/** Own one native BeReal grant. Preparing a challenge sends no SMS; replacing an account requires successful owner verification. */
export class BeRealNativeAccount {
  private readonly protocol: BeRealNativeProtocol
  private pending: Pending | undefined
  private beginning: AbortController | undefined
  private busy = false
  private committing = false
  private disconnecting = false
  private readEpoch = new AbortController()
  private refreshing: { revision: string; promise: Promise<Stored> } | undefined

  /** @param store - Host credential storage with serialized record modification.
   * @param lifetime - Plugin disposal cancellation.
   * @param requestTimeoutMs - Validated per-request deadline.
   * @param attemptTimeoutMs - Validated owner challenge and SMS attempt lifetime.
   * @param maxResponseBytes - Existing Feed response-size limit.
   * @param fetcher - Bounded Host transport for the fixed provider endpoints.
   * @param rpcTransport - Optional unary carrier; omitted uses the installed process dispatcher.
   */
  constructor(private readonly store: Store, private readonly lifetime: AbortSignal, private readonly requestTimeoutMs: number,
    private readonly attemptTimeoutMs: number, maxResponseBytes: number, fetcher: typeof fetch, rpcTransport?: BeRealNativeRpcTransport) {
    if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs <= 0
      || !Number.isSafeInteger(attemptTimeoutMs) || attemptTimeoutMs <= 0) {
      throw new FeedAccountError('invalid-input')
    }
    this.protocol = new BeRealNativeProtocol(fetcher, maxResponseBytes, rpcTransport)
  }

  /** Read the current owner-safe connection.
   * @returns Confirmed username or undefined while disconnected or a replacement commit is unresolved.
   */
  async connection(): Promise<BeRealNativeConnection | undefined> {
    if (this.isCommitting()) return undefined
    const epoch = this.readEpoch.signal
    const stored = await this.stored()
    return !this.cancelled(epoch) && !this.disconnecting && !this.isCommitting() && stored?.grant
      ? { account: stored.grant.account } : undefined
  }

  /** Resolve the current account generation used to fence retained snapshots.
   * @returns Opaque generation or null while disconnected or a replacement commit is unresolved.
   */
  async accountKey(): Promise<string | null> {
    if (this.isCommitting()) return null
    const epoch = this.readEpoch.signal
    const stored = await this.stored()
    return !this.cancelled(epoch) && !this.disconnecting && !this.isCommitting() && stored?.grant ? stored.revision : null
  }

  /** Prepare the owned browser SDK without delivering a code.
   * @param phone - Owner-entered E.164 phone number.
   * @param reconnect - Allow replacing an existing grant only after successful SMS verification.
   * @returns Expiring local attempt and fixed consumer SDK configuration. Failures leave the existing grant intact.
   */
  async begin(phone: string, reconnect = false): Promise<BeRealNativeAuthorization> {
    if (!/^\+[1-9]\d{7,14}$/u.test(phone)) throw new FeedAccountError('invalid-input')
    if (this.busy || this.disconnecting || this.beginning) throw new FeedAccountError('busy')
    this.lifetime.throwIfAborted()
    const abort = new AbortController()
    this.beginning = abort
    try {
      const stored = await this.installation()
      if (stored.grant && !reconnect) throw new FeedAccountError('already-connected')
      this.clear()
      const deadline = Date.now() + this.attemptTimeoutMs
      const signal = AbortSignal.any([this.lifetime, abort.signal, AbortSignal.timeout(this.attemptTimeoutMs)])
      const deviceId = stored.deviceId
      const challenge = this.protocol.prepare(this.timed(signal))
      signal.throwIfAborted()
      const view: BeRealNativeAuthorization = { state: brandString<BeRealNativeAuthorizationState>(`bereal.${revision()}`),
        expiresAt: new Date(deadline).toISOString(), status: 'challenge', challenge }
      this.pending = { phone, deviceId, previous: stored.revision, deadline, signal, abort, view, requestId: undefined }
      return structuredClone(view)
    } finally { if (this.beginning === abort) this.beginning = undefined }
  }

  /** Deliver one SMS after the owner explicitly submits the active browser SDK proof.
   * @param state - Local attempt returned by begin.
   * @param token - Browser dispatch identifier, retained only for this request.
   * @returns OTP-sent view. Concurrent or duplicate completions never send a second code.
   */
  async completeChallenge(state: string, token: string): Promise<BeRealNativeAuthorization> {
    const pending = this.attempt(state)
    if (this.busy || this.disconnecting || this.beginning) throw new FeedAccountError('busy')
    if (pending.view.status !== 'challenge' || pending.requestId) throw new FeedAccountError('invalid-input')
    this.busy = true
    try {
      pending.requestId = await this.protocol.send(pending.phone, pending.deviceId, token, this.timed(pending.signal))
      pending.signal.throwIfAborted()
      pending.view = { state: pending.view.state, expiresAt: pending.view.expiresAt, status: 'otp-sent' }
      return structuredClone(pending.view)
    } catch (error) {
      // Delivery can be unknown after transport failure; the same challenge must never automatically send again.
      this.clear()
      throw error
    } finally { this.busy = false }
  }

  /** Verify a code and atomically commit the provider-confirmed existing account.
   * @param state - Active local attempt.
   * @param code - Owner-entered SMS code; never persisted or logged.
   * @returns Connection or a first-party registration/verification requirement. Cancellation before commit preserves the previous grant;
   * a completed credential write settles as connected.
   */
  async finish(state: string, code: string): Promise<BeRealNativeCompletion> {
    const pending = this.attempt(state)
    if (this.busy || this.disconnecting || this.beginning) throw new FeedAccountError('busy')
    if (pending.view.status !== 'otp-sent' || !pending.requestId) throw new FeedAccountError('invalid-input')
    this.busy = true
    try {
      const reply = await this.protocol.verify(pending.requestId, code, pending.phone, pending.deviceId, this.timed(pending.signal))
      pending.signal.throwIfAborted()
      if (reply.kind !== 'granted') { this.clear(); return reply }
      const nextRevision = revision()
      this.committing = true
      this.cancelReads()
      const saved = await this.modify((current) => {
        if (pending.signal.aborted || this.disconnecting || Date.now() >= pending.deadline
          || storedOf(current)?.revision !== pending.previous) return Promise.resolve(undefined)
        return Promise.resolve({ kind: 'grant', payload: { version: 1, revision: nextRevision, deviceId: pending.deviceId, grant: reply.grant } })
      })
      const committed = await this.stored()
      if (storedOf(saved)?.revision !== nextRevision || committed?.revision !== nextRevision
        || committed.grant?.accountId !== reply.grant.accountId) throw new FeedAccountError('expired')
      this.cancelReads()
      this.clear()
      return { kind: 'connected', connection: { account: reply.grant.account } }
    } finally { this.committing = false; this.busy = false }
  }

  /** Cancel an uncommitted attempt while keeping any connected account.
   * @param state - Exact local attempt.
   * @returns True only when that pending attempt was cancelled; false during commit or for stale state.
   */
  cancelAttempt(state: string): boolean {
    const pending = this.pending
    if (!pending || pending.view.state !== state || this.isCommitting()) return false
    this.clear()
    return true
  }

  /** Read current native posts under the account generation selected by the controller.
   * @param flow - Native Friends updates or a selected friend's current updates.
   * @param resource - @username for F5; omitted for F2.
   * @param signal - Caller cancellation.
   * @param expectedKey - Account generation authorized for this refresh.
   * @param maxItems - Existing Feed result bound.
   * @returns Native posts or null after disconnection/replacement. Expired tokens refresh atomically;
   * failed refresh leaves the previous grant intact.
   */
  async collect(flow: 'F2' | 'F5', resource: string | undefined, signal: AbortSignal, expectedKey: string, maxItems: number): Promise<ParsedFeedItem[] | null> {
    if (this.isCommitting()) return null
    const epoch = this.readEpoch.signal
    const initial = await this.stored()
    if (this.cancelled(epoch) || this.disconnecting || this.isCommitting()
      || !initial?.grant || initial.revision !== expectedKey) return null
    try {
      const stored = Date.parse(initial.grant.expiresAt) - 60_000 <= Date.now() ? await this.refresh(initial, epoch) : initial
      signal.throwIfAborted()
      const activeKey = await this.accountKey()
      if (this.cancelled(epoch) || !stored.grant || stored.revision !== activeKey) return null
      const items = await this.protocol.collect(stored.grant, flow, resource, maxItems, this.timed(AbortSignal.any([signal, epoch])))
      const finalKey = await this.accountKey()
      if (this.cancelled(epoch) || this.isCommitting() || stored.revision !== finalKey) return null
      this.lifetime.throwIfAborted()
      signal.throwIfAborted()
      return items
    } catch (error) {
      if (this.cancelled(epoch)) return null
      throw error
    }
  }

  /** Cancel pending reads and attempts and erase the local grant without guessing a provider revocation method.
   * @returns Whether no saved grant remains; storage failures reject without claiming success.
   */
  async disconnect(): Promise<boolean> {
    if (this.disconnecting) throw new FeedAccountError('busy')
    this.disconnecting = true
    this.beginning?.abort()
    this.clear()
    this.cancelReads()
    try {
      const saved = await this.modify(current => Promise.resolve({ kind: 'grant', payload: { version: 1, revision: revision(),
        deviceId: storedOf(current)?.deviceId ?? randomUUID() } }))
      return !storedOf(saved)?.grant
    } finally { this.disconnecting = false }
  }

  private async refresh(stored: Stored, epoch: AbortSignal): Promise<Stored> {
    if (this.refreshing?.revision === stored.revision) return this.refreshing.promise
    const task = { revision: stored.revision, promise: this.refreshGrant(stored, epoch) }
    this.refreshing = task
    try { return await task.promise }
    finally { if (this.refreshing === task) this.refreshing = undefined }
  }

  private async refreshGrant(stored: Stored, epoch: AbortSignal): Promise<Stored> {
    if (!stored.grant) throw new FeedAccountError('reconnect-required')
    const signal = this.timed(epoch)
    const next = await this.protocol.refresh(stored.grant, signal)
    signal.throwIfAborted()
    const saved = storedOf(await this.modify((current) => {
      const active = storedOf(current)
      if (signal.aborted || this.disconnecting || active?.revision !== stored.revision
        || active.grant?.refreshToken !== stored.grant?.refreshToken) return Promise.resolve(undefined)
      return Promise.resolve({ kind: 'grant', payload: { ...active, grant: next } })
    }))
    if (!saved?.grant || saved.revision !== stored.revision) throw new FeedAccountError('expired')
    return saved
  }

  private async stored(): Promise<Stored | undefined> {
    try { return storedOf(await this.store.readRecord(key)) }
    catch (error) { void error; throw new FeedAccountError('storage') }
  }
  private async installation(): Promise<Stored & { deviceId: string }> {
    const existing = await this.stored()
    if (existing?.deviceId) return { ...existing, deviceId: existing.deviceId }
    const saved = storedOf(await this.modify((current) => {
      const active = storedOf(current)
      if (active?.deviceId) return Promise.resolve(current)
      return Promise.resolve({ kind: 'grant', payload: active ? { ...active, deviceId: randomUUID() }
        : { version: 1, revision: revision(), deviceId: randomUUID() } })
    }))
    if (!saved?.deviceId) throw new FeedAccountError('storage')
    return { ...saved, deviceId: saved.deviceId }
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
  private cancelled(epoch: AbortSignal): boolean { return epoch.aborted }
  private isCommitting(): boolean { return this.committing }
  private attempt(state: string): Pending {
    const pending = this.pending
    if (!pending || pending.view.state !== state || pending.signal.aborted || Date.now() >= pending.deadline) throw new FeedAccountError('expired')
    return pending
  }
  private clear(): void { this.pending?.abort.abort(); this.pending = undefined }
  private cancelReads(): void { this.readEpoch.abort(); this.readEpoch = new AbortController() }
}
