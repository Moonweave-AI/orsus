/** Provider-specific RSS recovery preserves item identity and strict XML validation. */
import { expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import { Context } from '@moonweaveai/cordis'
import * as webFetch from '@moonweaveai/cantilune-web-fetch-http'
import FeedController from '../../src/index.ts'
import { recoveredPublicFeeds } from '../../src/platform-batches/wave6/nov7-public-feeds.ts'

const arxiv = recoveredPublicFeeds.find(route => route.sourceName === 'arXiv')!
const lesswrong = recoveredPublicFeeds.find(route => route.sourceName === 'LessWrong')!
// oxlint-disable-next-line typescript/no-unsafe-assignment -- require loads the HTTP provider's actual Undici Response.
const requiredFetch: {
  Response: new (body: string) => NonNullable<Awaited<ReturnType<typeof webFetch.requestAlternatePublicGet>>>['response']
} = createRequire(new URL('../../../../web/web-fetch-http/package.json', import.meta.url))('undici')
const rss = '<rss><channel><item><guid>stable-post</guid><title>Public post</title><description><![CDATA[Author\b text]]></description></item></channel></rss>'

it('repairs forbidden controls only in LessWrong CDATA while preserving the post identity', () => {
  expect(lesswrong.parse!(rss)).toMatchObject([{ id: 'stable-post', title: 'Public post', summary: 'Author text' }])
  expect(() => lesswrong.parse!(rss.replace('stable-post', 'stable\bpost'))).toThrow()
  expect(() => lesswrong.parse!('<!DOCTYPE rss [<!ENTITY x SYSTEM "file:///etc/passwd">]><rss>&x;</rss>')).toThrow()
  expect(() => lesswrong.parse!('<rss><channel></rss>')).toThrow()
})

it('reads latest arXiv submissions when the daily announcements are empty', async () => {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response('<rss><channel><title>AI updates</title><skipDays><day>Saturday</day></skipDays></channel></rss>'))
    .mockResolvedValueOnce(new Response('<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>http://arxiv.org/abs/2611.00001v1</id><title>Recent AI paper</title><link href="https://arxiv.org/abs/2611.00001v1"/></entry></feed>'))
  await expect(arxiv.read!.collect(fetcher)).resolves.toMatchObject([{ id: 'http://arxiv.org/abs/2611.00001v1', title: 'Recent AI paper' }])
  expect(fetcher.mock.calls.map(([url]) => url instanceof Request ? url.url : String(url))).toEqual([arxiv.url,
    'https://export.arxiv.org/api/query?search_query=cat:cs.AI&sortBy=submittedDate&sortOrder=descending&max_results=20'])
})

it('keeps nonempty arXiv announcements without another request and rejects empty recent results', async () => {
  const populated = vi.fn<typeof fetch>(async () => new Response(rss.replace('\b', '')))
  await expect(arxiv.read!.collect(populated)).resolves.toMatchObject([{ id: 'stable-post' }])
  expect(populated).toHaveBeenCalledOnce()
  const empty = vi.fn<typeof fetch>(async () => new Response('<rss><channel><title>AI updates</title></channel></rss>'))
  await expect(arxiv.read!.collect(empty)).rejects.toThrow('no valid recent AI submissions')
  const apiError = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response('<rss><channel><title>AI updates</title></channel></rss>'))
    .mockResolvedValueOnce(new Response('<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>http://arxiv.org/api/errors</id><title>Error</title></entry></feed>'))
  await expect(arxiv.read!.collect(apiError)).rejects.toThrow('no valid recent AI submissions')
  const denied = vi.fn<typeof fetch>(async () => new Response('', { status: 429 }))
  await expect(arxiv.read!.collect(denied)).rejects.toMatchObject({ status: 429 })
  expect(denied).toHaveBeenCalledOnce()
})

it('recovers a Leiphone TLS reset through the existing alternate address and closes that transport', async () => {
  const ctx = new Context()
  const close = vi.fn(async () => {})
  const alternate = vi.spyOn(webFetch, 'requestAlternatePublicGet').mockResolvedValueOnce({ response: new requiredFetch.Response(rss.replace('\b', '')), close })
  const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }))
  vi.stubGlobal('fetch', fetcher)
  try {
    const feeds = new FeedController(ctx, {
      timeoutMs: 1000, maxBytes: 4096, maxItems: 10, maxItemBodyBytes: 1024,
      refreshIntervalMs: 60000, maxInputReads: 4, maxInputRedirects: 3,
      mastodonAuthorizationTimeoutMs: 300000, authorizationBroker: 'https://auth.moonweaveai.org',
    })
    const source = feeds.catalog().find(row => row.name === '雷峰网')!
    await expect(feeds.read(source.id, 'F5')).resolves.toMatchObject({ status: 'ok', items: [{ id: 'stable-post' }] })
    expect(fetcher).toHaveBeenCalledOnce()
    expect(alternate).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
  } finally {
    alternate.mockRestore()
    vi.unstubAllGlobals()
    await ctx.fiber.dispose()
  }
})

it('keeps the native Jianshu excerpt and uses the fetch runtime identification', () => {
  const route = recoveredPublicFeeds.find(value => value.sourceName === '简书')!
  expect(route.userAgent).toBeUndefined()
  expect(route.parse!(JSON.stringify([{ object: { data: {
    id: 145604901, slug: '7043b1451d23', title: 'Public note', public_abbr: 'Native public excerpt',
  } } }]))).toMatchObject([{ id: '145604901', title: 'Public note', summary: 'Native public excerpt' }])
  expect(() => route.parse!('{}')).toThrow('Invalid Jianshu notes')
})
