import type { CredentialRecord } from '@moonweaveai/cantilune-credentials'
import { gunzipSync } from 'node:zlib'
import { readFile } from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import { YangshipinNativeAccount } from '../src/yangshipin-native-account.ts'
import { decodeYangshipinJce, encodeYangshipinJce, yangshipinJceStruct, type YangshipinJceStruct } from '../src/yangshipin-native-jce.ts'
import { decodeYangshipinNativeEnvelope, encodeYangshipinNativeEnvelope, resolveYangshipinNativeClient, yangshipinNativeMobile } from '../src/yangshipin-native-protocol.ts'
import { parseYangshipinNativePage } from '../src/yangshipin-native-collections.ts'

const guid = '10000000000040008000000000000001'
const client = { ...resolveYangshipinNativeClient(undefined, 1_048_576), userAgent: 'Cantilune/fixture' }

function page(): YangshipinJceStruct {
  const poster = { 0: 'https://img.yangshipin.cn/fixture.jpg', 1: { 0: 'Native followed video' }, 2: { 0: 'Native video summary' },
    5: { 0: 'cctvvideo://cctv.com/VideoDetailActivity?vid=v000001abcde' } }
  return { 0: 0, 2: { 0: 'refresh-buffer', 1: 'next-buffer', 2: 1 },
    4: [{ 0: '', 1: 'video-group', 2: 0, 3: 15, 4: encodeYangshipinJce({ 0: { 0: poster }, 1: { 0: 'v000001abcde' } }) }] }
}

function fixture() {
  const records = new Map<string, CredentialRecord>()
  const store = {
    readRecord: async (key: string) => records.get(key),
    modifyRecord: async (key: string, update: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) => {
      const next = await update(records.get(key)); if (next) records.set(key, next); return records.get(key)
    },
  }
  const requests: { command: number; requestId: number; head: YangshipinJceStruct; data: YangshipinJceStruct; init: RequestInit }[] = []
  const replies: ((requestId: number, command: number) => Response | Promise<Response>)[] = []
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    expect(typeof url === 'string' ? url : url instanceof URL ? url.href : url.url).toBe('https://jacc.ysp.cctv.cn')
    expect(init?.redirect).toBe('error')
    expect(init?.method).toBe('POST')
    expect(new Headers(init?.headers).get('user-agent')).toBe('Cantilune/fixture')
    if (!(init?.body instanceof Uint8Array)) throw new Error('Expected binary native request')
    const body = Buffer.from(init.body), inner = gunzipSync(body.subarray(89, -1)), outer = decodeYangshipinJce(inner.subarray(16, -1))
    const head = yangshipinJceStruct(outer[0]), requestId = Number(head[0]), command = Number(head[1])
    if (!(outer[1] instanceof Uint8Array)) throw new Error('Expected native RequestCommand body')
    expect(new Headers(init.headers).get('JceGodId')).toBe(String(command))
    requests.push({ command, requestId, head, data: decodeYangshipinJce(outer[1]), init })
    const reply = replies.shift(); if (!reply) throw new Error('Missing fixture response')
    return reply(requestId, command)
  })
  const respond = (data: YangshipinJceStruct, actor = '9007199254740993', error = 0) => {
    replies.push((id, cmd) => new Response(Uint8Array.from(encodeYangshipinNativeEnvelope(cmd, id, guid,
      encodeYangshipinJce({ 0: { 0: id, 1: cmd, 2: error, 3: actor }, 1: encodeYangshipinJce(data) })))))
  }
  const sent = () => { respond({ 0: 0, 1: '' }) }
  const granted = (id = '9007199254740993', token = 'private-native-token') => {
    respond({ 0: 0, 1: '', 2: { 0: { 0: 'Native owner', 6: BigInt(id) } }, 3: { 0: BigInt(id), 1: token, 2: 7200 }, 4: 0 }, id)
  }
  const lifetime = new AbortController()
  const account = (signal = lifetime.signal) => new YangshipinNativeAccount(store, signal, client, 1000, 60_000, fetcher)
  return { records, store, fetcher, requests, replies, respond, sent, granted, lifetime, account }
}

