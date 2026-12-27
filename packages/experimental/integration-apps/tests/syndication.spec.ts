/** A real loopback connection exercises feed decoding, watch initialization and redelivery limits. */
import { describe, expect, it } from 'vitest'
import { syndication } from '../src/apps/syndication.ts'
import { appContext, appServer, run } from './support/app-server.ts'

const poll = syndication.events!.poll!
const route = '/news?lang=zh'
const rss = (...ids: number[]) => '<rss version="2.0"><channel><title>Press</title>'
  + ids.map(id => `<item><guid isPermaLink="false">${id}</guid><title>Update ${id}</title><link>https://example.org/${id}</link></item>`).join('')
  + '</channel></rss>'

it('seeds without backfill and preserves the remaining burst for the next poll', async () => {
  let body = rss(1)
  const server = await appServer(() => ({ body }))
  const ctx = appContext(syndication, { baseUrl: server.url, values: { route }, maxItems: 1 })
  await syndication.check(ctx)
  const seed = await poll(ctx, undefined)
  expect(seed.events).toEqual([])
  body = rss(3, 2, 2, 1)
  const next = await poll(ctx, seed.cursor)
  const rest = await poll(ctx, next.cursor)
  expect([...next.events, ...rest.events].map(event => event.title).sort()).toEqual(['Update 2', 'Update 3'])
  expect((await poll(ctx, rest.cursor)).events).toHaveLength(0)
  expect(server.received.every(r => r.path === '/news' && r.query.get('lang') === 'zh')).toBe(true)
  expect(await run(syndication, 'entries.list', {}, ctx)).toMatchObject({ data: [{ title: 'Update 3' }], more: true })
})

describe.each([
  {
    name: 'Atom',
    body: '<feed xmlns="http://www.w3.org/2005/Atom"><title>Site</title><entry><id>tag:example</id><title>Article</title>'
      + '<link rel="self" href="https://example.org/api"/><link rel="alternate" href="https://example.org/news"/>'
      + '<updated>2025-11-01T00:00:00Z</updated></entry></feed>',
    expected: { title: 'Article', url: 'https://example.org/news', published: '2025-11-01T00:00:00.000Z' },
  },
  {
    name: 'JSON Feed',
    body: JSON.stringify({ version: 'https://jsonfeed.org/version/1.1', title: 'Notes', items: [{ id: 'p', content_text: '预告', url: 'file:///tmp/' }] }),
    expected: { title: '预告', url: '', published: null },
  },
])('$name', ({ body, expected }) => {
  it('keeps the public title and eligible article link', async () => {
    const server = await appServer(() => ({ body }))
    const ctx = appContext(syndication, { baseUrl: server.url, values: { route } })
    expect(await run(syndication, 'entries.list', {}, ctx)).toMatchObject({ data: [expected] })
  })
})

it('rejects malformed feeds, document types and full URLs in the route field', async () => {
  let body = '<html>Login</html>'
  const server = await appServer(() => ({ body }))
  const context = (path: string) => appContext(syndication, { baseUrl: server.url, values: { route: path } })
  for (const invalid of ['https://example.org', '//example.org', '/test#x', '/{other}']) {
    await expect(syndication.check(context(invalid))).rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })
  }
  expect(server.received).toHaveLength(0)
  for (body of ['<html>Login</html>', '{', '<rss>', '<!DOCTYPE rss>' + rss(4)]) {
    await expect(syndication.check(context(route))).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  }
})
