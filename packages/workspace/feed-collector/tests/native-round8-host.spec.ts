/** Mocked native transports exercise the actual account and Host consumers without provider SMS or user stores. */
import { gunzipSync } from 'node:zlib'
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import { expect, it, vi } from 'vitest'
import { getGlobalDispatcher, MockAgent, setGlobalDispatcher } from 'undici'
import { nativeHome, nativeLogin, nativeState } from './wave7/bereal-native-fixture.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import FeedController from '../src/index.ts'
import type { DesktopFeedProvider } from '../src/desktop-provider.ts'
import capturedSong from './fixtures/audio-douban/public-song-metadata.json' with { type: 'json' }
import nativeFollowedPage from './fixtures/audio-douban/native-followed-page.json' with { type: 'json' }
import { decodeYangshipinJce, encodeYangshipinJce, yangshipinJceStruct } from '../src/yangshipin-native-jce.ts'
import { encodeYangshipinNativeEnvelope } from '../src/yangshipin-native-protocol.ts'

async function host(fetcher: typeof fetch, desktop?: DesktopFeedProvider) {
  const ctx = new Context(), peer = new Peer(ctx, { principal: { kind: 'owner' } })
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend())
    const domain = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', domain); ctx.provide('storageDomain', domain)
    await ctx.plugin(TypertRegistry); await ctx.plugin(MemoryCredentials)
    if (desktop) ctx.provide('desktopFeedProvider', desktop)
    vi.stubGlobal('fetch', fetcher)
    try { await ctx.plugin(FeedController, FeedController.Config({})) } finally { vi.unstubAllGlobals() }
    const invocation: RemoteInvocation = { peer, request: { namespace: 'feeds', method: 'read', args: {} },
      service: 'feedController', signal: new AbortController().signal, uplink: async function* () {} }
    return { ctx, feeds: ctx.extend({ invocation }).feedController, close: async () => { await peer.dispose(); await ctx.fiber.dispose() } }
  } catch (error) { await peer.dispose(); await ctx.fiber.dispose(); throw error }
}

