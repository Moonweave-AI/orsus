/** Opt-in public Lemon8 topic rankings and retained article reads. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it } from 'vitest'
import FeedController from '../../src/index.ts'

it.runIf(process.env.DSH_TEST_PUBLIC_FEEDS === '1')('collects a Lemon8 Popular topic and opens a retained article', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const invocation: RemoteInvocation = {
    peer, request: { namespace: 'feeds', method: 'search', args: {} }, service: 'feedController',
    signal: new AbortController().signal, uplink: async function* () {},
  }
  try {
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const source = feeds.catalog().find(entry => entry.name === 'Lemon8')
    if (!source) throw new Error('Lemon8 missing from the feed catalog')
    expect(source.inputByFlow?.F4).toBe('channel')
    expect(await feeds.readInput(source.id, 'F4', 'https://www.lemon8-app.com/topic/7218029637003558917?region=my'))
      .toEqual({ status: 'failed' })
    for (const topic of ['7218029637003558917', 'https://www.lemon8-app.com/topic/7269198663220477957?region=us']) {
      const result = await feeds.readInput(source.id, 'F4', topic)
      const first = result.status === 'ok' ? result.items[0] : undefined
      if (result.status !== 'ok' || !first?.ref) throw new Error(`Lemon8 Popular topic ${topic}: ${result.status}`)
      expect(result.items.length).toBeGreaterThan(2)
      const retained = await feeds.search({ mode: 'collected', source: source.id, flow: 'F4', query: first.title.slice(0, 70) })
      if (retained.status !== 'ok') throw new Error(`Lemon8 topic search: ${retained.status}`)
      expect(retained.items.map(result => result.item.id)).toContain(first.id)
      expect(await feeds.readItem(first.ref)).toMatchObject({ status: 'ok', content: { kind: 'full', origin: 'native' } })
    }
  } finally {
    await peer.dispose()
    await ctx.fiber.dispose()
  }
}, 30000)
