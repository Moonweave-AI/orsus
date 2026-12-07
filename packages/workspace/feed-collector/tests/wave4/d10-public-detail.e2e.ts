/** Real Host requests for native artifact and abstract details. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { describe, expect, it } from 'vitest'
import FeedController from '../../src/index.ts'

describe.runIf(process.env.DSH_TEST_PUBLIC_FEEDS === '1')('native artifacts and abstracts', { retry: 0 }, () => {
  it.each([
    { name: '魔搭ModelScope', flow: 'F4', query: 'Whisper-large-v3', url: 'https://modelscope.cn/models/iic/Whisper-large-v3', expected: /whisper/i },
    { name: 'PyPI', flow: 'F4', query: '', url: 'https://pypi.org/project/boto3/', expected: /AWS/i },
    { name: 'npm', flow: 'F5', query: '@types/node', url: 'https://www.npmjs.com/package/%40types/node', expected: /TypeScript definitions for node/i },
    { name: 'GitLab', flow: 'F4', query: '', url: 'https://gitlab.com/gitlab-org/gitlab', expected: /GitLab/i },
    { name: 'Codeberg', flow: 'F4', query: '', url: 'https://codeberg.org/forgejo/forgejo', expected: /Forgejo/i },
    { name: 'F-Droid', flow: 'F5', query: 'f-droid', url: 'https://f-droid.org/packages/org.fdroid.fdroid/', expected: /installable catalogue/i },
    { name: 'Replicate', flow: 'F5', query: 'flux', url: 'https://replicate.com/black-forest-labs/flux-schnell', expected: /rectified flow transformer/i },
    { name: 'Scholar Inbox', flow: 'F5', query: 'Efficient Multimodal Large Language Model via Dynamic KV Cache Quantization', url: 'https://www.scholar-inbox.com/paper/Fan2026AAAI_Efficient_Multimodal_Large_Language', expected: /Dynamic KV Cache Quantization/i },
    { name: 'Crossref', flow: 'F5', query: '10.1128/jcm.12.1.60-62.1980', url: 'https://doi.org/10.1128%2Fjcm.12.1.60-62.1980', expected: /impairment of the immune system/i },
  ] as const)('reads $name native detail from its retained official item', async ({ name, flow, query, url, expected }) => {
    const ctx = new Context()
    const owner = new Peer(ctx, { principal: { kind: 'owner' } })
    try {
      const invocation: RemoteInvocation = {
        peer: owner, request: { namespace: 'feeds', method: 'search', args: {} },
        service: 'feedController', signal: new AbortController().signal,
        uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
      }
      const feeds = new FeedController(ctx.extend({ invocation }), {
        timeoutMs: 20_000, maxBytes: 2_097_152, maxItems: 30, maxItemBodyBytes: 65_536,
        refreshIntervalMs: 60_000, maxInputReads: 4, maxInputRedirects: 3,
        mastodonAuthorizationTimeoutMs: 300_000, authorizationBroker: 'https://auth.moonweaveai.org',
      })
      const source = feeds.catalog().find(row => row.name === name)!
      const result = query
        ? await feeds.search({ source: source.id, flow, mode: 'native', query, limit: 20 })
        : await feeds.read(source.id, flow)
      if (result.status !== 'ok') throw new Error(`${name} item collection returned ${result.status}`)
      const refs = result.items.map(hit => 'item' in hit ? hit.item : hit)
      const item = refs.find(row => row.url === url)
      expect(item?.ref).toBeDefined()
      const detail = await feeds.readItem(item!.ref!)
      const matchingText: unknown = expect.stringMatching(expected)
      expect(detail).toMatchObject({ status: 'ok', content: { kind: name === 'Crossref' || name === 'Scholar Inbox' || name === 'npm' ? 'summary' : 'full', origin: 'native', text: matchingText } })
    } finally {
      await owner.dispose()
      await ctx.fiber.dispose()
    }
  })

  it('reads Instructables project steps from a retained public author update', async () => {
    const ctx = new Context()
    const peer = new Peer(ctx, { principal: { kind: 'owner' } })
    try {
      const invocation: RemoteInvocation = {
        peer, request: { namespace: 'feeds', method: 'readInput', args: {} },
        service: 'feedController', signal: new AbortController().signal, uplink: async function* () {},
      }
      const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({ timeoutMs: 20_000 }))
      const source = feeds.catalog().find(row => row.name === 'Instructables')!
      const result = await feeds.readInput(source.id, 'F2', 'theSTEMpedia')
      if (result.status !== 'ok') throw new Error(`Instructables projects returned ${result.status}`)
      const item = result.items.find(row => row.id === 'E4A3QI0MQK1ZZKO')
      expect(item?.ref).toBeDefined()
      const detail = await feeds.readItem(item!.ref!)
      const matchingText: unknown = expect.stringContaining('Prepare the First Motor Sub-Assembly')
      expect(detail).toMatchObject({ status: 'ok', content: {
        kind: 'full', origin: 'native', text: matchingText,
      } })
    } finally {
      await peer.dispose()
      await ctx.fiber.dispose()
    }
  })

})
