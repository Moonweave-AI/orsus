import { z } from 'zod'
import type { CredentialRecord } from '@moonweaveai/cantilune-credentials'
import { expect, it, vi } from 'vitest'
import capturedSong from './fixtures/audio-douban/public-song-metadata.json' with { type: 'json' }
import followedPage from './fixtures/audio-douban/native-followed-page.json' with { type: 'json' }
import anonymousFollowed from './fixtures/audio-douban/captured-followed-anonymous.json' with { type: 'json' }
import { DoubanNativeAccount } from '../src/audio-douban-native-account.ts'
import { isDoubanNativeAuthorizationUrl, parseDoubanNativeCallback, doubanNativeAuthorizationUrl } from '../src/audio-douban-native-protocol.ts'

const signal = () => new AbortController().signal
const callback = (code = 'fixture-code') => `https://test.douban.com/oauth-callback?code=${code}`
function fixture() {
  let record: CredentialRecord | undefined
  const requests: { comm: Record<string, string>; request: { module: string; method: string; param: Record<string, unknown> } }[] = []
  const replies: (() => Response | Promise<Response>)[] = []
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    expect(url).toBe('https://u6.kuwo.cn/cgi-bin/musicu.fcg')
    expect(init?.redirect).toBe('error')
    if (typeof init?.body !== 'string') throw new Error('Expected native JSON body')
    requests.push(z.object({ comm: z.record(z.string(), z.string()), request: z.object({
      module: z.string(), method: z.string(), param: z.record(z.string(), z.unknown()),
    }) }).parse(JSON.parse(init.body)))
    const next = replies.shift()
    if (!next) throw new Error('Missing fixture response')
    return next()
  })
  const store = {
    readRecord: async () => record,
    modifyRecord: async (_key: string, update: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) => {
      const next = await update(record)
      if (next) record = next
      return record
    },
  }
  const json = (data: unknown, code = 0) => replies.push(() => Response.json({ code: 0, request: { code, data } }))
  const grant = (id = '4294967954') => json({ musicid: id, musickey: 'fixture-private-key', access_token: 'fixture-access',
    refresh_token: 'fixture-refresh', refresh_key: 'fixture-refresh-key', openid: 'fixture-openid', unionid: 'fixture-unionid' })
  const profile = (id = '4294967954') => json({ musicid: id, name: 'Fixture listener' })
  const create = () => new DoubanNativeAccount(store, signal(), 5000, 60000, 1048576, fetcher)
  return { create, requests, replies, json, grant, profile, fetcher, store, record: () => record }
}

it('commits only the native code exchange followed by the matching current actor and restores a safe connection', async () => {
  const f = fixture(), account = f.create()
  const attempt = await account.begin()
  expect(f.fetcher).not.toHaveBeenCalled()
  expect(attempt.url).toBe('https://www.douban.com/service/auth2/auth?client_id=045c09b3d67e222f0d141d1b837a668d&redirect_uri=https://test.douban.com/oauth-callback&response_type=code')
  f.grant(); f.profile()
  expect(await account.finish(attempt.state, callback())).toEqual({ actor: '4294967954', account: 'Fixture listener' })
  expect(f.requests[0]).toMatchObject({ comm: { ct: '11', cv: '70010201', tmeLoginType: '12', tmeAppID: 'fm' },
    request: { module: 'music.login.LoginServer', method: 'Login', param: { code: 'fixture-code', loginMode: 1, strAppid: '045c09b3d67e222f0d141d1b837a668d' } } })
  expect(f.requests[1]).toMatchObject({ comm: { uin: '4294967954', authst: 'fixture-private-key' },
    request: { module: 'music.login.Basicinfo', method: 'CallBlackKeyBasicInfo', param: {} } })
  expect(JSON.stringify(f.record())).not.toContain('fixture-code')
  const restored = f.create()
  expect(await restored.connection()).toEqual({ actor: '4294967954', account: 'Fixture listener' })
  expect(await restored.accountKey()).toBe(await account.accountKey())
  expect(JSON.stringify(await restored.connection())).not.toContain('fixture-private')
  await expect(account.begin()).rejects.toMatchObject({ code: 'already-connected' })
})

