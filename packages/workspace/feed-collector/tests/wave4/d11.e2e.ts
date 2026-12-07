/** Live Booking.com Press feed, search, and retained article detail. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it } from 'vitest'
import FeedController from '../../src/index.ts'

it.runIf(process.env.DSH_TEST_PUBLIC_FEEDS === '1')('reads Booking.com Press and opens a native search hit', async () => {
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
    const source = feeds.catalog().find(row => row.name === 'Booking.com')
    if (!source) throw new Error('Booking.com is missing from the feed catalog')
    expect(source).toMatchObject({ available: ['F4', 'F5'], capabilities: { nativeSearch: true, nativeRead: true } })

    const awards = await feeds.readInput(source.id, 'F4', '2026')
    if (awards.status !== 'ok' || !awards.items[0]?.ref) throw new Error('Booking.com city awards were not retained')
    expect(awards.items).toHaveLength(10)
    expect(awards.items[0].title).toBe('Montepulciano, Italy')
    const expectedText1: unknown = expect.stringContaining('Montepulciano')
    expect(await feeds.readItem(awards.items[0].ref)).toMatchObject({
      status: 'ok', content: { kind: 'full', format: 'html', text: expectedText1 },
    })

    const snapshot = await feeds.read(source.id, 'F5')
    if (snapshot.status !== 'ok' || !snapshot.items[0]?.ref) throw new Error('Booking.com Press snapshot was not retained')
    expect(await feeds.readItem(snapshot.items[0].ref)).toMatchObject({
      status: 'ok', content: { kind: 'full', format: 'html' },
    })

    const search = await feeds.search({ mode: 'native', source: source.id, query: 'travel trends', limit: 3 })
    if (search.status !== 'ok' || !search.items[0]) throw new Error('Booking.com Press search returned no results')
    expect(search.items[0].item.url).toMatch(/^https:\/\/news\.booking\.com\//)
    const expectedText2: unknown = expect.stringMatching(/<p[\s>]/)
    expect(await feeds.readItem(search.items[0].ref)).toMatchObject({
      status: 'ok', content: { kind: 'full', format: 'html', text: expectedText2 },
    })
  } finally {
    await owner.dispose()
    await ctx.fiber.dispose()
  }
})
