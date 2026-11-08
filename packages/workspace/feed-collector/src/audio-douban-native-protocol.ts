/** Douban FM 7.1.2.1 native authorization and read-only music RPCs. */
import { z } from 'zod'
import { accountHttpError, FeedAccountError } from './account-errors.ts'
import { boundedFeedResponse } from './bounded-fetch.ts'
import type { DoubanNativeConnection } from './audio-douban-native-types.ts'

const API = 'https://u6.kuwo.cn/cgi-bin/musicu.fcg'
const APP_ID = '045c09b3d67e222f0d141d1b837a668d'
const actor = z.union([z.string().regex(/^[1-9]\d{0,15}$/).refine(value => Number.isSafeInteger(Number(value))),
  z.number().int().positive()]).transform(String)

/** Private music service credentials, never projected into renderer state. */
export const doubanNativeGrantSchema = z.object({
  musicid: actor, musickey: z.string().min(1), openid: z.string(), unionid: z.string(),
  refresh_token: z.string(), access_token: z.string(), refresh_key: z.string(),
  encrypt_uin: z.string().nullish().transform(value => value ?? ''),
})

/** Credentials issued by the native Login RPC. */
export type DoubanNativeGrant = z.infer<typeof doubanNativeGrantSchema>

/** Native login redirect registered by the publisher; callers must observe it without changing its origin. */
export const DOUBAN_NATIVE_CALLBACK = 'https://test.douban.com/oauth-callback'

/** Create the publisher's ordinary browser login URL.
 * @returns Public OAuth URL with the publisher's registered callback.
 */
export function doubanNativeAuthorizationUrl(): string {
  return `https://www.douban.com/service/auth2/auth?client_id=${APP_ID}&redirect_uri=${DOUBAN_NATIVE_CALLBACK}&response_type=code`
}

/** Recognize the exact publisher OAuth entry point used by the trusted carrier.
 * @param value - Requested authorization URL.
 * @returns Whether every URL field matches the bundled publisher entry point.
 */
export function isDoubanNativeAuthorizationUrl(value: string): boolean {
  return value === doubanNativeAuthorizationUrl()
}

/** Extract a code from a first-party callback observed by the attempt's trusted window.
 * @param value - Navigation URL; callers must separately bind the window to its local attempt.
 * @returns The single nonempty code, or undefined for any rejected callback.
 */
export function parseDoubanNativeCallback(value: string): string | undefined {
  const url = URL.parse(value)
  if (!url || url.origin !== 'https://test.douban.com' || url.pathname !== '/oauth-callback'
    || url.username || url.password || url.hash || url.searchParams.getAll('code').length !== 1
    || url.searchParams.has('error')) return undefined
  const code = url.searchParams.get('code')
  return code && code.length <= 4096 && !/[\r\n]/.test(code) ? code : undefined
}

/** Native read-only RPC transport. Errors exclude provider response bodies and credentials. */
export class DoubanNativeProtocol {
  constructor(private readonly fetcher: typeof fetch, private readonly maxResponseBytes: number) {}

  /** Exchange a code observed from the provider's callback and verify the resulting actor.
   * @param code - Single-use authorization code from the trusted login window.
   * @param signal - Attempt cancellation and request timeout.
   * @returns Private grant and a verified owner-safe account view.
   */
  async exchange(code: string, signal: AbortSignal): Promise<{ grant: DoubanNativeGrant; account: DoubanNativeConnection }> {
    if (!code || code.length > 4096 || /[\r\n]/.test(code)) throw new FeedAccountError('invalid-input')
    const reply = await this.rpc('music.login.LoginServer', 'Login', { code, strAppid: APP_ID, loginMode: 1 }, undefined, signal, true)
    const parsed = doubanNativeGrantSchema.safeParse(reply)
    if (!parsed.success) throw new FeedAccountError('protocol')
    const account = await this.currentActor(parsed.data, signal)
    return { grant: parsed.data, account }
  }

