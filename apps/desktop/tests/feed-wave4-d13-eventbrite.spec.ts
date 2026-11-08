import { webcrypto } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import { openCliFeedDescriptors, runFeedCommand } from '../src/feed-adapters.ts'
import { FeedAuthRequiredError, feedPageActorKey } from '../src/feed-descriptor.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const origin = 'https://www.eventbrite.com'
const home = origin + '/'
const source = openCliFeedDescriptors.find(row => row.sourceName === 'Eventbrite')
const command = source?.commands.F1
const following = source?.commands.F2
if (!source || command?.driver !== 'local' || !command.authPage || !following) throw new Error('Missing Eventbrite account reader')
const probe = command.authPage

function pageModel({ changing = false, signedOut = false, followed, wrongFollower = false }: {
  changing?: boolean
  signedOut?: boolean
  followed?: boolean
  wrongFollower?: boolean
} = {}) {
  let location = new URL(home)
  let actor = signedOut ? '' : 'viewer-example'
  const goto = vi.fn((url: string) => { location = new URL(url) })
  const fetch = vi.fn((target: string, init: RequestInit) => {
    expect(new URL(target).origin).toBe(origin)
    expect(init).toMatchObject({ credentials: 'same-origin', redirect: 'error' })
    if (target === origin + '/home/api/user/id/') return Response.json({ id: actor })
    if (followed !== undefined) {
      expect(init.method).toBeUndefined()
      if (target === origin + '/organizer-profile/api/organizers/999/follow-status/') {
        return Response.json({ authenticated: true, followedByYou: followed, userId: wrongFollower ? 'different-member' : actor })
      }
      expect(followed).toBe(true)
      const endpoint = origin + '/api/v3/organizers/999/events/?status=live&order_by=start_desc'
      const event = { id: '432', name: { text: 'Upcoming event' }, organizer_id: '999', listed: true, status: 'live',
        url: `${origin}/e/native-event-tickets-432`, changed: '2026-11-06T01:00:00Z' }
      if (target === endpoint + '&page=2') {
        return Response.json({ events: [event, { ...event, id: '434', name: { text: 'More recent update' },
          url: `${origin}/e/native-event-tickets-434`, changed: '2026-11-06T02:00:00Z' }],
        pagination: { page_number: 2, has_more_items: false } })
      }
      expect(target).toBe(endpoint)
      return Response.json({ events: [event,
        { id: '433', organizer_id: '999', listed: false, status: 'live', url: `${origin}/e/native-event-tickets-433` },
      ], pagination: { page_number: 1, has_more_items: true } })
    }
    expect(target).toBe(origin + '/home/api/search/recommendations/')
    expect(init.method).toBe('POST')
    if (typeof init.body !== 'string') throw new Error('Expected JSON recommendation text request')
    expect(JSON.parse(init.body)).toEqual({ recentSearches: ['music', 'technology'], recentViews: ['98765'] })
    if (changing) actor = 'viewer-other'
    const event = (id: string) => ({ id, name: `Recommended ${id}`, url: `${origin}/e/native-event-tickets-${id}?aff=source` })
    return Response.json({ buckets: [
      { key: 'liked_events', events: [event('333')] },
      { key: 'recommended', events: [event('777'), { ...event('888'), isPromoted: true }, event('555'), event('777'),
        { ...event('444'), url: 'https://example.com/e/wrong-tickets-444' }] },
    ] })
  })
  const evaluate = (program: (...args: never[]) => unknown, ...args: unknown[]) => {
    const result: unknown = runInNewContext(`(${program.toString()})(...args)`, {
      args, location, fetch, URL, TextEncoder, TextDecoder, AbortSignal, crypto: webcrypto,
      localStorage: { getItem: (key: string) => key === 'user_recent_views' ? '98765' : key === 'search:autocomplete:history' ? 'Music, technology' : null },
      __name: (value: unknown) => value,
    })
    return result
  }
  return { page: feedPageFixture({ goto, evaluate }), fetch, goto }
}

it('reads signed-in For You event shelves using Eventbrite’s own bounded request', async () => {
  const model = pageModel()
  const accountKey = await feedPageActorKey(source.id, probe, model.page)
  if (!accountKey) throw new Error('Missing Eventbrite actor')
  const rows = await runFeedCommand(source, command, model.page, 20, 10_000, undefined,
    { accountKey, signal: new AbortController().signal, timeoutMs: 8000 })
  expect(rows).toEqual(['777', '555'].map(id => ({ id, title: `Recommended ${id}`, url: `${origin}/e/native-event-tickets-${id}` })))
  expect(model.goto.mock.calls).toEqual([[home]])
  expect(model.fetch.mock.calls.filter(([target]) => target.includes('recommendations'))).toHaveLength(1)
})

it('checks the selected native follow relation before reading that organizer’s public events', async () => {
  const model = pageModel({ followed: true })
  const accountKey = await feedPageActorKey(source.id, probe, model.page)
  if (!accountKey) throw new Error('Missing Eventbrite actor')
  const timing = { accountKey, signal: new AbortController().signal, timeoutMs: 8000 }
  const rows = await runFeedCommand(source, following, model.page, 20, 10_000, `${origin}/o/selected-organizer-999`, timing)
  expect(rows).toMatchObject([
    { id: '434', title: 'More recent update', publishedAt: '2026-11-06T02:00:00.000Z' },
    { id: '432', title: 'Upcoming event', publishedAt: '2026-11-06T01:00:00.000Z' },
  ])
  const unfollowed = pageModel({ followed: false })
  await expect(runFeedCommand(source, following, unfollowed.page, 20, 10_000, '999', timing)).resolves.toEqual([])
  expect(unfollowed.fetch.mock.calls.some(([target]) => target.includes('/api/v3/organizers/'))).toBe(false)
  const wrongFollower = pageModel({ followed: true, wrongFollower: true })
  await expect(runFeedCommand(source, following, wrongFollower.page, 20, 10_000, '999', timing))
    .rejects.toBeInstanceOf(FeedAuthRequiredError)
  expect(wrongFollower.fetch.mock.calls.some(([target]) => target.includes('/api/v3/organizers/'))).toBe(false)
})

it('skips anonymous requests and discards For You results if the account changes', async () => {
  const anonymous = pageModel({ signedOut: true })
  expect(await feedPageActorKey(source.id, probe, anonymous.page)).toBeNull()
  expect(anonymous.fetch.mock.calls.map(([target]) => target)).toEqual([origin + '/home/api/user/id/'])
  const changing = pageModel({ changing: true })
  const accountKey = await feedPageActorKey(source.id, probe, changing.page)
  if (!accountKey) throw new Error('Missing Eventbrite actor')
  await expect(runFeedCommand(source, command, changing.page, 20, 10_000, undefined,
    { accountKey, signal: new AbortController().signal, timeoutMs: 8000 })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})
