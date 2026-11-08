/** Session-bound provider account readers and their positive identity checks. */
import { expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { wave4D10Feeds } from '../../src/feed-sources/wave4/d10.ts'

function command(source: string, flow: 'F2' | 'F6') {
  const value = wave4D10Feeds.find(feed => feed.sourceName === source)?.commands[flow]
  if (value?.driver !== 'local') throw new Error('Missing account reader')
  return value
}

it('validates GitLab actor before and after its own starred projects', async () => {
  const actor = { id: 15, username: 'researcher' }
  const starred = { id: 74, path_with_namespace: 'group/project', web_url: 'https://gitlab.com/group/project' }
  const sessionFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(actor))
    .mockResolvedValueOnce(Response.json([starred]))
    .mockResolvedValueOnce(Response.json(actor))
  const result = await command('GitLab', 'F6').read({ page: null, sessionFetch, args: {}, fetch: vi.fn() })
  expect(result).toEqual([{ id: '74', title: 'group/project', url: starred.web_url, summary: 'GitLab · starred projects' }])
  expect(sessionFetch.mock.calls.map(([input]) => new URL(requestUrl(input)).pathname))
    .toEqual(['/api/v4/user', '/api/v4/users/15/starred_projects', '/api/v4/user'])
})

it('checks Kaggle identity before reading its own bookmarks and recent views', async () => {
  const guest = vi.fn<typeof fetch>().mockResolvedValue(Response.json({}))
  const reader = command('Kaggle', 'F6').read
  await expect(reader({ page: null, sessionFetch: guest, args: {}, fetch: vi.fn() })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  expect(guest).toHaveBeenCalledOnce()
  const sessionFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ userId: 32 }))
    .mockResolvedValueOnce(Response.json({ bookmarks: [{ title: 'Dataset', bookmarkedEntityId: 8,
      bookmarkType: 'DATASET', bookmarkedDate: '2026-11-05T00:00:00Z', url: '/datasets/author/test' }] }))
    .mockResolvedValueOnce(Response.json({ recentlyViewedItems: [{ id: 6, itemType: 'KERNEL', title: 'Recently read notebook',
      url: '/code/author/recent-notebook', mostRecentView: '2026-11-04T20:30:00Z' }] }))
    .mockResolvedValueOnce(Response.json({ userId: 32 }))
  await expect(reader({ page: null, sessionFetch, args: {}, fetch: vi.fn() })).resolves.toMatchObject([{
    id: 'DATASET:8', title: 'Dataset', url: 'https://www.kaggle.com/datasets/author/test', publishedAt: '2026-11-05T00:00:00.000Z',
  }, {
    id: 'viewed:KERNEL:6', title: 'Recently read notebook', url: 'https://www.kaggle.com/code/author/recent-notebook',
    publishedAt: '2026-11-04T20:30:00.000Z', summary: 'Kaggle · recently viewed',
  }])
  const historyUrl = new URL(requestUrl(sessionFetch.mock.calls[2]?.[0]))
  expect(historyUrl.pathname).toBe('/api/i/users.RecentlyViewedService/GetRecentlyViewedItems')
  expect([...historyUrl.searchParams]).toEqual([['userId', '32'], ['returnedType', 'VIEWED'], ['itemCount', '5']])
})

it('rejects a Semantic Scholar Research Library snapshot if its signed-in actor changes', async () => {
  const reader = command('Semantic Scholar', 'F6').read
  const entries = [{ paperId: 'a'.repeat(40), paperTitle: 'A saved paper', status: 'Created' }]
  const sessionFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ user: { id: 19 } }))
    .mockResolvedValueOnce(Response.json({ entries }))
    .mockResolvedValueOnce(Response.json({ user: { id: 20 } }))
  await expect(reader({ page: null, sessionFetch, args: {}, fetch: vi.fn() })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  const url = new URL(requestUrl(sessionFetch.mock.calls[1]?.[0]))
  expect(url.pathname).toBe('/api/1/library/entries/all')
  expect(url.searchParams.getAll('entrySourceTypeFilter')).toEqual(['AuthorLibraryFolder', 'Library', 'Feed'])
})

it('does not treat a missing Kaggle list as empty for a profile that follows other users', async () => {
  const reader = command('Kaggle', 'F2').read
  const sessionFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ userId: 32 }))
    .mockResolvedValueOnce(Response.json({ userId: 32, totalUsersIFollow: 2 }))
    .mockResolvedValueOnce(Response.json({}))
  await expect(reader({ page: null, sessionFetch, args: {}, fetch: vi.fn() })).rejects.toThrow('Invalid Kaggle following response')
  const url = new URL(requestUrl(sessionFetch.mock.calls[2]?.[0]))
  expect(url.searchParams.get('userIdType')).toBe('FROM_USER')
  expect(url.searchParams.get('userId')).toBe('32')
})

it('keeps authored updates from Kaggle followed creators and omits mixed announcements', async () => {
  const sessionFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ userId: 32 }))
    .mockResolvedValueOnce(Response.json({ userId: 32, totalUsersIFollow: 1 }))
    .mockResolvedValueOnce(Response.json({ followers: [{ id: 14, userName: 'author', displayName: 'Author' }] }))
    .mockResolvedValueOnce(Response.json({ stories: [
      { storyInfo: { id: '600', storyType: 'POSTED_DATASET' }, ownerUser: { id: 14 },
        dataset: { title: 'New dataset', url: '/datasets/author/new' }, date: '2026-11-04T20:30:00Z' },
      { storyInfo: { id: '601', storyType: 'PUBLISHED_KERNEL' }, ownerUser: { id: 15 },
        kernel: { name: 'Other notebook', url: '/code/other/other-notebook' } },
      { storyInfo: { id: '602', storyType: 'COMPETITION_LAUNCH' } },
    ] }))
    .mockResolvedValueOnce(Response.json({ userId: 32 }))
  const result = await command('Kaggle', 'F2').read({ page: null, sessionFetch, args: {}, fetch: vi.fn() })
  expect(result).toEqual([{
    id: 'story:600', title: 'New dataset', url: 'https://www.kaggle.com/datasets/author/new',
    summary: 'Kaggle · followed dataset', publishedAt: '2026-11-04T20:30:00.000Z',
  }, {
    id: '14', title: 'Author', url: 'https://www.kaggle.com/author', summary: 'Kaggle · followed users',
  }])
  const url = new URL(requestUrl(sessionFetch.mock.calls[3]?.[0]))
  expect(url.pathname).toBe('/api/i/newsfeed.NewsfeedWebService/GetStories')
  expect([...url.searchParams]).toEqual([['page', '1'], ['pageSize', '20']])
})

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Expected a captured fetch URL')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}
