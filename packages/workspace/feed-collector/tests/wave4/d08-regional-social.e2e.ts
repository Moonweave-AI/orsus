/** Registered public collection and retained detail against the two live providers. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { describe, expect, it } from 'vitest'
import FeedController from '../../src/index.ts'
import { nativeFeedDetailRoutes } from '../../src/public-api.ts'

describe.runIf(process.env.DSH_TEST_PUBLIC_FEEDS === '1')('regional social sources', { retry: 0 }, () => {
  it.each([
    { name: 'Odnoklassniki', flow: 'F4', resource: 'group/50815976865945', path: /^https:\/\/ok\.ru\/group\/50815976865945\/topic\/\d+$/ },
    { name: 'Odnoklassniki', flow: 'F4', resource: 'group/70000001726475', path: /^https:\/\/ok\.ru\/group\/70000001726475\/topic\/\d+$/, allowSummary: true },
    { name: 'Nextdoor', flow: 'F5', resource: 'https://nextdoor.com/pages/nine-lives-redwood-city-ca/' },
    { name: 'Nextdoor', flow: 'F5', resource: 'https://nextdoor.com/pages/accolade-home-services-menlo-park-ca/' },
    { name: 'Nextdoor', flow: 'F3', resource: 'https://nextdoor.com/neighborhood/lorelei--menlo-park--ca/', path: /^https:\/\/nextdoor\.com\/p\/[\w-]+\/$/ },
  ] as const)('reads $name $resource and retains readable content', async (selection) => {
    const ctx = new Context()
    const owner = new Peer(ctx, { principal: { kind: 'owner' } })
    try {
      const invocation: RemoteInvocation = {
        peer: owner, request: { namespace: 'feeds', method: 'readInput', args: {} },
        service: 'feedController', signal: new AbortController().signal,
        uplink: async function* () {},
      }
      const feeds = new FeedController(ctx.extend({ invocation }), {
        timeoutMs: 20_000, maxBytes: 2_097_152, maxItems: 30, maxItemBodyBytes: 65_536,
        refreshIntervalMs: 60_000, maxInputReads: 4, maxInputRedirects: 3,
        mastodonAuthorizationTimeoutMs: 300_000, authorizationBroker: 'https://auth.moonweaveai.org',
      })
      const source = feeds.catalog().find(entry => entry.name === selection.name)
      if (!source) throw new Error(`${selection.name} missing from catalog`)
      const result = await feeds.readInput(source.id, selection.flow, selection.resource)
      if (result.status !== 'ok' || !result.items[0]?.ref) throw new Error(`Collection returned ${result.status} without a retained item`)
      const item = result.items[0]
      if ('path' in selection) expect(item.url).toMatch(selection.path)
      else expect(item.id).toMatch(/^post_\d+$/)
      const detail = await feeds.readItem(item.ref!)
      const text: unknown = expect.stringMatching(/\S{3}/)
      expect(detail).toMatchObject({
        status: 'ok', content: { text },
      })
      if (detail.status === 'ok') expect('allowSummary' in selection ? ['full', 'summary'] : ['full']).toContain(detail.content.kind)
    } finally {
      await owner.dispose()
      await ctx.fiber.dispose()
    }
  })

  it('opens the exact public post from its registered first-party detail document', async () => {
    const route = nativeFeedDetailRoutes.find(entry => entry.sourceName === 'Nextdoor' && !entry.instance)
    if (!route || route.instance) throw new Error('Nextdoor native detail missing')
    const item = { id: 'sqbDLG9n2CT-', title: 'Post', url: 'https://nextdoor.com/p/sqbDLG9n2CT-/' }
    const url = route.resolve(item, 'F3')
    if (!url) throw new Error('Retained share link did not resolve')
    const response = await fetch(url, { redirect: 'error', headers: { accept: 'text/html' } })
    expect(response.ok).toBe(true)
    const document = await response.text()
    const text: unknown = expect.stringContaining('Halloween')
    expect(route.parse(document, item)).toMatchObject({ format: 'text', text })
    expect(route.parse(document, { ...item, id: 'post_999' })).toBeUndefined()
  })
})
