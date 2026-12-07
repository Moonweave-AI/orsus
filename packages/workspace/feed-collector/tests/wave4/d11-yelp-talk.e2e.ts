/** Live Yelp Talk checks through the owner Host's bounded public transport. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it } from 'vitest'
import FeedController from '../../src/index.ts'

it.runIf(process.env.DSH_TEST_PUBLIC_FEEDS === '1')('reads a Yelp Talk city category, searches it, and opens a retained conversation', async () => {
  const ctx = new Context()
  const owner = new Peer(ctx, { principal: { kind: 'owner' } })
  try {
    const invocation: RemoteInvocation = {
      peer: owner, request: { namespace: 'feeds', method: 'search', args: {} },
      service: 'feedController', signal: new AbortController().signal,
      uplink: async function* () {},
    }
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const source = feeds.catalog().find(row => row.name === 'Yelp')
    if (!source) throw new Error('Missing Yelp feed')
    const read = await feeds.readInput(source.id, 'F3', 'https://www.yelp.com/talk/la/category/Food')
    if (read.status !== 'ok' || !read.items[0]?.ref) throw new Error(`Yelp Talk collection returned ${read.status}`)
    expect(read.items.length).toBeGreaterThan(20)
    expect(read.items.every(item => item.url?.startsWith('https://www.yelp.com/topic/'))).toBe(true)
    const retained = await feeds.search({ mode: 'collected', source: source.id, flow: 'F3', query: read.items[0].title })
    const retainedItems: unknown = expect.arrayContaining([expect.objectContaining({ ref: read.items[0].ref })])
    expect(retained).toMatchObject({ status: 'ok', items: retainedItems })
    const text: unknown = expect.stringMatching(/\S/u)
    await expect(feeds.readItem(read.items[0].ref)).resolves.toMatchObject({
      status: 'ok', content: { kind: 'full', text },
    })
    const native = await feeds.search({ mode: 'native', source: source.id, flow: 'F3', query: 'restaurant' })
    const url: unknown = expect.stringContaining('https://www.yelp.com/topic/')
    const item: unknown = expect.objectContaining({ url })
    const items: unknown = expect.arrayContaining([expect.objectContaining({ item })])
    expect(native).toMatchObject({ status: 'ok', items })
  } finally {
    await owner.dispose()
    await ctx.fiber.dispose()
  }
}, 45_000)
