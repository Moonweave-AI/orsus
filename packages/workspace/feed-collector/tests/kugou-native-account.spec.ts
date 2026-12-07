import { createCipheriv, createHash } from 'node:crypto'
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import FeedController from '../src/index.ts'
import type { DesktopFeedProvider } from '../src/desktop-provider.ts'
import type { CredentialRecord } from '@moonweaveai/cantilune-credentials'
import { afterEach, expect, it, vi } from 'vitest'
import { IssuerAccounts } from '../src/issuer-account.ts'
import { exchangeKugouToken, verifyKugouProfile, type KugouNativeSession } from '../src/kugou-native-protocol.ts'

function requestBody(init: RequestInit | undefined): Record<string, unknown> {
  if (typeof init?.body !== 'string') throw new Error('Expected a JSON text request body')
  const value: unknown = JSON.parse(init.body)
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a JSON request object')
  return value as Record<string, unknown>
}

vi.mock('node:crypto', async importOriginal => ({ ...await importOriginal<typeof import('node:crypto')>(), randomInt: () => 0 }))

const qrKey = 'fixture_qr_transaction_12345'
const who = '42'
const clockStart = 1_700_000_000_000
const audioHash = '0123456789abcdef0123456789abcdef'
const songUrl = `https://www.kugou.com/song/#hash=${audioHash}&album_id=33`
const grantEnvelope = (data: unknown) => Response.json({ status: 1, error_code: 0, data })

function memoryStore() {
  const records = new Map<string, CredentialRecord>()
  return {
    records,
    readRecord: async (key: string) => records.get(key),
    modifyRecord: async (key: string, update: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) => {
      const next = await update(records.get(key))
      if (next) records.set(key, next)
      return records.get(key)
    },
  }
}

function accountFixture() {
  const store = memoryStore()
  const lifetime = new AbortController()
  let now = clockStart
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const state = { poll: 1, profileId: who, profileCalls: 0, expired: false, outage: false, changeActorAfterHistory: false, exchangeId: who }
  let deviceMid: string | null = null
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    expect(init?.redirect).toBe('error')
    switch (url.pathname) {
      case '/v2/qrcode':
        expect(url.origin).toBe('https://login-user.kugou.com')
        expect(url.searchParams.get('appid')).toBe('1001')
        expect(url.searchParams.get('qrcode_txt')).toContain('appid=1005')
        expect(url.searchParams.get('signature')).toMatch(/^[A-F0-9]{32}$/)
        deviceMid = url.searchParams.get('mid')
        return grantEnvelope({ qrcode: qrKey })
      case '/v2/get_userinfo_qrcode':
        expect(url.searchParams.get('mid')).toBe(deviceMid)
        expect(url.searchParams.get('appid')).toBe('1005')
        expect(url.searchParams.get('qrcode')).toBe(qrKey)
        return grantEnvelope({ status: state.poll, appid: 1005, qrcode: qrKey, ...(state.poll === 4 && { userid: who, token: 'fixture-provisional' }) })
      case '/login.user/v5/login_by_token': {
        expect(url.origin).toBe('https://gateway.kugou.com')
        expect(url.searchParams.get('token')).toBe('fixture-provisional')
        expect(url.searchParams.get('mid')).toBe(deviceMid)
        const body = requestBody(init)
        expect(body).toMatchObject({ userid: who })
        expect(body.p3).toMatch(/^[0-9a-f]+$/)
        expect(body.pk).toMatch(/^[0-9A-F]{256}$/)
        expect(init?.body).not.toContain('fixture-provisional')
        return grantEnvelope({ userid: state.exchangeId, token: 'fixture-private-access' })
      }
      case '/usercenter/v3/get_my_info':
        state.profileCalls++
        expect(url.searchParams.get('token')).toBe('fixture-private-access')
        if (state.expired) return Response.json({ status: 0, error_code: 20017 })
        if (state.outage) return new Response(null, { status: 503 })
        return grantEnvelope({ userid: state.profileId, nickname: 'Fixture owner', username: 'fixture-private@example.test' })
      case '/v1/get_singerlist': {
        const key = createHash('md5').update('000000').digest('hex')
        const cipher = createCipheriv('aes-128-cbc', Buffer.from(key.slice(0, 16)), Buffer.from(key.slice(16)))
        return new Response(Buffer.concat([cipher.update(JSON.stringify({ status: 1, error_code: 0, need_update: 1, version: 37,
          data: { singerlist: [] } })), cipher.final()]))
      }
      case '/v4/follow_list':
        expect(requestBody(init)).toMatchObject({ userid: 42, page: 1 })
        return grantEnvelope({ total: 1, lists: [{ userid: 20 }] })
      case '/v4/feeds/follow_merge_feed':
        expect(url.searchParams.get('userid')).toBe(who)
        expect(url.searchParams.get('token')).toBe('fixture-private-access')
        return grantEnvelope({ min_fid: 0, list: [{ user_id: 20, fileid: 25, user_name: 'Followed listener', content: 'Posted update' }] })
      case '/playhistory/v1/get_songs':
        expect(requestBody(init)).toMatchObject({ userid: 42, token: 'fixture-private-access', bp: '' })
        if (state.changeActorAfterHistory) state.profileId = '43'
        return grantEnvelope({ userid: who, has_more: 0, songs: [
          { mxid: 10, op: 1, ot: 1700000000, pc: 1, info: { mixsongid: 10, name: 'Fixture song' } },
        ] })
      case '/kmr/v2/audio':
        expect(url.searchParams.has('token')).toBe(false)
        return grantEnvelope([{ base: { album_audio_id: 10, album_id: 33 }, audio_info: { hash: audioHash } }])
      default: throw new Error('Unexpected test endpoint')
    }
  })
  const accounts = () => new IssuerAccounts(store, 'https://broker.example', lifetime.signal, 60_000, fetcher, 1000,
    { maxItems: 5, maxBytes: 50_000, maxInputReads: 2 })
  return { store, state, fetcher, accounts, lifetime, advance: (ms: number) => { now += ms } }
}

