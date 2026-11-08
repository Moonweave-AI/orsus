import { describe, expect, it, vi } from 'vitest'
import { createFeedFetch } from '../src/feed-http.ts'

describe('feed HTTP transport', () => {
  it('allows bounded read requests and enforces a shared budget', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response('ok'))
    const fetchFeed = createFeedFetch(['https://example.com'], 1, 16, AbortSignal.timeout(1000), transport)
    expect(await (await fetchFeed('https://example.com/api', { method: 'POST', body: 'x=1' })).text()).toBe('ok')
    expect(transport).toHaveBeenCalledWith('https://example.com/api', expect.objectContaining({ method: 'POST', redirect: 'error', body: 'x=1' }))
    await expect(fetchFeed('https://example.com/again')).rejects.toThrow('request limit')
  })

  it('blocks foreign origins, credentials, non-default ports, methods, and oversized bodies', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response('large'))
    const fetchFeed = createFeedFetch(['https://example.com'], 10, 2, AbortSignal.timeout(1000), transport)
    for (const url of ['http://example.com', 'https://other.example', 'https://example.com:444']) {
      await expect(fetchFeed(url)).rejects.toThrow()
    }
    await expect(fetchFeed('https://example.com', { method: 'DELETE' })).rejects.toThrow()
    await expect(fetchFeed('https://example.com', { method: 'POST', body: 'abc' })).rejects.toThrow('request too large')
    await expect(fetchFeed('https://example.com')).rejects.toThrow('response too large')
  })
  it('rejects redirects and propagates cancellation', async () => {
    const controller = new AbortController()
    const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 302, headers: { location: 'https://example.com/next' } }))
    const fetchFeed = createFeedFetch(['https://example.com'], 2, 32, controller.signal, transport)
    await expect(fetchFeed('https://example.com')).rejects.toThrow('unavailable')
    controller.abort(new Error('deadline'))
    await expect(fetchFeed('https://example.com', { method: 'POST', body: 'a' })).rejects.toThrow('deadline')
  })

})
