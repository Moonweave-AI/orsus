import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import type { CredentialRecord } from '@moonweaveai/cantilune-credentials'
import { expect, it, vi } from 'vitest'
import { LizhiNativeAccount } from '../src/audio-lizhi-native-account.ts'
import { decodeLizhiNative, encodeLizhiNative } from '../src/audio-lizhi-native-codec.ts'
import { lizhiNativeMobile } from '../src/audio-lizhi-native-protocol.ts'

const fixtureBytes = (name: string) => readFileSync(new URL(`./fixtures/audio-lizhi/${name}.bin`, import.meta.url))
const signal = () => new AbortController().signal
function fixture() {
  let record: CredentialRecord | undefined
  const replies: (() => Response | Promise<Response>)[] = []
  const requests: { url: string; body: Uint8Array }[] = []
  const store = {
    readRecord: async () => record,
    modifyRecord: async (_key: string, update: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) => {
      const next = await update(record)
      if (next) record = next
      return record
    },
  }
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    expect(init?.redirect).toBe('error')
    expect(new Headers(init?.headers).get('content-type')).toBe('application/octet-stream')
    expect(new Headers(init?.headers).get('version')).toBe('5')
    expect(init?.body).toBeInstanceOf(Uint8Array)
    if (!(init?.body instanceof Uint8Array)) throw new Error('Expected native bytes')
    requests.push({ url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url, body: init.body })
    const reply = replies.shift()
    if (!reply) throw new Error('Missing provider fixture')
    return reply()
  })
  const create = () => new LizhiNativeAccount(store, signal(), 5000, 60000, 1048576, fetcher)
  const binary = (name: string) => replies.push(() => new Response(fixtureBytes(name)))
  const login = () => { binary('phone-registered'); binary('issued-login'); binary('subscribed-updates') }
  return { create, requests, replies, binary, login, record: () => record, store, fetcher }
}

it('uses the native ordinary password path, verifies private subscription access and persists only the issued grant', async () => {
  const f = fixture(), account = f.create(), attempt = await account.begin()
  expect(f.fetcher).not.toHaveBeenCalled()
  const phone = lizhiNativeMobile('86', '138 0000 0000')
  f.login()
  expect(await account.finish(attempt.state, phone, 'fixture-password')).toEqual({ actor: '123456789', account: '123456789' })
  expect(f.requests.map(row => row.url)).toEqual([26, 1, 5651].map(op => `https://httpproxy101.lizhifm.com/op/${op}`))
  expect(decodeLizhiNative('PhoneRequest', f.requests[0]!.body)).toMatchObject({ phoneNumber: '+86-13800000000', type: 1, versionId: 1,
    head: { clientVersion: 156474, deviceType: 'Cantilune Desktop', channelID: 'Cantilune' } })
  expect(decodeLizhiNative('LoginRequest', f.requests[1]!.body)).toMatchObject({ mail: phone,
    password: createHash('md5').update('fixture-password').digest('hex'), network: 19, rFlag: '3', versionId: 1 })
  expect(decodeLizhiNative('SubscribeRequest', f.requests[2]!.body)).toMatchObject({ freshType: 1,
    head: { uid: '123456789', sessionKey: 'fixture-issued-session' } })
  expect(JSON.stringify(f.record())).not.toContain('fixture-password')
  expect(JSON.stringify(f.record())).not.toContain(createHash('md5').update('fixture-password').digest('hex'))
  expect(JSON.stringify(f.record())).not.toContain('13800000000')
  expect(JSON.stringify(await account.connection())).not.toContain('session')
  expect(await f.create().connection()).toEqual(await account.connection())
})

it('retains the native current subscribed-update page with exact 64-bit voice identity and native metadata coverage', async () => {
  const f = fixture(), account = f.create(), attempt = await account.begin()
  f.login(); await account.finish(attempt.state, '+86-13800000000', 'fixture-password')
  const key = (await account.accountKey())!
  f.binary('subscribed-updates')
  expect(await account.collect(signal(), key)).toMatchInlineSnapshot(`
    [
      {
        "id": "3123456789012345678",
        "publishedAt": "2026-11-06T21:20:00.000Z",
        "summary": "Fixture subscribed voice
    Fixture broadcaster
    Native voice description",
        "title": "Fixture subscribed voice",
        "url": "https://www.lizhi.fm/100001/3123456789012345678",
      },
    ]
  `)
  expect(await account.collect(signal(), 'obsolete-generation')).toBeNull()
})

it('rejects the actual anonymous native response instead of connecting or returning a successful empty page', async () => {
  expect(decodeLizhiNative('SubscribeResponse', fixtureBytes('captured-anonymous-rejection'))).toMatchObject({ rcode: 1, isLastPage: 1 })
  const f = fixture(), account = f.create(), attempt = await account.begin()
  f.binary('phone-registered'); f.binary('issued-login'); f.binary('captured-anonymous-rejection')
  await expect(account.finish(attempt.state, '+86-13800000000', 'fixture-password')).rejects.toMatchObject({ code: 'reconnect-required' })
  expect(await account.accountKey()).toBeNull()
})

it('keeps the previous issued grant when a replacement password is denied', async () => {
  const f = fixture(), account = f.create(), first = await account.begin()
  f.login(); await account.finish(first.state, '+86-13800000000', 'fixture-password')
  const key = await account.accountKey(), second = await account.begin(true)
  f.binary('phone-registered')
  f.replies.push(() => new Response(new Uint8Array(encodeLizhiNative('LoginResponse', { rcode: 1 })).buffer))
  await expect(account.finish(second.state, '+86-13800000000', 'bad-password')).rejects.toMatchObject({ code: 'denied' })
  expect(await account.accountKey()).toBe(key)
  expect(await account.connection()).toMatchObject({ actor: '123456789' })
})

it('cancels an in-flight login and fences late storage views after disconnect', async () => {
  const f = fixture(), account = f.create(), attempt = await account.begin()
  let release: (() => void) | undefined
  const gate = new Promise<void>((resolve) => { release = resolve })
  f.replies.push(async () => { await gate; return new Response(fixtureBytes('phone-registered')) })
  const finishing = account.finish(attempt.state, '+86-13800000000', 'fixture-password')
  await vi.waitFor(() => { expect(f.fetcher).toHaveBeenCalled() })
  expect(account.cancelAttempt(attempt.state)).toBe(true)
  release?.()
  await expect(finishing).rejects.toBeDefined()
  expect(await account.connection()).toBeUndefined()
  expect(await account.disconnect()).toBe(true)
})

it('rejects malformed form inputs and native protobuf before any grant can be committed', async () => {
  const f = fixture(), account = f.create(), attempt = await account.begin()
  expect(() => lizhiNativeMobile('86', 'bad phone')).toThrow()
  await expect(account.finish(attempt.state, '13800000000', 'fixture-password')).rejects.toMatchObject({ code: 'invalid-input' })
  expect(f.fetcher).not.toHaveBeenCalled()
  expect(() => decodeLizhiNative('SubscribeResponse', new Uint8Array([255]))).toThrow()
})