afterEach(() => vi.restoreAllMocks())

it('scans once, verifies native exchange, and fences a real history read and restart', async () => {
  const fixture = accountFixture()
  try {
    const accounts = fixture.accounts()
    expect(await accounts.beginResult('kugou', 'other')).toEqual({ ok: false, code: 'invalid-input' })
    const pending = await accounts.begin('kugou')
    if (!pending) throw new Error('No QR attempt')
    expect(pending).toMatchObject({ provider: 'kugou',
      url: `https://h5.kugou.com/apps/loginQRCode/html/index.html?appid=1005&qrcode=${qrKey}` })
    expect(pending.state).toMatch(/^kugou\.[\w-]{43}$/)
    expect(pending.qrImage).toMatch(/^data:image\/gif;base64,/)
    expect(await accounts.finishResult('kugou.' + 'X'.repeat(43))).toEqual({ ok: false, code: 'expired' })
    expect(await accounts.finishResult(pending.state)).toEqual({ ok: false, code: 'pending' })
    expect(await accounts.finishResult(pending.state)).toEqual({ ok: false, code: 'pending' })
    expect(fixture.fetcher).toHaveBeenCalledTimes(2)
    expect(await accounts.connections()).toEqual([])
    fixture.state.poll = 4
    fixture.advance(2000)
    const connected = await accounts.finishResult(pending.state)
    expect(connected).toEqual({ ok: true, value: { provider: 'kugou', account: 'Fixture owner' } })
    expect(JSON.stringify(connected)).not.toMatch(/fixture-private|device|token/)
    expect(await accounts.finishResult(pending.state)).toEqual({ ok: false, code: 'expired' })
    const restored = fixture.accounts()
    const generation = await restored.accountKey('kugou')
    if (!generation) throw new Error('Missing restored generation')
    expect(await restored.read('kugou', 'F6', undefined, undefined, '酷狗音乐', generation)).toBeNull()
    expect(await restored.read('kugou', 'F6', undefined, 'history', '酷狗音乐', 'other-generation')).toBeNull()
    expect(await restored.read('kugou', 'F6', undefined, 'history', 'Other')).toBeNull()
    expect(await restored.read('kugou', 'F6', undefined, 'history', '酷狗音乐', generation)).toMatchObject([{ id: '10', title: 'Fixture song' }])
    expect(fixture.state.profileCalls).toBe(3)
    fixture.state.changeActorAfterHistory = true
    await expect(restored.read('kugou', 'F6', undefined, 'history', '酷狗音乐', generation)).rejects.toMatchObject({ code: 'protocol' })
    expect(await fixture.accounts().accountKey('kugou')).toBe(generation)
    fixture.state.outage = true
    await expect(restored.read('kugou', 'F6', undefined, 'history', '酷狗音乐', generation)).rejects.toMatchObject({ code: 'unavailable' })
    expect(await fixture.accounts().accountKey('kugou')).toBe(generation)
    fixture.state.expired = true
    await expect(restored.read('kugou', 'F6', undefined, 'history', '酷狗音乐', generation)).rejects.toMatchObject({ code: 'reconnect-required' })
    expect(await fixture.accounts().accountKey('kugou')).toBeNull()
    expect(JSON.stringify([...fixture.store.records])).not.toContain('fixture-private-access')
  } finally { fixture.lifetime.abort() }
})

