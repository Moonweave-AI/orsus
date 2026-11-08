/** Standard-client Kugou QR and authenticated self endpoints. */
import { constants, createCipheriv, createDecipheriv, createHash, createPublicKey, publicEncrypt, randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { accountHttpError, FeedAccountError } from './account-errors.ts'
import { boundedFeedResponse } from './bounded-fetch.ts'

const LOGIN = 'https://login-user.kugou.com'
const GATEWAY = 'https://gateway.kugou.com'
const APP = '1005'
const VERSION = '20489'
const USER_AGENT = 'Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi'
const MAX_JSON = 131_072

// Fixed public client protocol constants, documented by TuneWeave at 84bc7b34935198caa40f612876f4624a17b40221.
const WEB_SALT = 'NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt'
const ANDROID_SALT = 'OIlwieks28dk2k092lksi2UIkp'
const CLIENT_BLOCK_KEY = Buffer.from('90b8382a1bb4ccdcf063102053fd75b8')
const PUBLIC_MODULUS = 'c8006ed03842d2628209bd314984ca5ed6cfe06e30c95f9d4704d9c49791d7a935ba950ecb0bc8ebf5f5994f0bac927a7eb151b3c1de343303fa539c83136eccfd7d7e511e2dbce18eaa9f784c9b50d443e75865979e0a5e216e46c684066a8d6b998580bbaa22d73f5790286bb14742e83244e44db6d707ffe162c5c7002d45'

/** Provider page encoded in the QR code shown to the owner. */
export const kugouQrPage = 'https://h5.kugou.com/apps/loginQRCode/html/index.html'

const uidText = z.string().regex(/^[1-9][0-9]{0,19}$/).refine(value => value.length < 20 || value <= '18446744073709551615')
const uid = z.union([uidText, z.number().int().positive().max(Number.MAX_SAFE_INTEGER).transform(String)])
const token = z.string().regex(/^[!-~]{1,16384}$/).refine(value => value !== 'null' && value !== 'undefined')
const dfid = z.string().regex(/^[A-Za-z0-9]{24}$/)
const qrKey = z.string().regex(/^[A-Za-z0-9_-]{16,128}$/)
const envelope = z.object({ status: z.number().int(), error_code: z.number().int(), data: z.unknown().optional() })
const tokenFields = z.object({ userid: uid.optional(), user_id: uid.optional(), uid: uid.optional(), token: token.optional(),
  dfid: dfid.optional(), secu_params: z.string().regex(/^(?:[0-9a-f]{32}){1,4096}$/i).optional() })

/** Strict version-independent fields shared by the Standard feed readers and the secure store. */
export const kugouNativeSessionSchema = z.object({
  userId: uidText,
  token,
  device: z.object({ guid: z.uuidv4(), mid: z.string().regex(/^[1-9][0-9]{0,38}$/), dfid: dfid.optional() })
    .refine(device => device.mid === midFor(device.guid)),
})

/** Host-only Standard account credentials. */
export type KugouNativeSession = z.infer<typeof kugouNativeSessionSchema>
type Device = KugouNativeSession['device']

function midFor(guid: string): string {
  return BigInt('0x' + createHash('md5').update(guid).digest('hex')).toString()
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) throw new FeedAccountError('protocol')
  return result.data
}

function signature(salt: string, query: Record<string, string>, body: string): string {
  const fields = Object.keys(query).sort().map(key => `${key}=${query[key]}`).join('')
  return createHash('md5').update(salt + fields + body + salt).digest('hex')
}

/** Sign the exact query and body bytes using the public Standard client protocol.
 * @param query - Request fields before adding the signature.
 * @param body - Exact transmitted UTF-8 body.
 * @returns Native signature.
 */
export function kugouAndroidSignature(query: Record<string, string>, body: string): string {
  return signature(ANDROID_SALT, query, body)
}

/** Construct the Standard account request fields.
 * @param session - Verified native account.
 * @param seconds - Current Unix time in seconds.
 * @returns Common native query fields, including Host-only credentials.
 */
export function kugouNativeParameters(session: KugouNativeSession, seconds: number): Record<string, string> {
  return { appid: APP, clientver: VERSION, clienttime: String(seconds), uuid: '-', mid: session.device.mid,
    dfid: session.device.dfid ?? '-', userid: session.userId, token: session.token }
}

function qrParameters(device: Device): Record<string, string> {
  return { appid: APP, clientver: VERSION, clienttime: String(Math.floor(Date.now() / 1000)), srcappid: '2919', plat: '4',
    mid: device.mid, uuid: '-', dfid: device.dfid ?? '-' }
}

