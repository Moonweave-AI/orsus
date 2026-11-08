/** Lizhi 5.21.12 ordinary password login and its native subscription-update page over the publisher HTTP transport. */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { accountHttpError, FeedAccountError } from './account-errors.ts'
import { boundedFeedResponse } from './bounded-fetch.ts'
import { decodeLizhiNative, encodeLizhiNative } from './audio-lizhi-native-codec.ts'
import type { ParsedFeedItem } from './types.ts'
import type { LizhiNativeConnection } from './audio-lizhi-native-types.ts'

const origin = 'https://httpproxy101.lizhifm.com'
const id = z.string().regex(/^[1-9]\d{0,18}$/).refine(value => /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n)
/** Private credentials issued by the native Login response; no submitted password is retained. */
export const lizhiNativeGrantSchema = z.object({ uid: id, sessionKey: z.string().min(1).max(16384) })
/** Native service grant. */
export type LizhiNativeGrant = z.infer<typeof lizhiNativeGrantSchema>
const mobile = /^\+[1-9]\d{0,3}-\d{4,14}$/
const status = z.object({ rcode: z.number().int(), prompt: z.string().optional() })
const voice = z.object({ voiceId: id, name: z.string().trim().min(1), createTime: z.number().int().nonnegative(),
  jockeyId: id, jockeyName: z.string().optional(), state: z.number().int().optional(), privacyState: z.number().int().optional(),
  detailProperty: z.object({ text: z.string().optional(), shareUrl: z.string().optional() }).optional() })

/** Normalize the ordinary login form fields to the publisher's phone representation.
 * @param countryCode - Calling code without a plus prefix.
 * @param phone - National digits, allowing spaces for presentation.
 * @returns Native phone value; malformed numbers reject before any request.
 */
export function lizhiNativeMobile(countryCode: string, phone: string): string {
  const value = `+${countryCode.trim()}-${phone.replaceAll(' ', '')}`
  if (!mobile.test(value) || value.replace(/\D/g, '').length > 15) throw new FeedAccountError('invalid-input')
  return value
}

/** Native HTTP operations; no platform installation or developer client configuration is required. */
export class LizhiNativeProtocol {
  constructor(private readonly fetcher: typeof fetch, private readonly maxResponseBytes: number) {}

  /** Use the publisher's ordinary password-login path, then require its private subscription producer to accept the issued grant.
   * @param phone - Native normalized phone value.
   * @param password - Owner-entered password; its digest is used for this request only.
   * @param deviceId - Stable local installation UUID.
   * @param signal - Attempt cancellation and request timeout.
   * @returns Private issued grant and safe actor view. Registration and extra verification never connect an account.
   */
  async authenticate(phone: string, password: string, deviceId: string, signal: AbortSignal): Promise<{
    grant: LizhiNativeGrant
    account: LizhiNativeConnection
  }> {
    if (!mobile.test(phone) || phone.replace(/\D/g, '').length > 15 || !password || password.length > 4096) throw new FeedAccountError('invalid-input')
    const checked = status.safeParse(await this.request(26, 'PhoneRequest', { head: this.head(deviceId), phoneNumber: phone, type: 1, versionId: 1 }, 'PhoneResponse', signal))
    if (!checked.success) throw new FeedAccountError('protocol')
    if (checked.data.prompt) throw new FeedAccountError('denied')
    if (checked.data.rcode !== 1) throw new FeedAccountError(checked.data.rcode === 0 ? 'invalid-input' : 'denied')
    const raw = await this.request(1, 'LoginRequest', { head: this.head(deviceId), mail: phone,
      password: createHash('md5').update(password, 'utf8').digest('hex'), platform: 0, channel: 'Cantilune', network: 19, rFlag: '3', versionId: 1 }, 'LoginResponse', signal)
    const result = status.safeParse(raw)
    if (!result.success) throw new FeedAccountError('protocol')
    if (result.data.rcode !== 0 || result.data.prompt) throw new FeedAccountError('denied')
    const parsed = status.extend({ userId: id, sessionKey: z.string().min(1).max(16384) }).safeParse(raw)
    if (!parsed.success) throw new FeedAccountError('protocol')
    const grant = { uid: parsed.data.userId, sessionKey: parsed.data.sessionKey }
    await this.firstPage(grant, deviceId, signal)
    return { grant, account: { actor: grant.uid, account: grant.uid } }
  }

