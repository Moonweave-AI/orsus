/** Direct Maimai Android OTP protocol, traced from publisher 6.7.66 request classes and HttpHelper. */
import { randomUUID } from 'node:crypto'
import { arch, platform, release } from 'node:os'
import type { Branded } from '@moonweaveai/cantilune-brand'
import { z } from 'zod'
import { accountHttpError, FeedAccountError } from './account-errors.ts'
import { boundedFeedResponse } from './bounded-fetch.ts'
import type { MaimaiNativeChallenge, MaimaiNativeChallengeAnswer } from './maimai-native-types.ts'
export type { MaimaiNativeChallenge, MaimaiNativeChallengeAnswer } from './maimai-native-types.ts'

const origin = 'https://open.taou.com'
const prefix = '/maimai/'
const secret = z.string().min(1).max(16_384).refine(value => !/[\u0000-\u0020\u007f]/.test(value))
const identity = z.string().min(1).max(128).refine(value => !/[\u0000-\u0020\u007f]/.test(value))
const responseSchema = z.object({ result: z.string(), code: z.number().int().optional(),
  error_code: z.number().int().optional() }).loose()
const sendSchema = responseSchema.extend({ captcha: z.string().max(262_144).nullish(), placeholder: z.string().max(512).nullish(),
  token: z.union([secret, z.literal('')]).nullish(), retry_token: z.union([secret, z.literal('')]).nullish(),
  yidun_captcha_id: z.union([identity, z.literal('')]).nullish() })
const userSchema = z.object({ mmid: z.union([identity, z.literal('')]).nullish(), id: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  tid: z.union([identity, z.literal('')]).nullish(), realname: z.string().max(256).nullish(), username: z.string().max(256).nullish() })
const verifySchema = responseSchema.extend({ type: z.string(), info: z.object({ token: secret.optional(), user: userSchema.nullish(),
  current_user: userSchema.nullish(), verify_url: z.string().max(2048).optional() }).optional() })

/** Validated software metadata. The carrier supplies truthful values; Android hardware identifiers are not fabricated. */
export const maimaiNativeClientSchema = z.object({ userAgent: z.string().min(1).max(2048).regex(/^[\x20-\x7e]+$/),
  channel: z.string().min(1).max(128), system: z.string().min(1).max(256), device: z.string().min(1).max(256),
  network: z.string().min(1).max(64), openType: z.string().min(1).max(128), density: z.number().positive(),
  screenWidth: z.number().int().nonnegative(), screenHeight: z.number().int().nonnegative(),
  isEmulator: z.boolean(), launchId: z.uuid(), sessionId: z.uuid(), launchCount: z.number().int().nonnegative(),
  loginCount: z.number().int().nonnegative(), maxResponseBytes: z.number().int().positive() })

/** Carrier-owned metadata for the direct OTP client. */
export type MaimaiNativeClient = z.infer<typeof maimaiNativeClientSchema>

/** Resolve truthful Desktop metadata without asking the owner for SDK, device or application identifiers.
 * @param display - Current Desktop display dimensions and scale factor, or undefined for a Host without a display.
 * @param maxResponseBytes - Existing Feed response-size limit supplied by the carrier.
 * @returns Desktop compatibility metadata with truthful carrier descriptions; mobile app/version flags describe the reproduced
 * protocol, not an installed Android runtime. Provider acceptance still requires live OTP acceptance.
 */
export function resolveMaimaiNativeClient(display: { width: number; height: number; scaleFactor: number } | undefined,
  maxResponseBytes: number): MaimaiNativeClient {
  const client = { userAgent: `Cantilune Desktop (${platform()}; ${arch()})`, channel: 'Cantilune', system: `${platform()} ${release()}`,
    device: `Cantilune Desktop ${arch()}`, network: 'unknown', openType: 'icon', density: display?.scaleFactor ?? 1, screenWidth: display?.width ?? 0,
    screenHeight: display?.height ?? 0, isEmulator: true, launchId: randomUUID(), sessionId: randomUUID(), launchCount: 1,
    loginCount: 0, maxResponseBytes }
  const parsed = maimaiNativeClientSchema.safeParse(client)
  if (!parsed.success) throw new FeedAccountError('invalid-input')
  return parsed.data
}

/** Private native grant; the access token never belongs in an owner-facing authorization view. */
export const maimaiNativeGrantSchema = z.object({ userId: identity.transform(value => value as MaimaiNativeUserId),
  accessToken: secret, account: z.string().min(1).max(256) })

/** Opaque provider identity used in the native `u` request field. */
export type MaimaiNativeUserId = Branded<'MaimaiNativeUserId'>

/** Fields retained only in the credential provider. */
export type MaimaiNativeGrant = z.infer<typeof maimaiNativeGrantSchema>

/** Send-code settlement. Only `sent` means the provider accepted an OTP delivery request. */
export type MaimaiNativeSendResult = { kind: 'sent' } | { kind: 'challenge'; challenge: MaimaiNativeChallenge; challengeToken?: string }

