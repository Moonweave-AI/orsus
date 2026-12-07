/** Native producer fixtures follow StayReal/Lqm's consumer request fields, not the public marketing website. */
import { brandString } from '@moonweaveai/cantilune-brand'
import { machine, release, type as osType } from 'node:os'
import { describe, expect, it } from 'vitest'
import { FeedCollection } from '../../src/collection.ts'
import { BeRealNativeProtocol, beRealNativeGrantSchema } from '../../src/platform-batches/wave7/bereal-native-protocol.ts'
import { nativeHome, nativeIdentity, nativeLogin, nativeState, nativeToken } from './bereal-native-fixture.ts'
import type { BeRealNativeRpcRequest } from '../../src/platform-batches/wave7/bereal-native-rpc.ts'
import type { FeedSourceId } from '../../src/types.ts'

const deviceId = '10000000-0000-4000-8000-000000000001'
const accessToken = 'native-access-token-fixture-000001'
const refreshToken = 'native-refresh-token-fixture-000001'
const owner = { id: 'fixture-owner-uid', username: 'owner' }
const actor = { ...owner, fullname: 'Owner' }
const grant = beRealNativeGrantSchema.parse({ deviceId, accountId: owner.id, account: owner.username, accessToken, refreshToken,
  expiresAt: '2099-01-01T00:00:00.000Z' })

function fixture() {
  const rpcReplies: Uint8Array[] = []
  const rpcRequests: BeRealNativeRpcRequest[] = []
  const requests: { url: URL; init: RequestInit | undefined }[] = []
  const replies: Response[] = []
  const fetcher: typeof fetch = async (input, init) => {
    requests.push({ url: new URL(input instanceof Request ? input.url : input), init })
    expect(init?.redirect).toBe('error')
    const reply = replies.shift()
    if (!reply) throw new Error('Missing native response')
    return reply
  }
  const protocol = new BeRealNativeProtocol(fetcher, 1_048_576, async (request) => {
    rpcRequests.push(request)
    const reply = rpcReplies.shift()
    if (!reply) throw new Error('Missing native RPC response')
    return reply
  })
  const json = (value: unknown) => replies.push(Response.json(value))
  return { protocol, requests, replies, rpcReplies, rpcRequests, json }
}

