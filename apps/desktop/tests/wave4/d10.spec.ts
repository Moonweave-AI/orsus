/** Authenticated provider operations in the retained Desktop browser session. */
import type { IPage } from '@jackwener/opencli/types'
import { describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { wave4D10Feeds } from '../../src/feed-sources/wave4/d10.ts'

function reader(source: string, flow: 'F1' | 'F2' | 'F6') {
  const command = wave4D10Feeds.find(feed => feed.sourceName === source)?.commands[flow]
  if (command?.driver !== 'local') throw new Error('Missing local reader')
  return command.read
}

function pageWith(evaluate: IPage['evaluate']): IPage {
  return { evaluate } as IPage
}

const trpc = (json: unknown) => Response.json({ result: { data: { json } } })

function requestUrl(input: RequestInfo | URL | undefined): string {
  if (input === undefined) throw new Error('Missing captured provider request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

describe('GitLab Followed users dashboard', () => {
  it('requests the signed-in dashboard stream and preserves event dates and identity', async () => {
    const event = { author: '@ada', label: 'opened issue #1', date: '2026-09-21T00:00:00Z', url: 'https://gitlab.com/group/project/-/issues/1', identity: '42' }
    const evaluate = vi.fn().mockResolvedValue(Array.from({ length: 20 }, () => event))
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ id: 7, username: 'ada' }))
      .mockResolvedValueOnce(Response.json({ html: '<li class="event-item">…</li>', count: 20 }))
      .mockResolvedValueOnce(Response.json({ html: '', count: 0 }))
      .mockResolvedValueOnce(Response.json({ id: 7, username: 'ada' }))
    await expect(reader('GitLab', 'F2')({
      page: pageWith(evaluate as IPage['evaluate']), args: { limit: 20 }, fetch: vi.fn(), sessionFetch,
    })).resolves.toEqual([{ id: '42', title: '@ada opened issue #1', url: event.url, publishedAt: '2026-09-21T00:00:00.000Z' }])
    const urls = sessionFetch.mock.calls.map(([input]) => new URL(requestUrl(input)))
    expect(urls.map(url => [url.pathname, url.searchParams.get('filter'), url.searchParams.get('offset')]))
      .toEqual([
        ['/api/v4/user', null, null],
        ['/dashboard/activity.json', 'followed', '0'],
        ['/dashboard/activity.json', 'followed', '20'],
        ['/api/v4/user', null, null],
      ])
  })

  it('reports an expired account rather than returning an empty activity feed', async () => {
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json({}, { status: 401 }))
    await expect(reader('GitLab', 'F2')({
      page: pageWith(vi.fn() as IPage['evaluate']), args: {}, fetch: vi.fn(), sessionFetch,
    })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })
})