it('rejects a changed exchange actor and prevents pending consent from resurrecting after unlink', async () => {
  const fixture = accountFixture()
  try {
    const a = fixture.accounts()
    const b = fixture.accounts()
    const mismatched = await a.begin('kugou')
    if (!mismatched) throw new Error('No QR attempt')
    fixture.state.poll = 4
    fixture.state.exchangeId = '43'
    expect(await a.finishResult(mismatched.state)).toEqual({ ok: false, code: 'protocol' })
    expect(await a.accountKey('kugou')).toBeNull()
    fixture.state.exchangeId = who
    const pending = await a.begin('kugou')
    if (!pending) throw new Error('No QR attempt')
    expect(await b.disconnect('kugou')).toBe(true)
    expect(await a.finishResult(pending.state)).toEqual({ ok: false, code: 'already-connected' })
    expect(await b.accountKey('kugou')).toBeNull()
    const expiring = await a.begin('kugou')
    if (!expiring) throw new Error('No QR attempt')
    const requests = fixture.fetcher.mock.calls.length
    fixture.advance(300_000)
    expect(await a.finishResult(expiring.state)).toEqual({ ok: false, code: 'expired' })
    expect(fixture.fetcher).toHaveBeenCalledTimes(requests)
    const cancelled = await a.begin('kugou')
    if (!cancelled) throw new Error('No QR attempt')
    expect(await a.disconnect('kugou')).toBe(true)
    expect(await a.finishResult(cancelled.state)).toEqual({ ok: false, code: 'expired' })
  } finally { fixture.lifetime.abort() }
})

it('matches the published independent Standard RSA and AES vectors', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_123)
  const guid = '12345678-1234-4234-8234-123456789abc'
  const mid = BigInt('0x' + createHash('md5').update(guid).digest('hex')).toString()
  const session: KugouNativeSession = { userId: '123456789', token: 'synthetic-quoted-"-token', device: { guid, mid } }
  // TuneWeave 84bc7b34935198caa40f612876f4624a17b40221, login/crypto/test_vectors.json.
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const body = requestBody(init)
    if (new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).pathname === '/login.user/v5/login_by_token') {
      expect(body.p3).toBe('cf1ffdcaf302f47f92991dacab717818ce992a540dbcf00e8a73b2c42dadfb9f073d34fbfcf52e266bc24a6a6fdd6f33d76099d3bc111c095d467e02fa48a6bd')
      return grantEnvelope({ userid: session.userId, token: session.token })
    }
    expect(body.p).toBe('92799BC4094332BB47699E5FC6B74C9B08341890C9013BFB7A07498DCEF94DBC505134114C65289BF87BD4972DB8F6ECB2A1FFE5E315AD79089AD629C9231B296DB9982E9F19375D6C7897E824996901E5A2D69CF7DD47867364AA42C3E8FDA5FE567A4FEC679FEED9E89AA80E6FAE58FDDEDF1EA0CE0681EA532F52FB8F6B71')
    return grantEnvelope({ userid: session.userId, nickname: 'Fixture' })
  })
  const signal = new AbortController().signal
  expect(await exchangeKugouToken(session, fetcher, signal)).toEqual(session)
  expect(await verifyKugouProfile(session, fetcher, signal)).toBe('Fixture')
})

