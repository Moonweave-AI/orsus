import { feedPageFixture } from '../feed-page-fixture.ts'
import type { IPage } from '@jackwener/opencli/types'
import { describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { feeds } from '../../src/feed-sources/wave1/a20.ts'

function requestBody(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Expected a text request body')
  return value
}

function local(sourceName: string, flow: 'F1' | 'F2' | 'F3' | 'F4' | 'F5') {
  const command = feeds.find(source => source.sourceName === sourceName)?.commands[flow]
  if (!command || command.driver !== 'local') throw new Error(`Missing ${sourceName} ${flow}`)
  return command
}

function session(href: string, payload: unknown): IPage {
  return feedPageFixture({
    goto: vi.fn(async () => undefined),
    wait: vi.fn(async () => undefined),
    evaluate: vi.fn(async () => href),
    fetchJson: vi.fn(async () => payload),
  })
}

describe('wave 1 group a20 desktop readers', () => {
  it('reads Eventbrite discovery, topic, and ranked searches after the CSRF cookie', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('ok', { headers: [['set-cookie', 'csrftoken=abc; Path=/'], ['set-cookie', 'session=s; Path=/']] }))
      .mockResolvedValueOnce(Response.json({ events: { results: [
        { id: '200', name: 'Talk', url: 'https://www.eventbrite.com/e/talk-registration-200', published: '2026-10-26T15:30:12Z' },
        { id: '201', name: 'Hidden', url: 'http://www.eventbrite.com/e/hidden' },
      ] } }))
    const reader = local('Eventbrite', 'F1')
    expect(await reader.read({ page: null, args: {}, fetch })).toEqual([{ id: '200', title: 'Talk', url: 'https://www.eventbrite.com/e/talk-registration-200', publishedAt: '2026-10-26T15:30:12Z' }])
    const posted = new Request(fetch.mock.calls[1]![0], fetch.mock.calls[1]![1])
    expect(posted.headers.get('x-csrftoken')).toBe('abc')
    expect(posted.headers.get('cookie')).toContain('csrftoken=abc')
    expect(await posted.json()).toMatchObject({ event_search: { online_events_only: true } })
    await expect(local('Eventbrite', 'F1').read({ page: null, args: {}, fetch: vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('ok')) })).rejects.toThrow('Invalid Eventbrite session')
    const rankedFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('ok', { headers: [['set-cookie', 'csrftoken=abc; Path=/']] }))
      .mockResolvedValueOnce(Response.json({ events: {} }))
    await expect(local('Eventbrite', 'F4').read({ page: null, args: {}, fetch: rankedFetch })).rejects.toThrow('Invalid Eventbrite search')
    const ranked: unknown = JSON.parse(requestBody(rankedFetch.mock.calls[1]![1]?.body))
    if (!ranked || typeof ranked !== 'object' || !('event_search' in ranked) || !ranked.event_search || typeof ranked.event_search !== 'object') throw new Error('Missing Eventbrite search')
    expect('online_events_only' in ranked.event_search).toBe(false)
    expect('q' in ranked.event_search).toBe(false)
  })

  it('reads joined Meetup groups and their active events for the verified actor', async () => {
    const reader = local('Meetup', 'F2')
    const dateTime = '2026-12-01T21:00:00-08:00'
    const membership = () => Response.json({ data: { self: { id: '9', memberships: { edges: [
      { node: { id: '1', name: 'Club', link: 'https://www.meetup.com/bar-buddy/', events: { edges: [
        { node: { id: '81', title: 'Meetup event', status: 'ACTIVE', dateTime, eventUrl: 'https://www.meetup.com/bar-buddy/events/81/?source=home' } },
        { node: { id: '82', title: 'Not active', status: 'CANCELLED' } },
      ] } } },
      { node: { id: '2', name: 'Missing link' } },
    ] } } } })
    const actor = (id: string) => Response.json({ data: { self: { id } } })
    const run = (sessionFetch: typeof fetch) => reader.read({ page: null, args: {}, fetch, sessionFetch })
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(membership()).mockResolvedValueOnce(actor('9'))
    expect(await run(sessionFetch)).toEqual([
      { id: '1', title: 'Club', url: 'https://www.meetup.com/bar-buddy/' },
      { id: 'event:81', title: 'Meetup event', url: 'https://www.meetup.com/bar-buddy/events/81/',
        publishedAt: '2026-12-02T05:00:00.000Z' },
    ])
    const posted: unknown = JSON.parse(requestBody(sessionFetch.mock.calls[0]?.[1]?.body))
    if (!posted || typeof posted !== 'object' || !('query' in posted) || typeof posted.query !== 'string') throw new Error('Missing Meetup query')
    expect(posted.query).toContain('events(first: 3, status: ACTIVE)')
    expect(reader.authCookies?.names).toEqual(['MEETUP_MEMBER'])
    const probe = vi.fn<typeof fetch>().mockResolvedValueOnce(actor('9'))
    await expect(reader.authCookies?.verifyActor?.(probe, 'https://www.meetup.com')).resolves.toBe('9')
    expect(probe).toHaveBeenCalledWith('https://www.meetup.com/gql2', { method: 'POST' })
    await expect(run(vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ data: { self: null } }))))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(run(vi.fn<typeof fetch>().mockResolvedValueOnce(membership()).mockResolvedValueOnce(actor('10'))))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(run(vi.fn<typeof fetch>().mockResolvedValueOnce(actor('9')))).rejects.toThrow('Invalid Meetup memberships')
  })

  it('reads WeChat published articles from the logged-in official-account session', async () => {
    const published = local('微信公众号订阅', 'F5')
    const payload = { base_resp: { ret: 0 }, publish_page: JSON.stringify({ publish_list: [
      { publish_info: JSON.stringify({ sent_info: { time: 1_700_000_000 }, appmsg_info: [
        { title: ' Hello ', content_url: 'https://mp.weixin.qq.com/s/AbCd', appmsgid: 1 },
        { title: 'Removed', content_url: 'https://mp.weixin.qq.com/s/DcBa', appmsgid: 2, is_deleted: true },
        { title: 'Offsite', content_url: 'https://example.com/s/x', appmsgid: 3 },
      ] }) },
      { publish_info: 'not-json' },
    ] }) }
    const sessionFetch = vi.fn<typeof fetch>(async () => Response.json(payload))
    const page = session('https://mp.weixin.qq.com/cgi-bin/home?token=42', payload)
    expect(await published.read({ page, args: {}, fetch: globalThis.fetch, sessionFetch })).toEqual([{
      id: '1', title: 'Hello', url: 'https://mp.weixin.qq.com/s/AbCd', publishedAt: '2023-11-14T22:13:20.000Z',
    }])
    expect(sessionFetch).toHaveBeenCalledWith(expect.stringContaining('token=42'), undefined)
    await expect(published.read({ page: null, args: {}, fetch: globalThis.fetch })).rejects.toThrow('require a platform window')
    await expect(published.read({ page: session('https://mp.weixin.qq.com/', payload), args: {}, fetch: globalThis.fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    sessionFetch.mockResolvedValueOnce(Response.json({ base_resp: { ret: 200003 } }))
    await expect(published.read({ page, args: {}, fetch: globalThis.fetch, sessionFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(feeds.find(source => source.sourceName === '微信公众号订阅')?.commands.F2).toBeUndefined()
  })
})
