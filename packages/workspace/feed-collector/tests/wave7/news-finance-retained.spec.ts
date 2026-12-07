/** Registered native collection, retained search and exact full-text reads share the same item. */
import { readFileSync } from 'node:fs'
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it, vi } from 'vitest'
import FeedController from '../../src/index.ts'

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
const cases = [
  { name: '同花顺', flow: 'F1', feedUrl: 'https://recommend.10jqka.com.cn/feed/api/v3/index?reqType=2&plat=g&time=0&gid=0',
    feed: 'ths-recommendations.json', detail: 'ths-article.json', selectedId: '681579184',
    detailUrl: 'https://news.10jqka.com.cn/mobile_api/news/article/v1/encoded/e53651775604048964f', snapshot: 'ths-retained.json' },
  { name: '老虎社区', flow: 'F1', feedUrl: 'https://frontend-community.laohu8.com/v1/feed/picked?pageSize=20&pageCount=1&startFromId=0',
    feed: 'tiger-picked.json', detail: 'tiger-post.json', selectedId: '601481139393624',
    detailUrl: 'https://frontend-community.laohu8.com/v3/tweet/info', snapshot: 'tiger-retained.json' },
  { name: '机器之心', flow: 'F4', resource: 'https://www.jiqizhixin.com/awards/2021/events',
    feedUrl: 'https://www.jiqizhixin.com/awards/2021/events?source=rss', feed: 'jiqizhixin-2021-events.html',
    selectedId: 'awards:2021:events:1', snapshot: 'jiqizhixin-retained.json' },
] as const

it.each(cases)('retains $name $flow native identity and complete selected content', async (test) => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const invocation: RemoteInvocation = {
    peer, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController',
    signal: new AbortController().signal, uplink: async function* () {},
  }
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url === test.feedUrl) return new Response(fixture(test.feed), { headers: {
      'content-type': test.feed.endsWith('.json') ? 'application/json' : 'text/html',
    } })
    if ('detailUrl' in test && url === test.detailUrl) {
      if (test.name === '同花顺') expect(new Headers(init?.headers).get('referer')).toBe('https://news.10jqka.com.cn/m681579184/')
      if (test.name === '老虎社区') {
        expect(init?.method).toBe('POST')
        if (typeof init?.body !== 'string') throw new Error('Missing Tiger native JSON request')
        expect(JSON.parse(init.body)).toEqual({ tweetId: test.selectedId })
      }
      return new Response(fixture(test.detail), { headers: { 'content-type': 'application/json' } })
    }
    throw new Error('Unexpected news-finance native request')
  })
  try {
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const source = feeds.catalog().find(source => source.name === test.name)
    if (!source) throw new Error('Missing news-finance source')
    const result = 'resource' in test ? await feeds.readInput(source.id, test.flow, test.resource) : await feeds.read(source.id, test.flow)
    if (result.status !== 'ok') throw new Error('Native news-finance collection failed')
    const item = result.items.find(item => item.id === test.selectedId)
    if (!item?.ref) throw new Error('Missing retained news-finance item')
    const search = await feeds.search({ mode: 'collected', source: source.id, flow: test.flow, query: item.title })
    if (search.status !== 'ok') throw new Error('Missing collected news-finance search')
    const hit = search.items.find(hit => hit.ref === item.ref)
    expect(hit?.item.id).toBe(test.selectedId)
    const opened = await feeds.readItem(item.ref)
    if (opened.status !== 'ok') throw new Error('Missing news-finance item body')
    expect(opened.hit).toEqual(hit)
    expect(opened.content.kind).toBe('full')
    await expect(JSON.stringify({ source: test.name, flow: test.flow, ...('resource' in test && { resource: test.resource }),
      item: opened.hit.item, content: opened.content }, null, 2) + '\n').toMatchFileSnapshot(`./expected/${test.snapshot}`)
    expect(fetcher).toHaveBeenCalledTimes('detailUrl' in test ? 2 : 1)
  } finally {
    fetcher.mockRestore()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})