async function data(fetcher: typeof fetch, url: URL, signal: AbortSignal, init: RequestInit): Promise<unknown> {
  try {
    const response = await fetcher(url, { ...init, signal, redirect: 'error' })
    if (!response.ok) {
      await response.body?.cancel()
      throw new FeedAccountError(accountHttpError(response.status))
    }
    const reply = parse(envelope, await (await boundedFeedResponse(response, signal, MAX_JSON)).json())
    if (reply.status === 0 && reply.error_code === 20017) throw new FeedAccountError('reconnect-required')
    if (reply.status !== 1 || reply.error_code !== 0 || reply.data === undefined) throw new FeedAccountError('protocol')
    return reply.data
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof FeedAccountError) throw error
    throw new FeedAccountError(error instanceof SyntaxError ? 'protocol' : 'unavailable')
  }
}

function qrRequest(path: '/v2/qrcode' | '/v2/get_userinfo_qrcode', query: Record<string, string>, fetcher: typeof fetch, signal: AbortSignal) {
  const url = new URL(path, LOGIN)
  url.search = new URLSearchParams({ ...query, signature: signature(WEB_SALT, query, '').toUpperCase() }).toString()
  return data(fetcher, url, signal, { headers: { accept: 'application/json', referer: 'https://www.kugou.com/' } })
}

/** Prepare a short-lived QR attempt with a fresh device identity.
 * @param fetcher - Direct HTTPS transport.
 * @param signal - Owner operation deadline and cancellation.
 * @returns Host-only poll key/device plus the provider page to encode.
 */
export async function startKugouQr(fetcher: typeof fetch, signal: AbortSignal): Promise<{
  device: Device
  key: string
  url: string
}> {
  const guid = randomUUID()
  const device = { guid, mid: midFor(guid) }
  const created = parse(z.object({ qrcode: qrKey }), await qrRequest('/v2/qrcode', {
    ...qrParameters(device), appid: '1001', type: '1', qrcode_txt: `${kugouQrPage}?appid=${APP}&`,
  }, fetcher, signal))
  return { device, key: created.qrcode, url: `${kugouQrPage}?appid=${APP}&qrcode=${created.qrcode}` }
}

/** Inspect the exact QR transaction until the owner confirms it.
 * @param attempt - Original QR identity and device.
 * @param fetcher - Direct HTTPS transport.
 * @param signal - Attempt deadline and cancellation.
 * @returns Explicit pending/expired state or the provisional same-device token.
 */
export async function pollKugouQr(attempt: { device: Device; key: string }, fetcher: typeof fetch, signal: AbortSignal): Promise<
  { kind: 'expired' } | { kind: 'pending' } | { kind: 'granted'; session: KugouNativeSession }
> {
  const polled = parse(z.object({ status: z.number().int(), appid: z.union([z.literal(1005), z.literal('1005')]).optional(),
    qrcode: qrKey.optional(), userid: uid.optional(), token: z.string().optional() }),
  await qrRequest('/v2/get_userinfo_qrcode', { ...qrParameters(attempt.device), qrcode: attempt.key }, fetcher, signal))
  if ((polled.qrcode && polled.qrcode !== attempt.key) || (polled.status !== 4 && polled.token)) throw new FeedAccountError('protocol')
  switch (polled.status) {
    case 0: return { kind: 'expired' as const }
    case 1:
    case 2: return { kind: 'pending' as const }
    case 4: return { kind: 'granted' as const, session: parse(kugouNativeSessionSchema,
      { userId: polled.userid, token: polled.token, device: attempt.device }) }
    default: throw new FeedAccountError('protocol')
  }
}

function rsaBlock(value: object): string {
  const plain = Buffer.from(JSON.stringify(value))
  if (plain.length > 128) throw new FeedAccountError('protocol')
  const padded = Buffer.alloc(128)
  plain.copy(padded)
  const key = createPublicKey({ format: 'jwk', key: { kty: 'RSA', e: 'AQAB', n: Buffer.from(PUBLIC_MODULUS, 'hex').toString('base64url') } })
  return publicEncrypt({ key, padding: constants.RSA_NO_PADDING }, padded).toString('hex').toUpperCase()
}

/** Encrypt the native account proof used by Kugou profile and relationship requests.
 * @param session - Verified Standard account session.
 * @param seconds - Client time in seconds from the same request.
 * @returns The uppercase RSA protocol block.
 */
export function kugouNativeTokenProof(session: KugouNativeSession, seconds: number): string {
  return rsaBlock({ token: session.token, clienttime: seconds })
}

function aesText(key: Buffer, text: string): string {
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(16))
  return Buffer.concat([cipher.update(text), cipher.final()]).toString('hex')
}