it('resolves carrier facts and validates the exact native SMS calling code without owner SDK configuration', () => {
  expect(client.system).toBeTruthy()
  expect(client.device).toContain('Cantilune Desktop')
  expect(client).toMatchObject({ screenWidth: 0, screenHeight: 0, densityDpi: 0 })
  expect(yangshipinNativeMobile('86', '13800000000')).toBe('13800000000')
  expect(() => yangshipinNativeMobile('1', '13800000000')).toThrow()
  expect(() => resolveYangshipinNativeClient({ width: -1, height: 1, scaleFactor: 1 }, 1_048_576)).toThrow()
})

it('issues a native actor from SMS then reads the exact following channel after restart', async () => {
  const f = fixture(), account = f.account(); f.sent()
  const attempt = await account.begin('86', '13800000000')
  expect(attempt.status).toBe('otp-sent')
  expect(JSON.stringify(attempt)).not.toContain('13800000000')
  expect(f.requests[0]?.command).toBe(24680)
  expect(f.requests[0]?.data).toEqual({ 0: '1400227916', 1: '13800000000', 2: '', 3: 'ONE', 4: '', 5: '', 6: '86' })
  const header = f.requests[0]!.head, qua = yangshipinJceStruct(header[2])
  expect(qua).toMatchObject({ 0: '3.5.6.26102', 1: '305060', 4: 3, 9: 'Cantilune', 21: client.device })
  expect(qua[10]).toBeUndefined()
  expect(qua[29]).toBeUndefined()
  f.granted()
  expect(await account.finish(attempt.state, '123456')).toEqual({ kind: 'connected', connection: { account: 'Native owner (9007199254740993)' } })
  expect(f.requests[1]?.command).toBe(59986)
  const credentials = f.requests[1]!.data[0]
  expect(Array.isArray(credentials)).toBe(true)
  expect(credentials).toEqual([{ 0: 104, 1: { 0: '', 1: '13800000000', 2: '', 3: '', 4: '123456', 5: 0 } }])
  const key = await account.accountKey(), restarted = f.account()
  expect(await restarted.accountKey()).toBe(key)
  expect(await restarted.connection()).toEqual({ account: 'Native owner (9007199254740993)' })
  f.respond(page())
  expect(await restarted.collect(new AbortController().signal, key!, 20)).toEqual([{ id: 'v000001abcde', title: 'Native followed video',
    url: 'https://www.yangshipin.cn/video/home?vid=v000001abcde', summary: 'Native video summary',
    content: { text: 'Native video summary', format: 'text', truncated: true } }])
  const read = f.requests[2]!
  expect(read.command).toBe(24608)
  expect(read.data).toEqual({ 0: '510103', 1: 'home_feed', 2: '', 3: '', 8: new Map([['refresh_type', 'init_loading']]) })
  expect(read.head[5]).toEqual([{ 0: '', 1: 9, 2: Uint8Array.from(Buffer.from('private-native-token')), 3: '9007199254740993', 4: 0 }])
  expect(read.head[4]).toBe(header[4])
  expect(JSON.stringify([...f.records.values()])).not.toContain('123456')
  expect(JSON.stringify([...f.records.values()])).not.toContain('13800000000')
})

it('requires the official Tencent callback after native error 2015 and rejects SDK fallback tickets', async () => {
  const f = fixture(), account = f.account(); f.respond({ 0: 2015, 1: 'verify' })
  const attempt = await account.begin('86', '13800000000')
  expect(attempt.challenge).toEqual({ kind: 'tencent', captchaId: '2041992472' })
  await expect(account.finish(attempt.state, '123456')).rejects.toMatchObject({ code: 'invalid-input' })
  await expect(account.answerChallenge(attempt.state, { kind: 'tencent', ticket: 'trerror_fixture', randStr: 'fixture' })).rejects.toMatchObject({ code: 'invalid-input' })
  expect(f.fetcher).toHaveBeenCalledTimes(1)
  f.sent()
  expect((await account.answerChallenge(attempt.state, { kind: 'tencent', ticket: 'official-widget-ticket', randStr: 'official-widget-random' })).status).toBe('otp-sent')
  expect(f.requests[1]?.data).toMatchObject({ 4: 'official-widget-ticket', 5: 'official-widget-random' })
})

