/** Live OpenReview collection, retained search, and native paper detail. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it } from 'vitest'
import FeedController from '../../src/index.ts'

it.runIf(process.env.DSH_TEST_PUBLIC_FEEDS === '1')('retains the TMLR Outstanding Certification awards and opens the exact native abstract', async () => {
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
    const source = feeds.catalog().find(row => row.name === 'OpenReview')
    if (!source) throw new Error('OpenReview catalog entry unavailable')
    const awards = await feeds.read(source.id, 'F4')
    if (awards.status !== 'ok') throw new Error(`OpenReview awards collection ${awards.status}`)
    expect(awards.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'skLtdUVaJa', summary: 'TMLR · 2025 Outstanding Certification' }),
      expect.objectContaining({ id: '1ikK0kHjvj', summary: 'TMLR · 2023 Outstanding Certification' }),
    ]))
    expect(awards.items.map(item => item.id)).not.toContain('mqoxLkX210')
    const years = awards.items.map(item => Number(/^TMLR · (20\d{2}) Outstanding Certification$/.exec(item.summary ?? '')?.[1]))
    expect(years).toEqual(years.toSorted((a, b) => b - a))
    const search = await feeds.search({ mode: 'collected', source: source.id, flow: 'F4', query: 'Mantis' })
    if (search.status !== 'ok') throw new Error(`OpenReview collected search ${search.status}`)
    const winner = search.items.find(hit => hit.item.id === 'skLtdUVaJa')
    expect(winner?.item.url).toBe('https://openreview.net/forum?id=skLtdUVaJa')
    if (!winner?.ref) throw new Error('OpenReview search did not retain the winning paper')
    const expectedAbstract: unknown = expect.stringMatching(/multi-image visual language tasks/)
    expect(await feeds.readItem(winner.ref)).toMatchObject({
      status: 'ok',
      content: { kind: 'summary', origin: 'native', format: 'text', text: expectedAbstract },
    })
  } finally {
    await owner.dispose()
    await ctx.fiber.dispose()
  }
}, 45_000)
