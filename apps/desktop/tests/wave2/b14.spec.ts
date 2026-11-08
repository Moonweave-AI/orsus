import { describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { feeds } from '../../src/feed-sources/wave2/b14.ts'

function requestHref(input: RequestInfo | URL | undefined): string | undefined {
  return typeof input === 'string' || input === undefined ? input : input instanceof URL ? input.href : input.url
}

function local(sourceName: string, flow: 'F2' | 'F4' | 'F5') {
  const command = feeds.find(source => source.sourceName === sourceName)?.commands[flow]
  if (!command || command.driver !== 'local') throw new Error(`Missing reader ${sourceName}/${flow}`)
  return command.read
}

const post = { id: '12789386', creatorId: 'official', title: ' Campaign ', publishedDatetime: '2026-11-02T12:00:00+09:00' }
const fanbox = feeds.find(source => source.sourceName === 'Fanbox')

function nativeFanbox(kind: 'search' | 'detail') {
  const command = fanbox?.[kind]?.command
  if (command?.driver !== 'local' || command.authentication !== 'anonymous') throw new Error(`Missing native Fanbox ${kind}`)
  return command.read
}

describe('wave 2 group b14 desktop feeds', () => {
  it('reads Fanbox recommendations and a creator post list', async () => {
    const recommended = local('Fanbox', 'F4')
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ body: { creators: [
      { creatorId: 'official', user: { name: ' pixivFANBOX ' } },
      { creatorId: 'Official', user: { name: 'Skipped' } },
      { creatorId: 'bare', user: { name: ' ' } },
    ] } }))
    expect(await recommended({ page: null, args: {}, fetch })).toEqual([
      { id: 'official', title: 'pixivFANBOX', url: 'https://official.fanbox.cc/' },
    ])
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get('origin')).toBe('https://www.fanbox.cc')
    fetch.mockResolvedValueOnce(Response.json({}))
    await expect(recommended({ page: null, args: {}, fetch })).rejects.toThrow('Invalid Fanbox recommendations')
    fetch.mockResolvedValueOnce(new Response('no', { status: 400 }))
    await expect(recommended({ page: null, args: {}, fetch })).rejects.toThrow('Fanbox returned HTTP 400')

    const creator = local('Fanbox', 'F5')
    fetch.mockResolvedValueOnce(Response.json({ body: [
      post,
      { id: 12, creatorId: 'official', title: 'Plain', publishedDatetime: 'yesterday' },
      { id: '13', creatorId: 'official' },
    ] }))
    expect(await creator({ page: null, args: { creatorId: 'official' }, fetch })).toEqual([
      { id: '12789386', title: 'Campaign', url: 'https://official.fanbox.cc/posts/12789386', publishedAt: '2026-11-02T12:00:00+09:00' },
      { id: '12', title: 'Plain', url: 'https://official.fanbox.cc/posts/12' },
    ])
    expect(requestHref(fetch.mock.calls.at(-1)?.[0])).toContain('creatorId=official')
    await expect(creator({ page: null, args: { creatorId: 'Official' }, fetch })).rejects.toThrow('Invalid Fanbox creator')
    fetch.mockResolvedValueOnce(Response.json({ error: 'general_error' }))
    await expect(creator({ page: null, args: { creatorId: 'official' }, fetch })).rejects.toThrow('Invalid Fanbox posts')
  })

  it('reads native Fanbox supporting posts for the same current actor', async () => {
    const supporting = local('Fanbox', 'F2')
    const actor = (userId: string | null = '42') => new Response(`<meta id="metadata" name="metadata" content='${JSON.stringify({
      apiUrl: 'https://api.fanbox.cc', context: { user: { userId } },
    })}'>`)
    const posts = () => Response.json({ body: { posts: [post, { id: '1' }] } })
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(actor()).mockResolvedValueOnce(posts()).mockResolvedValueOnce(actor())
    await expect(supporting({ page: null, args: {}, fetch })).rejects.toThrow('Fanbox supporting posts require a browser session')
    expect(await supporting({ page: null, args: {}, fetch, sessionFetch })).toEqual([
      { id: '12789386', title: 'Campaign', url: 'https://official.fanbox.cc/posts/12789386', publishedAt: '2026-11-02T12:00:00+09:00' },
    ])
    expect(sessionFetch.mock.calls.map(([url]) => url)).toEqual([
      'https://www.fanbox.cc/', 'https://api.fanbox.cc/post.listSupporting?limit=20', 'https://www.fanbox.cc/',
    ])
    const collect = (...responses: Response[]) => {
      const sessionFetch = vi.fn<typeof fetch>()
      for (const response of responses) sessionFetch.mockResolvedValueOnce(response)
      return supporting({ page: null, args: {}, fetch, sessionFetch })
    }
    await expect(collect(actor(null))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(collect(actor(), posts(), actor('43'))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(collect(actor(), new Response('failed', { status: 500 }))).rejects.toThrow('Fanbox returned HTTP 500')
    const auth = feeds.find(source => source.sourceName === 'Fanbox')?.commands.F2?.authCookies
    expect(auth?.names).toEqual(['FANBOXSESSID'])
    await expect(auth?.verifyActor?.(async () => actor(), 'https://www.fanbox.cc')).resolves.toBe('42')
  })

  it('reads Fanbox’s exact site-wide public tag results and detects a mismatched tag', async () => {
    const read = nativeFanbox('search')
    const tagged = { ...post, tags: ['作品'], hasAdultContent: false }
    const fetch = vi.fn<typeof globalThis.fetch>()
    const result = (items: readonly unknown[]) => Response.json({ body: { items } })
    fetch.mockResolvedValueOnce(result([tagged, tagged, { ...tagged, id: '99', hasAdultContent: true }]))
    const collect = () => read({ page: null, args: { tag: '作品' }, fetch })
    await expect(collect()).resolves.toMatchObject([{ id: post.id, url: `https://official.fanbox.cc/posts/${post.id}` }])
    expect(requestHref(fetch.mock.calls[0]?.[0])).toBe('https://api.fanbox.cc/post.listTagged?tag=%E4%BD%9C%E5%93%81')
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get('origin')).toBe('https://www.fanbox.cc')
    fetch.mockResolvedValueOnce(result([]))
    await expect(collect()).resolves.toEqual([])
    fetch.mockResolvedValueOnce(result([{ ...tagged, tags: ['Other'] }]))
    await expect(collect()).rejects.toThrow('outside the selected tag')
  })

  it('checks the selected Fanbox creator and retains only publicly readable post text', async () => {
    const read = nativeFanbox('detail')
    const fetch = vi.fn<typeof globalThis.fetch>()
    const url = `https://official.fanbox.cc/posts/${post.id}`
    const collect = (resource = url) => read({ page: null, args: { post: resource }, fetch })
    const article = { ...post, feeRequired: 0, isRestricted: false, hasAdultContent: false, type: 'article' }
    const block = { type: 'p', text: 'Public paragraph.' }
    const response = (value: unknown) => Response.json({ body: { post: value } })
    fetch.mockResolvedValueOnce(response({ ...article, body: { blocks: [block] } }))
    await expect(collect()).resolves.toMatchObject([{ id: post.id, content: { text: block.text, format: 'text' } }])
    expect(requestHref(fetch.mock.calls[0]?.[0])).toBe(`https://api.fanbox.cc/post.info?postId=${post.id}`)
    fetch.mockResolvedValueOnce(response({ ...article, body: { blocks: [block, { type: 'image', imageId: 'image' }] } }))
    await expect(collect()).resolves.toMatchObject([{ id: post.id, summary: block.text }])
    fetch.mockResolvedValueOnce(response({ ...article, feeRequired: 500, isRestricted: true, excerpt: 'Public teaser',
      body: { blocks: [{ type: 'p', text: 'Protected' }] } }))
    await expect(collect()).resolves.toEqual([{
      id: post.id, title: 'Campaign', url, publishedAt: post.publishedDatetime, summary: 'Public teaser',
    }])
    fetch.mockResolvedValueOnce(response({ ...article, creatorId: 'other' }))
    await expect(collect()).rejects.toThrow('different post')
    await expect(collect('https://official.fanbox.cc.example/posts/12789386')).rejects.toThrow('Invalid Fanbox post URL')
  })

  it('reads Kuro BBS events for the default game', async () => {
    const events = local('库街区', 'F5')
    const fetch = vi.fn<typeof globalThis.fetch>()
    await expect(events({ page: null, args: { gameId: '2' }, fetch })).rejects.toThrow('Invalid Kuro game')
    fetch.mockResolvedValueOnce(Response.json({ code: 200, data: { list: [
      { postId: '1565791611780308992', postTitle: ' 公告 ', gameId: 3, publishTime: 1_793_444_400_000 },
      { postId: '88', postTitle: 'Other game', gameId: 2 },
      { postTitle: 'Missing id', gameId: 3 },
    ] } }))
    expect(await events({ page: null, args: { gameId: '3' }, fetch })).toEqual([
      { id: '1565791611780308992', title: '公告', url: 'https://www.kurobbs.com/mc/post/1565791611780308992', publishedAt: '2026-10-31T11:00:00.000Z' },
    ])
    expect(fetch.mock.calls[0]?.[1]?.body).toBe('pageIndex=1&pageSize=20&gameId=3')
    fetch.mockResolvedValueOnce(Response.json({ code: 102 }))
    await expect(events({ page: null, args: { gameId: '3' }, fetch })).rejects.toThrow('Invalid Kuro events')
    fetch.mockResolvedValueOnce(new Response('no', { status: 503 }))
    await expect(events({ page: null, args: { gameId: '3' }, fetch })).rejects.toThrow('Kuro returned HTTP 503')
    expect(feeds.find(source => source.sourceName === 'Fanbox')?.commands.F6).toBeUndefined()
    expect(feeds.find(source => source.sourceName === '库街区')?.origin).toBe('https://www.kurobbs.com')
  })
})