it('preserves the previous grant when reconnect is denied or cancelled', async () => {
  const f = fixture(), account = f.account()
  f.sent(); const first = await account.begin('86', '13800000000')
  f.granted(); await account.finish(first.state, '123456')
  const key = await account.accountKey()
  f.sent(); const next = await account.begin('86', '13900000000', true)
  f.respond({ 0: -1, 1: 'wrong-code' })
  await expect(account.finish(next.state, '654321')).rejects.toMatchObject({ code: 'denied' })
  expect(await account.accountKey()).toBe(key)
  expect(account.cancelAttempt(next.state)).toBe(true)
  expect(account.cancelAttempt(next.state)).toBe(false)
  expect(await account.accountKey()).toBe(key)
})

it('rejects token-only or mismatched actor replies and recovery accounts without committing credentials', async () => {
  for (const reply of [{ 0: 0, 3: { 1: 'token' } }, { 0: 0, 2: { 0: { 0: 'Name', 6: 13 } }, 3: { 0: 12, 1: 'token' } }]) {
    const f = fixture(), account = f.account()
    f.sent(); const attempt = await account.begin('86', '13800000000'); f.respond(reply)
    await expect(account.finish(attempt.state, '123456')).rejects.toMatchObject({ code: 'protocol' })
    expect(await account.connection()).toBeUndefined()
  }
  const f = fixture(), account = f.account()
  f.sent(); const attempt = await account.begin('86', '13800000000'); f.respond({ 0: 0, 4: 1 })
  expect(await account.finish(attempt.state, '123456')).toEqual({ kind: 'verification-required' })
  expect(await account.accountKey()).toBeNull()
})

it('rejects content for a different native response actor and stops reads after disconnection', async () => {
  const f = fixture(), account = f.account()
  f.sent(); const attempt = await account.begin('86', '13800000000')
  f.granted(); await account.finish(attempt.state, '123456')
  const key = (await account.accountKey())!; f.respond(page(), 'other-actor')
  await expect(account.collect(new AbortController().signal, key, 20)).rejects.toMatchObject({ code: 'reconnect-required' })
  expect(await account.disconnect()).toBe(true)
  const calls = f.fetcher.mock.calls.length
  expect(await account.collect(new AbortController().signal, key, 20)).toBeNull()
  expect(f.fetcher).toHaveBeenCalledTimes(calls)
})

it('settles a committed grant as connected when cancellation arrives after the credential write', async () => {
  const f = fixture(), original = f.store.modifyRecord
  let written!: () => void, release!: () => void
  const barrier = new Promise<void>((resolve) => { written = resolve }), wait = new Promise<void>((resolve) => { release = resolve })
  f.store.modifyRecord = async (key, update) => { const result = await original(key, update); written(); await wait; return result }
  const account = f.account()
  f.sent(); const attempt = await account.begin('86', '13800000000'); f.granted()
  const finishing = account.finish(attempt.state, '123456'); await barrier
  expect(account.cancelAttempt(attempt.state)).toBe(false); f.lifetime.abort(); release()
  expect(await finishing).toMatchObject({ kind: 'connected' })
  expect(await account.connection()).toBeUndefined()
  expect(await f.account(new AbortController().signal).connection()).toEqual({ account: 'Native owner (9007199254740993)' })
})

it('rejects empty, roster-only, unknown-template and mismatched video pages', () => {
  expect(() => parseYangshipinNativePage({ 0: 0, 4: [] }, 20)).toThrow()
  for (const type of [26, 34, 74, 999])
    expect(() => parseYangshipinNativePage({ 0: 0, 4: [{ 3: type, 4: encodeYangshipinJce({}) }] }, 20)).toThrow()
  const wrong = { 0: { 0: { 1: { 0: 'Title' }, 5: { 0: 'cctvvideo://cctv.com/VideoDetailActivity?vid=other-video' } } }, 1: { 0: 'v000001abcde' } }
  expect(() => parseYangshipinNativePage({ 0: 0, 4: [{ 3: 15, 4: encodeYangshipinJce(wrong) }] }, 20)).toThrow()
})

