/** SourceForge resource reads share the Host's fixed-origin request admission. */
import { Context } from '@moonweaveai/cordis'
import { expect, it, vi } from 'vitest'
import FeedController from '../../src/index.ts'

it('times out during a fixed-origin cooldown without postponing the next request', async () => {
  const ctx = new Context()
  const now = vi.spyOn(performance, 'now').mockReturnValue(0)
  const request = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    const parent = url.pathname.replace('feed.rss', '')
    const body = '<rss version="2.0"><channel><title>Recent posts to Discussion</title><item>'
      + `<title>Discussion topic</title><link>${url.origin}${parent}329220/thread/abc/</link>`
      + '</item></channel></rss>'
    return new Response(body, { headers: { 'content-type': 'application/xml' } })
  })
  vi.stubGlobal('fetch', request)
  try {
    const feeds = new FeedController(ctx, {
      timeoutMs: 100, maxBytes: 4096, maxItems: 10, maxItemBodyBytes: 1024,
      refreshIntervalMs: 60_000, maxInputReads: 4, maxInputRedirects: 3,
      mastodonAuthorizationTimeoutMs: 300_000, authorizationBroker: 'https://auth.moonweaveai.org',
    })
    const source = feeds.catalog().find(row => row.name === 'SourceForge')!
    await expect(feeds.readInput(source.id, 'F3', 'keepass/discussion')).resolves.toMatchObject({ status: 'ok' })
    await expect(feeds.readInput(source.id, 'F3', 'keepass/discussion')).resolves.toEqual({ status: 'failed' })
    expect(request).toHaveBeenCalledOnce()
    await expect(feeds.readInput(source.id, 'F3', 'another/discussion')).resolves.toMatchObject({ status: 'ok' })
    now.mockReturnValue(30 * 60_000)
    await expect(feeds.readInput(source.id, 'F3', 'keepass/discussion')).resolves.toMatchObject({ status: 'ok' })
    expect(request).toHaveBeenCalledTimes(3)
  } finally {
    now.mockRestore()
    vi.unstubAllGlobals()
    await ctx.fiber.dispose()
  }
})
