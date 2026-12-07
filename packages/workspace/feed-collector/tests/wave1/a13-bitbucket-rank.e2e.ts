/** Live Bitbucket selected repository discussions and exact retained pull request detail. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it } from 'vitest'
import FeedController from '../../src/index.ts'

it.runIf(process.env.DSH_TEST_PUBLIC_FEEDS === '1')('retains the selected Bitbucket repository discussion ranking and opens the same pull request', async () => {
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
    const source = feeds.catalog().find(row => row.name === 'Bitbucket')
    if (!source) throw new Error('Bitbucket catalog entry unavailable')
    const scope = 'atlassian/atlassian-connect-express'
    const board = await feeds.readInput(source.id, 'F4', scope)
    if (board.status !== 'ok') throw new Error(`Bitbucket ranking collection ${board.status}`)
    const counts = board.items.map(item => Number(/· (\d+) comments · merged pull request$/.exec(item.summary ?? '')?.[1]))
    expect(counts.length).toBeGreaterThan(4)
    expect(counts.every(value => value > 0)).toBe(true)
    expect(counts).toEqual(counts.toSorted((left, right) => right - left))
    const search = await feeds.search({ mode: 'collected', source: source.id, flow: 'F4', query: 'CMP-2001' })
    if (search.status !== 'ok') throw new Error(`Bitbucket collected search ${search.status}`)
    const hit = search.items.find(hit => hit.item.id === '429')
    expect(hit?.item.url).toBe(`https://bitbucket.org/${scope}/pull-requests/429`)
    if (!hit?.ref) throw new Error('Bitbucket search did not retain the exact pull request')
    const expectedText1: unknown = expect.stringContaining('forge-InstallationId')
    expect(await feeds.readItem(hit.ref)).toMatchObject({
      status: 'ok', content: { kind: 'full', origin: 'native', format: 'text', text: expectedText1 },
    })
  } finally {
    await owner.dispose()
    await ctx.fiber.dispose()
  }
}, 45_000)
