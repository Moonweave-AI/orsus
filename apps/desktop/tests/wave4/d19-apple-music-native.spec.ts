import { afterEach, expect, it, vi } from 'vitest'
import { openCliFeedDescriptors, runFeedCommand } from '../../src/feed-adapters.ts'
import { FeedAuthRequiredError, feedPageActorKey, type FeedCommand } from '../../src/feed-descriptor.ts'
import { appleMusicNativeFeed } from '../../src/feed-sources/wave4/d19-apple-music-native.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const origin = 'https://music.apple.com'
const noFetch: typeof fetch = () => { throw new Error('Unexpected direct fetch') }

function local(command: FeedCommand | undefined) {
  if (command?.driver !== 'local') throw new Error('Missing Apple Music reader')
  return command
}

function browser(responses: Record<string, unknown>, state = { isAuthorized: true, musicUserToken: 'fixture-apple-session' }, afterRead?: (action: unknown) => void) {
  const music = vi.fn(async (path: string, _query?: Readonly<Record<string, string>>) => {
    if (!Object.hasOwn(responses, path)) throw new Error('Unexpected MusicKit request')
    const value = responses[path]
    return value instanceof Response ? { status: value.status, data: null } : { status: 200, data: value }
  })
  const instance = { get isAuthorized() { return state.isAuthorized }, get musicUserToken() { return state.musicUserToken },
    api: { music } }
  vi.stubGlobal('location', new URL(origin + '/us/new'))
  vi.stubGlobal('window', { MusicKit: { getInstance: () => instance, getInstances: () => [instance] } })
  const page = feedPageFixture({
    goto: vi.fn(),
    async evaluate<Args extends unknown[], T>(callback: (...args: Args) => T, ...args: Args) {
      const result = await callback(...args)
      afterRead?.(args[1])
      return result
    },
  })
  return { page, music }
}

afterEach(() => vi.unstubAllGlobals())

