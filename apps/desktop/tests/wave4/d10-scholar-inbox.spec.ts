/** Scholar Inbox account readers use the provider's own digest and selected collection data. */
import { expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { scholarInboxAccountFeeds } from '../../src/feed-sources/wave4/d10-scholar-inbox.ts'

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Missing fixture request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

const API = 'https://api.scholar-inbox.com'
const actor = { user_id: 'account-42', is_logged_in: true }
const recommendation = { paper_id: 'a1', title: 'My recommendation', cache_file_name: '2510.01010.pdf', publication_date: '2025-10-02' }
const trending = { paper_id: 'b1', title: 'Most read', arxiv_id: '2510.02020v1' }

function command(flow: 'F1' | 'F2' | 'F4' | 'F6') {
  const value = scholarInboxAccountFeeds.commands[flow]
  if (value?.driver !== 'local') throw new Error('Missing Scholar Inbox reader')
  return value
}

it.each([
  ['F1', 'My recommendation', 'https://www.scholar-inbox.com/paper/2510.01010', 'personalized digest'],
  ['F4', 'Most read', 'https://arxiv.org/abs/2510.02020v1', 'most read in your categories over the past week'],
] as const)('reads the native %s section', async (flow, title, url, summary) => {
  const sessionFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(actor))
    .mockResolvedValueOnce(Response.json({ success: true, digest_df: [recommendation], trending: [trending] }))
    .mockResolvedValueOnce(Response.json(actor))
  const result = await command(flow).read({ page: null, args: {}, fetch: vi.fn(), sessionFetch })
  expect(result).toMatchObject([{ title, url, summary: `Scholar Inbox · ${summary}` }])
  expect(sessionFetch.mock.calls.map(([input]) => requestUrl(input)))
    .toEqual([`${API}/api/session_info`, `${API}/api/`, `${API}/api/session_info`])
})

it('rejects a guest session even if the provider supplies its guest cookie', async () => {
  const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ is_logged_in: false, user_id: 'guest' }))
  const route = command('F1')
  const verifier = route.authCookies?.verifyActor
  expect(route.authCookies?.names).toEqual(['session'])
  if (!verifier) throw new Error('Missing actor verification')
  await expect(verifier(sessionFetch, API)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  expect(sessionFetch).toHaveBeenCalledOnce()
})

it('reads only the collections selected by the current account', async () => {
  const sessionFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(actor))
    .mockResolvedValueOnce(Response.json({ collections: [
      { id: 8, name: 'Graph learning', selected: true },
      { id: 9, name: 'Unread selection', selected: false },
    ] }))
    .mockResolvedValueOnce(Response.json({ success: true, collections: [{ id: 8, papers: [recommendation] }] }))
    .mockResolvedValueOnce(Response.json(actor))
  const result = await command('F6').read({ page: null, args: {}, fetch: vi.fn(), sessionFetch })
  expect(result).toEqual([{
    id: '8:a1', title: recommendation.title, url: 'https://www.scholar-inbox.com/paper/2510.01010',
    summary: 'Scholar Inbox · Graph learning', publishedAt: '2025-10-02',
  }])
  expect(sessionFetch.mock.calls.map(([input, init]) => [new URL(requestUrl(input)).pathname, init?.method ?? 'GET']))
    .toEqual([['/api/session_info', 'GET'], ['/api/get_all_user_collections', 'GET'],
      ['/api/get_collections', 'POST'], ['/api/session_info', 'GET']])
  expect(sessionFetch.mock.calls[2]?.[1]?.body).toBe('{"collection_ids":[8]}')
})

it('rejects collection data outside the signed-in account selection', async () => {
  const sessionFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(actor))
    .mockResolvedValueOnce(Response.json({ collections: [{ id: 8, name: 'Graph learning', selected: true }] }))
    .mockResolvedValueOnce(Response.json({ success: true, collections: [{ id: 9, papers: [recommendation] }] }))
  await expect(command('F6').read({ page: null, args: {}, fetch: vi.fn(), sessionFetch }))
    .rejects.toThrow('Unexpected Scholar Inbox collection')
})

