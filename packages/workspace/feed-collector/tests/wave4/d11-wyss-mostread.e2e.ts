/** Live Wyss Institute annual board selection and exact retained article read. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it } from 'vitest'
import FeedController from '../../src/index.ts'

it.runIf(process.env.DSH_TEST_PUBLIC_FEEDS === '1')('reads selected Wyss Institute Most-read stories and retains their exact public article text', async () => {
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
    const source = feeds.catalog().find(row => row.name === '高校实验室公告')
    if (!source) throw new Error('University lab notices catalog entry unavailable')
    const resource = 'https://wyss.harvard.edu/news/a-year-in-review-2025/'
    expect(await feeds.readInput(source.id, 'F4', 'https://wyss.harvard.edu/')).toMatchObject({ status: 'failed' })
    const board = await feeds.readInput(source.id, 'F4', resource)
    if (board.status !== 'ok') throw new Error(`Wyss Most-read stories ${board.status}`)
    expect(board.items.map(item => item.title)).toEqual([
      'Recapitulating egg and sperm development in the dish',
      'Forging a novel therapeutic path for patients with Rett Syndrome using AI',
      'ENTERing a new era of drug delivery',
    ])
    const search = await feeds.search({ mode: 'collected', source: source.id, flow: 'F4', query: 'recapitulating' })
    if (search.status !== 'ok') throw new Error(`Wyss collected search ${search.status}`)
    const hit = search.items[0]
    expect(hit?.item.id).toBe('https://wyss.harvard.edu/news/recapitulating-egg-and-sperm-development-in-the-dish/')
    if (!hit?.ref) throw new Error('Wyss article was not retained')
    const detail = await feeds.readItem(hit.ref)
    expect(detail).toMatchObject({
      status: 'ok', content: { kind: 'full', origin: 'native', format: 'html' },
    })
    if (detail.status !== 'ok' || detail.content.kind !== 'full') throw new Error('Wyss article body unavailable')
    expect(detail.content.text).toContain('Shortcut to meiosis')
  } finally {
    await owner.dispose()
    await ctx.fiber.dispose()
  }
}, 45_000)