it('rejects spoofed callback origins and mismatched actors while preserving the prior grant', async () => {
  const f = fixture(), account = f.create()
  let attempt = await account.begin(); f.grant(); f.profile()
  await account.finish(attempt.state, callback())
  const before = await account.accountKey()
  attempt = await account.begin(true)
  for (const url of ['https://test.douban.com.evil.invalid/oauth-callback?code=x', 'https://test.douban.com/oauth-callback/extra?code=x',
    'https://test.douban.com/oauth-callback?code=x&code=y']) {
    await expect(account.finish(attempt.state, url)).rejects.toMatchObject({ code: 'invalid-input' })
  }
  f.grant('4294967955'); f.profile('4294967956')
  await expect(account.finish(attempt.state, callback())).rejects.toMatchObject({ code: 'reconnect-required' })
  expect(await account.accountKey()).toBe(before)
  expect(await account.connection()).toMatchObject({ actor: '4294967954' })
})

it('collects the actual personalized queue and keeps native metadata distinct from audio', async () => {
  const f = fixture(), account = f.create(), attempt = await account.begin()
  f.grant(); f.profile(); await account.finish(attempt.state, callback())
  const key = await account.accountKey()
  f.profile(); f.json({ radioName: '私人兆赫', songList: [{ songInfo: capturedSong }] })
  expect(await account.collect('F1', signal(), key!)).toMatchInlineSnapshot(`
    [
      {
        "id": "1:105533297",
        "summary": "玛啡因
    纺织人",
        "title": "你害怕被谁听见",
      },
    ]
  `)
  expect(f.requests.at(-1)?.request).toEqual({ module: 'fm.fmRadio.FmRadioSvr', method: 'ListRadioSong', param: { id: 101 } })
  expect(await account.collect('F1', signal(), 'stale-generation')).toBeNull()
})

it('resolves every saved membership in native order across metadata batches and rejects foreign metadata', async () => {
  const f = fixture(), account = f.create(), attempt = await account.begin()
  f.grant(); f.profile(); await account.finish(attempt.state, callback())
  const key = (await account.accountKey())!
  const ids = Array.from({ length: 401 }, (_, index) => index + 1)
  f.profile(); f.json({ idList: ids, exSongTypeList: ids.map(() => 1) })
  f.json({ tracks: ids.slice(0, 400).reverse().map(id => ({ ...capturedSong, id })) })
  f.json({ tracks: [{ ...capturedSong, id: 401 }] })
  const items = await account.collect('F6', signal(), key)
  expect(items).toHaveLength(401)
  expect(items?.[0]?.id).toBe('1:1'); expect(items?.at(-1)?.id).toBe('1:401')
  expect(f.requests[3]?.request).toEqual({ module: 'fm.mooFav.MooFavService', method: 'ListFavId', param: { bizType: 1, uin: '4294967954' } })
  expect(f.requests.at(-1)?.request.param).toEqual({ ids: [401], types: [1] })
  f.profile(); f.json({ idList: [1], exSongTypeList: [1] }); f.json({ tracks: [capturedSong] })
  await expect(account.collect('F6', signal(), key)).rejects.toMatchObject({ code: 'protocol' })
})

it('never turns native application rejection or malformed saved membership into an empty success', async () => {
  const f = fixture(), account = f.create(), attempt = await account.begin()
  f.grant(); f.profile(); await account.finish(attempt.state, callback())
  const key = (await account.accountKey())!
  f.profile(); f.json({ songList: null, radioName: '' }, 1)
  await expect(account.collect('F1', signal(), key)).rejects.toMatchObject({ code: 'denied' })
  f.profile(); f.json({ idList: [1, 2], exSongTypeList: [1] })
  await expect(account.collect('F6', signal(), key)).rejects.toMatchObject({ code: 'protocol' })
})

it('cancels stale attempts and fences a late callback against disconnect', async () => {
  const f = fixture(), account = f.create(), attempt = await account.begin()
  const otherAttempt = await f.create().begin()
  expect(account.cancelAttempt(otherAttempt.state)).toBe(false)
  expect(account.cancelAttempt(attempt.state)).toBe(true)
  await expect(account.finish(attempt.state, callback())).rejects.toMatchObject({ code: 'expired' })
  const next = await account.begin()
  let release: (() => void) | undefined
  const gate = new Promise<void>((resolve) => { release = resolve })
  f.replies.push(async () => { await gate; return Response.json({ code: 0, request: { code: 0, data: {} } }) })
  const finishing = account.finish(next.state, callback())
  await vi.waitFor(() => { expect(f.fetcher).toHaveBeenCalled() })
  expect(await account.disconnect()).toBe(true)
  release?.()
  await expect(finishing).rejects.toBeDefined()
  expect(await account.connection()).toBeUndefined()
  expect(await account.accountKey()).toBeNull()
})