it('discards the digest when the account changes while reading it', async () => {
  const sessionFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(actor))
    .mockResolvedValueOnce(Response.json({ success: true, digest_df: [recommendation] }))
    .mockResolvedValueOnce(Response.json({ ...actor, user_id: 'different-account' }))
  await expect(command('F1').read({ page: null, args: {}, fetch: vi.fn(), sessionFetch }))
    .rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('reads papers above the active subscription’s recommendation cutoff and retains its delivery weekdays', async () => {
  const sessionFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(actor))
    .mockResolvedValueOnce(Response.json({ success: true, user_id: actor.user_id, unsubscribed: false,
      digest_flags: [true, false, 1, 0, true], email: 'private@example.test', user_key: 'private' }))
    .mockResolvedValueOnce(Response.json({ success: true, digest_df: [recommendation, trending],
      first_paper_id_below_decision_boundary: trending.paper_id }))
    .mockResolvedValueOnce(Response.json(actor))
  const result = await command('F2').read({ page: null, args: {}, fetch: vi.fn(), sessionFetch })
  expect(result).toEqual([{
    id: recommendation.paper_id, title: recommendation.title, publishedAt: '2025-10-02',
    url: 'https://www.scholar-inbox.com/paper/2510.01010',
    summary: 'Scholar Inbox · active subscription digest · delivery weekdays: Monday, Wednesday, Friday',
  }])
  expect(sessionFetch.mock.calls.map(([url]) => requestUrl(url))).toEqual([
    `${API}/api/session_info`, `${API}/api/settings`, `${API}/api/`, `${API}/api/session_info`,
  ])
})

it('skips the digest for an inactive subscription and rejects a changed actor during active delivery', async () => {
  const settings = { success: true, user_id: actor.user_id, digest_flags: [true, false, true, false, true] }
  const sessionFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(actor))
    .mockResolvedValueOnce(Response.json({ ...settings, unsubscribed: true }))
    .mockResolvedValueOnce(Response.json(actor))
    .mockResolvedValueOnce(Response.json(actor))
    .mockResolvedValueOnce(Response.json({ ...settings, unsubscribed: false }))
    .mockResolvedValueOnce(Response.json({ success: true, digest_df: [recommendation], first_paper_id_below_decision_boundary: null }))
    .mockResolvedValueOnce(Response.json({ ...actor, user_id: 'other-account' }))
  const read = () => command('F2').read({ page: null, args: {}, fetch: vi.fn(), sessionFetch })
  await expect(read()).resolves.toEqual([])
  expect(sessionFetch).toHaveBeenCalledTimes(3)
  await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('rejects subscription settings from a different Scholar Inbox account', async () => {
  const sessionFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(actor))
    .mockResolvedValueOnce(Response.json({ success: true, user_id: 'other-account', unsubscribed: false,
      digest_flags: [true, false, true, false, true] }))
  await expect(command('F2').read({ page: null, args: {}, fetch: vi.fn(), sessionFetch }))
    .rejects.toThrow('Invalid Scholar Inbox digest subscription')
})

it('rejects a subscription digest whose cutoff identifies no paper', async () => {
  const sessionFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(actor))
    .mockResolvedValueOnce(Response.json({ success: true, user_id: actor.user_id, unsubscribed: false,
      digest_flags: [true, false, true, false, true] }))
    .mockResolvedValueOnce(Response.json({ success: true, digest_df: [recommendation],
      first_paper_id_below_decision_boundary: 'missing-paper' }))
  await expect(command('F2').read({ page: null, args: {}, fetch: vi.fn(), sessionFetch }))
    .rejects.toThrow('Invalid Scholar Inbox recommendation boundary')
})