it('verifies the BeReal actor before both native lanes and fences retained search/read after logout', async () => {
  const actor = { id: 'fixture-owner-uid', username: 'fixture_owner' }
  const post = { id: 'native-post-0001', caption: 'Native friend update' }
  const fetcher = vi.fn<typeof fetch>(async (target) => {
    const url = new URL(target instanceof Request ? target.url : target)
    if (url.pathname.endsWith('/request-code')) return Response.json({ status: '0', vonageRequestId: 'fixture-request' })
    if (url.pathname.endsWith('/check-code')) return Response.json({ status: '0', phoneVerifiedToken: 'provider-current-phone-proof-fixture' })
    if (url.pathname.endsWith('/person/me')) return Response.json(actor)
    throw new Error(`Unexpected fixture request ${url.pathname}`)
  })
  const previousDispatcher = getGlobalDispatcher()
  const rpc = new MockAgent()
  rpc.disableNetConnect()
  const framed = (payload: Uint8Array) => {
    const frame = Buffer.alloc(5 + payload.length)
    frame.writeUInt32BE(payload.length, 1); frame.set(payload, 5)
    return frame
  }
  rpc.get('https://ogma-l7.bereal.com')
    .intercept({ method: 'POST', path: '/public.auth.v2.IdentityVerificationService/FindIdentityVerificationByPhoneNumber' })
    .reply(200, Buffer.from([0, 0, 0, 0, 2, 8, 0]), { headers: { 'content-type': 'application/grpc', 'grpc-status': '0' } })
  rpc.get('https://ogma-l7.bereal.com').intercept({ method: 'POST', path: '/public.auth.v2.PhoneVerificationService/IssueTokenByPhoneNumber' })
    .reply(200, framed(nativeLogin()), { headers: { 'content-type': 'application/grpc', 'grpc-status': '0' } })
  rpc.get('https://ogma-l7.bereal.com').intercept({ method: 'POST', path: '/public.home.v2.StateService/GetMyState' })
    .reply(200, framed(nativeState()), { headers: { 'content-type': 'application/grpc', 'grpc-status': '0' } }).persist()
  rpc.get('https://ogma-l7.bereal.com').intercept({ method: 'POST', path: '/public.home.v2.FeedService/GetHomeFeed' })
    .reply(200, framed(nativeHome({ posts: [{ id: post.id, userId: 'friend-uid-0001', username: 'friend', caption: post.caption }] })),
      { headers: { 'content-type': 'application/grpc', 'grpc-status': '0' } }).persist()
  setGlobalDispatcher(rpc)
  let opened: Awaited<ReturnType<typeof host>> | undefined
  try {
    const h = await host(fetcher)
    opened = h
    const source = h.feeds.catalog().find(row => row.name === 'BeReal')!
    expect(source.nativeBeRealFlows).toEqual(['F2', 'F5'])
    expect(await h.feeds.read(source.id, 'F2')).toEqual({ status: 'unavailable' })
    expect(await h.ctx.feedController.beginBeRealNative('+33123456789')).toEqual({ ok: false, code: 'unavailable' })
    expect(fetcher).not.toHaveBeenCalled()
    const begun = await h.feeds.beginBeRealNative('+33123456789')
    if (!begun.ok) throw new Error('Expected owner verification')
    expect(fetcher).not.toHaveBeenCalled()
    expect(begun.value).toMatchObject({ status: 'challenge', challenge: { kind: 'prelude' } })
    expect(await h.feeds.completeBeRealNativeChallenge(begun.value.state, '1b29db95-03e7-4ad7-862a-29004da0a3c6')).toMatchObject({ ok: true, value: { status: 'otp-sent' } })
    expect(await h.feeds.finishBeRealNative(begun.value.state, '123456')).toMatchObject({ ok: true, value: { kind: 'connected' } })
    const all = await h.feeds.read(source.id, 'F2')
    const selected = await h.feeds.readInput(source.id, 'F5', '@friend')
    if (all.status !== 'ok' || selected.status !== 'ok' || !selected.items[0]?.ref) throw new Error('Expected native retained posts')
    const ref = selected.items[0].ref
    expect(await h.feeds.readItem(ref)).toMatchObject({ status: 'ok' })
    const found = await h.feeds.search({ source: source.id, mode: 'collected', query: 'native' })
    if (found.status !== 'ok') throw new Error('Expected retained search')
    expect(found.items.map(hit => ({ source: hit.source, flow: hit.flow }))).toContainEqual({ source: source.id, flow: 'F5' })
    await h.feeds.upsertSubscription({ source: source.id, flow: 'F5', resource: '@friend', enabled: true })
    await expect.poll(async () => (await h.feeds.listSubscriptions()).items[0]?.snapshot?.items[0]?.ref).toBe(ref)
    expect(await h.feeds.disconnectBeRealNative()).toEqual({ ok: true, value: true })
    expect(await h.feeds.readItem(ref)).toEqual({ status: 'unavailable' })
    expect((await h.feeds.listSubscriptions()).items.every(item => item.snapshot === undefined)).toBe(true)
    rpc.assertNoPendingInterceptors()
  } finally { await opened?.close(); setGlobalDispatcher(previousDispatcher); await rpc.close() }
})

