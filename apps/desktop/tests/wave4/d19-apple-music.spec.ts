import type { IPage } from '@jackwener/opencli/types'
import { afterEach, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { appleMusicFeed } from '../../src/feed-sources/wave4/d19-apple-music.ts'

const pageUrl = 'https://auth.moonweaveai.org/oauth/feeds/applemusic/device'
const item = { id: 'library:library-songs:i.123', title: 'Fixture song' }

function fixture(actor: string | null, pageHref = pageUrl) {
  const device = {
    actor: vi.fn(async () => actor),
    read: vi.fn(async () => actor ? [item] : null),
    recommendations: vi.fn(async () => actor ? [{ id: 'recommendation:playlists:42', title: 'Personal mix' }] : null),
    search: vi.fn(async (query: string) => actor && query === 'Fixture' ? [item] : null),
    detail: vi.fn(async (id: string) => actor && id === item.id ? [item] : null),
  }
  vi.stubGlobal('location', new URL(pageHref))
  vi.stubGlobal('window', { cantiluneAppleMusicDevice: device })
  function evaluate<T>(code: string): Promise<T>
  function evaluate<Args extends unknown[], T>(callback: (...args: Args) => T | Promise<T>, ...args: Args): Promise<Awaited<T>>
  async function evaluate<Args extends unknown[], T>(callback: string | ((...args: Args) => T | Promise<T>),
    ...args: Args): Promise<Awaited<T>> {
    if (typeof callback !== 'function') throw new Error('Expected page callback')
    return await callback(...args)
  }
  return { page: { evaluate } as IPage, device }
}

function commands() {
  const read = appleMusicFeed.commands.F6
  const recommendations = appleMusicFeed.commands.F1
  const search = appleMusicFeed.search?.command
  const detail = appleMusicFeed.detail?.command
  if (read?.driver !== 'local' || recommendations?.driver !== 'local' || search?.driver !== 'local' || detail?.driver !== 'local') {
    throw new Error('Missing MusicKit source')
  }
  return { read, recommendations, search, detail }
}

const blocked: typeof fetch = () => { throw new Error('Unexpected Host transport') }

afterEach(() => vi.unstubAllGlobals())

it('uses the same private device page for identity, feed, library search, and detail', async () => {
  const digest = 'a'.repeat(64)
  const { page, device } = fixture(digest)
  const { read, recommendations, search, detail } = commands()
  expect(appleMusicFeed.loginUrl).toBe(pageUrl)
  expect(read).toMatchObject({ browser: true, authentication: 'required', origin: pageUrl })
  expect(search.authPage).toBe(read.authPage)
  expect(detail.authPage).toBe(read.authPage)
  expect(recommendations.authPage).toBe(read.authPage)
  expect(await read.authPage?.verifyActor(page)).toBe(digest)
  await expect(read.read({ page, args: {}, fetch: blocked })).resolves.toEqual([item])
  await expect(recommendations.read({ page, args: {}, fetch: blocked })).resolves.toEqual([
    { id: 'recommendation:playlists:42', title: 'Personal mix' },
  ])
  await expect(search.read({ page, args: { input: 'Fixture' }, fetch: blocked })).resolves.toEqual([item])
  await expect(detail.read({ page, args: { input: item.id }, fetch: blocked })).resolves.toEqual([item])
  expect(device.search).toHaveBeenCalledWith('Fixture')
  expect(device.detail).toHaveBeenCalledWith(item.id)
})

it('rejects signed-out sessions and a different document at the broker origin', async () => {
  const { read } = commands()
  const signedOut = fixture(null)
  expect(await read.authPage?.verifyActor(signedOut.page)).toBeNull()
  await expect(read.read({ page: signedOut.page, args: {}, fetch: blocked })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  const wrongPage = fixture('b'.repeat(64), pageUrl + '?different=document')
  await expect(read.authPage?.verifyActor(wrongPage.page)).rejects.toThrow('Unexpected MusicKit document')
  await expect(read.read({ page: wrongPage.page, args: {}, fetch: blocked })).rejects.toThrow('Unexpected MusicKit document')
  expect(wrongPage.device.actor).not.toHaveBeenCalled()
  expect(wrongPage.device.read).not.toHaveBeenCalled()
})