function nativePost(path: '/login.user/v5/login_by_token' | '/usercenter/v3/get_my_info', session: KugouNativeSession,
  seconds: number, body: string, fetcher: typeof fetch, signal: AbortSignal) {
  const query = { ...kugouNativeParameters(session, seconds), ...(path.startsWith('/usercenter/') && { plat: '1' }) }
  const url = new URL(path, GATEWAY)
  url.search = new URLSearchParams({ ...query, signature: kugouAndroidSignature(query, body) }).toString()
  return data(fetcher, url, signal, { method: 'POST', body, headers: { accept: 'application/json', 'content-type': 'application/json',
    'user-agent': USER_AGENT, mid: session.device.mid, dfid: session.device.dfid ?? '-', clienttime: String(seconds) } })
}

function sameValue(...values: (string | undefined)[]): string | undefined {
  const distinct = new Set(values.filter(value => value !== undefined))
  if (distinct.size > 1) throw new FeedAccountError('protocol')
  return distinct.values().next().value
}

/** Exchange the provisional QR token for the verified native account token.
 * @param session - Provisional token and original device.
 * @param fetcher - Direct HTTPS transport.
 * @param signal - Attempt deadline and cancellation.
 * @returns Replacement native token for the same user and device.
 */
export async function exchangeKugouToken(session: KugouNativeSession, fetcher: typeof fetch,
  signal: AbortSignal): Promise<KugouNativeSession> {
  const now = Date.now()
  const seconds = Math.floor(now / 1000)
  const seed = randomBytes(16).toString('hex').toUpperCase()
  const key = Buffer.from(createHash('md5').update(seed).digest('hex'))
  const body = JSON.stringify({ dfid: session.device.dfid ?? '-',
    p3: aesText(CLIENT_BLOCK_KEY, JSON.stringify({ clienttime: seconds, token: session.token })),
    plat: 1, t1: 0, t2: 0, t3: 'MCwwLDAsMCwwLDAsMCwwLDA=', pk: rsaBlock({ clienttime_ms: now, key: seed }),
    params: aesText(key, '{}'), userid: session.userId, clienttime_ms: now })
  const outer = parse(tokenFields, await nativePost('/login.user/v5/login_by_token', session, seconds, body, fetcher, signal))
  let inner: z.infer<typeof tokenFields> = {}
  if (outer.secu_params) {
    try {
      const decrypt = createDecipheriv('aes-256-cbc', key, key.subarray(16))
      const decoded = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat([decrypt.update(Buffer.from(outer.secu_params, 'hex')), decrypt.final()]))
      if (decoded.trimStart().startsWith('{')) inner = parse(tokenFields, JSON.parse(decoded))
      else inner.token = parse(token, decoded.trimStart().startsWith('"') ? JSON.parse(decoded) : decoded)
      if (inner.secu_params) throw new FeedAccountError('protocol')
    } catch (error) {
      void error
      throw new FeedAccountError('protocol')
    }
  }
  if (sameValue(outer.userid, outer.user_id, outer.uid, inner.userid, inner.user_id, inner.uid) !== session.userId) throw new FeedAccountError('protocol')
  const deviceId = sameValue(outer.dfid, inner.dfid)
  return parse(kugouNativeSessionSchema, { userId: session.userId, token: sameValue(outer.token, inner.token),
    device: { ...session.device, ...(deviceId && { dfid: deviceId }) } })
}

/** Verify the native token through the owner's self-profile endpoint.
 * @param session - Native account credentials.
 * @param fetcher - Direct HTTPS transport.
 * @param signal - Request deadline and cancellation.
 * @returns Account display name, with contact fields excluded.
 */
export async function verifyKugouProfile(session: KugouNativeSession, fetcher: typeof fetch, signal: AbortSignal): Promise<string> {
  const seconds = Math.floor(Date.now() / 1000)
  const p = kugouNativeTokenProof(session, seconds)
  const body = `{"visit_time":${seconds},"usertype":1,"p":"${p}","userid":${session.userId}}`
  const profile = parse(z.object({ userid: uid.optional(), user_id: uid.optional(), uid: uid.optional(),
    nickname: z.string().max(512).nullable().optional(), username: z.string().max(512).nullable().optional(),
    pic: z.string().max(4096).nullable().optional(), servertime: z.number().optional() }),
  await nativePost('/usercenter/v3/get_my_info', session, seconds, body, fetcher, signal))
  const reported = sameValue(profile.userid, profile.user_id, profile.uid)
  if (reported !== undefined ? reported !== session.userId : !profile.nickname && !profile.username && !profile.pic
    && !profile.servertime) {
    throw new FeedAccountError('protocol')
  }
  return profile.nickname?.trim().slice(0, 128) || '酷狗音乐'
}
