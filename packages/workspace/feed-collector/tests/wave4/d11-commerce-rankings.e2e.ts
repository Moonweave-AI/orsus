/** Live reads of named publisher rankings through the Host collector. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it } from 'vitest'
import FeedController from '../../src/index.ts'

it.runIf(process.env.DSH_TEST_PUBLIC_FEEDS === '1')('retains named Maps and Expedia rankings from their official publications', async () => {
  const ctx = new Context()
  const owner = new Peer(ctx, { principal: { kind: 'owner' } })
  try {
    const invocation: RemoteInvocation = {
      peer: owner, request: { namespace: 'feeds', method: 'search', args: {} },
      service: 'feedController', signal: new AbortController().signal,
      uplink: async function* () {},
    }
    const feeds = new FeedController(ctx.extend({ invocation }), {
      timeoutMs: 10_000, maxBytes: 2_097_152, maxItems: 30, maxItemBodyBytes: 65_536,
      refreshIntervalMs: 60_000, maxInputReads: 4, maxInputRedirects: 3,
      mastodonAuthorizationTimeoutMs: 300_000, authorizationBroker: 'https://auth.moonweaveai.org',
    })
    const entries = [
      ['Google Maps商家', '2026/chicago/directions', 1, "Pequod's Pizza", 'Most navigated to'],
      ['Google Maps商家', '2026/atlanta/budget', 1, 'BACHI BOX', 'Top reviewed for big portions and small checks'],
      ['Expedia', '2026-q1/ski', 5, 'South Lake Tahoe, California', '+115% search growth'],
      ['Expedia', '2026-q1/beach', 4, 'St. Augustine, Florida', '+115% search growth'],
      ['Expedia', '2026-q3/apac', 10, 'Tokyo, Japan', 'Top searched by APAC travelers'],
      ['Expedia', '2026-q3/emea', 10, 'London, England', 'Top searched by EMEA travelers'],
      ['Expedia', '2026-q3/latam', 10, 'Mexico City, Mexico', 'Top searched by LATAM travelers'],
      ['Expedia', '2026-q3/noram', 10, 'Cancun, Mexico', 'Top searched by NORAM travelers'],
    ] as const
    for (const [name, input, count, title, detail] of entries) {
      const source = feeds.catalog().find(row => row.name === name)
      if (!source) throw new Error(`${name} is missing from the feed catalog`)
      const result = await feeds.readInput(source.id, 'F4', input)
      if (result.status !== 'ok' || !result.items[0]?.ref) throw new Error(`${name} ranking was not retained: ${JSON.stringify(result)}`)
      expect(result.items).toHaveLength(count)
      expect(result.items[0].title).toBe(title)
      const bodyMatcher: unknown = expect.stringContaining(detail)
      expect(await feeds.readItem(result.items[0].ref)).toMatchObject({
        status: 'ok', content: { kind: 'full', format: 'text', text: bodyMatcher },
      })
      const itemMatcher: unknown = expect.objectContaining({ title })
      const itemsMatcher: unknown = expect.arrayContaining([expect.objectContaining({ item: itemMatcher })])
      expect(await feeds.search({ mode: 'collected', source: source.id, flow: 'F4', query: title })).toMatchObject({
        status: 'ok', items: itemsMatcher,
      })
    }

    const yelp = feeds.catalog().find(row => row.name === 'Yelp')
    if (!yelp) throw new Error('Yelp is missing from the feed catalog')
    for (const [edition, lastTitle] of [['2025', 'Prescott’s Provisions'], ['2026', 'Matt and Tony’s All Day Kitchen Bar']]) {
      const result = await feeds.readInput(yelp.id, 'F4', `${edition}/10`)
      if (result.status !== 'ok') throw new Error(`Yelp ranking was not retained: ${JSON.stringify(result)}`)
      expect(result.items).toHaveLength(10)
      expect(result.items[0]?.summary).toBe(`#91 · Yelp Top 100 US Restaurants ${edition}`)
      expect(result.items.at(-1)).toMatchObject({ title: lastTitle, summary: `#100 · Yelp Top 100 US Restaurants ${edition}` })
    }
  } finally {
    await owner.dispose()
    await ctx.fiber.dispose()
  }
}, 60_000)
