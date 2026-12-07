import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import { HttpFetchProvider } from '@moonweaveai/cantilune-web-fetch-http'
import { expect, it, vi } from 'vitest'
import FeedController from '../src/index.ts'
import type { FeedSearchRequest } from '../src/types.ts'

it.each([
  ['Discourse论坛通用', 'https://alpha.example/forum'],
  ['Discourse站点集群', 'https://alpha.example/forum/c/community/42.rss'],
])('reads %s native hits within each selected instance and site prefix', async (name, selected) => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const owner = ctx.extend({ invocation: {
    peer,
    request: { namespace: 'feeds', method: 'search', args: {} },
    service: 'feedController',
    signal: new AbortController().signal,
    uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
  } })
  const controller = new FeedController(owner, FeedController.Config({}))
  const source = controller.catalog().find(value => value.name === name)!
  const request = { source: source.id, mode: 'native', flow: 'F3', query: 'server & cache' } satisfies FeedSearchRequest
  try {
    expect(source.nativeSearchInputByFlow).toMatchObject({ F3: 'site' })
    expect(await controller.search(request)).toEqual({ status: 'unavailable' })
    expect(await controller.search({ ...request, resource: 'https://127.0.0.1/' })).toEqual({ status: 'failed' })
    const fetch = vi.spyOn(HttpFetchProvider.prototype, 'fetch').mockImplementation(async ({ url }) => {
      const parsed = new URL(url)
      const response = parsed.pathname.endsWith('/search.json')
        ? { topics: [{ id: 9, title: 'Matching topic' }], posts: [{ id: 7, topic_id: 9, blurb: 'Preview' }] }
        : { id: parsed.host === 'beta.example' ? 8 : 7, cooked: `<p>${parsed.host} full reply.</p>` }
      return { url, statusCode: 200, truncated: false, body: { kind: 'text', content: JSON.stringify(response) } }
    })
    for (const resource of ['http://alpha.example/', 'https://alpha.example:8443/', 'https://user:pass@alpha.example/', 'https://alpha.example/?secret=1']) {
      expect(await controller.search({ ...request, resource })).toEqual({ status: 'failed' })
    }
    expect(fetch).not.toHaveBeenCalled()
    const alpha = await controller.search({ ...request, resource: selected })
    const beta = await controller.search({ ...request, resource: 'https://beta.example' })
    if (alpha.status !== 'ok' || beta.status !== 'ok') throw new Error('Expected native search hits')
    const a = alpha.items[0]!
    const b = beta.items[0]!
    expect(a.ref).not.toEqual(b.ref)
    expect(a.item.url).toBe('https://alpha.example/forum/p/7')
    expect(b.item.url).toBe('https://beta.example/p/7')
    expect(await controller.readItem(a.ref)).toMatchObject({
      status: 'ok', content: { kind: 'full', origin: 'native', text: '<p>alpha.example full reply.</p>' },
    })
    expect(await controller.readItem(b.ref)).toMatchObject({
      status: 'ok', content: { kind: 'summary', text: 'Preview' },
    })
    expect(fetch.mock.calls.map(([{ url }]) => url)).toEqual([
      'https://alpha.example/forum/search.json?q=server+%26+cache',
      'https://beta.example/search.json?q=server+%26+cache',
      'https://alpha.example/forum/posts/7.json',
      'https://beta.example/posts/7.json',
    ])
  } finally {
    vi.restoreAllMocks()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})

it('retains Misskey hits from pinned read-only POSTs on the selected instance', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const owner = ctx.extend({ invocation: {
    peer,
    request: { namespace: 'feeds', method: 'search', args: {} },
    service: 'feedController',
    signal: new AbortController().signal,
    uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
  } })
  const controller = new FeedController(owner, FeedController.Config({}))
  const source = controller.catalog().find(value => value.name === 'Misskey')!
  const request = { source: source.id, mode: 'native', flow: 'F3', query: 'color' } satisfies FeedSearchRequest
  const post = { id: '123abc', text: 'The native body', visibility: 'public' }
  try {
    expect(source.nativeSearchInputByFlow).toEqual({ F3: 'site' })
    expect(await controller.search(request)).toEqual({ status: 'unavailable' })
    expect(await controller.search({ ...request, resource: 'https://127.0.0.1/' })).toEqual({ status: 'failed' })
    const pinned = vi.spyOn(HttpFetchProvider.prototype, 'fetchPinned').mockImplementation(async ({ url }) => {
      const value = url.endsWith('/api/notes/search') ? [post] : post
      return { url, statusCode: 200, truncated: false, body: { kind: 'text', content: JSON.stringify(value) } }
    })
    const found = await controller.search({ ...request, resource: 'https://notes.example' })
    if (found.status !== 'ok') throw new Error('Expected a native search hit')
    const hit = found.items[0]!
    expect(hit.item.url).toBe('https://notes.example/notes/123abc')
    expect(await controller.readItem(hit.ref)).toMatchObject({ status: 'ok', content: { kind: 'full', origin: 'native', text: post.text } })
    expect(pinned.mock.calls.map(([input]) => input)).toEqual([
      { url: 'https://notes.example/api/notes/search', method: 'POST', json: true, body: '{"query":"color","limit":20}' },
      { url: 'https://notes.example/api/notes/show', method: 'POST', json: true, body: '{"noteId":"123abc"}' },
    ])
  } finally {
    vi.restoreAllMocks()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})
