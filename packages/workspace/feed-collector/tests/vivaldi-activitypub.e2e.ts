/** Opt-in public author collection through the shipped Host controller. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it } from 'vitest'
import FeedController from '../src/index.ts'

it.runIf(process.env.DSH_TEST_PUBLIC_FEEDS === '1')('retains Vivaldi public author identity and full text through collection, search and read', async () => {
  const ctx = new Context()
  const owner = new Peer(ctx, { principal: { kind: 'owner' } })
  const invocation: RemoteInvocation = {
    peer: owner, request: { namespace: 'feeds', method: 'read', args: {} },
    service: 'feedController', signal: new AbortController().signal,
    uplink: async function* () {},
  }
  const controller = new FeedController(ctx.extend({ invocation }), {
    timeoutMs: 10000, maxBytes: 2097152, maxItems: 30, refreshIntervalMs: 60000,
    maxInputReads: 1, maxInputRedirects: 3, mastodonAuthorizationTimeoutMs: 300000,
    authorizationBroker: 'https://auth.moonweaveai.org',
  })
  try {
    const source = controller.catalog().find(row => row.name === 'ActivityPub实例')
    if (!source) throw new Error('Missing ActivityPub source')
    const result = await controller.readInput(source.id, 'F5', 'https://social.vivaldi.net/users/Vivaldi')
    expect(result.status).toBe('ok')
    if (result.status !== 'ok' || !result.items[0]) throw new Error('Vivaldi author posts unavailable')
    const first = result.items[0]
    const firstRef = first.ref
    if (!firstRef) throw new Error('Vivaldi author post was not retained')
    const id = /^https:\/\/social\.vivaldi\.net\/users\/Vivaldi\/statuses\/(\d+)$/.exec(first.id)?.[1]
    expect(id).toBeTruthy()
    expect(first.url).toBe(`https://social.vivaldi.net/@Vivaldi/${id}`)
    const found = await controller.search({ source: source.id, flow: 'F5', mode: 'collected', query: first.title.slice(0, 60), limit: 30 })
    expect(found.status).toBe('ok')
    if (found.status === 'ok') expect(found.items.some(hit => hit.ref === firstRef && hit.item.id === first.id)).toBe(true)
    const fullText: unknown = expect.stringMatching(/\S{10}/)
    expect(await controller.readItem(firstRef)).toMatchObject({
      status: 'ok', hit: { ref: firstRef, source: source.id, flow: 'F5', item: { id: first.id, url: first.url } },
      content: { kind: 'full', text: fullText },
    })
    const native = await controller.search({
      source: source.id, flow: 'F5', mode: 'native', resource: 'https://social.vivaldi.net/users/Vivaldi', query: first.id, limit: 5,
    })
    expect(native.status).toBe('ok')
    if (native.status !== 'ok' || !native.items[0]) throw new Error('Vivaldi exact native object lookup unavailable')
    expect(native.items[0].item).toMatchObject({ id: first.id, url: first.url })
    expect(await controller.readItem(native.items[0].ref)).toMatchObject({
      status: 'ok', hit: { item: { id: first.id, url: first.url } }, content: { kind: 'full', text: fullText },
    })
  } finally {
    await owner.dispose()
    await ctx.fiber.dispose()
  }
})