it('uses the Yangshipin SMS grant for actual followed-channel pages and revokes retained private content', async () => {
  const actor = '9007199254740993'
  const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
    if (!(init?.body instanceof Uint8Array)) throw new Error('Expected binary native request')
    const inner = gunzipSync(Buffer.from(init.body).subarray(89, -1)), outer = decodeYangshipinJce(inner.subarray(16, -1))
    const head = yangshipinJceStruct(outer[0]), id = Number(head[0]), command = Number(head[1])
    const poster = { 0: 'https://img.yangshipin.cn/fixture.jpg', 1: { 0: 'Native followed video' }, 2: { 0: 'Native video summary' },
      5: { 0: 'cctvvideo://cctv.com/VideoDetailActivity?vid=v000001abcde' } }
    const data = command === 24680 ? { 0: 0, 1: '' } : command === 59986
      ? { 0: 0, 2: { 0: { 0: 'Native owner', 6: BigInt(actor) } }, 3: { 0: BigInt(actor), 1: 'private-native-token', 2: 7200 }, 4: 0 }
      : { 0: 0, 2: { 0: 'refresh-buffer', 1: 'next-buffer', 2: 1 },
        4: [{ 0: '', 1: 'video-group', 2: 0, 3: 15, 4: encodeYangshipinJce({ 0: { 0: poster }, 1: { 0: 'v000001abcde' } }) }] }
    expect([24680, 59986, 24608]).toContain(command)
    return new Response(Uint8Array.from(encodeYangshipinNativeEnvelope(command, id, '10000000000040008000000000000001',
      encodeYangshipinJce({ 0: { 0: id, 1: command, 2: 0, 3: actor }, 1: encodeYangshipinJce(data) }))))
  })
  const h = await host(fetcher)
  try {
    const source = h.feeds.catalog().find(row => row.name === '央视频')!
    expect(source.nativeYangshipinFlows).toEqual(['F2'])
    expect(await h.feeds.read(source.id, 'F2')).toEqual({ status: 'unavailable' })
    expect(await h.ctx.feedController.beginYangshipinNative('86', '13800000000')).toEqual({ ok: false, code: 'unavailable' })
    expect(fetcher).not.toHaveBeenCalled()
    const begun = await h.feeds.beginYangshipinNative('86', '13800000000')
    if (!begun.ok) throw new Error('Expected owner SMS attempt')
    expect(await h.feeds.finishYangshipinNative(begun.value.state, '123456')).toMatchObject({ ok: true, value: { kind: 'connected' } })
    const result = await h.feeds.read(source.id, 'F2')
    if (result.status !== 'ok' || !result.items[0]?.ref) throw new Error('Expected retained followed video')
    const ref = result.items[0].ref
    expect(await h.feeds.readItem(ref)).toMatchObject({ status: 'ok', content: { text: 'Native video summary' } })
    expect(await h.feeds.search({ source: source.id, mode: 'collected', query: 'native' })).toMatchObject({ status: 'ok', items: [{ ref }] })
    await h.feeds.upsertSubscription({ source: source.id, flow: 'F2', enabled: true })
    await expect.poll(async () => (await h.feeds.listSubscriptions()).items[0]?.snapshot?.items[0]?.ref).toBe(ref)
    expect(await h.feeds.disconnectYangshipinNative()).toEqual({ ok: true, value: true })
    expect(await h.feeds.readItem(ref)).toEqual({ status: 'unavailable' })
    expect((await h.feeds.listSubscriptions()).items[0]?.snapshot).toBeUndefined()
  } finally { await h.close() }
})


