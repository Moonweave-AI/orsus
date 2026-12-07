/** BeReal's current browser signals, SMS phone proof, identity/token RPCs and native Friends posts. */
import { createHmac, randomUUID } from 'node:crypto'
import { machine, release, type as osType } from 'node:os'
import { brandString, type Branded } from '@moonweaveai/cantilune-brand'
import { z } from 'zod'
import { FeedAccountError, accountHttpError } from '../../account-errors.ts'
import { boundedFeedResponse } from '../../bounded-fetch.ts'
import type { BeRealNativeChallenge } from '../../bereal-native-types.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { BeRealNativeHome } from './bereal-native-home.ts'
import { BeRealNativeRpc, type BeRealNativeRpcToken, type BeRealNativeRpcTransport } from './bereal-native-rpc.ts'

const AUTH = 'https://auth-l7.bereal.com'
const MOBILE = 'https://mobile-l7.bereal.com'
const PRELUDE_SDK_KEY = 'sdk_dqG7TjRH9Tacon3EwTpLsBQyXXWN4qvvY4vs'
const CLIENT_SECRET = 'F5A71DA-32C7-425C-A3E3-375B4DACA406'
const HMAC_KEY = Buffer.from('56037f4af22fb6960f3cd014e2ec71b3', 'utf8')
const identifier = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/u)
const accountIdentifier = identifier.transform(value => brandString<BeRealNativeUserId>(value))
const username = z.string().regex(/^[A-Za-z0-9_.-]{1,50}$/u)
const credential = z.string().min(20).max(16384).refine(value => !/[\u0000-\u0020\u007f]/u.test(value))
const actorReply = z.object({ id: accountIdentifier, username, fullname: z.string().optional() })
/** Native credentials validated before storage or use. No browser cookies or developer registration are required. */
export const beRealNativeGrantSchema = z.object({ deviceId: z.uuid(), accountId: accountIdentifier, account: username,
  accessToken: credential, refreshToken: credential, expiresAt: z.iso.datetime() })

/** Authenticated native account and renewable token pair. */
export type BeRealNativeGrant = z.infer<typeof beRealNativeGrantSchema>

/** Opaque provider actor verified by the native person/me response. */
export type BeRealNativeUserId = Branded<'BeRealNativeUserId'>

/** Existing-account credentials, or a new account requiring first-party registration. */
export type BeRealNativeVerification = { readonly kind: 'granted'; readonly grant: BeRealNativeGrant }
  | { readonly kind: 'registration-required' }
  | { readonly kind: 'verification-required' }

/** Validate the selector accepted by the native current Friends page.
 * @param flow - Friends updates or selected friend updates.
 * @param resource - Omitted for F2; required username with optional @ prefix for F5.
 * @returns Whether the selection is supported, without contacting the provider.
 */
export function beRealNativeResource(flow: 'F2' | 'F5', resource: string | undefined): boolean {
  return flow === 'F2' ? resource === undefined : username.safeParse(resource?.replace(/^@/u, '')).success
}

function parsed<T>(schema: z.ZodType<T>, value: unknown): T {
  const reply = schema.safeParse(value)
  if (!reply.success) throw new FeedAccountError('protocol')
  return reply.data
}

function headers(deviceId: string): Record<string, string> {
  const locale = new Intl.DateTimeFormat().resolvedOptions()
  const stamp = String(Date.now())
  const digest = createHmac('sha256', HMAC_KEY).update(Buffer.from(deviceId + locale.timeZone + stamp).toString('base64')).digest()
  const signature = Buffer.concat([Buffer.from(`1:${stamp}:`), digest]).toString('base64')
  // Client generation fields select the current API family; device fields describe this Host, not Android hardware.
  return { 'bereal-platform': 'android', 'bereal-os-version': release(), 'bereal-app-version': '3.99.1', 'bereal-app-version-code': '3603560',
    'bereal-device-language': new Intl.Locale(locale.locale).language, 'bereal-app-language': locale.locale,
    'bereal-timezone': locale.timeZone, 'bereal-device-id': deviceId, 'bereal-device': `${osType()} ${machine()} ${release()}`,
    'x-request-id': randomUUID(), 'bereal-signature': signature,
    'user-agent': `Cantilune BeReal-compatible/3.99.1 (build:3603560; ${osType()} ${release()}; ${machine()})`, accept: 'application/json' }
}

