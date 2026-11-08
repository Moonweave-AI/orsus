import { feedPageFixture } from './feed-page-fixture.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionFetch } from '../src/feed-session-fetch.ts'

afterEach(() => { vi.unstubAllGlobals() })

describe('session feed fetch', () => {
  it('passes the permitted request to the existing page and enforces a budget', async () => {
    const evaluate = vi.fn().mockResolvedValue({ status: 200, headers: [['content-type', 'text/plain']], bytes: [111, 107] })
    const page = feedPageFixture({ evaluate })
    const fetchFeed = createSessionFetch(page, ['https://example.com'], 1, 20, 1000, new AbortController().signal)
    expect(await (await fetchFeed('https://example.com/api', { method: 'POST', body: 'a=1' })).text()).toBe('ok')
    expect(evaluate.mock.calls[0]?.[1]).toMatchObject({ url: 'https://example.com/api', method: 'POST', body: [97, 61, 49] })
    await expect(fetchFeed('https://example.com')).rejects.toThrow('request limit')
  })
  it('rejects unsafe origins, methods and oversized payloads before page execution', async () => {
    const evaluate = vi.fn()
    const fetchFeed = createSessionFetch(feedPageFixture({ evaluate }), ['https://example.com'], 10, 2, 1000, new AbortController().signal)
    for (const url of ['http://example.com', 'https://other.example', 'https://example.com:444']) await expect(fetchFeed(url)).rejects.toThrow()
    await expect(fetchFeed('https://example.com', { method: 'DELETE' })).rejects.toThrow()
    await expect(fetchFeed('https://example.com', { method: 'POST', body: 'abc' })).rejects.toThrow('request too large')
    expect(evaluate).not.toHaveBeenCalled()
  })
  it('uses browser credentials and rejects an oversized browser response', async () => {
    const browserFetch = vi.fn().mockResolvedValue(new Response('long'))
    vi.stubGlobal('fetch', browserFetch)
    const evaluate = vi.fn(async (fn: (data: never) => Promise<unknown>, data: never) => fn(data))
    const fetchFeed = createSessionFetch(feedPageFixture({ evaluate }), ['https://example.com'], 1, 2, 1000, new AbortController().signal)
    await expect(fetchFeed('https://example.com')).rejects.toThrow('response too large')
    expect(browserFetch).toHaveBeenCalledWith('https://example.com/', expect.objectContaining({ credentials: 'include', redirect: 'error' }))
  })
  it('lets a provider adapter classify an expired browser session', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('expired', { status: 401 })))
    const evaluate = vi.fn(async (fn: (data: never) => Promise<unknown>, data: never) => fn(data))
    const fetchFeed = createSessionFetch(feedPageFixture({ evaluate }), ['https://example.com'], 1, 16, 1000, new AbortController().signal)
    const response = await fetchFeed('https://example.com/api')
    expect(response.status).toBe(401)
    expect(await response.text()).toBe('expired')
  })
})
