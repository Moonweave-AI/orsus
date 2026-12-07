/** Host-only Maimai OTP attempts and credential generations, independent of browser cookies and the issuer broker. */
import { credentialKey, type CredentialRecord } from '@moonweaveai/cantilune-credentials'
import { z } from 'zod'
import { FeedAccountError } from './account-errors.ts'
import { maimaiNativeClientSchema, maimaiNativeGrantSchema, maimaiNativeMobile, MaimaiNativeProtocol,
  type MaimaiNativeChallengeAnswer, type MaimaiNativeClient, type MaimaiNativeCollection,
  type MaimaiNativeSendResult } from './maimai-native-protocol.ts'
import type { MaimaiNativeAuthorization, MaimaiNativeAuthorizationState } from './maimai-native-types.ts'
import { maimaiNativeFirstPage, parseMaimaiNativePage } from './maimai-native-collections.ts'
import { nativeRevision, parseStoredGrant, type NativeGrantRecords } from './native-grant-account.ts'
import { OtpNativeAccount, parseOtpClient, type OtpAttemptBase } from './otp-native-account.ts'
import type { ParsedFeedItem } from './types.ts'
export type { MaimaiNativeAuthorization, MaimaiNativeAuthorizationState, MaimaiNativeCompletion, MaimaiNativeConnection } from './maimai-native-types.ts'

const key = credentialKey('feed-collector', 'maimai-native')
const revisionSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const storedSchema = z.object({ version: z.literal(1), revision: revisionSchema, deviceId: z.uuid(),
  grant: maimaiNativeGrantSchema.optional() })
type Stored = z.infer<typeof storedSchema>

interface Pending extends OtpAttemptBase {
  view: MaimaiNativeAuthorization
  challengeToken: string | undefined
}

function storedOf(record: CredentialRecord | undefined): Stored | undefined {
  return parseStoredGrant(record, storedSchema)
}

/** Own one Maimai native grant. All network operations are bounded; reconnect preserves the previous grant until the new OTP succeeds. */
export class MaimaiNativeAccount extends OtpNativeAccount<
  NonNullable<MaimaiNativeAuthorization['challenge']>, MaimaiNativeSendResult, Stored, Pending
> {
  protected readonly protocol: MaimaiNativeProtocol

  constructor(records: NativeGrantRecords, lifetime: AbortSignal, client: MaimaiNativeClient,
    requestTimeoutMs: number, attemptTimeoutMs: number, fetcher: typeof fetch) {
    const parsed = parseOtpClient(maimaiNativeClientSchema, client, requestTimeoutMs, attemptTimeoutMs)
    super({ records, key, parse: storedOf }, lifetime, { requestTimeoutMs, attemptTimeoutMs })
    this.protocol = new MaimaiNativeProtocol(parsed, fetcher)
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
    return this.startAttempt(mobile, reconnect, attempt => ({ ...attempt,
      challengeToken: undefined,
      view: { state: `maimai.${nativeRevision()}` as MaimaiNativeAuthorizationState,
        expiresAt: new Date(attempt.deadline).toISOString(), status: 'challenge' } }),
    (pending, signal) => this.protocol.send(mobile, pending.deviceId, signal))
  }

  /** Resubmit a provider challenge completed by the owner.
   * @param state - Active local attempt.
   * @param answer - Image text or the provider widget's validation result.
   * @returns Updated delivery/challenge view; transaction tokens remain private.
   */
  async answerChallenge(state: string, answer: MaimaiNativeChallengeAnswer): Promise<MaimaiNativeAuthorization> {
    return this.resendAttempt(state, (pending, challenge, signal) => this.protocol.send(pending.mobile, pending.deviceId, signal,
      { view: challenge, answer, ...(pending.challengeToken && { token: pending.challengeToken }) }))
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
    return this.readStoredGrant({ signal, expectedKey, superseded: epoch => this.superseded(epoch) },
      (grant, deviceId, abort) => this.protocol.read(collection, parameters, grant, deviceId, abort), reply => reply)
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

  private async subscriptionActive(signal: AbortSignal, expectedKey: string): Promise<boolean | null> {
    return this.readStoredGrant({ signal, expectedKey, superseded: epoch => this.superseded(epoch) },
      (grant, deviceId, abort) => this.protocol.hasJobSubscription(grant, deviceId, abort), active => active)
  }

  protected setSendResult(pending: Pending, result: MaimaiNativeSendResult): void {
    pending.challengeToken = result.kind === 'challenge' ? result.challengeToken : undefined
    pending.view = { state: pending.view.state, expiresAt: pending.view.expiresAt,
      ...(result.kind === 'sent' ? { status: 'otp-sent' } : { status: 'challenge', challenge: result.challenge }) }
  }
  private superseded(epoch: AbortSignal): boolean { return epoch.aborted || this.disconnecting }
}