describe('Civitai Featured Models, following and bookmarks', () => {
  const civitaiActor = (id = 10) => Response.json({ id, username: 'ada' })
  const homeBlock = (id: number, userId = -1) => ({ id, userId, type: 'FeaturedModelVersion' })
  const featured = (id = 1, userId = -1) => ({
    ...homeBlock(id, userId), featuredModels: [{ id: 8, name: 'Featured model', lastVersionAt: '2026-10-03T01:02:00Z' }],
  })
  const readHome = (sessionFetch: typeof fetch) => reader('Civitai', 'F1')({ page: null, args: {}, fetch: vi.fn(), sessionFetch })

  it('hydrates the platform-selected Featured Models and ignores the configured collection', async () => {
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(civitaiActor())
      .mockResolvedValueOnce(trpc([
        homeBlock(1),
        { id: 2, userId: 10, type: 'Collection', metadata: { title: 'Selected library', collection: { id: 40 } } },
        { ...homeBlock(3, 10), source: { userId: -1 } },
      ]))
      .mockResolvedValueOnce(trpc(featured()))
      .mockResolvedValueOnce(trpc(featured(3, 10)))
      .mockResolvedValueOnce(civitaiActor())
    await expect(readHome(sessionFetch)).resolves.toEqual([
      { id: 'model-8', title: 'Featured model', url: 'https://civitai.com/models/8', summary: 'Civitai · Featured Models',
        publishedAt: '2026-10-03T01:02:00.000Z' },
    ])
    const requests = sessionFetch.mock.calls.slice(1, -1).map(([target]) => {
      const url = new URL(requestUrl(target))
      const input: unknown = JSON.parse(url.searchParams.get('input') ?? '')
      return [url.pathname, input]
    })
    expect(requests).toEqual([
      ['/api/trpc/homeBlock.getHomeBlocks', { json: {} }],
      ['/api/trpc/homeBlock.getHomeBlock', { json: { id: 1 } }],
      ['/api/trpc/homeBlock.getHomeBlock', { json: { id: 3 } }],
    ])
  })

  it('rejects foreign ownership, wrong hydrated block identity, and switched accounts', async () => {
    const foreign = vi.fn<typeof fetch>().mockResolvedValueOnce(civitaiActor())
      .mockResolvedValueOnce(trpc([homeBlock(1, 11)]))
    await expect(readHome(foreign)).rejects.toThrow('Unexpected Civitai featured Home block owner')
    const wrongBlock = vi.fn<typeof fetch>().mockResolvedValueOnce(civitaiActor())
      .mockResolvedValueOnce(trpc([homeBlock(1)]))
      .mockResolvedValueOnce(trpc(featured(2)))
    await expect(readHome(wrongBlock)).rejects.toThrow('Unexpected Civitai featured Home block')
    const switched = vi.fn<typeof fetch>().mockResolvedValueOnce(civitaiActor())
      .mockResolvedValueOnce(trpc([homeBlock(1)]))
      .mockResolvedValueOnce(trpc(featured()))
      .mockResolvedValueOnce(civitaiActor(11))
    await expect(readHome(switched)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('derives the following list from the authenticated profile and deduplicates pages', async () => {
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ id: 10, username: 'ada', email: 'discard@example.test' }))
      .mockResolvedValueOnce(trpc({ currentPage: 1, totalPages: 2, items: [{ id: 1, username: 'bob' }] }))
      .mockResolvedValueOnce(trpc({ currentPage: 2, totalPages: 2, items: [{ id: 1, username: 'bob' }, { id: 2, username: 'cai' }] }))
      .mockResolvedValueOnce(trpc({ items: [{ id: 80, name: 'Trees', user: { id: 2 }, lastVersionAt: '2026-10-02T14:00:00Z' }] }))
      .mockResolvedValueOnce(Response.json({ id: 10, username: 'ada' }))
    await expect(reader('Civitai', 'F2')({ page: null, args: {}, fetch: vi.fn(), sessionFetch })).resolves.toEqual([
      { id: 'model-80', title: 'Trees', url: 'https://civitai.com/models/80', summary: 'Civitai · followed model update by cai', publishedAt: '2026-10-02T14:00:00.000Z' },
      { id: 1, title: 'bob', url: 'https://civitai.com/user/bob', summary: 'Civitai · followed creator' },
      { id: 2, title: 'cai', url: 'https://civitai.com/user/cai', summary: 'Civitai · followed creator' },
    ])
    const second = new URL(requestUrl(sessionFetch.mock.calls[2]?.[0]))
    expect(second.pathname).toBe('/api/trpc/user.getList')
    const models = new URL(requestUrl(sessionFetch.mock.calls[3]?.[0]))
    expect(models.pathname).toBe('/api/trpc/model.getAll')
    expect(JSON.parse(models.searchParams.get('input') ?? '')).toEqual({ json: { followed: true, sort: 'Newest', period: 'AllTime', limit: 10 } })
    expect(JSON.parse(second.searchParams.get('input') ?? '')).toMatchObject({ json: { username: 'ada', type: 'following', page: 2 } })
  })

  it('rejects public model results from outside the verified following list', async () => {
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ id: 10, username: 'ada' }))
      .mockResolvedValueOnce(trpc({ currentPage: 1, totalPages: 1, items: [{ id: 1, username: 'bob' }] }))
      .mockResolvedValueOnce(trpc({ items: [{ id: 80, name: 'Unrelated model', user: { id: 3 } }] }))
    await expect(reader('Civitai', 'F2')({ page: null, args: {}, fetch: vi.fn(), sessionFetch }))
      .rejects.toThrow('Unexpected creator in Civitai followed model updates')
  })

  it('reads existing own bookmark collections without initializing missing collections', async () => {
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ id: 10, username: 'ada' }))
      .mockResolvedValueOnce(trpc([
        { id: 40, userId: 10, mode: 'Bookmark', type: 'Model' },
        { id: 41, userId: 20, mode: 'Bookmark', type: 'Article' },
        { id: 42, userId: 10, mode: 'Other', type: 'Article' },
      ]))
      .mockResolvedValueOnce(trpc({ collectionItems: [{ type: 'model', data: { id: 50, name: 'Trees' } }], nextCursor: 'next' }))
      .mockResolvedValueOnce(trpc({ collectionItems: [], nextCursor: null }))
      .mockResolvedValueOnce(Response.json({ id: 10, username: 'ada' }))
    await expect(reader('Civitai', 'F6')({ page: null, args: {}, fetch: vi.fn(), sessionFetch })).resolves.toEqual([
      { id: 'model-50', title: 'Trees', url: 'https://civitai.com/models/50' },
    ])
    const next = new URL(requestUrl(sessionFetch.mock.calls[3]?.[0]))
    expect(JSON.parse(next.searchParams.get('input') ?? '')).toEqual({ json: { collectionId: 40, limit: 25, cursor: 'next' } })
    expect(sessionFetch.mock.calls.every(([, init]) => init?.method === undefined)).toBe(true)
  })
})