describe('BeReal native protocol', () => {
  it('uses the consumer SDK proof, explicit SMS and current phone proof LOGIN RPC before confirming an existing actor', async () => {
    const f = fixture()
    const challenge = f.protocol.prepare(AbortSignal.timeout(1000))
    expect(challenge.kind).toBe('prelude')
    expect(challenge.sdkKey).toMatch(/^sdk_/u)
    expect(f.requests).toHaveLength(0)
    f.json({ status: '0', vonageRequestId: 'provider-sms-request' })
    const dispatch = '1b29db95-03e7-4ad7-862a-29004da0a3c6'
    const requestId = await f.protocol.send('+33123456789', deviceId, dispatch, AbortSignal.timeout(1000))
    const smsBody = f.requests[0]?.init?.body
    if (typeof smsBody !== 'string') throw new Error('Missing native SMS body')
    expect(JSON.parse(smsBody)).toEqual({ phoneNumber: '+33123456789', deviceId, stableDeviceId: deviceId,
      tokens: [{ identifier: 'PR', token: dispatch }] })
    f.json({ status: '0', phoneVerifiedToken: 'provider-current-phone-proof-fixture', token: 'unused-legacy-token', uid: 'different-legacy-uid' })
    f.rpcReplies.push(nativeIdentity(), nativeLogin())
    f.json(actor)
    expect(await f.protocol.verify(requestId, '123456', '+33123456789', deviceId, AbortSignal.timeout(1000))).toMatchObject({
      kind: 'granted', grant: { accountId: owner.id, account: 'owner', deviceId, accessToken, refreshToken },
    })
    expect(f.requests.map(request => request.url.pathname)).toEqual([
      '/api/vonage/request-code', '/api/vonage/check-code', '/api/person/me',
    ])
    const headers = new Headers(f.requests[2]?.init?.headers)
    expect(headers.get('authorization')).toBe(`Bearer ${accessToken}`)
    expect(headers.get('bereal-device-id')).toBe(deviceId)
    expect(headers.get('bereal-platform')).toBe('android')
    expect(headers.get('bereal-app-version')).toBe('3.99.1')
    expect(headers.get('bereal-os-version')).toBe(release())
    expect(headers.get('bereal-device')).toBe(`${osType()} ${machine()} ${release()}`)
    expect(Buffer.from(headers.get('bereal-signature') ?? '', 'base64').toString().split(':')[1]).toMatch(/^\d{13}$/u)
    expect(Buffer.from(headers.get('bereal-signature') ?? '', 'base64').subarray(0, 2).toString()).toBe('1:')
    expect(f.requests.every(request => request.url.protocol === 'https:')).toBe(true)
    await expect(f.protocol.send('+33123456789', deviceId, 'arbitrary', AbortSignal.timeout(1000))).rejects.toMatchObject({ code: 'invalid-input' })
    expect(f.requests).toHaveLength(3)
  })

  it('retains actual friend posts for F2 and the exact selected native author for F5', async () => {
    const f = fixture()
    f.json(actor); f.rpcReplies.push(nativeHome(), nativeState()); f.json(actor)
    const items = await f.protocol.collect(grant, 'F2', undefined, 20, AbortSignal.timeout(1000))
    expect(items.map(item => item.id)).toEqual(['native-post-0001', 'native-post-0002'])
    expect(f.rpcRequests.at(-2)?.method).toBe('/public.home.v2.FeedService/GetHomeFeed')
    expect(items[0]?.content?.text).toContain('First native caption')
    expect(items[0]?.content?.text).toContain('<img src="https://cdn-us1.bereal.network/Photos/friend-uid/post/photo.webp"')
    f.json(actor); f.rpcReplies.push(nativeHome(), nativeState()); f.json(actor)
    const selected = await f.protocol.collect(grant, 'F5', '@another', 20, AbortSignal.timeout(1000))
    expect(selected.map(item => item.id)).toEqual(['native-post-0002'])
    const collection = new FeedCollection(1_048_576)
    const source = brandString<FeedSourceId>('bereal')
    collection.retain(source, 'F5', 'another', { status: 'ok', fetchedAt: '2026-11-07T12:00:00.000Z', items: selected })
    const found = collection.search({ mode: 'collected', source, query: 'Second native caption' })
    if (found.status !== 'ok' || !found.items[0]) throw new Error('Missing native retained post')
    const retained = collection.readItem(found.items[0].ref)
    expect(retained).toMatchObject({ status: 'ok', hit: { item: { id: 'native-post-0002' } }, content: { kind: 'full', format: 'html' } })
    if (retained.status !== 'ok' || retained.content.kind === 'unavailable') throw new Error('Missing retained native body')
    expect(retained.content.text).toContain('Second native caption')
  })

  it('preserves the authoritative daily-post gate and rejects a switched account', async () => {
    const locked = fixture()
    locked.json(actor); locked.rpcReplies.push(nativeHome(), nativeState([]))
    await expect(locked.protocol.collect(grant, 'F2', undefined, 20, AbortSignal.timeout(1000))).rejects.toMatchObject({ code: 'denied' })
    const switched = fixture()
    switched.json(actor); switched.rpcReplies.push(nativeHome(), nativeState()); switched.json({ ...actor, id: 'changed-account' })
    await expect(switched.protocol.collect(grant, 'F2', undefined, 20, AbortSignal.timeout(1000))).rejects.toMatchObject({ code: 'reconnect-required' })
  })

  it('requires first-party registration and rejects an account switch during verification or refresh', async () => {
    const fresh = fixture()
    fresh.json({ status: '0', phoneVerifiedToken: 'provider-current-phone-proof-fixture' })
    fresh.rpcReplies.push(nativeIdentity(), nativeLogin(owner.id, { hasProfile: false }))
    await expect(fresh.protocol.verify('sms-request', '123456', '+33123456789', deviceId, AbortSignal.timeout(1000))).resolves.toEqual({ kind: 'registration-required' })
    expect(fresh.requests).toHaveLength(1)
    const switched = fixture()
    switched.rpcReplies.push(nativeToken())
    switched.json({ ...actor, id: 'different-account' })
    await expect(switched.protocol.refresh(grant, AbortSignal.timeout(1000))).rejects.toMatchObject({ code: 'reconnect-required' })
    const denied = fixture()
    denied.replies.push(new Response('not authorized', { status: 401 }))
    await expect(denied.protocol.collect(grant, 'F2', undefined, 20, AbortSignal.timeout(1000))).rejects.toMatchObject({ code: 'reconnect-required' })
  })

  it('rejects legacy token substitution, nonzero OTP status, additional verification and an inconsistent current actor', async () => {
    for (const raw of [
      { status: '0', token: 'unused-legacy-firebase-token', uid: owner.id },
      { status: '16', phoneVerifiedToken: 'provider-current-phone-proof-fixture' },
    ]) {
      const f = fixture()
      f.json(raw)
      await expect(f.protocol.verify('sms-request', '123456', '+33123456789', deviceId, AbortSignal.timeout(1000))).rejects.toBeDefined()
      expect(f.rpcRequests).toHaveLength(0)
    }
    const extra = fixture()
    extra.json({ status: '0', phoneVerifiedToken: 'provider-current-phone-proof-fixture' })
    extra.rpcReplies.push(nativeIdentity(), nativeLogin(owner.id, { verification: true }))
    await expect(extra.protocol.verify('sms-request', '123456', '+33123456789', deviceId, AbortSignal.timeout(1000))).resolves.toEqual({ kind: 'verification-required' })
    expect(extra.requests).toHaveLength(1)
    const ongoing = fixture()
    ongoing.json({ status: '0', phoneVerifiedToken: 'provider-current-phone-proof-fixture' })
    ongoing.rpcReplies.push(nativeIdentity(true))
    await expect(ongoing.protocol.verify('sms-request', '123456', '+33123456789', deviceId, AbortSignal.timeout(1000)))
      .resolves.toEqual({ kind: 'verification-required' })
    expect(ongoing.rpcRequests.map(request => request.method)).toEqual([
      '/public.auth.v2.IdentityVerificationService/FindIdentityVerificationByPhoneNumber',
    ])
    const unknown = fixture()
    unknown.json({ status: '0', phoneVerifiedToken: 'provider-current-phone-proof-fixture' })
    await expect(unknown.protocol.verify('sms-request', '123456', '+33123456789', deviceId, AbortSignal.timeout(1000))).rejects.toThrow()
    expect(unknown.rpcRequests).toHaveLength(1)
    const changed = fixture()
    changed.json({ status: '0', phoneVerifiedToken: 'provider-current-phone-proof-fixture' })
    changed.rpcReplies.push(nativeIdentity(), nativeLogin())
    changed.json({ ...actor, id: 'another-current-actor' })
    await expect(changed.protocol.verify('sms-request', '123456', '+33123456789', deviceId, AbortSignal.timeout(1000))).rejects.toMatchObject({ code: 'protocol' })
  })
})
