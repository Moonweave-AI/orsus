import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { wave4D07Feeds } from '../../src/feed-sources/wave4/d07.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

function requestUrl(input: RequestInfo | URL | undefined): string {
  if (input === undefined) throw new Error('Expected fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

const origin = 'https://www.qtfm.cn'
const account = 'fixture-account'
const token = 'fixture-token'

function command() {
  const result = wave4D07Feeds.find(source => source.sourceName === '蜻蜓FM')?.commands.F6
  if (!result || result.driver !== 'local' || !result.authPage) throw new Error('Missing Qingting library')
  return result
}

function browser() {
  const expires = Math.floor(Date.now() / 1000) + 3600
  const storage = new Map([
    ['uat', JSON.stringify({ value: account, expire: expires })],
    ['accessToken', JSON.stringify({ value: token, expire: expires })],
  ])
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ errorno: 0, data: { mobile_binded: true } }))
  const evaluate = vi.fn(async (expression: unknown, ...args: unknown[]): Promise<unknown> => {
    if (typeof expression !== 'function') throw new Error('Expected a browser expression')
    const result: unknown = runInNewContext(`(${expression.toString()})(...args)`, {
      args, location: { origin }, localStorage: { getItem: (name: string) => storage.get(name) ?? null },
      JSON, SyntaxError, Date, URL, URLSearchParams, fetch,
    })
    return result
  })
  return { storage, fetch, page: feedPageFixture({ evaluate }) }
}

describe('Qingting normal website login', () => {
  it('verifies the stored account through the official token-checking endpoint', async () => {
    const context = browser()
    expect(command().authCookies).toBeUndefined()
    expect(command().authPage?.url).toBe(`${origin}/user/`)
    await expect(command().authPage?.verifyActor(context.page)).resolves.toBe(account)
    expect(context.fetch).toHaveBeenCalledOnce()
    const requested = new URL(requestUrl(context.fetch.mock.calls[0]?.[0]))
    expect(requested.origin).toBe('https://user.qtfm.cn')
    expect(requested.pathname).toBe('/u2/api/v4/user/check_mobile_bind')
    expect(requested.searchParams.get('qingting_id')).toBe(account)
    expect(requested.searchParams.get('access_token')).toBe(token)
  })

  it('does not treat missing, malformed, expired or server-rejected storage as an account', async () => {
    for (const value of [undefined, '{bad json', JSON.stringify({ value: token, expire: 1 })]) {
      const context = browser()
      if (value === undefined) context.storage.delete('accessToken')
      else context.storage.set('accessToken', value)
      await expect(command().authPage?.verifyActor(context.page)).resolves.toBeNull()
      expect(context.fetch).not.toHaveBeenCalled()
    }
    const rejected = browser()
    rejected.fetch.mockResolvedValueOnce(Response.json({ errorno: 10010, data: null }))
    await expect(command().authPage?.verifyActor(rejected.page)).resolves.toBeNull()
    const invalid = browser()
    invalid.fetch.mockResolvedValueOnce(Response.json({ errorno: 0, data: {} }))
    await expect(command().authPage?.verifyActor(invalid.page)).rejects.toThrow('could not verify')
  })

  it('keeps all native returned favorites and discards results from a changed account', async () => {
    const context = browser()
    const favorites = Array.from({ length: 35 }, (_, index) => ({ id: index + 1, name: `专辑${index + 1}` }))
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(Response.json({ favProgram: favorites, favRadio: [] }))
    const request = { page: context.page, args: {}, fetch: vi.fn<typeof globalThis.fetch>(), sessionFetch, actor: account }
    await expect(command().read(request)).resolves.toHaveLength(35)
    await expect(command().read({ ...request, actor: 'other-account' })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(sessionFetch).toHaveBeenCalledTimes(2)
    sessionFetch.mockResolvedValueOnce(Response.json([])).mockImplementationOnce(async () => {
      context.storage.set('uat', JSON.stringify('other-account'))
      return Response.json({ favProgram: [] })
    })
    await expect(command().read(request)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('reads a radio description and binds saved and historical IDs to the same resource', async () => {
    const detail = wave4D07Feeds.find(source => source.sourceName === '蜻蜓FM')?.detail
    if (!detail || detail.command.driver !== 'local') throw new Error('Missing Qingting detail')
    const url = `${origin}/radios/386/`
    const state = { RadioStore: { cid: '386', radio: true, album: { id: 4804, type: 'channel_live', name: '电台', desc: '电台简介' } } }
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(`<script>window.__initStores=${JSON.stringify(state)};</script>`))
    await expect(detail.command.read({ page: null, args: { input: url }, fetch })).resolves.toEqual([
      { id: '386', title: '电台', url, content: '电台简介' },
    ])
    expect(detail.legacyId?.({ id: 'radios:386', url })).toBe('386')
    expect(detail.legacyId?.({ id: 'history:radios:386', url })).toBe('386')
    expect(detail.legacyId?.({ id: 'radios:999', url })).toBeUndefined()
    expect(detail.legacyId?.({ id: 'history:channels:42:56', url: `${origin}/channels/42/programs/56/` })).toBe('56')
    expect(detail.legacyId?.({ id: 'history:channels:99:56', url: `${origin}/channels/42/programs/56/` })).toBeUndefined()
    expect(detail.legacyId?.({ id: 'channels:42', url: `${origin}/channels/42/programs/56/` })).toBeUndefined()
    state.RadioStore.cid = '999'
    await expect(detail.command.read({ page: null, args: { input: url }, fetch })).rejects.toThrow('invalid resource')
  })
})