it('keeps native video identity through non-content titles, lines and account recommendations', () => {
  const video = { 3: 48, 4: encodeYangshipinJce({ 0: { 0: 'Native description card' }, 1: { 0: 'Summary' },
    3: { 0: 'cctvvideo://cctv.com/VideoDetailActivity?vid=v000001abcde' } }) }
  const decoration = (type: number) => ({ 3: type, 4: encodeYangshipinJce({}) })
  expect(parseYangshipinNativePage({ 0: 0, 4: [decoration(4), decoration(12), decoration(21), video] }, 20))
    .toMatchObject([{ id: 'v000001abcde', title: 'Native description card', summary: 'Summary' }])
})

it('bounds native binary parsing, request identity, duplicate tags and decompression', () => {
  const data = encodeYangshipinJce({ 0: { 0: 42, 1: 24608, 2: 0, 3: '12' }, 1: encodeYangshipinJce(page()) })
  const body = encodeYangshipinNativeEnvelope(24608, 42, guid, data)
  expect(decodeYangshipinNativeEnvelope(body, 24608, 42, 1_048_576, '12')[0]).toBe(0)
  expect(() => decodeYangshipinNativeEnvelope(body, 24608, 43, 1_048_576, '12')).toThrow()
  expect(() => decodeYangshipinNativeEnvelope(body, 24608, 42, 32, '12')).toThrow()
  expect(() => decodeYangshipinJce(Buffer.from([12, 12]))).toThrow()
  expect(() => decodeYangshipinJce(Buffer.from([7, 127, 255, 255, 255]))).toThrow()
  expect(decodeYangshipinJce(encodeYangshipinJce({ 0: 9007199254740993n }))[0]).toBe(9007199254740993n)
})

it('matches the publisher CurLoginToken and OauthTokenInfo field encoding without a round-trip oracle', () => {
  const bytes = encodeYangshipinJce({ 0: 104, 1: { 0: '', 1: '13800000000', 2: '', 3: '', 4: '123456', 5: 0 } })
  expect(bytes.toString('hex')).toBe('00681a0600160b31333830303030303030302600360046063132333435365c0b')
})

it('discards an in-flight following response after local disconnection', async () => {
  const f = fixture(), account = f.account()
  f.sent(); const attempt = await account.begin('86', '13800000000')
  f.granted(); await account.finish(attempt.state, '123456')
  const key = (await account.accountKey())!
  let entered!: () => void, release!: () => void
  const started = new Promise<void>((resolve) => { entered = resolve })
  const pending = new Promise<void>((resolve) => { release = resolve })
  f.replies.push(async (id, cmd) => {
    entered(); await pending
    return new Response(Uint8Array.from(encodeYangshipinNativeEnvelope(cmd, id, guid,
      encodeYangshipinJce({ 0: { 0: id, 1: cmd, 2: 0, 3: '9007199254740993' }, 1: encodeYangshipinJce(page()) }))))
  })
  const reading = account.collect(new AbortController().signal, key, 20)
  await started; await account.disconnect(); release()
  expect(await reading).toBeNull()
})

it('keeps the winning reconnect when another account instance submits a stale credential generation', async () => {
  const f = fixture(), first = f.account(), second = f.account()
  f.sent(); const a = await first.begin('86', '13800000000')
  f.sent(); const b = await second.begin('86', '13900000000')
  f.granted('1001'); await first.finish(a.state, '123456')
  const key = await first.accountKey()
  f.granted('1002')
  await expect(second.finish(b.state, '123456')).rejects.toMatchObject({ code: 'expired' })
  expect(await f.account().accountKey()).toBe(key)
  expect(await f.account().connection()).toEqual({ account: 'Native owner (1001)' })
})

it('rejects the captured first-party anonymous login-and-roster response despite its success code', async () => {
  const bytes = await readFile(new URL('./fixtures/yangshipin-native-anonymous.bin', import.meta.url))
  expect(() => decodeYangshipinNativeEnvelope(bytes, 24608, 2009381240, 1_048_576, '1001'))
    .toThrow(expect.objectContaining({ code: 'reconnect-required' }))
  const decoded = decodeYangshipinNativeEnvelope(bytes, 24608, 2009381240, 1_048_576)
  expect(decoded[0]).toBe(0)
  expect(() => parseYangshipinNativePage(decoded, 20)).toThrow(expect.objectContaining({ code: 'reconnect-required' }))
})