it('validates the Apple account service before returning only a digest of the active session', async () => {
  const state = { isAuthorized: true, musicUserToken: 'fixture-apple-session' }
  const command = local(appleMusicNativeFeed.commands.F1)
  const { page, music } = browser({ '/v1/me/account': { meta: { subscription: { storefront: 'us' } } } }, state)
  const before = await command.authPage?.verifyActor(page)
  expect(before).toMatch(/^[a-f0-9]{64}$/)
  expect(music).toHaveBeenCalledWith('/v1/me/account', { meta: 'subscription' })
  state.musicUserToken = 'fixture-different-session'
  expect(await command.authPage?.verifyActor(page)).not.toBe(before)
  state.isAuthorized = false
  await expect(command.authPage?.verifyActor(page)).resolves.toBeNull()
  await expect(command.read({ page, args: {}, fetch: noFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  expect(music).toHaveBeenCalledTimes(2)
})

it('rejects an Apple session switch during account verification', async () => {
  const state = { isAuthorized: true, musicUserToken: 'fixture-apple-session' }
  const { page, music } = browser({}, state)
  music.mockImplementationOnce(async () => {
    state.musicUserToken = 'fixture-switched-session'
    return { status: 200, data: { meta: { subscription: { storefront: 'us' } } } }
  })
  await expect(local(appleMusicNativeFeed.commands.F1).authPage?.verifyActor(page)).resolves.toBeNull()
})

it('reads Apple Music recommendations through the existing provider instance', async () => {
  const playlist = { id: 'pl.fixture', type: 'playlists', attributes: { name: 'Personal mix', url: origin + '/us/playlist/example/pl.fixture' } }
  const { page, music } = browser({
    '/v1/me/recommendations': { data: [{ type: 'personal-recommendation', relationships: { contents: { data: [playlist, playlist] } } }] },
    '/v1/me/storefront': { data: [{ id: 'us', type: 'storefronts' }] },
    '/v1/catalog/us/playlists/pl.fixture': { data: [playlist] },
  })
  const item = { id: 'recommendation:playlists:pl.fixture', title: 'Personal mix', url: origin + '/us/playlist/example/pl.fixture' }
  await expect(local(appleMusicNativeFeed.commands.F1).read({ page, args: {}, fetch: noFetch })).resolves.toEqual([item])
  expect(music).toHaveBeenCalledWith('/v1/me/recommendations', { include: 'contents', limit: '10' })
  await expect(local(appleMusicNativeFeed.detail?.command).read({ page, args: { input: item.id }, fetch: noFetch })).resolves
    .toEqual([item])
})

it('keeps library items, recent tracks, and recent resources distinct and supports exact search and detail', async () => {
  const song = { id: 'i.fixture', type: 'library-songs', attributes: { name: 'Fixture song', artistName: 'Fixture artist' } }
  const { page } = browser({
    '/v1/me/library/songs': { data: [song] },
    '/v1/me/recent/played/tracks': { data: [song] },
    '/v1/me/recent/played': { data: [] },
    '/v1/me/library/search': { results: { 'library-songs': { data: [song] } } },
    '/v1/me/library/songs/i.fixture': { data: [song] },
    '/v1/me/library/songs/i.other': { data: [song] },
  })
  const item = { id: 'library:library-songs:i.fixture', title: 'Fixture song', summary: 'Fixture artist' }
  const command = local(appleMusicNativeFeed.commands.F6)
  await expect(command.read({ page, args: {}, fetch: noFetch })).resolves.toEqual([item, { ...item, id: 'recent-track:library-songs:i.fixture' }])
  await expect(local(appleMusicNativeFeed.search?.command).read({ page, args: { input: 'Fixture' }, fetch: noFetch })).resolves.toEqual([item])
  const detail = local(appleMusicNativeFeed.detail?.command)
  await expect(detail.read({ page, args: { input: item.id }, fetch: noFetch })).resolves.toEqual([item])
  await expect(detail.read({ page, args: { input: 'library:library-songs:i.other' }, fetch: noFetch })).rejects.toThrow('different item')
})

it('reports a provider refusal instead of treating it as an empty recommendation list', async () => {
  const { page } = browser({ '/v1/me/recommendations': new Response(null, { status: 403 }) })
  await expect(local(appleMusicNativeFeed.commands.F1).read({ page, args: {}, fetch: noFetch })).rejects.toThrow('rejected the read (403)')
})

it('fences native Apple Music search and detail with the selected account before and after the operation', async () => {
  const descriptor = openCliFeedDescriptors.find(source => source.sourceName === 'Apple Music')
  if (!descriptor || descriptor.loginUrl !== origin + '/') throw new Error('Missing registered Apple Music web player')
  const search = local(descriptor.search?.command)
  const detail = local(descriptor.detail?.command)
  if (!search.authPage) throw new Error('Missing Apple Music account probe')
  const state = { isAuthorized: true, musicUserToken: 'fixture-apple-session' }
  const song = { id: 'i.fixture', type: 'library-songs', attributes: { name: 'Fixture song' } }
  let switchAfterSearch = false
  const accountPath = '/v1/me/account'
  const { page, music } = browser({
    [accountPath]: { meta: { subscription: { storefront: 'us' } } },
    '/v1/me/library/search': { results: { 'library-songs': { data: [song] } } },
    '/v1/me/library/songs/i.fixture': { data: [song] },
  }, state, (action) => {
    if (action === 'search' && switchAfterSearch) state.musicUserToken = 'fixture-other-session'
  })
  const accountKey = await feedPageActorKey(descriptor.id, search.authPage, page)
  if (!accountKey) throw new Error('Missing fixture account key')
  const timing = { accountKey, signal: new AbortController().signal, timeoutMs: 1000 }
  const item = { id: 'library:library-songs:i.fixture', title: 'Fixture song' }
  for (const [command, input, path] of [[search, 'Fixture', '/v1/me/library/search'], [detail, item.id, '/v1/me/library/songs/i.fixture']] as const) {
    music.mockClear()
    await expect(runFeedCommand(descriptor, command, page, 30, 16_384, input, timing)).resolves.toMatchObject([item])
    expect(music.mock.calls.map(([url]) => url)).toEqual([accountPath, path, accountPath])
  }
  switchAfterSearch = true
  await expect(runFeedCommand(descriptor, search, page, 30, 16_384, 'Fixture', timing)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  music.mockClear()
  await expect(runFeedCommand(descriptor, detail, page, 30, 16_384, item.id, timing)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  expect(music.mock.calls.map(([url]) => url)).toEqual([accountPath])
})