/** Existing-account verification settlement; registration and additional verification never create a grant. */
export type MaimaiNativeVerifyResult = { kind: 'granted'; grant: MaimaiNativeGrant } | { kind: 'registration-required' } | { kind: 'verification-required' }

/** Exact native collection names, independent of the older browser Friends/Discovery lanes. */
export type MaimaiNativeCollection = 'recommendations' | 'following' | 'job-recommendations' | 'job-subscriptions'
const collectionPaths: Record<MaimaiNativeCollection, string> = { recommendations: 'feed/v5/focus_feed', following: 'feed/v6/follow_feed',
  'job-recommendations': 'job/v3/recommend_list', 'job-subscriptions': 'job/v3/job_sub/job_list' }

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new FeedAccountError('protocol')
  return parsed.data
}

/** Encode the native Mobile.getFullMobile format.
 * @param countryCode - Calling code without `+`.
 * @param phone - National phone number without punctuation.
 * @returns Provider mobile identifier, or an invalid-input failure.
 */
export function maimaiNativeMobile(countryCode: string, phone: string): string {
  if (!/^[1-9]\d{0,3}$/.test(countryCode) || !/^\d{4,15}$/.test(phone) || countryCode.length + phone.length > 15) throw new FeedAccountError('invalid-input')
  return `+${countryCode}-${phone}`
}

/** Native OTP transport. It uses direct HTTPS, explicit app metadata and provider-issued tokens, without a browser session or broker. */
export class MaimaiNativeProtocol {
  constructor(private readonly client: MaimaiNativeClient, private readonly fetcher: typeof fetch) {}

  /** Ask the provider to send an OTP, or return its required challenge.
   * @param mobile - Native formatted mobile identifier.
   * @param deviceId - This client's persistent random installation UUID.
   * @param signal - Owner deadline and cancellation.
   * @param challenge - Exact pending challenge plus its Host-only token and the user's answer.
   * @returns Delivery acceptance or a provider challenge. The operation is never retried automatically.
   */
  async send(mobile: string, deviceId: string, signal: AbortSignal,
    challenge?: { view: MaimaiNativeChallenge; token?: string; answer: MaimaiNativeChallengeAnswer }): Promise<MaimaiNativeSendResult> {
    const url = this.url('account/v5/send_reg_login_code_v3', deviceId)
    url.searchParams.set('mobile', mobile)
    url.searchParams.set('refresh_captcha', '0')
    url.searchParams.set('yidun_error_code', '0')
    url.searchParams.set('voice', '0')
    if (challenge) {
      if (challenge.answer.kind !== challenge.view.kind) throw new FeedAccountError('invalid-input')
      if (challenge.answer.kind === 'image') {
        if (!challenge.token || !challenge.answer.answer.trim() || challenge.answer.answer.length > 256) throw new FeedAccountError('invalid-input')
        url.searchParams.set('cptoken', challenge.token)
        url.searchParams.set('cpval', challenge.answer.answer)
      } else if (challenge.view.kind === 'yidun') {
        if (!challenge.answer.validation || challenge.answer.validation.length > 16_384) throw new FeedAccountError('invalid-input')
        url.searchParams.set('yidun_captcha_id', challenge.view.captchaId)
        url.searchParams.set('yidun_validate', challenge.answer.validation)
      }
    }
    let received = await this.request(url, signal)
    const refreshing = parse(responseSchema, received).error_code === 30029
    if (refreshing) {
      // The publisher refreshes the image challenge; refresh_captcha=1 does not request another SMS.
      const refresh = this.url('account/v5/send_reg_login_code_v3', deviceId)
      refresh.searchParams.set('mobile', mobile)
      refresh.searchParams.set('refresh_captcha', '1')
      refresh.searchParams.set('yidun_error_code', '0')
      refresh.searchParams.set('voice', '0')
      received = await this.request(refresh, signal)
    }
    const reply = parse(sendSchema, received)
    this.success(reply)
    if (reply.yidun_captcha_id) return { kind: 'challenge', challenge: { kind: 'yidun', captchaId: reply.yidun_captcha_id } }
    if (reply.captcha) {
      const challengeToken = reply.retry_token || reply.token || challenge?.token
      if (!challengeToken) throw new FeedAccountError('protocol')
      return { kind: 'challenge', challenge: { kind: 'image', image: reply.captcha, ...(reply.placeholder && { placeholder: reply.placeholder }) }, challengeToken }
    }
    if (refreshing) throw new FeedAccountError('protocol')
    return { kind: 'sent' }
  }

