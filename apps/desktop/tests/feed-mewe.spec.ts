import { JSDOM } from 'jsdom'
import { describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../src/feed-descriptor.ts'
import { openCliFeedDescriptors } from '../src/feed-sources/index.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Missing fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

const SITE = 'https://mewe.com'
const AUTHOR = '0123456789abcdef01234567'
const GROUP = 'abcdefabcdefabcdefabcdef'
const POST = '123456789abcdef012345678'
const OTHER = '23456789abcdef0123456789'

function command(flow: 'F1' | 'F2' | 'F3' | 'F5') {
  const value = openCliFeedDescriptors.find(source => source.sourceName === 'MeWe')?.commands[flow]
  if (value?.driver !== 'local' || !value.authPage) throw new Error('Missing MeWe account reader')
  return value
}

const publication = { postItemId: POST, text: 'A real post\nSecond line', userId: AUTHOR, createdAt: '2026-11-05T17:24:00Z' }

describe('MeWe native account feeds', () => {
  it.each([
    ['F1', '/api/v2/home/onefeed/discover', {}, publication, ''],
    ['F2', '/api/v2/home/following/feed', {}, { ...publication, groupId: 'contacts' }, ''],
    ['F3', `/api/v3/group/${GROUP}/postsfeed`, { id: GROUP.toUpperCase() }, { ...publication, groupId: GROUP }, `?groupId=${GROUP}`],
    ['F5', `/api/v2/home/user/${AUTHOR}/postsfeed`, { id: AUTHOR }, publication, ''],
  ] as const)('preserves %s native content and resource identity', async (flow, path, args, post, query) => {
    const read = command(flow).read
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ feed: [post, post] }))
    expect(await read({ page: null, fetch: fetcher, sessionFetch: fetcher, args })).toEqual([{
      id: POST, title: 'A real post', url: `${SITE}/post/show/${POST}${query}`,
      content: 'A real post\nSecond line', publishedAt: publication.createdAt,
    }])
    expect(requestUrl(fetcher.mock.calls[0]![0])).toBe(`${SITE}${path}?limit=20`)
  })

  it('rejects mixed group, author and recommendation results for targeted views', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ feed: [
      { ...publication, groupId: OTHER, userId: OTHER },
    ] }))
    for (const [flow, args] of [['F2', {}], ['F3', { id: GROUP }], ['F5', { id: AUTHOR }]] as const) {
      await expect(command(flow).read({ page: null, fetch: fetcher, sessionFetch: fetcher, args }))
        .rejects.toThrow('No posts from the selected MeWe feed')
    }
    await expect(command('F5').read({ page: null, fetch: fetcher, sessionFetch: fetcher, args: { id: '../other' } }))
      .rejects.toThrow('Invalid MeWe resource')
  })

  it('uses the positive same-origin account endpoint and recognizes explicit sign-out', async () => {
    const dom = new JSDOM('', { url: `${SITE}/myworld`, runScripts: 'outside-only' })
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ id: AUTHOR }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
    Reflect.set(dom.window, 'fetch', fetcher)
    const page = feedPageFixture({
      evaluate: vi.fn((fn: (data: never) => unknown, data: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`)),
    })
    try {
      const probe = command('F1').authPage!
      await expect(probe.verifyActor(page)).resolves.toBe(AUTHOR)
      await expect(probe.verifyActor(page)).resolves.toBeNull()
      expect(fetcher).toHaveBeenCalledWith('/api/v2/me/info', {
        credentials: 'same-origin', redirect: 'error', headers: { accept: 'application/json' },
      })
      fetcher.mockResolvedValueOnce(new Response(null, { status: 401 }))
      await expect(command('F1').read({ page, fetch: fetcher, sessionFetch: fetcher, args: {} }))
        .rejects.toBeInstanceOf(FeedAuthRequiredError)
    } finally {
      dom.window.close()
    }
  })
})