it('completes Douban only through the trusted carrier, collects all three native lanes and preserves a cancelled reconnect', async () => {
  const actor = '4294967954'
  const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
    if (typeof init?.body !== 'string') throw new Error('Expected the native JSON request')
    const body = init.body
    const data = body.includes('"method":"Login"') ? { musicid: actor, musickey: 'fixture-private-key', access_token: 'fixture-access',
      refresh_token: 'fixture-refresh', refresh_key: 'fixture-refresh-key', openid: 'fixture-openid', unionid: 'fixture-unionid' }
      : body.includes('"method":"CallBlackKeyBasicInfo"') ? { musicid: actor, name: 'Fixture listener' }
        : body.includes('"method":"ListRadioSong"') ? { radioName: '私人兆赫', songList: [{ songInfo: capturedSong }] }
          : body.includes('"method":"ListFollowedFeeds"') ? nativeFollowedPage
            : body.includes('"method":"ListFavId"') ? { idList: [capturedSong.id], exSongTypeList: [1] } : { tracks: [capturedSong] }
    return Response.json({ code: 0, request: { code: 0, data } })
  })
  const authorize = vi.fn<NonNullable<DesktopFeedProvider['authorizeDouban']>>()
    .mockResolvedValue('https://test.douban.com/oauth-callback?code=fixture-code')
  const desktop: DesktopFeedProvider = { catalog: () => [], authorizeDouban: authorize, accountKey: async () => null,
    read: async () => ({ status: 'unavailable' }), search: async () => ({ status: 'unavailable' }), readItem: async () => ({ status: 'unavailable' }) }
  const h = await host(fetcher, desktop)
  try {
    const source = h.feeds.catalog().find(row => row.name === '豆瓣FM')!
    expect(source.nativeDoubanFlows).toEqual(['F1', 'F2', 'F6'])
    const signal = new AbortController().signal
    expect(await h.ctx.feedController.connectDoubanNative(false, signal)).toEqual({ ok: false, code: 'unavailable' })
    expect(authorize).not.toHaveBeenCalled()
    expect(await h.feeds.read(source.id, 'F1')).toEqual({ status: 'unavailable' })
    expect(await h.feeds.read(source.id, 'F2')).toEqual({ status: 'unavailable' })
    expect(await h.feeds.connectDoubanNative(false, signal)).toEqual({ ok: true, value: { actor, account: 'Fixture listener' } })
    expect(authorize).toHaveBeenCalledWith('https://www.douban.com/service/auth2/auth?client_id=045c09b3d67e222f0d141d1b837a668d&redirect_uri=https://test.douban.com/oauth-callback&response_type=code', expect.any(AbortSignal))
    const refs = []
    for (const flow of ['F1', 'F6'] as const) {
      const result = await h.feeds.read(source.id, flow)
      if (result.status !== 'ok' || !result.items[0]?.ref) throw new Error('Expected retained native song metadata')
      refs.push(result.items[0].ref)
      expect(await h.feeds.readItem(result.items[0].ref)).toMatchObject({ status: 'ok' })
    }
    expect(refs[0]).not.toBe(refs[1])
    const matches = await h.feeds.search({ source: source.id, mode: 'collected', query: capturedSong.title })
    if (matches.status !== 'ok') throw new Error('Expected native metadata search')
    expect(matches.items).toHaveLength(2)
    const followed = await h.feeds.read(source.id, 'F2')
    if (followed.status !== 'ok' || !followed.items[0]?.ref) throw new Error('Expected current native followed posts')
    expect(followed.items.map(item => item.id)).toEqual(['feed:732449', 'feed:732450'])
    const followedRef = followed.items[0].ref
    refs.push(followedRef)
    const detail = await h.feeds.readItem(followedRef)
    if (detail.status !== 'ok' || detail.content.kind === 'unavailable') throw new Error('Expected followed-post summary')
    expect(detail.content).toMatchObject({ kind: 'summary', text: 'Fixture musician\n新一轮巡演，分享今天的歌。\n你害怕被谁听见' })
    const followedMatches = await h.feeds.search({ source: source.id, mode: 'collected', query: '巡演' })
    if (followedMatches.status !== 'ok') throw new Error('Expected followed-post search')
    expect(followedMatches.items.map(hit => ({ flow: hit.flow, ref: hit.ref }))).toEqual([{ flow: 'F2', ref: followedRef }])
    await h.feeds.upsertSubscription({ source: source.id, flow: 'F2', enabled: true })
    await expect.poll(async () => (await h.feeds.listSubscriptions()).items.find(item => item.flow === 'F2')?.snapshot?.items[0]?.ref)
      .toBe(followedRef)
    await h.feeds.upsertSubscription({ source: source.id, flow: 'F6', enabled: true })
    await expect.poll(async () => (await h.feeds.listSubscriptions()).items.find(item => item.flow === 'F6')?.snapshot?.items[0]?.ref)
      .toBe(refs[1])
    authorize.mockResolvedValueOnce(null)
    expect(await h.feeds.connectDoubanNative(true, signal)).toEqual({ ok: false, code: 'denied' })
    expect(await h.feeds.doubanNativeConnection()).toEqual({ ok: true, value: { actor, account: 'Fixture listener' } })
    expect(await h.feeds.disconnectDoubanNative()).toEqual({ ok: true, value: true })
    for (const ref of refs) expect(await h.feeds.readItem(ref)).toEqual({ status: 'unavailable' })
    expect((await h.feeds.listSubscriptions()).items.every(item => item.snapshot === undefined)).toBe(true)
  } finally { await h.close() }
})
