/** Opt-in public TikTok LIVE keyword search and retained room metadata. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it } from 'vitest'
import FeedController from '../../src/index.ts'

it.runIf(process.env.DSH_TEST_PUBLIC_FEEDS === '1')('searches TikTok LIVE rooms and opens retained room metadata', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const invocation: RemoteInvocation = {
    peer, request: { namespace: 'feeds', method: 'search', args: {} }, service: 'feedController',
    signal: new AbortController().signal, uplink: async function* () {},
  }
  try {
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const source = feeds.catalog().find(entry => entry.name === 'TikTok Live')!
    expect(source.nativeSearchFlows).toContain('F5')
    const result = await feeds.search({ source: source.id, mode: 'native', query: 'gaming', limit: 5 })
    if (result.status !== 'ok') throw new Error(`TikTok LIVE search: ${result.status}`)
    expect(result.items.length).toBeGreaterThan(0)
    expect(result.items.every(({ item }) => item.id.startsWith('room:') && item.url?.endsWith('/live'))).toBe(true)
    for (const { ref } of result.items) {
      const detail = await feeds.readItem(ref)
      if (detail.status === 'ok' && detail.content.kind === 'summary' && detail.content.origin === 'native') return
    }
    throw new Error('TikTok LIVE room metadata unavailable')
  } finally {
    await peer.dispose()
    await ctx.fiber.dispose()
  }
}, 30000)