it('refreshes an expired native key for the same actor while preserving the collected generation', async () => {
  const f = fixture(), account = f.create(), attempt = await account.begin()
  f.grant(); f.profile(); await account.finish(attempt.state, callback())
  const key = (await account.accountKey())!
  f.json({}, 20251); f.grant(); f.profile(); f.json({ idList: [], exSongTypeList: [] })
  expect(await account.collect('F6', signal(), key)).toEqual([])
  expect(await account.accountKey()).toBe(key)
  expect(f.requests[3]?.request).toMatchObject({ module: 'music.login.LoginServer', method: 'Login', param: {
    musicid: 4294967954, musickey: 'fixture-private-key', refresh_key: 'fixture-refresh-key', loginMode: 2,
  } })
  f.json({}, 20251); f.grant('4294967955')
  await expect(account.collect('F6', signal(), key)).rejects.toMatchObject({ code: 'reconnect-required' })
  expect(await account.accountKey()).toBe(key)
})

it('rejects malformed native credentials and HTTP authorization failure without connecting', async () => {
  const f = fixture(), account = f.create()
  let attempt = await account.begin()
  f.json({ musicid: 1 })
  await expect(account.finish(attempt.state, callback())).rejects.toMatchObject({ code: 'protocol' })
  attempt = await account.begin()
  f.replies.push(() => new Response('', { status: 401 }))
  await expect(account.finish(attempt.state, callback())).rejects.toMatchObject({ code: 'reconnect-required' })
  expect(await account.connection()).toBeUndefined()
})

it('discards connection and account-key storage snapshots resumed after disconnect', async () => {
  for (const view of ['connection', 'accountKey'] as const) {
    const f = fixture()
    let pause = false, entered = false, release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    const store = { ...f.store, readRecord: async () => {
      const captured = await f.store.readRecord()
      if (pause) { entered = true; await gate }
      return captured
    } }
    const account = new DoubanNativeAccount(store, signal(), 5000, 60000, 1048576, f.fetcher)
    const attempt = await account.begin(); f.grant(); f.profile(); await account.finish(attempt.state, callback())
    pause = true
    const late = account[view]()
    await vi.waitFor(() => { expect(entered).toBe(true) })
    expect(await account.disconnect()).toBe(true)
    release?.()
    expect(await late).toBe(view === 'connection' ? undefined : null)
  }
})

it('accepts the native empty saved-list representation only after current-actor verification', async () => {
  const f = fixture(), account = f.create(), attempt = await account.begin()
  f.grant(); f.profile(); await account.finish(attempt.state, callback())
  const key = (await account.accountKey())!
  f.profile(); f.json({ idList: null, exSongTypeList: null })
  expect(await account.collect('F6', signal(), key)).toEqual([])
  f.profile(); f.json({ idList: null, exSongTypeList: [1] })
  await expect(account.collect('F6', signal(), key)).rejects.toMatchObject({ code: 'protocol' })
})

it('shares exact authorization and callback validators with the trusted carrier', () => {
  const url = doubanNativeAuthorizationUrl()
  expect(isDoubanNativeAuthorizationUrl(url)).toBe(true)
  expect(isDoubanNativeAuthorizationUrl(url + '&redirect_uri=http://localhost/')).toBe(false)
  expect(parseDoubanNativeCallback(callback())).toBe('fixture-code')
  for (const url of [callback() + '&code=other', callback() + '&error=denied', callback() + '#fragment',
    'https://user@test.douban.com/oauth-callback?code=x', 'https://evil.invalid/oauth-callback?code=x',
    'https://test.douban.com/oauth-callback/extra?code=x', 'https://test.douban.com/oauth-callback?code=']) {
    expect(parseDoubanNativeCallback(url)).toBeUndefined()
  }
})