it('keeps Desktop cloud favorites after disconnecting the native history grant', async () => {
  const fixture = accountFixture()
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const browserKey = 'b'.repeat(64)
  const favorite = { id: 'folder', title: 'Cloud favorites', content: { format: 'text' as const, text: 'Cloud track list' } }
  const providerRead = vi.fn<DesktopFeedProvider['read']>(async (_source, flow, input, _signal, expected) => {
    expect({ flow, input, expected }).toEqual({ flow: 'F6', input: undefined, expected: browserKey })
    return { status: 'ok', fetchedAt: '2026-11-06T00:00:00Z', items: [favorite] }
  })
  const providerDetail = vi.fn<DesktopFeedProvider['readItem']>(async (_source, flow, item, _signal, expected) => {
    expect({ flow, item, expected }).toEqual({ flow: 'F6', item: { id: '10', url: songUrl }, expected: undefined })
    return { status: 'ok', fetchedAt: '2026-11-06T00:00:00Z', items: [{ id: '10', title: 'Fixture song', summary: 'Provider track description' }] }
  })
  const originalFetch = globalThis.fetch
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const target = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    if (['https://login-user.kugou.com', 'https://gateway.kugou.com', 'https://followservice.kugou.com',
      'https://musichubservice.kugou.com'].includes(target.origin)) {
      return fixture.fetcher(input, init)
    }
    return originalFetch(input, init)
  })
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend())
    const storage = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', storage)
    ctx.provide('storageDomain', storage)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(MemoryCredentials)
    await ctx.plugin(FeedController, FeedController.Config({}))
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController',
      signal: fixture.lifetime.signal, uplink: async function* () {},
    }
    const host = ctx.extend({ invocation }).feedController
    const source = host.catalog().find(item => item.name === '酷狗音乐')
    if (!source) throw new Error('Missing Kugou source')
    ctx.provide('desktopFeedProvider', {
      catalog: () => [{ id: source.id, flows: ['F6'], autoFlows: ['F6'], loginFlows: ['F6'], nativeDetail: true, nativeDetailPublic: true }],
      accountKey: async () => browserKey, read: providerRead, readItem: providerDetail,
      search: async () => ({ status: 'unavailable' }),
    })
    const cloud = await host.read(source.id, 'F6')
    expect(cloud).toMatchObject({ status: 'ok', items: [{ id: favorite.id, title: favorite.title }] })
    if (cloud.status !== 'ok' || !cloud.items[0]?.ref) throw new Error('No retained cloud favorites')
    const cloudRef = cloud.items[0].ref
    await expect(host.readInput(source.id, 'F6', 'history')).resolves.toEqual({ status: 'unavailable' })
    expect(fixture.fetcher).not.toHaveBeenCalled()
    const pending = await host.beginIssuer('kugou')
    if (!pending) throw new Error('Missing native consent attempt')
    expect(pending.url).toContain(qrKey)
    fixture.state.poll = 4
    expect(await host.finishIssuerResult(pending.state)).toMatchObject({ ok: true, value: { provider: 'kugou' } })
    const activity = await host.read(source.id, 'F2')
    expect(activity).toMatchObject({ status: 'ok', items: [{ id: 'activity:20:25', title: 'Posted update' }] })
    if (activity.status !== 'ok' || !activity.items[0]?.ref) throw new Error('No retained followed activity')
    const activityRef = activity.items[0].ref
    expect(await host.search({ mode: 'collected', source: source.id, flow: 'F2', query: 'Posted' }))
      .toMatchObject({ status: 'ok', items: [{ ref: activityRef }] })
    expect(await host.readItem(activityRef)).toMatchObject({
      status: 'ok', content: { kind: 'full', text: 'Posted update' },
    })
    const history = await host.readInput(source.id, 'F6', 'history')
    expect(history).toMatchObject({ status: 'ok', items: [{ id: '10', url: songUrl, title: 'Fixture song' }] })
    if (history.status !== 'ok' || !history.items[0]?.ref) throw new Error('No retained native history')
    const nativeRef = history.items[0].ref
    expect(await host.readItem(nativeRef)).toMatchObject({
      status: 'ok', content: { kind: 'summary', origin: 'native', text: 'Provider track description' },
    })
    expect(await host.disconnectIssuer('kugou')).toBe(true)
    expect(await host.readItem(activityRef)).toEqual({ status: 'unavailable' })
    expect(await host.readItem(nativeRef)).toEqual({ status: 'unavailable' })
    expect(await host.readItem(cloudRef)).toMatchObject({ status: 'ok', content: { kind: 'full', text: 'Cloud track list' } })
    expect(providerRead).toHaveBeenCalledOnce()
    expect(providerDetail).toHaveBeenCalledOnce()
  } finally {
    fixture.lifetime.abort()
    await peer.dispose()
    try { await ctx.fiber.dispose() } finally { fetch.mockRestore() }
  }
})
