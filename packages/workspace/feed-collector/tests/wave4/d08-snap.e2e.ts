/** Opt-in public Spotlight rankings, search, and retained caption reads. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it } from 'vitest'
import FeedController from '../../src/index.ts'

it.runIf(process.env.DSH_TEST_PUBLIC_FEEDS === '1')('searches Snapchat Spotlight and opens a creator caption', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const invocation: RemoteInvocation = {
    peer, request: { namespace: 'feeds', method: 'search', args: {} }, service: 'feedController',
    signal: new AbortController().signal, uplink: async function* () {},
  }
  try {
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const source = feeds.catalog().find(entry => entry.name === 'Snapchat')!
    expect(source.nativeSearchFlows).toContain('F5')
    const result = await feeds.search({ source: source.id, mode: 'native', query: 'healthy food recipes', limit: 5 })
    if (result.status !== 'ok') throw new Error(`Snapchat Spotlight search: ${result.status}`)
    expect(result.items).toHaveLength(5)
    expect(result.items.every(({ item }) => item.url?.includes('/spotlight/') && item.url.endsWith(item.id))).toBe(true)
    for (const { ref } of result.items) {
      const detail = await feeds.readItem(ref)
      if (detail.status === 'ok' && detail.content.kind === 'full' && detail.content.origin === 'native') return
    }
    throw new Error('Snapchat Spotlight creator captions unavailable')
  } finally {
    await peer.dispose()
    await ctx.fiber.dispose()
  }
}, 30000)

it.runIf(process.env.DSH_TEST_PUBLIC_FEEDS === '1')('collects a hashtag ranking and opens a retained creator caption', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const invocation: RemoteInvocation = {
    peer, request: { namespace: 'feeds', method: 'search', args: {} }, service: 'feedController',
    signal: new AbortController().signal, uplink: async function* () {},
  }
  try {
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const source = feeds.catalog().find(entry => entry.name === 'Snapchat')!
    expect(source.inputByFlow?.F4).toBe('channel')
    expect(await feeds.readInput(source.id, 'F4', '#SportsTrivia/spotlight')).toEqual({ status: 'failed' })
    for (const tag of ['#SportsTrivia', '#photography']) {
      const result = await feeds.readInput(source.id, 'F4', tag)
      if (result.status !== 'ok') throw new Error(`Snapchat hashtag ${tag}: ${result.status}`)
      expect(result.items.length).toBeGreaterThan(2)
      const item = result.items.find(entry => entry.summary)
      if (!item?.ref) throw new Error(`Snapchat hashtag ${tag} did not retain a captioned Spotlight`)
      const retained = await feeds.search({ mode: 'collected', source: source.id, flow: 'F4', query: item.title.slice(0, 70) })
      if (retained.status !== 'ok') throw new Error(`Snapchat hashtag search: ${retained.status}`)
      expect(retained.items.map(result => result.item.id)).toContain(item.id)
      expect(await feeds.readItem(item.ref)).toMatchObject({ status: 'ok', content: { kind: 'full', origin: 'native' } })
    }
  } finally {
    await peer.dispose()
    await ctx.fiber.dispose()
  }
}, 30000)
