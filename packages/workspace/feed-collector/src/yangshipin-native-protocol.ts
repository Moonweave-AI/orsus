/** Yangshipin publisher-native SMS, account issuer, and following gateway protocol. */
import { randomInt, randomUUID } from 'node:crypto'
import { arch, platform, release } from 'node:os'
import { gzipSync, gunzipSync } from 'node:zlib'
import type { Branded } from '@moonweaveai/cantilune-brand'
import { z } from 'zod'
import { accountHttpError, FeedAccountError } from './account-errors.ts'
import { boundedFeedResponse } from './bounded-fetch.ts'
import { decodeYangshipinJce, encodeYangshipinJce, yangshipinJceStruct, type YangshipinJceStruct } from './yangshipin-native-jce.ts'
import type { YangshipinNativeChallengeAnswer } from './yangshipin-native-types.ts'

const gateway = 'https://jacc.ysp.cctv.cn'
const protocolVersion = '3.5.6.26102'
const protocolVersionCode = 305060
const secret = z.string().min(1).max(16_384).regex(/^[^\u0000-\u0020\u007f]+$/)

/** Private native account identity and provider-issued video credential. */
export const yangshipinNativeGrantSchema = z.object({
  userId: z.string().regex(/^[1-9]\d{0,18}$/).transform(value => value as YangshipinNativeUserId),
  accessToken: secret, account: z.string().min(1).max(256) })
/** Opaque publisher account identifier encoded in the native LoginToken. */
export type YangshipinNativeUserId = Branded<'YangshipinNativeUserId'>
/** Native credentials retained only by the Host credential provider. */
export type YangshipinNativeGrant = z.infer<typeof yangshipinNativeGrantSchema>

/** Truthful carrier metadata; mobile protocol constants are compatibility fields. */
export const yangshipinNativeClientSchema = z.object({ userAgent: z.string().min(1).max(2048).regex(/^[\x20-\x7e]+$/),
  system: z.string().min(1).max(256), device: z.string().min(1).max(256), screenWidth: z.number().int().nonnegative(),
  screenHeight: z.number().int().nonnegative(), densityDpi: z.number().int().nonnegative(), maxResponseBytes: z.number().int().positive() })
/** Native gateway carrier settings resolved by the Host. */
export type YangshipinNativeClient = z.infer<typeof yangshipinNativeClientSchema>

/** Resolve carrier facts without asking the owner for SDK or hardware identifiers.
 * @param display - Current display, or undefined for a Host without a screen.
 * @param maxResponseBytes - Existing Feed decoded response limit.
 * @returns Validated metadata identifying Cantilune and its actual OS; Android platform/version flags reproduce the publisher protocol.
 */
export function resolveYangshipinNativeClient(
  display: { width: number; height: number; scaleFactor: number } | undefined,
  maxResponseBytes: number,
): YangshipinNativeClient {
  const parsed = yangshipinNativeClientSchema.safeParse({ userAgent: `Cantilune Desktop (${platform()}; ${arch()})`, system: `${platform()} ${release()}`,
    device: `Cantilune Desktop ${arch()}`, screenWidth: display?.width ?? 0, screenHeight: display?.height ?? 0,
    densityDpi: display ? Math.round(display.scaleFactor * 96) : 0, maxResponseBytes })
  if (!parsed.success) throw new FeedAccountError('invalid-input')
  return parsed.data
}

/** Native SMS settlement. Only `sent` acknowledges an accepted SMS request. */
export type YangshipinNativeSendResult = { kind: 'sent' } | { kind: 'challenge'; challenge: { kind: 'tencent'; captchaId: '2041992472' } }
/** Existing-account issuer settlement after OTP validation. */
export type YangshipinNativeVerifyResult = { kind: 'granted'; grant: YangshipinNativeGrant } | { kind: 'verification-required' }

function failure(): never { throw new FeedAccountError('protocol') }
function numberField(fields: YangshipinJceStruct, tag: number): number {
  const value = fields[tag]
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : failure()
}
function textField(fields: YangshipinJceStruct, tag: number): string {
  const value = fields[tag]
  return typeof value === 'string' ? value : failure()
}
function bytesField(fields: YangshipinJceStruct, tag: number): Uint8Array {
  const value = fields[tag]
  return value instanceof Uint8Array ? value : failure()
}

/** Encode the publisher's unified JCE and gzip gateway envelope.
 * @param command - Exact native command discriminator.
 * @param requestId - Local positive int32 request identifier.
 * @param guid - Persistent local installation identifier.
 * @param content - Encoded RequestCommand contents.
 * @returns Native binary request without fabricated hardware attestation.
 */
