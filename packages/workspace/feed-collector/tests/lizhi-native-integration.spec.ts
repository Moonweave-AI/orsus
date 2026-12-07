/** The actual native account and binary producer feed Host retention without persisting submitted login credentials. */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import { credentialKey } from '@moonweaveai/cantilune-credentials'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { expect, it, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { decodeLizhiNative, encodeLizhiNative } from '../src/audio-lizhi-native-codec.ts'
import FeedController from '../src/index.ts'

const bytes = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/audio-lizhi/${name}.bin`, import.meta.url)))
const owner = { actor: '123456789', account: '123456789' }
const password = 'owner-transient-password'
const key = credentialKey('feed-collector', 'lizhi-native')

async function harness() {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const backend = new MemoryStorageBackend()
  let denyPassword = false
  let rejectSubscription = false
  let registeredGate: Promise<void> | undefined
  const requests: { op: number; body: Uint8Array }[] = []
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    expect(url.origin).toBe('https://httpproxy101.lizhifm.com')
    const op = Number(/^\/op\/(26|1|5651)$/.exec(url.pathname)?.[1])
    if (!op || !(init?.body instanceof Uint8Array)) throw new Error('Unexpected native Lizhi request')
    requests.push({ op, body: init.body })
    expect(init.method).toBe('POST')
    expect(init.redirect).toBe('error')
    expect(new Headers(init.headers).get('content-type')).toBe('application/octet-stream')
    if (op === 26) {
      await registeredGate
      return new Response(bytes('phone-registered'))
    }
    if (op === 1) {
      const reply = denyPassword ? encodeLizhiNative('LoginResponse', { rcode: 1 }) : bytes('issued-login')
      return new Response(new Uint8Array(reply).buffer)
    }
    return new Response(bytes(rejectSubscription ? 'captured-anonymous-rejection' : 'subscribed-updates'))
  })
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', backend)
    const domain = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', domain)
    ctx.provide('storageDomain', domain)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(MemoryCredentials)
    await ctx.plugin(FeedController, FeedController.Config({}))
    const invocation: RemoteInvocation = { peer, request: { namespace: 'feeds', method: 'read', args: {} },
      service: 'feedController', signal: new AbortController().signal, uplink: async function* () {} }
    const feeds = ctx.extend({ invocation }).feedController
    const source = feeds.catalog().find(row => row.name === '荔枝FM')
    const credentials = ctx.get('credentials')
    if (!source || !credentials) throw new Error('Missing native Lizhi integration services')
    return {
      ctx, feeds, source, requests, fetcher, backend, credentials,
      denyPassword: () => { denyPassword = true },
      rejectSubscription: () => { rejectSubscription = true },
      blockRegistration: (gate: Promise<void>) => { registeredGate = gate },
      async close() { await peer.dispose(); await ctx.fiber.dispose(); fetcher.mockRestore() },
    }
  } catch (error) {
    await peer.dispose(); await ctx.fiber.dispose(); fetcher.mockRestore()
    throw error
  }
}

it('connects the owner through the native password producer, retains F2 metadata and refreshes it until logout', async () => {
  const f = await harness()
  try {
    expect(f.source).toMatchObject({ nativeAccount: 'lizhi', nativeLizhiFlows: ['F2'] })
    expect(f.source.accountFlows).toContain('F2')
    expect(await f.feeds.lizhiNativeConnection()).toEqual({ ok: true, value: null })
    expect(await f.feeds.read(f.source.id, 'F2')).toEqual({ status: 'unavailable' })
    expect(await f.ctx.feedController.connectLizhiNative('86', '13800000000', password, false, new AbortController().signal))
      .toEqual({ ok: false, code: 'unavailable' })
    expect(f.fetcher).not.toHaveBeenCalled()
    expect(await f.feeds.connectLizhiNative('86', '13800000000', password, false, new AbortController().signal))
      .toEqual({ ok: true, value: owner })
    expect(f.requests.map(request => request.op)).toEqual([26, 1, 5651])
    const loginRequest = f.requests.find(request => request.op === 1)
    if (!loginRequest) throw new Error('Missing native login request')
    expect(decodeLizhiNative('LoginRequest', loginRequest.body)).toMatchObject({ mail: '+86-13800000000',
      password: createHash('md5').update(password).digest('hex'), network: 19 })
    expect(await f.feeds.lizhiNativeConnection()).toEqual({ ok: true, value: owner })
    const read = await f.feeds.read(f.source.id, 'F2')
    if (read.status !== 'ok' || !read.items[0]?.ref) throw new Error('Missing native subscribed update')
    const selected = read.items[0]
    const ref = selected.ref
    if (!ref) throw new Error('Missing native retained reference')
    expect(selected).toMatchObject({ id: '3123456789012345678', title: 'Fixture subscribed voice',
      url: 'https://www.lizhi.fm/100001/3123456789012345678' })
    const found = await f.feeds.search({ source: f.source.id, flow: 'F2', mode: 'collected', query: selected.title })
    expect(found).toMatchObject({ status: 'ok', items: [{ ref, item: { id: selected.id } }] })
    const opened = await f.feeds.readItem(ref)
    if (opened.status !== 'ok' || opened.content.kind !== 'summary') throw new Error('Missing retained native update metadata')
    expect(opened.hit.ref).toBe(ref)
    expect(opened.content.text).toContain('Native voice description')
    await f.feeds.upsertSubscription({ source: f.source.id, flow: 'F2', enabled: true })
    await expect.poll(async () => (await f.feeds.listSubscriptions()).items[0]?.snapshot)
      .toMatchObject({ items: [{ id: selected.id }] })
    const stored = await f.credentials.readRecord(key)
    expect(stored).toMatchObject({ kind: 'grant', payload: { grant: { uid: owner.actor, sessionKey: 'fixture-issued-session' } } })
    const durable = JSON.stringify({ stored, subscriptions: await f.feeds.listSubscriptions(),
      media: [...f.backend.pool.media].map(([name, medium]) => ({ name, global: medium.global,
        tables: [...medium.tables].map(([table, rows]) => [table, [...rows]]) })) })
    for (const secret of [password, createHash('md5').update(password).digest('hex'), '13800000000']) expect(durable).not.toContain(secret)
    expect(await f.feeds.disconnectLizhiNative()).toEqual({ ok: true, value: true })
    expect(await f.feeds.lizhiNativeConnection()).toEqual({ ok: true, value: null })
    expect(await f.feeds.readItem(ref)).toEqual({ status: 'unavailable' })
    expect(await f.feeds.search({ source: f.source.id, flow: 'F2', mode: 'collected', query: selected.title }))
      .toMatchObject({ status: 'ok', items: [] })
    expect((await f.feeds.listSubscriptions()).items[0]?.snapshot).toBeUndefined()
  } finally { await f.close() }
})

it('preserves the verified account when replacement credentials are denied or cancelled in flight', async () => {
  const f = await harness()
  try {
    await f.feeds.connectLizhiNative('86', '13800000000', password, false, new AbortController().signal)
    const saved = await f.credentials.readRecord(key)
    f.denyPassword()
    expect(await f.feeds.connectLizhiNative('86', '13800000001', 'wrong-password', true, new AbortController().signal))
      .toEqual({ ok: false, code: 'denied' })
    expect(await f.credentials.readRecord(key)).toEqual(saved)
    const release = Promise.withResolvers<undefined>()
    f.blockRegistration(release.promise)
    const controller = new AbortController()
    const started = f.feeds.connectLizhiNative('86', '13800000001', 'cancelled-password', true, controller.signal)
    await vi.waitFor(() => { expect(f.requests.filter(request => request.op === 26)).toHaveLength(3) })
    controller.abort()
    release.resolve(undefined)
    expect(await started).toMatchObject({ ok: false })
    expect(await f.credentials.readRecord(key)).toEqual(saved)
    expect(await f.feeds.lizhiNativeConnection()).toEqual({ ok: true, value: owner })
  } finally { await f.close() }
})

it('refuses the captured anonymous native response rather than saving an unverified session or an empty update feed', async () => {
  const f = await harness()
  try {
    f.rejectSubscription()
    expect(await f.feeds.connectLizhiNative('86', '13800000000', password, false, new AbortController().signal))
      .toEqual({ ok: false, code: 'reconnect-required' })
    expect(await f.feeds.lizhiNativeConnection()).toEqual({ ok: true, value: null })
    expect(await f.credentials.readRecord(key)).toBeUndefined()
    expect(await f.feeds.read(f.source.id, 'F2')).toEqual({ status: 'unavailable' })
  } finally { await f.close() }
})