  /** Read one complete native current subscription-update page, without expanding a following roster.
   * @param grant - Previously issued native grant.
   * @param deviceId - Installation associated with the grant.
   * @param signal - Read cancellation and timeout.
   * @returns Every readable update returned by the publisher's first page, in source order.
   */
  async firstPage(grant: LizhiNativeGrant, deviceId: string, signal: AbortSignal): Promise<readonly ParsedFeedItem[]> {
    const raw = await this.request(5651, 'SubscribeRequest', { head: this.head(deviceId, grant), freshType: 1 }, 'SubscribeResponse', signal)
    const result = status.safeParse(raw)
    if (!result.success) throw new FeedAccountError('protocol')
    if (result.data.rcode !== 0 || result.data.prompt) throw new FeedAccountError(result.data.rcode === 1 ? 'reconnect-required' : 'denied')
    const parsed = status.extend({ voices: z.array(z.object({ voice })),
      isLastPage: z.union([z.literal(0), z.literal(1)]).optional(), performanceId: z.string().optional() }).safeParse(raw)
    if (!parsed.success) throw new FeedAccountError('protocol')
    const seen = new Set<string>()
    return parsed.data.voices.map(({ voice }) => {
      if (seen.has(voice.voiceId)) throw new FeedAccountError('protocol')
      seen.add(voice.voiceId)
      const summary = [voice.name, voice.jockeyName?.trim(), voice.detailProperty?.text?.trim()].filter(Boolean).join('\n')
      const url = URL.parse(voice.detailProperty?.shareUrl ?? '')
      const safeUrl = url?.protocol === 'https:' && ['www.lizhi.fm', 'm.lizhi.fm', 'www.lizhifm.com', 'm.lizhifm.com'].includes(url.hostname)
        && !url.username && !url.password && url.pathname.split('/').includes(voice.voiceId) ? url.href : undefined
      return { id: voice.voiceId, title: voice.name, ...(summary && { summary }), ...(safeUrl && { url: safeUrl }),
        ...(voice.createTime > 0 && { publishedAt: new Date(voice.createTime * 1000).toISOString() }) }
    })
  }

  private head(deviceId: string, grant?: LizhiNativeGrant): Record<string, unknown> {
    const now = String(Date.now())
    return { clientVersion: 156474, deviceID: deviceId, deviceType: 'Cantilune Desktop', channelID: 'Cantilune',
      appID: 0, subAppID: 0, stage: 0, uniqueId: now, lang: 'zh-CN',
      traceID: createHash('md5').update('Cantilune' + deviceId + (grant?.uid ?? '0') + now).digest('hex'),
      ...(grant && { uid: grant.uid, sessionKey: grant.sessionKey }) }
  }

  private async request(op: number, request: string, fields: Record<string, unknown>, response: string,
    signal: AbortSignal): Promise<unknown> {
    const encoded = encodeLizhiNative(request, fields)
    const reply = await this.fetcher(`${origin}/op/${op}`, { method: 'POST', signal, redirect: 'error',
      headers: { 'content-type': 'application/octet-stream', version: '5', index: '0', 'user-agent': 'okhttp/3.12.12' }, body: Buffer.from(encoded) })
    if (!reply.ok) { await reply.body?.cancel(); throw new FeedAccountError(accountHttpError(reply.status)) }
    const bounded = await boundedFeedResponse(reply, signal, this.maxResponseBytes)
    return decodeLizhiNative(response, new Uint8Array(await bounded.arrayBuffer()))
  }
}
