/** Live anonymous recommendation and subscription reads through the Host collector. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { describe, expect, it } from 'vitest'
import FeedController from '../src/index.ts'

const cases = [
  ['Kakao Brunchstory', 'F1', undefined, /^https:\/\/brunch\.co\.kr\/@/],
  ['Bahamut巴哈姆特', 'F1', undefined, /^https:\/\/home\.gamer\.com\.tw\/artwork\.php\?sn=/],
  ['Bahamut巴哈姆特', 'F2', 'ss950526', /^https:\/\/home\.gamer\.com\.tw\/artwork\.php\?sn=/],
  ['Mixcloud', 'F1', undefined, /^https:\/\/www\.mixcloud\.com\/[^/]+\/[^/]+\/$/],
  ['Mixcloud', 'F2', 'GreenBayRadio', /^https:\/\/www\.mixcloud\.com\/GreenBayRadio\/[^/]+\/$/i],
  ['Apple Podcasts', 'F2', '1537788786', /^https:\/\/podcasts\.apple\.com\/.*\/id1537788786\?i=\d+/],
] as const

describe.runIf(process.env.DSH_TEST_PUBLIC_FEEDS === '1')('publisher recommendations and subscriptions', () => {
  it.concurrent.each(cases)('%s %s reads, searches and opens a provider item', async (name, flow, input, url) => {
    const ctx = new Context()
    const peer = new Peer(ctx, { principal: { kind: 'owner' } })
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController',
      signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({ timeoutMs: 10000 }))
    try {
      const source = feeds.catalog().find(entry => entry.name === name)
      if (!source) throw new Error(`Missing ${name} source`)
      const result = await (input ? feeds.readInput(source.id, flow, input) : feeds.read(source.id, flow))
      expect(result.status).toBe('ok')
      if (result.status !== 'ok') throw new Error(`Could not read ${name}`)
      const first = result.items[0]
      if (!first?.ref) throw new Error(`No ${name} item retained`)
      const ref = first.ref
      expect(result.items.every(item => item.url && url.test(item.url))).toBe(true)
      const search = await feeds.search({ mode: 'collected', source: source.id, flow, query: first.title.slice(0, 80) })
      const matchingItems: unknown = expect.arrayContaining([expect.objectContaining({ ref })])
      expect(search).toMatchObject({ status: 'ok', items: matchingItems })
      const nonEmptyText: unknown = expect.stringMatching(/\S/)
      await expect(feeds.readItem(ref)).resolves.toMatchObject({
        status: 'ok', hit: { ref, source: source.id, flow, item: { id: first.id } },
        content: { kind: 'summary', text: nonEmptyText },
      })
    } finally {
      await peer.dispose()
      await ctx.fiber.dispose()
    }
  }, 25000)
})