describe('Papers with Code account Following', () => {
  const actor = () => Response.json({ hf_subject: 'hf-subject-1', username: 'alice' })

  it('reads the signed-in successor feed from the exact provider origin', async () => {
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(actor()).mockResolvedValueOnce(Response.json([{
      paper_key: 'arxiv:1706.03762', title: 'Attention Is All You Need', url: '/paper/1706.03762',
      published: '2017-06-12', summary: 'Matching your followed topic.',
    }])).mockResolvedValueOnce(actor())
    await expect(reader('Papers with Code', 'F2')({ page: null, args: {}, fetch: vi.fn(), sessionFetch })).resolves.toEqual([{
      id: 'arxiv:1706.03762', title: 'Attention Is All You Need', url: 'https://paperswithcode.co/paper/1706.03762',
      publishedAt: '2017-06-12', summary: 'Papers with Code · Hugging Face successor · Following\n\nMatching your followed topic.',
    }])
    expect(sessionFetch.mock.calls.map(([url]) => requestUrl(url))).toEqual([
      'https://paperswithcode.co/api/v1/auth/me',
      'https://paperswithcode.co/api/v1/me/following?limit=20&offset=0',
      'https://paperswithcode.co/api/v1/auth/me',
    ])
  })

  it('separates an expired session from an empty account and rejects a mismatched link', async () => {
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({}, { status: 401 }))
      .mockResolvedValueOnce(actor())
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(actor())
      .mockResolvedValueOnce(actor())
      .mockResolvedValueOnce(Response.json([{
        paper_key: 'paper:7', title: 'Mismatch', url: '/paper/99', published: '2026-11-01', summary: '',
      }]))
    const get = () => reader('Papers with Code', 'F2')({ page: null, args: {}, fetch: vi.fn(), sessionFetch })
    await expect(get()).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(get()).resolves.toEqual([])
    await expect(get()).rejects.toThrow('Invalid Papers with Code Following item')
  })

  it('discards following items when the Hugging Face actor changes', async () => {
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(actor())
      .mockResolvedValueOnce(Response.json([{
        paper_key: 'paper:7', title: 'Private following selection', url: '/paper/7', published: '2026-11-01', summary: '',
      }]))
      .mockResolvedValueOnce(Response.json({ hf_subject: 'hf-subject-2', username: 'bob' }))
    await expect(reader('Papers with Code', 'F2')({ page: null, args: {}, fetch: vi.fn(), sessionFetch }))
      .rejects.toThrow('Papers with Code account changed')
  })
})