export function encodeYangshipinNativeEnvelope(command: number, requestId: number, guid: string, content: Uint8Array): Buffer {
  const inner = Buffer.alloc(content.length + 17)
  inner[0] = 38; inner.writeInt32BE(inner.length, 1); inner[5] = 1; inner.set(content, 16); inner[inner.length - 1] = 40
  const compressed = gzipSync(inner)
  const outer = Buffer.alloc(90 + compressed.length)
  outer[0] = 19; outer.writeInt32BE(outer.length, 1); outer.writeUInt16BE(2, 5); outer.writeUInt16BE(65281, 7)
  outer.writeUInt16BE(command, 9); outer.writeBigInt64BE(BigInt(requestId), 13); outer.writeInt32BE(531, 21)
  outer.writeInt32BE(10012, 25); Buffer.from(guid).copy(outer, 37, 0, 32); outer[69] = 1
  outer.writeInt32BE(protocolVersionCode, 70); outer.writeInt32BE(inner.length, 85); compressed.copy(outer, 89); outer[outer.length - 1] = 3
  return outer
}

/** Validate a gateway envelope before interpreting any account or content fields.
 * @param input - Bounded HTTP response body.
 * @param command - Requested native command.
 * @param requestId - Local request identifier expected in both response headers.
 * @param maxBytes - Decoded gzip limit.
 * @param expectedUser - Exact connected actor required for a content read.
 * @returns Publisher response payload as numeric JCE field tags.
 */
export function decodeYangshipinNativeEnvelope(
  input: Uint8Array, command: number, requestId: number, maxBytes: number,
  expectedUser?: string,
): YangshipinJceStruct {
  try {
    const bytes = Buffer.from(input)
    if (bytes.length < 90 || bytes[0] !== 19 || bytes.readInt32BE(1) !== bytes.length || bytes.readUInt16BE(7) !== 65281
      || bytes.readUInt16BE(11) !== 0 || bytes.readBigInt64BE(13) !== BigInt(requestId)
      || bytes.readInt32BE(25) !== 10012 || bytes.at(-1) !== 3) failure()
    const flags = bytes.readInt32BE(21), sessionLength = bytes.readUInt16BE(81)
    if (85 + sessionLength > bytes.length) failure()
    const extLength = bytes.readUInt16BE(83 + sessionLength), offset = 85 + sessionLength + extLength
    if (offset + 4 >= bytes.length) failure()
    const length = bytes.readInt32BE(offset)
    const encoded = bytes.subarray(offset + 4, -1)
    const inner = flags & 2 ? flags & 16 ? gunzipSync(encoded, { maxOutputLength: maxBytes }) : failure() : encoded
    if (inner.length !== length || inner.length > maxBytes || inner.length < 17 || inner[0] !== 38
      || inner.readInt32BE(1) !== inner.length || inner.at(-1) !== 40) failure()
    const response = decodeYangshipinJce(inner.subarray(16, -1)), head = yangshipinJceStruct(response[0])
    if (numberField(head, 0) !== requestId || numberField(head, 1) !== command) failure()
    if (numberField(head, 2) !== 0) throw new FeedAccountError('reconnect-required')
    if (expectedUser !== undefined && textField(head, 3) !== expectedUser) throw new FeedAccountError('reconnect-required')
    return decodeYangshipinJce(bytesField(response, 1))
  } catch (error) { if (error instanceof FeedAccountError) throw error; return failure() }
}

/** Native phone calling-code validation.
 * @param countryCode - Native supported calling code.
 * @param phone - National mobile number.
 * @returns Validated national number; the publisher SMS producer currently specifies China calling code 86.
 */
export function yangshipinNativeMobile(countryCode: string, phone: string): string {
  if (countryCode !== '86' || !/^1\d{10}$/.test(phone)) throw new FeedAccountError('invalid-input')
  return phone
}

/** Exact publisher-native consumer client; SMS is requested only by an owner-driven account operation. */
export class YangshipinNativeProtocol {
  constructor(private readonly client: YangshipinNativeClient, private readonly fetcher: typeof fetch) {}

  /** Request an SMS or return the native issuer's interactive verification requirement.
   * @param mobile - Validated national phone number.
   * @param deviceId - Persistent local installation identifier.
   * @param signal - Owner deadline and cancellation.
   * @param answer - Official Tencent widget result, supplied only for a pending challenge.
   * @returns Explicit SMS acceptance or Tencent challenge. Delivery is never automatically retried.
   */
  async send(mobile: string, deviceId: string, signal: AbortSignal,
    answer?: YangshipinNativeChallengeAnswer): Promise<YangshipinNativeSendResult> {
    if (answer && (answer.ticket.startsWith('trerror_') || !secret.safeParse(answer.ticket).success
      || !secret.safeParse(answer.randStr).success)) throw new FeedAccountError('invalid-input')
    const data = await this.request(24680, { 0: '1400227916', 1: mobile, 2: '', 3: 'ONE', 4: answer?.ticket ?? '', 5: answer?.randStr ?? '', 6: '86' }, deviceId, signal)
    const code = numberField(data, 0)
    if (code === 2015) return { kind: 'challenge', challenge: { kind: 'tencent', captchaId: '2041992472' } }
    if (code !== 0) throw new FeedAccountError('denied')
    return { kind: 'sent' }
  }