  /** Refresh the publisher's native login key without another interactive authorization.
   * @param grant - Current native login credentials.
   * @param signal - Request cancellation and timeout.
   * @returns Reverified same-actor credentials; a changed actor rejects.
   */
  async refresh(grant: DoubanNativeGrant, signal: AbortSignal): Promise<{ grant: DoubanNativeGrant; account: DoubanNativeConnection }> {
    const reply = await this.rpc('music.login.LoginServer', 'Login', {
      openid: grant.openid, unionid: grant.unionid, musicid: Number(grant.musicid), musickey: grant.musickey,
      refresh_key: grant.refresh_key, strAppid: APP_ID, loginMode: 2,
    }, grant, signal)
    const parsed = doubanNativeGrantSchema.safeParse(reply)
    if (!parsed.success || parsed.data.musicid !== grant.musicid) throw new FeedAccountError('reconnect-required')
    const account = await this.currentActor(parsed.data, signal)
    return { grant: parsed.data, account }
  }

  /** Verify the grant against the native current-account endpoint.
   * @param grant - Private service credentials.
   * @param signal - Request cancellation.
   * @returns Matching actor and display name; a mismatch never creates a connection.
   */
  async currentActor(grant: DoubanNativeGrant, signal: AbortSignal): Promise<DoubanNativeConnection> {
    const reply = await this.rpc('music.login.Basicinfo', 'CallBlackKeyBasicInfo', {}, grant, signal)
    const profile = z.object({ musicid: actor, name: z.string().trim().min(1) }).safeParse(reply)
    if (!profile.success || profile.data.musicid !== grant.musicid) throw new FeedAccountError('reconnect-required')
    return { actor: profile.data.musicid, account: profile.data.name }
  }

  /** Read a native producer while retaining the login identity on the wire.
   * @param module - Exact first-party service module.
   * @param method - Exact method called by the native consumer.
   * @param param - Native request fields.
   * @param grant - Private service grant, when required.
   * @param signal - Caller cancellation and timeout.
   * @param login - Whether this is the Douban code exchange.
   * @returns The successful module's JSON data; an application failure is never an empty feed.
   */
  async rpc(module: string, method: string, param: Readonly<Record<string, unknown>>, grant: DoubanNativeGrant | undefined,
    signal: AbortSignal, login = false): Promise<unknown> {
    const comm = { format: 'json', ct: '11', cv: '70010201', tmeAppID: 'fm',
      ...((login || grant) && { tmeLoginType: '12' }),
      ...(grant && { uin: grant.musicid, musicid: grant.musicid, qq: grant.musicid, authst: grant.musickey,
        open_id: grant.openid, wxopenid: grant.openid, wxunionid: grant.unionid, encrypt_uin: grant.encrypt_uin, token_expiresAt: '0',
        access_token: grant.access_token, refresh_token: grant.refresh_token, wxrefresh_token: grant.refresh_token }),
    }
    const response = await this.fetcher(API, { method: 'POST', redirect: 'error', signal,
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ comm, request: { module, method, param } }) })
    if (!response.ok) {
      await response.body?.cancel()
      throw new FeedAccountError(accountHttpError(response.status))
    }
    let raw: unknown
    try { raw = await (await boundedFeedResponse(response, signal, this.maxResponseBytes)).json() } catch (error) { void error; throw new FeedAccountError('protocol') }
    const parsed = z.object({ code: z.number(), request: z.object({ code: z.number(), data: z.unknown().optional() }) }).safeParse(raw)
    if (!parsed.success) throw new FeedAccountError('protocol')
    if (parsed.data.code !== 0 || parsed.data.request.code !== 0) {
      const code = parsed.data.code || parsed.data.request.code
      throw new FeedAccountError([1000, 20251, 20252].includes(code) ? 'reconnect-required' : 'denied')
    }
    if (!Object.hasOwn(parsed.data.request, 'data')) throw new FeedAccountError('protocol')
    return parsed.data.request.data
  }
}
