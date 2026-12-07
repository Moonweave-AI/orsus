import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import { expect, it, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { GmxMailbox } from '../src/gmx.ts'
import FeedController from '../src/index.ts'

it('uses publisher-scoped mailbox aliases for owner reads and subscriptions', async () => {
  const ctx = new Context()
  const owner = new Peer(ctx, { principal: { kind: 'owner' } })
  const sender = 'scholaralerts-noreply@google.com'
  const item = { id: 'scholar-alert', title: 'New articles in my profile', content: { text: 'A new paper', format: 'text' as const } }
  const { content, ...metadata } = item
  let account: string | null = null
  const key = vi.spyOn(GmxMailbox.prototype, 'accountKey').mockImplementation(async () => account)
  const read = vi.spyOn(GmxMailbox.prototype, 'read').mockResolvedValue([item])
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend())
    const facility = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', facility)
    ctx.provide('storageDomain', facility)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(MemoryCredentials)
    await ctx.plugin(FeedController, FeedController.Config({}))
    const invocation: RemoteInvocation = {
      peer: owner,
      request: { namespace: 'feeds', method: 'read', args: {} },
      service: 'feedController',
      signal: new AbortController().signal,
      uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
    }
    const feeds = ctx.extend({ invocation }).feedController
    const scholar = feeds.catalog().find(entry => entry.name === 'Google Scholar')!
    const request = { source: scholar.id, flow: 'F2', enabled: true } as const
    expect(scholar).toMatchObject({ mailbox: true, accountFlows: ['F2'], unavailableReasons: { F2: 'auth-required' } })
    expect(scholar.inputFlows).not.toContain('F2')
    expect(await feeds.read(scholar.id, 'F2')).toEqual({ status: 'unavailable' })
    expect(read).not.toHaveBeenCalled()
    account = 'mailbox-a'
    expect(await ctx.feedController.read(scholar.id, 'F2')).toEqual({ status: 'unavailable' })
    expect(await feeds.readInput(scholar.id, 'F2', 'other@example.org')).toEqual({ status: 'unavailable' })
    await expect(feeds.upsertSubscription({ ...request, resource: 'other@example.org' })).rejects.toThrow('Unsupported feed subscription')
    expect(read).not.toHaveBeenCalled()
    const manual = await feeds.read(scholar.id, 'F2')
    if (manual.status !== 'ok' || !manual.items[0]?.ref) throw new Error('Expected the retained alert')
    const ref = manual.items[0].ref
    expect(read).toHaveBeenCalledWith('F2', sender, expect.any(AbortSignal), { maxBodyBytes: 65_536 })
    expect(await feeds.search({ source: scholar.id, query: 'new articles', mode: 'collected' }))
      .toMatchObject({ status: 'ok', items: [{ ref, item: metadata }] })
    expect(await feeds.readItem(ref)).toMatchObject({ status: 'ok', content: { ...content, kind: 'full' } })
    await feeds.upsertSubscription(request)
    await vi.waitFor(async () => {
      expect((await feeds.listSubscriptions()).items).toMatchObject([{ ...request, snapshot: { items: [metadata] } }])
    })
    expect(read).toHaveBeenCalledTimes(2)
    account = 'mailbox-b'
    expect(await feeds.readItem(ref)).toEqual({ status: 'unavailable' })
    expect((await feeds.listSubscriptions()).items[0]).not.toHaveProperty('snapshot')

    const ssrn = feeds.catalog().find(entry => entry.name === 'SSRN')!
    const economics = { source: ssrn.id, flow: 'F2', resource: 'ern', enabled: true } as const
    expect(ssrn).toMatchObject({ mailbox: true, accountFlows: ['F2'] })
    expect(ssrn.inputFlows).toContain('F2')
    const issue = { id: 'economics-issue', title: 'ERN Economics eJournal, Vol. 8 No. 3' }
    read.mockResolvedValueOnce([issue])
    expect(await feeds.readInput(ssrn.id, 'F2', 'ern')).toMatchObject({ status: 'ok', items: [issue] })
    const subject: unknown = expect.any(RegExp)
    expect(read).toHaveBeenLastCalledWith('F2', 'ern@publish.ssrn.com', expect.any(AbortSignal),
      { maxBodyBytes: 65_536, subject })
    expect(await feeds.readInput(ssrn.id, 'F2', 'elsewhere@example.org')).toEqual({ status: 'unavailable' })
    await expect(feeds.upsertSubscription({ ...economics, resource: 'elsewhere@example.org' })).rejects.toThrow('Unsupported feed subscription')
  } finally {
    await owner.dispose()
    await ctx.fiber.dispose()
    read.mockRestore()
    key.mockRestore()
  }
})
