import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import { credentialRef } from '@moonweaveai/cantilune-credentials'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import { expect, it, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import FeedController from '../src/index.ts'
import { publisherSource } from '../src/publisher-feeds.ts'

it('dispatches licensed identifiers separately from public storefront and business pages', () => {
  const unit = '5b5ed5afabdcf80001caaee7'
  expect(publisherSource('Etsy', 'F5')).toBe('etsy')
  expect(publisherSource('Etsy', 'F5', '1234567')).toBe('etsy')
  expect(publisherSource('Etsy', 'F5', 'https://www.etsy.com/shop/Craftspring')).toBeUndefined()
  expect(publisherSource('Associated Press AP', 'F5', 'Riley Example')).toBe('ap')
  expect(publisherSource('Associated Press AP', 'F5', 'https://apnews.com/author/josh-boak')).toBeUndefined()
  for (const flow of ['F3', 'F5'] as const) {
    expect(publisherSource('Trustpilot', flow)).toBe('trustpilot')
    expect(publisherSource('Trustpilot', flow, unit)).toBe('trustpilot')
    expect(publisherSource('Trustpilot', flow, 'https://www.trustpilot.com/review/wise.com')).toBeUndefined()
  }
})

it.each([
  { name: 'Associated Press AP', source: 'ap', refName: 'CANTILUNE_FEED_AP_SEAT', resource: 'Riley Example', flows: ['F5'] },
  { name: 'Nextdoor', source: 'nextdoor', refName: 'CANTILUNE_FEED_NEXTDOOR_SEAT', resource: 'agency:652558', flows: ['F3', 'F4', 'F5'] },
  { name: 'Expedia', source: 'expedia', refName: 'CANTILUNE_FEED_EXPEDIA_SEAT', resource: 'newsroom', flows: ['F5'] },
])('views $name only as the Host owner and drops an in-flight result when the seat is withdrawn', async ({ name, source, refName, resource, flows }) => {
  const ctx = new Context()
  const ref = credentialRef(refName)
  const proof = 'Z'.repeat(43)
  const response = () => Response.json({ items: [{ id: 'ap-1', title: 'Selected headline',
    content: { text: 'Licensed body must never cross the feed API', format: 'text' }, url: 'https://example.com' }] })
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    expect(url).toBe('https://auth.moonweaveai.org/oauth/feeds/publisher')
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${proof}`)
    if (typeof init?.body !== 'string') throw new Error('Expected the publisher JSON request body')
    expect(JSON.parse(init.body)).toEqual({ source, resource, ...(source !== 'ap' && { flow: 'F5' }) })
    return response()
  })
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend())
    const facility = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', facility)
    ctx.provide('storageDomain', facility)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(MemoryCredentials)
    await ctx.credentials.set(ref, proof)
    await ctx.plugin(FeedController, { timeoutMs: 1000, maxBytes: 4096, maxItems: 10, refreshIntervalMs: 60000,
      maxInputReads: 1, maxInputRedirects: 0, mastodonAuthorizationTimeoutMs: 300000, authorizationBroker: 'https://auth.moonweaveai.org' })
    const peer = new Peer(ctx, { principal: { kind: 'owner' } })
    const invocation: RemoteInvocation = {
      peer,
      request: { namespace: 'feeds', method: 'readInput', args: {} },
      service: 'feedController',
      signal: new AbortController().signal,
      uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
    }
    const owner = ctx.extend({ invocation }).feedController
    const publisher = owner.catalog().find(entry => entry.name === name)!
    expect(publisher).toMatchObject({ ephemeralFlows: flows })
    expect(publisher.available).toEqual(expect.arrayContaining(flows))
    expect(publisher.inputFlows).toEqual(expect.arrayContaining(flows))
    const guest = ctx.feedController.catalog().find(entry => entry.id === publisher.id)
    expect(guest?.ephemeralFlows).toBeUndefined()
    expect(guest?.available.includes('F5')).toBe(name === 'Nextdoor' || name === 'Expedia')
    expect(await ctx.feedController.readInput(publisher.id, 'F5', resource)).toEqual({ status: 'unavailable' })
    expect(fetcher).not.toHaveBeenCalled()
    const snapshot = await owner.readInput(publisher.id, 'F5', resource)
    expect(snapshot).toMatchObject({ status: 'ok', items: [{ id: 'ap-1', title: 'Selected headline' }] })
    expect(JSON.stringify(snapshot)).not.toMatch(/Licensed body|example.com/)
    await expect(owner.upsertSubscription({ source: publisher.id, flow: 'F5', resource, enabled: true }))
      .rejects.toThrow('Unsupported feed subscription')
    const collected = await owner.search({ source: publisher.id, flow: 'F5', mode: 'collected', query: 'headline' })
    expect(collected).toMatchObject({ status: 'ok', items: [] })
    fetcher.mockImplementationOnce(async () => {
      await ctx.credentials.unset(ref)
      return response()
    })
    expect(await owner.readInput(publisher.id, 'F5', resource)).toEqual({ status: 'unavailable' })
    expect(fetcher).toHaveBeenCalledTimes(2)
  } finally {
    fetcher.mockRestore()
    await ctx.fiber.dispose()
  }
})
