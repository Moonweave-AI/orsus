/** Host-only Yangshipin OTP attempts and credential generations, independent of browser cookies and the issuer broker. */
import { credentialKey, type CredentialRecord } from '@moonweaveai/dsh-credentials'
import { z } from 'zod'
import { FeedAccountError } from './account-errors.ts'
import { yangshipinNativeClientSchema, yangshipinNativeGrantSchema, yangshipinNativeMobile, YangshipinNativeProtocol,
  type YangshipinNativeClient,
  type YangshipinNativeSendResult } from './yangshipin-native-protocol.ts'
import type { YangshipinNativeChallengeAnswer, YangshipinNativeAuthorization, YangshipinNativeAuthorizationState, YangshipinNativeCompletion } from './yangshipin-native-types.ts'
import { parseYangshipinNativePage } from './yangshipin-native-collections.ts'
import { nativeRevision, parseStoredGrant, type NativeGrantRecords } from './native-grant-account.ts'
import { OtpNativeAccount, type OtpAttemptBase, type OtpVerification } from './otp-native-account.ts'
import type { ParsedFeedItem } from './types.ts'
export type { YangshipinNativeAuthorization, YangshipinNativeAuthorizationState, YangshipinNativeCompletion, YangshipinNativeConnection } from './yangshipin-native-types.ts'

const key = credentialKey('feed-collector', 'yangshipin-native')
const revisionSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const storedSchema = z.object({ version: z.literal(1), revision: revisionSchema, deviceId: z.uuid(),
  grant: yangshipinNativeGrantSchema.optional() })
type Stored = z.infer<typeof storedSchema>
type Grant = z.infer<typeof yangshipinNativeGrantSchema>
type Rejected = Exclude<YangshipinNativeCompletion, { kind: 'connected' }>

interface Pending extends OtpAttemptBase {
  view: YangshipinNativeAuthorization
}

function storedOf(record: CredentialRecord | undefined): Stored | undefined {
  return parseStoredGrant(record, storedSchema)
}

/**
 * Own one Yangshipin native grant. All network operations are bounded; reconnect preserves the previous grant until the new OTP
 * succeeds.
 */
export class YangshipinNativeAccount extends OtpNativeAccount<
  NonNullable<YangshipinNativeAuthorization['challenge']>, YangshipinNativeSendResult, Rejected, Stored, Pending
> {
  private readonly protocol: YangshipinNativeProtocol

  constructor(records: NativeGrantRecords, lifetime: AbortSignal, client: YangshipinNativeClient,
    requestTimeoutMs: number, attemptTimeoutMs: number, fetcher: typeof fetch) {
    const parsed = yangshipinNativeClientSchema.safeParse(client)
    if (!parsed.success || !Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs <= 0
      || !Number.isSafeInteger(attemptTimeoutMs) || attemptTimeoutMs <= 0) {
      throw new FeedAccountError('invalid-input')
    }
    super({ records, key, parse: storedOf }, lifetime, { requestTimeoutMs, attemptTimeoutMs })
    this.protocol = new YangshipinNativeProtocol(parsed.data, fetcher)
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
    return this.startAttempt(mobile, reconnect, attempt => ({ ...attempt,
      view: { state: `yangshipin.${nativeRevision()}` as YangshipinNativeAuthorizationState,
        expiresAt: new Date(attempt.deadline).toISOString(), status: 'challenge' } }),
    (pending, signal) => this.protocol.send(mobile, pending.deviceId, signal))
  }

  /** Resubmit a provider challenge completed by the owner.
   * @param state - Active local attempt.
   * @param answer - Official Tencent widget's ticket and random string.
   * @returns Updated delivery/challenge view; transaction tokens remain private.
   */
  async answerChallenge(state: string, answer: YangshipinNativeChallengeAnswer): Promise<YangshipinNativeAuthorization> {
    return this.resendAttempt(state, (pending, _challenge, signal) => this.protocol.send(pending.mobile, pending.deviceId, signal,
      answer))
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

  protected async verifyCode(pending: Pending, code: string, signal: AbortSignal): Promise<OtpVerification<Grant, Rejected>> {
    const reply = await this.protocol.verify(pending.mobile, code, pending.deviceId, signal)
    return reply.kind === 'granted' ? { grant: reply.grant } : { rejected: reply }
  }

  protected setSendResult(pending: Pending, result: YangshipinNativeSendResult): void {
    pending.view = { state: pending.view.state, expiresAt: pending.view.expiresAt,
      ...(result.kind === 'sent' ? { status: 'otp-sent' } : { status: 'challenge', challenge: result.challenge }) }
  }
}