  /** Exchange the owner-entered SMS code for an exact native actor and video token.
   * @param mobile - Attempt's national phone number.
   * @param code - Six-digit owner-entered SMS code.
   * @param deviceId - Attempt's local installation identifier.
   * @param signal - Owner deadline and cancellation.
   * @returns Verified native grant, or a first-party account recovery requirement.
   */
  async verify(mobile: string, code: string, deviceId: string, signal: AbortSignal): Promise<YangshipinNativeVerifyResult> {
    if (!/^\d{6}$/.test(code)) throw new FeedAccountError('invalid-input')
    const guid = deviceId.replaceAll('-', '')
    const data = await this.request(59986, { 0: [{ 0: 104, 1: { 0: '', 1: mobile, 2: '', 3: '', 4: code, 5: 0 } }],
      1: { 0: 8, 1: '', 2: guid, 3: deviceId, 4: 'Cantilune' } }, deviceId, signal)
    if (numberField(data, 0) !== 0) throw new FeedAccountError('denied')
    if (data[4] === 1) return { kind: 'verification-required' }
    const inner = yangshipinJceStruct(data[3]), id = inner[0]
    if (typeof id !== 'bigint' && !(typeof id === 'number' && Number.isSafeInteger(id))) failure()
    const userId = String(id), user = yangshipinJceStruct(yangshipinJceStruct(data[2])[0])
    const actor = user[6]
    if (actor !== undefined && ((typeof actor !== 'bigint' && !(typeof actor === 'number' && Number.isSafeInteger(actor)))
      || String(actor) !== userId)) failure()
    const label = typeof user[0] === 'string' && user[0].trim() ? user[0].trim() : userId
    const grant = yangshipinNativeGrantSchema.safeParse({ userId, accessToken: textField(inner, 1), account: `${label} (${userId})` })
    if (!grant.success) failure()
    return { kind: 'granted', grant: grant.data }
  }

  /** Read the current first page of the native following channel.
   * @param grant - Current exact actor and video token.
   * @param deviceId - Persistent local installation identifier.
   * @param signal - Read deadline and cancellation.
   * @returns Actor-fenced FeedListResponse for channel 510103.
   */
  async following(grant: YangshipinNativeGrant, deviceId: string, signal: AbortSignal): Promise<YangshipinJceStruct> {
    return this.request(24608, { 0: '510103', 1: 'home_feed', 2: '', 3: '', 8: new Map([['refresh_type', 'init_loading']]) }, deviceId, signal, grant)
  }

  private async request(command: number, data: YangshipinJceStruct, deviceId: string, signal: AbortSignal,
    grant?: YangshipinNativeGrant): Promise<YangshipinJceStruct> {
    const requestId = randomInt(1, 2147483647), requestKey = randomUUID(), guid = deviceId.replaceAll('-', '')
    const qua = { 0: protocolVersion, 1: String(protocolVersionCode), 2: this.client.screenWidth, 3: this.client.screenHeight,
      4: 3, 5: this.client.system, 6: 1, 7: 0, 8: this.client.densityDpi, 9: 'Cantilune', 16: requestKey, 20: deviceId, 21: this.client.device }
    const token: YangshipinJceStruct[] = grant ? [{ 0: '', 1: 9, 2: Buffer.from(grant.accessToken), 3: grant.userId, 4: 0 }] : []
    const header = { 0: requestId, 1: command, 2: qua, 3: '1200013', 4: guid, 5: token, 6: {}, 7: [], 8: 0, 9: 0, 10: 0 }
    const body = encodeYangshipinNativeEnvelope(command, requestId, guid, encodeYangshipinJce({ 0: header, 1: encodeYangshipinJce(data) }))
    if (body.length > this.client.maxResponseBytes) throw new FeedAccountError('invalid-input')
    try {
      const raw = await this.fetcher(gateway, { method: 'POST', redirect: 'error', signal,
        headers: { 'content-type': 'application/octet-stream', 'user-agent': this.client.userAgent,
          JceGodId: String(command), 'request-id': requestKey }, body: Uint8Array.from(body) })
      if (!raw.ok) { await raw.body?.cancel(); throw new FeedAccountError(accountHttpError(raw.status)) }
      const response = await boundedFeedResponse(raw, signal, this.client.maxResponseBytes)
      return decodeYangshipinNativeEnvelope(new Uint8Array(await response.arrayBuffer()), command, requestId,
        this.client.maxResponseBytes, grant?.userId)
    } catch (error) {
      if (signal.aborted) throw signal.reason
      if (error instanceof FeedAccountError) throw error
      throw new FeedAccountError('unavailable')
    }
  }
}