  /** Submit the user's OTP through the native form request.
   * @param mobile - Same mobile identifier used for send-code.
   * @param code - Owner-entered numeric OTP.
   * @param deviceId - Same installation UUID used for send-code.
   * @param signal - Owner deadline and cancellation.
   * @returns A complete existing-account grant or a state requiring first-party registration/verification.
   */
  async verify(mobile: string, code: string, deviceId: string, signal: AbortSignal): Promise<MaimaiNativeVerifyResult> {
    if (!/^\d{4,8}$/.test(code)) throw new FeedAccountError('invalid-input')
    const url = this.url('account/v5/verify_reg_login_code_v3', deviceId)
    url.searchParams.set('need_script', '1')
    // Req.token is the optional push-registration token, not send-code's retry_token.
    const body = new URLSearchParams({ mobile, code, reg_way: '1', dev_type: '3', info_type: '2', new_fr: '1',
      stage: 'complete_uinfo', token_type: '0', cnt: String(this.client.loginCount), launch_cnt: String(this.client.launchCount) })
    const received = await this.request(url, signal, body)
    this.success(parse(responseSchema, received))
    const reply = parse(verifySchema, received)
    if (reply.type === '0') return { kind: 'registration-required' }
    if (reply.type === '2') return { kind: 'verification-required' }
    if (reply.type !== '1' || !reply.info?.token) throw new FeedAccountError('protocol')
    const user = reply.info.user ?? reply.info.current_user
    const userId = user?.mmid || (user?.id ? String(user.id) : user?.tid)
    if (!userId) throw new FeedAccountError('protocol')
    return { kind: 'granted', grant: parse(maimaiNativeGrantSchema, { userId, accessToken: reply.info.token,
      account: user?.realname || user?.username || userId }) }
  }

  /** Call an exact native read method with the locally issued account grant.
   * @param collection - Publisher method selected by the feed reader.
   * @param parameters - Method-specific pagination fields supplied by its owning parser.
   * @param grant - Host-only grant from OTP verification.
   * @param deviceId - Installation UUID associated with the grant.
   * @param signal - Read deadline and cancellation.
   * @returns Provider JSON for the owning collection parser; this transport does not declare feed coverage.
   */
  async read(collection: MaimaiNativeCollection, parameters: Readonly<Record<string, string>>, grant: MaimaiNativeGrant,
    deviceId: string, signal: AbortSignal): Promise<Readonly<Record<string, unknown>>> {
    const url = this.url(collectionPaths[collection], deviceId, grant)
    for (const [key, value] of Object.entries(parameters)) {
      if (url.searchParams.has(key) || !/^[a-z_][a-z0-9_]*$/.test(key) || value.length > 2048) throw new FeedAccountError('invalid-input')
      url.searchParams.set(key, value)
    }
    const body = collection === 'recommendations' ? new URLSearchParams({ expose_infos: '{}' }) : undefined
    const reply = parse(responseSchema, await this.request(url, signal, body))
    this.success(reply)
    return reply
  }

  /** Check the subscription state used by the publisher's SubscribeTrack consumer.
   * @param grant - Same native grant used for the subscribed-job page.
   * @param deviceId - Installation UUID associated with the grant.
   * @param signal - Read deadline and cancellation.
   * @returns True only for an explicit positive primitive state. Missing, string or unfamiliar states fail closed pending live
   * response verification.
   */
  async hasJobSubscription(grant: MaimaiNativeGrant, deviceId: string, signal: AbortSignal): Promise<boolean> {
    const received = await this.request(this.url('job/v3/job_sub/banner_state', deviceId, grant), signal)
    this.success(parse(responseSchema, received))
    const reply = parse(z.object({ data: z.object({ sub_state: z.unknown().optional() }) }), received)
    return reply.data.sub_state === true || reply.data.sub_state === 1
  }

  private url(path: string, deviceId: string, grant?: MaimaiNativeGrant): URL {
    const url = new URL(prefix + path, origin)
    url.search = new URLSearchParams({ version: '6.7.66', ver_code: 'android_60766', channel: this.client.channel,
      vc: this.client.system, push_permit: '0', net: this.client.network, open: this.client.openType, appid: '3', device: this.client.device, udid: deviceId,
      is_push_open: '0', isEmulator: this.client.isEmulator ? '1' : '0', rn_version: '0.69.0', launched_by_user: '1', android_id: '',
      density: String(this.client.density), screen_width: String(this.client.screenWidth), screen_height: String(this.client.screenHeight),
      launch_uuid: this.client.launchId, session_uuid: this.client.sessionId,
      ...(grant && { u: grant.userId, access_token: grant.accessToken }) }).toString()
    return url
  }

  private async request(url: URL, signal: AbortSignal, body?: URLSearchParams): Promise<unknown> {
    try {
      signal.throwIfAborted()
      const response = await this.fetcher(url, { signal, redirect: 'error', method: body ? 'POST' : 'GET',
        headers: { accept: 'application/json', 'user-agent': this.client.userAgent, 'X-Maimai-Reqid': randomUUID().replaceAll('-', ''),
          ...(body && { 'content-type': 'application/x-www-form-urlencoded' }) }, ...(body && { body: body.toString() }) })
      if (!response.ok) {
        await response.body?.cancel()
        throw new FeedAccountError(accountHttpError(response.status))
      }
      return await (await boundedFeedResponse(response, signal, this.client.maxResponseBytes)).json()
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof FeedAccountError) throw error
      throw new FeedAccountError(error instanceof SyntaxError ? 'protocol' : 'unavailable')
    }
  }

  private success(reply: z.infer<typeof responseSchema>): void {
    if (reply.result !== 'ok' || reply.error_code !== undefined && reply.error_code !== 0) throw new FeedAccountError('denied')
  }
}