/** Native transport. Callers own request deadlines, cancellation and atomic credential storage. */
export class BeRealNativeProtocol {
  private readonly rpc: BeRealNativeRpc
  private readonly home: BeRealNativeHome
  /** @param fetcher - Host fetch; tokens never enter a browser document.
   * @param maxResponseBytes - Existing Feed response bound.
   * @param rpcTransport - Optional Host unary carrier; omitted uses the installed process dispatcher.
   */
  constructor(private readonly fetcher: typeof fetch, private readonly maxResponseBytes: number, rpcTransport?: BeRealNativeRpcTransport) {
    if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1) throw new FeedAccountError('invalid-input')
    this.rpc = new BeRealNativeRpc(maxResponseBytes, rpcTransport)
    this.home = new BeRealNativeHome(maxResponseBytes, rpcTransport)
  }

  /** Prepare the current consumer's browser SDK without sending a phone number or requesting SMS.
   * @param signal - Active attempt cancellation.
   * @returns Fixed consumer SDK configuration; signals still require provider acceptance and an explicit SMS request.
   */
  prepare(signal: AbortSignal): BeRealNativeChallenge {
    signal.throwIfAborted()
    return { kind: 'prelude', sdkKey: PRELUDE_SDK_KEY }
  }

  /** Send one SMS after the owner requests it using the active consumer SDK proof.
   * @param phone - Owner-entered phone number bound to the local attempt.
   * @param deviceId - Device UUID associated with the challenge.
   * @param token - Actual Prelude browser dispatch identifier from the owned SDK document.
   * @param signal - Active attempt cancellation and request deadline.
   * @returns Private provider transaction identifier; a failed request never counts as delivery.
   */
  async send(phone: string, deviceId: string, token: string, signal: AbortSignal): Promise<string> {
    if (!z.uuid().safeParse(token).success) throw new FeedAccountError('invalid-input')
    const reply = parsed(z.object({ status: z.string(), vonageRequestId: z.string().min(1).max(256) }),
      await this.request(`${AUTH}/api/vonage/request-code`, deviceId, signal, { phoneNumber: phone, deviceId, stableDeviceId: deviceId, tokens: [{ identifier: 'PR', token }] }))
    if (reply.status !== '0') throw new FeedAccountError('denied')
    return reply.vonageRequestId
  }

  /** Verify an SMS and exchange its current phoneVerifiedToken through the native LOGIN RPC.
   * @param requestId - Private transaction identifier returned by send.
   * @param code - Owner-entered six-digit SMS code.
   * @param phone - Phone bound to this authorization attempt.
   * @param deviceId - Persistent application installation identifier.
   * @param signal - Active attempt cancellation and request deadline.
   * @returns Confirmed existing account or a registration requirement. Additional verification never creates a grant.
   */
  async verify(requestId: string, code: string, phone: string, deviceId: string, signal: AbortSignal): Promise<BeRealNativeVerification> {
    if (!/^\d{6}$/u.test(code)) throw new FeedAccountError('invalid-input')
    const raw = parsed(z.object({ status: z.string(), phoneVerifiedToken: z.string().optional() }),
      await this.request(`${AUTH}/api/vonage/check-code`, deviceId, signal, { code, vonageRequestId: requestId }))
    if (raw.status !== '0') throw new FeedAccountError('denied')
    const proof = parsed(credential, raw.phoneVerifiedToken)
    const verification = await this.rpc.identity(phone, proof, headers(deviceId), signal)
    if (verification.hasVerificationOngoing || verification.selfieVerificationId) return { kind: 'verification-required' }
    const region = new Intl.Locale(new Intl.DateTimeFormat().resolvedOptions().locale).region?.toUpperCase()
    const reply = await this.rpc.login(phone, proof, deviceId, headers(deviceId), signal, region)
    if (reply.isVerificationRequired || reply.phoneVerificationId || reply.signupRequirements?.shouldBlockUnderage) return { kind: 'verification-required' }
    if (!reply.hasProfile) return { kind: 'registration-required' }
    if (!reply.token) throw new FeedAccountError('protocol')
    const providerId = parsed(accountIdentifier, reply.userId)
    const grant = this.tokenGrant(reply.token, deviceId)
    const actor = await this.actor(grant, signal)
    if (actor.id !== providerId) throw new FeedAccountError('protocol')
    return { kind: 'granted', grant: { ...grant, accountId: actor.id, account: actor.username } }
  }

  /** Renew a grant and verify that the provider retained the same account.
   * @param grant - Current validated native grant.
   * @param signal - Read epoch cancellation and request deadline.
   * @returns Replacement credentials for the same actor; callers atomically persist them before use.
   */
  async refresh(grant: BeRealNativeGrant, signal: AbortSignal): Promise<BeRealNativeGrant> {
    const token = await this.rpc.refresh(grant.refreshToken, CLIENT_SECRET, headers(grant.deviceId), signal)
    const next = this.tokenGrant(token, grant.deviceId)
    const actor = await this.actor(next, signal)
    if (actor.id !== grant.accountId) throw new FeedAccountError('reconnect-required')
    return { ...next, accountId: actor.id, account: actor.username }
  }

  /** Read the native current Friends page or one selected friend's current posts.
   * @param grant - Verified native account.
   * @param flow - Friends updates or selected author updates.
   * @param resource - Required @username for F5; omitted for F2.
   * @param maxItems - Existing Feed item bound.
   * @param signal - Read epoch cancellation and request deadline.
   * @returns Ordered native friend post IDs, captions and media references after authoritative current-moment viewing checks.
   * Tagged-user and older-moment exceptions follow the native consumer; unknown state or an empty selection rejects.
   */
  async collect(grant: BeRealNativeGrant, flow: 'F2' | 'F5', resource: string | undefined, maxItems: number, signal: AbortSignal): Promise<ParsedFeedItem[]> {
    const selected = flow === 'F5' ? resource?.replace(/^@/u, '') : undefined
    if (!Number.isSafeInteger(maxItems) || maxItems < 1 || !beRealNativeResource(flow, resource)) throw new FeedAccountError('invalid-input')
    if ((await this.actor(grant, signal)).id !== grant.accountId) throw new FeedAccountError('reconnect-required')
    const items = await this.home.collect(grant.accountId, selected, maxItems,
      { ...headers(grant.deviceId), authorization: `Bearer ${grant.accessToken}`, 'bereal-user-id': grant.accountId }, signal)
    if ((await this.actor(grant, signal)).id !== grant.accountId) throw new FeedAccountError('reconnect-required')
    signal.throwIfAborted()
    return items
  }

  private async actor(grant: Pick<BeRealNativeGrant, 'deviceId' | 'accessToken'>, signal: AbortSignal) {
    return parsed(actorReply, await this.request(`${MOBILE}/api/person/me`, grant.deviceId, signal, undefined, grant))
  }

  private tokenGrant(reply: BeRealNativeRpcToken, deviceId: string) {
    return { deviceId, accessToken: reply.accessToken, refreshToken: reply.refreshToken,
      expiresAt: new Date(Date.now() + reply.expiresIn * 1000).toISOString() }
  }

  private async request(url: string, deviceId: string, signal: AbortSignal, body?: object,
    grant?: Pick<BeRealNativeGrant, 'accessToken'>): Promise<unknown> {
    signal.throwIfAborted()
    const response = await this.fetcher(url, { method: body === undefined ? 'GET' : 'POST', signal, redirect: 'error',
      headers: { ...headers(deviceId), ...(grant && { authorization: `Bearer ${grant.accessToken}` }),
        ...(body !== undefined && { 'content-type': 'application/json' }) }, ...(body !== undefined && { body: JSON.stringify(body) }) })
    if (!response.ok) {
      await response.body?.cancel()
      throw new FeedAccountError(accountHttpError(response.status))
    }
    const bounded = await boundedFeedResponse(response, signal, this.maxResponseBytes)
    try { return await bounded.json() }
    catch (error) { if (!(error instanceof SyntaxError)) throw error; throw new FeedAccountError('protocol') }
  }
}
