/** Live ACM SIGCOMM award collection and exact retained abstracts. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it } from 'vitest'
import FeedController from '../../src/index.ts'

it.runIf(process.env.DSH_TEST_PUBLIC_FEEDS === '1')('retains the SIGCOMM Best Paper co-winners and opens the exact conference abstract', async () => {
  const ctx = new Context()
  const owner = new Peer(ctx, { principal: { kind: 'owner' } })
  try {
    const invocation: RemoteInvocation = {
      peer: owner, request: { namespace: 'feeds', method: 'search', args: {} },
      service: 'feedController', signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = new FeedController(ctx.extend({ invocation }), {
      timeoutMs: 20_000, maxBytes: 2_097_152, maxItems: 30, maxItemBodyBytes: 65_536,
      refreshIntervalMs: 60_000, maxInputReads: 4, maxInputRedirects: 3,
      mastodonAuthorizationTimeoutMs: 300_000, authorizationBroker: 'https://auth.moonweaveai.org',
    })
    const source = feeds.catalog().find(row => row.name === 'ACM Digital Library')
    if (!source) throw new Error('ACM Digital Library catalog entry unavailable')
    const awards = await feeds.read(source.id, 'F4')
    if (awards.status !== 'ok') throw new Error(`SIGCOMM award collection ${awards.status}`)
    expect(awards.items.map(item => item.id)).toEqual(['10.1145/3789240.3829151', '10.1145/3789240.3829111'])
    expect(awards.items.every(item => item.summary === 'ACM SIGCOMM 2026 · Best Paper Award co-winner')).toBe(true)
    const search = await feeds.search({ mode: 'collected', source: source.id, flow: 'F4', query: 'Presto' })
    if (search.status !== 'ok') throw new Error(`SIGCOMM collected search ${search.status}`)
    const winner = search.items.find(hit => hit.item.id === '10.1145/3789240.3829111')
    expect(winner?.item.url).toBe('https://dl.acm.org/doi/10.1145/3789240.3829111')
    if (!winner?.ref) throw new Error('SIGCOMM search did not retain the winning paper')
    const summaryText: unknown = expect.stringMatching(/Presto/)
    expect(await feeds.readItem(winner.ref)).toMatchObject({
      status: 'ok',
      content: { kind: 'summary', origin: 'native', format: 'text', text: summaryText },
    })
  } finally {
    await owner.dispose()
    await ctx.fiber.dispose()
  }
}, 45_000)
