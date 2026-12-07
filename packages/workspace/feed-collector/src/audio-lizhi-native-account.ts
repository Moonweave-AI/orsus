/** Owner-local Lizhi FM issued grant and explicitly requested password-login lifecycle. */
import { randomUUID } from 'node:crypto'
import { credentialKey, type CredentialRecord } from '@moonweaveai/cantilune-credentials'
import { z } from 'zod'
import { lizhiNativeGrantSchema, LizhiNativeProtocol } from './audio-lizhi-native-protocol.ts'
import type { LizhiNativeAuthorization, LizhiNativeAuthorizationState, LizhiNativeConnection } from './audio-lizhi-native-types.ts'
import { AudioNativeAccount, type AudioAttemptBase } from './audio-native-account.ts'
import { nativeRevision, parseStoredGrant, type NativeGrantRecords } from './native-grant-account.ts'
import type { ParsedFeedItem } from './types.ts'

const key = credentialKey('feed-collector', 'lizhi-native')
const storedSchema = z.object({ version: z.literal(1), revision: z.string().regex(/^[A-Za-z0-9_-]{43}$/), deviceId: z.uuid(),
  grant: lizhiNativeGrantSchema.optional(), account: z.object({ actor: z.string(), account: z.string() }).optional() })
type Stored = z.infer<typeof storedSchema>
type Grant = z.infer<typeof lizhiNativeGrantSchema>
interface Pending extends AudioAttemptBase {
  deviceId: string
  view: LizhiNativeAuthorization
}
function storedOf(record: CredentialRecord | undefined): Stored | undefined {
  return parseStoredGrant(record, storedSchema, value => Boolean(value.grant) === Boolean(value.account)
    && (!value.grant || value.grant.uid === value.account?.actor))
}

/** One native account. Passwords remain transient arguments of an explicitly requested login attempt. */
export class LizhiNativeAccount extends AudioNativeAccount<LizhiNativeConnection, Grant, Stored, Pending> {
  private readonly protocol: LizhiNativeProtocol

  constructor(records: NativeGrantRecords, lifetime: AbortSignal, requestTimeoutMs: number,
    attemptTimeoutMs: number, maxResponseBytes: number, fetcher: typeof fetch) {
    super({ records, key, parse: storedOf }, lifetime, { requestTimeoutMs, attemptTimeoutMs }, maxResponseBytes)
    this.protocol = new LizhiNativeProtocol(fetcher, maxResponseBytes)
  }

  /** Create an explicitly requested password-login attempt without contacting the provider.
   * @param reconnect - Permit replacement after a newly verified login.
   * @returns Expiring local attempt for the owner's password form.
   */
  async begin(reconnect = false): Promise<LizhiNativeAuthorization> {
    return this.beginAttempt(reconnect, (stored, attempt) => ({ ...attempt,
      deviceId: stored?.deviceId ?? randomUUID(),
      view: { state: `lizhi.${nativeRevision()}` as LizhiNativeAuthorizationState,
        expiresAt: new Date(attempt.deadline).toISOString() } }))
  }

  /** Use the ordinary native password login and atomically commit its verified issued grant.
   * @param state - Local attempt created for this owner action.
   * @param phone - Native normalized phone; the Host uses lizhiNativeMobile for user form fields.
   * @param password - Transient password submitted by the owner; neither it nor its digest is stored.
   * @returns Verified account. Failed authentication, rejected private access and cancellation retain the previous grant.
   */
  async finish(state: LizhiNativeAuthorizationState, phone: string, password: string): Promise<LizhiNativeConnection> {
    const pending = this.idleAttempt(state)
    return this.commitAttempt(pending, signal => this.protocol.authenticate(phone, password, pending.deviceId, signal),
      (verified, revision) => ({ version: 1, revision, deviceId: pending.deviceId, ...verified }))
  }

  /** Read the complete native current page of subscribed voice updates.
   * @param signal - Caller cancellation.
   * @param expectedKey - Caller-selected credential generation.
   * @returns Native records or null after grant replacement/disconnection; application errors reject without empty-feed success.
   */
  async collect(signal: AbortSignal, expectedKey: string): Promise<readonly ParsedFeedItem[] | null> {
    return this.readGrant(signal, expectedKey, (stored, grant, abort) => this.protocol.firstPage(grant, stored.deviceId, abort))
  }

  /** Cancel pending work and erase the local grant without contacting a speculative revocation endpoint.
   * @returns Whether the native grant is absent; a failed durable write rejects.
   */
  async disconnect(): Promise<boolean> {
    return this.disconnectGrant(current => ({
      version: 1, revision: nativeRevision(), deviceId: storedOf(current)?.deviceId ?? randomUUID(),
    }))
  }
}
