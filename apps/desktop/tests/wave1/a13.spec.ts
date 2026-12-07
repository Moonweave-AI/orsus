import { expect, it, vi } from 'vitest'
import type { FeedFlow } from '@moonweaveai/cantilune-feed-collector/types'
import { feeds } from '../../src/feed-sources/wave1/a13.ts'

const clip = {
  id: '2155100198', title: ' WAIT A MINUTE... ', url: 'https://www.twitch.tv/twitch/clip/Abcdef', createdAt: '2026-11-04T05:58:47Z',
}

function command(flow: FeedFlow) {
  const selected = feeds[0]?.commands[flow]
  if (!selected || selected.driver !== 'local') throw new Error(`missing ${flow}`)
  return selected
}

function payload(parent: 'game' | 'user', edges: unknown) {
  return { data: { [parent]: { clips: { edges } } } }
}

function requestBody(init: RequestInit | undefined): string {
  if (typeof init?.body !== 'string') throw new Error('Missing captured Twitch request body')
  return init.body
}

it('reads Twitch trending clips, ranked clips, and one channel', async () => {
  expect(feeds.map(source => source.sourceName)).toEqual(['Twitch Clips'])
  const trending = command('F1')
  const ranked = command('F4')
  const channel = command('F5')
  expect(trending.networkOrigins).toEqual(['https://gql.twitch.tv'])
  expect(ranked.networkOrigins).toEqual(['https://gql.twitch.tv'])
  expect(channel.networkOrigins).toEqual(['https://gql.twitch.tv'])
  expect(trending.maxRequests).toBe(1)
  expect(channel.input).toEqual({ kind: 'account', argument: 'login', pattern: '[A-Za-z0-9_]{4,25}' })
  expect(feeds[0]?.commands.F2).toBeUndefined()
  const edges = [
    null, [],
    { node: null },
    { node: { id: 'bad', title: 'Nope', url: clip.url, createdAt: clip.createdAt } },
    { node: { id: '1', title: '   ', url: clip.url, createdAt: clip.createdAt } },
    { node: { id: '1', title: 'Nope', url: 'http://www.twitch.tv/twitch/clip/Abc', createdAt: clip.createdAt } },
    { node: { id: '1', title: 'Nope', url: clip.url, createdAt: 'yesterday' } },
    { node: clip },
  ]
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(payload('game', edges)))
  expect(await trending.read({ page: null, args: {}, fetch })).toEqual([
    { id: '2155100198', title: 'WAIT A MINUTE...', url: 'https://www.twitch.tv/twitch/clip/Abcdef', createdAt: '2026-11-04T05:58:47Z' },
  ])
  const trendingCall = fetch.mock.calls[0]
  const input = trendingCall?.[0]
  if (input === undefined) throw new Error('Missing captured Twitch request')
  expect(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).toBe('https://gql.twitch.tv/gql')
  expect(trendingCall?.[1]).toMatchObject({ method: 'POST', headers: { 'client-id': 'kimne78kx3ncx6brgo4mv6wki5h1ko' } })
  expect(requestBody(trendingCall?.[1])).toContain('sort: TRENDING')
  const rankedFetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(payload('game', [edges[7]])))
  await ranked.read({ page: null, args: {}, fetch: rankedFetch })
  expect(requestBody(rankedFetch.mock.calls[0]?.[1])).toContain('sort: VIEWS_DESC')
  expect(requestBody(rankedFetch.mock.calls[0]?.[1])).not.toContain('variables')
  const idle = vi.fn<typeof globalThis.fetch>()
  await expect(channel.read({ page: null, args: { login: '../twitch' }, fetch: idle })).rejects.toThrow('Invalid Twitch login')
  await expect(channel.read({ page: null, args: {}, fetch: idle })).rejects.toThrow('Invalid Twitch login')
  expect(idle).not.toHaveBeenCalled()
  const channelFetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(payload('user', [edges[7]])))
  expect(await channel.read({ page: null, args: { login: 'twitch' }, fetch: channelFetch })).toEqual([
    { id: '2155100198', title: 'WAIT A MINUTE...', url: 'https://www.twitch.tv/twitch/clip/Abcdef', createdAt: '2026-11-04T05:58:47Z' },
  ])
  expect(requestBody(channelFetch.mock.calls[0]?.[1])).toContain('"login":"twitch"')
  await expect(channel.read({ page: null, args: { login: 'twitch' }, fetch: vi.fn<typeof globalThis.fetch>(async () => new Response('no', { status: 500 })) })).rejects.toThrow('Twitch returned HTTP 500')
  await expect(channel.read({ page: null, args: { login: 'twitch' }, fetch: vi.fn<typeof globalThis.fetch>(async () => Response.json({ data: { user: null } })) })).rejects.toThrow('Invalid Twitch clips')
  await expect(trending.read({ page: null, args: {}, fetch: vi.fn<typeof globalThis.fetch>(async () => Response.json(1)) })).rejects.toThrow('Invalid Twitch clips')
})
