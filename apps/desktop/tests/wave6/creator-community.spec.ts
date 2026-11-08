// @vitest-environment jsdom
/** Fanbox history uses the provider's browser-local visit IDs and verifies creator identity. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { feeds as fanboxFeeds } from '../../src/feed-sources/wave2/b14.ts'
import { wave6CreatorCommunityFeeds } from '../../src/feed-sources/wave6/creator-community.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const origin = 'https://www.fanbox.cc'
const history = wave6CreatorCommunityFeeds[0]?.commands.F6
const detail = fanboxFeeds.find(source => source.sourceName === 'Fanbox')?.detail?.command
if (history?.driver !== 'local' || detail?.driver !== 'local') throw new Error('Missing Fanbox history or detail')
const one = { creatorId: 'alpha', user: { userId: '11', name: 'Alpha' }, description: 'Alpha profile' }
const two = { creatorId: 'beta', user: { userId: '22', name: 'Beta' }, description: 'Beta profile' }

function fixture(ids = '["22","11"]', actor: string | null = '7') {
  const doc = new DOMParser().parseFromString('<meta name="metadata">', 'text/html')
  doc.querySelector('meta')?.setAttribute('content', JSON.stringify({ apiUrl: 'https://api.fanbox.cc', context: { user: { userId: actor } } }))
  vi.stubGlobal('document', doc)
  vi.stubGlobal('location', new URL(`${origin}/history`))
  const getItem = vi.fn(() => ids)
  vi.stubGlobal('localStorage', { getItem })
  const page = feedPageFixture({ evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args) })
  return { page, getItem }
}

afterEach(() => vi.unstubAllGlobals())

describe('Fanbox browser-local creator history', () => {
  it('preserves native visit order and reads matching creator summaries', async () => {
    const { page, getItem } = fixture()
    const fetcher = vi.fn<typeof fetch>(async (target) => {
      const url = new URL(typeof target === 'string' ? target : target instanceof URL ? target.href : target.url)
      if (url.pathname === '/creator.listByIds') {
        expect(url.searchParams.getAll('creatorUserIds[]')).toEqual(['22', '11'])
        return Response.json({ body: [one, two] })
      }
      expect(url.pathname).toBe('/creator.get')
      expect(url.searchParams.get('creatorId')).toBe('beta')
      return Response.json({ body: two })
    })
    const rows = await history.read({ page, args: {}, fetch: fetcher, actor: '7' })
    expect(rows).toEqual([
      { id: 'creator:22', title: 'Beta', url: 'https://beta.fanbox.cc/', summary: 'Fanbox · browser-local visited creator\nBeta profile' },
      { id: 'creator:11', title: 'Alpha', url: 'https://alpha.fanbox.cc/', summary: 'Fanbox · browser-local visited creator\nAlpha profile' },
    ])
    expect(getItem).toHaveBeenCalledWith('visitedCreatorHistory')
    await expect(detail.read({ page: null, args: { post: 'https://beta.fanbox.cc/' }, fetch: fetcher })).resolves.toEqual([
      { id: 'creator:22', title: 'Beta', url: 'https://beta.fanbox.cc/', summary: 'Beta profile' },
    ])
  })

  it('does not turn sign-out, account changes, corrupt history, or an unresolved creator into an accepted history', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ body: [one] }))
    await expect(history.read({ page: fixture('[]', null).page, args: {}, fetch: fetcher })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(fetcher).not.toHaveBeenCalled()
    await expect(history.read({ page: fixture().page, args: {}, fetch: fetcher, actor: '8' })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    for (const bad of ['{}', '["11","11"]', '["../11"]', JSON.stringify(Array.from({ length: 21 }, (_, n) => String(n + 1)))]) {
      await expect(history.read({ page: fixture(bad).page, args: {}, fetch: fetcher })).rejects.toThrow('Invalid Fanbox browser-local creator history')
    }
    await expect(history.read({ page: fixture().page, args: {}, fetch: fetcher })).rejects.toThrow('Fanbox did not resolve every visited creator')
    const switched = fixture('["11"]')
    const switchFetch: typeof fetch = async () => {
      document.querySelector('meta')?.setAttribute('content', JSON.stringify({ apiUrl: 'https://api.fanbox.cc', context: { user: { userId: '8' } } }))
      return Response.json({ body: [one] })
    }
    await expect(history.read({ page: switched.page, args: {}, fetch: switchFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('separates a known empty native history from bad responses and unrelated creators', async () => {
    const unused = vi.fn<typeof fetch>()
    await expect(history.read({ page: fixture('[]').page, args: {}, fetch: unused })).resolves.toEqual([])
    expect(unused).not.toHaveBeenCalled()
    await expect(history.read({ page: fixture('["11"]').page, args: {}, fetch: async () => Response.json({ body: [two] }) }))
      .rejects.toThrow('Fanbox returned an unrelated visited creator')
    await expect(history.read({ page: fixture('["11"]').page, args: {}, fetch: async () => Response.json({ error: 'not_logged_in' }, { status: 401 }) }))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(detail.read({ page: null, args: { post: 'https://beta.fanbox.cc/' }, fetch: async () => Response.json({ body: one }) }))
      .rejects.toThrow('Fanbox returned a different creator')
    await expect(detail.read({ page: null, args: { post: 'https://beta.fanbox.cc/?other=1' }, fetch: unused }))
      .rejects.toThrow('Invalid Fanbox post URL')
  })

  it('retains the existing public post detail operation', async () => {
    const post = { id: '31', title: 'Article', creatorId: 'beta', hasAdultContent: false, isRestricted: false, feeRequired: 0, type: 'text', body: { text: 'Actual post body' } }
    await expect(detail.read({ page: null, args: { post: 'https://beta.fanbox.cc/posts/31' }, fetch: async () => Response.json({ body: { post } }) }))
      .resolves.toEqual([{ id: '31', title: 'Article', url: 'https://beta.fanbox.cc/posts/31', content: { text: 'Actual post body', format: 'text' } }])
  })
})