it('reads every native followed-update page record with the verified grant, original body and attachment identity', async () => {
  const f = fixture(), account = f.create(), attempt = await account.begin()
  f.grant(); f.profile(); await account.finish(attempt.state, callback())
  const key = (await account.accountKey())!
  f.profile(); f.json(followedPage)
  expect(await account.collect('F2', signal(), key)).toMatchInlineSnapshot(`
    [
      {
        "id": "feed:732449",
        "summary": "Fixture musician
    新一轮巡演，分享今天的歌。
    你害怕被谁听见",
        "title": "新一轮巡演，分享今天的歌。",
      },
      {
        "id": "feed:732450",
        "summary": "Fixture curator
    夜间歌单",
        "title": "夜间歌单",
      },
    ]
  `)
  expect(f.requests.at(-1)).toMatchObject({ comm: { uin: '4294967954', authst: 'fixture-private-key' },
    request: { module: 'fm.mooTopic.mooTopicServer', method: 'ListFollowedFeeds',
      param: { uin: null, num: 10, cursor: '', bizType: 20, direction: 0 } } })
  f.profile(); f.json({ ...followedPage,
    vecItem: Array.from({ length: 13 }, (_, index) => ({ ...followedPage.vecItem[0], feedId: index + 1 })) })
  expect(await account.collect('F2', signal(), key)).toHaveLength(13)
  expect(await account.collect('F2', signal(), 'revoked-key')).toBeNull()
})

it('rejects malformed followed membership and native anonymous rejection without empty success', async () => {
  const f = fixture(), account = f.create(), attempt = await account.begin()
  f.grant(); f.profile(); await account.finish(attempt.state, callback())
  const key = (await account.accountKey())!
  for (const vecItem of [[followedPage.vecItem[0], followedPage.vecItem[0]],
    [{ ...followedPage.vecItem[0], feedId: 9007199254740992 }],
    [{ ...followedPage.vecItem[0], content: '', track: null, topicName: '' }]]) {
    f.profile(); f.json({ ...followedPage, vecItem })
    await expect(account.collect('F2', signal(), key)).rejects.toMatchObject({ code: 'protocol' })
  }
  f.profile(); f.replies.push(() => Response.json(anonymousFollowed))
  await expect(account.collect('F2', signal(), key)).rejects.toMatchObject({ code: 'denied' })
  f.profile(); f.json({ ...followedPage, vecItem: [] })
  expect(await account.collect('F2', signal(), key)).toEqual([])
})

it('refuses a non-positive timeout or response limit before creating the account', () => {
  const f = fixture()
  for (const [request, attempt, bytes] of [[0, 60000, 1048576], [5000, 0, 1048576], [5000, 60000, 1.5]] as const) {
    expect(() => new DoubanNativeAccount(f.store, signal(), request, attempt, bytes, f.fetcher)).toThrow(
      expect.objectContaining({ code: 'invalid-input' }) as Error)
  }
})

it('serializes transitions: a second begin, finish or disconnect during one is refused as busy', async () => {
  const f = fixture(), account = f.create()
  const first = account.begin()
  const second = account.begin()
  const disconnecting = account.disconnect()
  await expect(second).rejects.toMatchObject({ code: 'busy' })
  await expect(disconnecting).rejects.toMatchObject({ code: 'busy' })
  const attempt = await first
  let release: (() => void) | undefined
  const gate = new Promise<void>((resolve) => { release = resolve })
  f.replies.push(async () => { await gate; return Response.json({ code: 0, request: { code: 0, data: {} } }) })
  const finishing = account.finish(attempt.state, callback())
  await vi.waitFor(() => { expect(f.fetcher).toHaveBeenCalled() })
  await expect(account.finish(attempt.state, callback())).rejects.toMatchObject({ code: 'busy' })
  await expect(account.begin(true)).rejects.toMatchObject({ code: 'busy' })
  release?.()
  await expect(finishing).rejects.toBeDefined()
})

it('refuses to commit an attempt whose starting generation was replaced meanwhile', async () => {
  const f = fixture(), account = f.create(), stale = await account.begin()
  const other = f.create(), winning = await other.begin()
  f.grant('4294967954'); f.profile('4294967954')
  await other.finish(winning.state, callback())
  const stored = await other.accountKey()
  f.grant('4294967954'); f.profile('4294967954')
  await expect(account.finish(stale.state, callback())).rejects.toMatchObject({ code: 'expired' })
  expect(await other.accountKey()).toBe(stored)
})

it('returns no items when the grant is disconnected while a read is in flight', async () => {
  const f = fixture(), account = f.create(), attempt = await account.begin()
  f.grant(); f.profile(); await account.finish(attempt.state, callback())
  const key = (await account.accountKey())!
  f.replies.push(async () => {
    void account.disconnect()
    return Response.json({ code: 0, request: { code: 0, data: { musicid: '4294967954', name: 'Fixture listener' } } })
  })
  f.json({ idList: [], exSongTypeList: [] })
  expect(await account.collect('F6', signal(), key)).toBeNull()
})
