import { createCloudEventParser } from '@moonweaveai/cantilune-experimental-duty'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ChannelServiceImpl,
  channelThreadIdOf,
  ChannelError,
  externalPrincipalIdOf,
  type ChannelErrorCode,
  type InboundChannelMessage,
} from '../src/index.ts'
import { deferred, fakeAgent, harness, recordingAdapter, type ServiceHarness } from './support.ts'

let current: ServiceHarness | undefined

afterEach(async () => {
  await current?.service.dispose()
  await current?.ctx.fiber.dispose()
  current = undefined
})

async function setup(): Promise<ServiceHarness> {
  current = await harness()
  return current
}

function message(overrides: Partial<InboundChannelMessage> = {}): InboundChannelMessage {
  return {
    messageId: 'm1',
    conversationId: 'c1',
    sender: { externalId: 'u1', displayName: 'Ada' },
    text: 'hello',
    sentAt: Date.parse('2026-12-03T09:59:00Z'),
    ...overrides,
  }
}

async function expectChannelError(promise: Promise<unknown> | (() => unknown), code: ChannelErrorCode): Promise<void> {
  const settled = typeof promise === 'function'
    ? Promise.resolve().then(promise)
    : promise
  await expect(settled).rejects.toSatisfy((error: unknown) => error instanceof ChannelError && error.code === code)
}

describe('adapter registry', () => {
  it('registers an adapter as an effect and removes it with the disposer', async () => {
    const { service } = await setup()
    const adapter = recordingAdapter()
    const dispose = service.registerAdapter(adapter)
    expect(service.listAdapters()).toEqual(['telegram'])
    dispose()
    dispose()
    expect(service.listAdapters()).toEqual([])
  })

  it('keeps a newer adapter when a stale disposer runs', async () => {
    const { service } = await setup()
    const first = recordingAdapter()
    const disposeFirst = service.registerAdapter(first)
    disposeFirst()
    const second = recordingAdapter()
    service.registerAdapter(second)
    disposeFirst()
    expect(service.listAdapters()).toEqual(['telegram'])
  })

  it('refuses duplicate and malformed adapter names', async () => {
    const { service } = await setup()
    service.registerAdapter(recordingAdapter())
    await expectChannelError(() => service.registerAdapter(recordingAdapter()), 'CHANNEL_ADAPTER_DUPLICATE')
    await expectChannelError(() => service.registerAdapter(recordingAdapter('Bad Name')), 'CHANNEL_ADAPTER_INVALID')
  })

  it('refuses registration after disposal', async () => {
    const { service } = await setup()
    await service.dispose()
    await expectChannelError(() => service.registerAdapter(recordingAdapter()), 'CHANNEL_CLOSED')
  })
})

describe('ingest', () => {
  it('admits a first message from an unknown sender as an untrusted channel event', async () => {
    const { service, delivered, clock } = await setup()
    service.registerAdapter(recordingAdapter())

    const result = await service.ingest('telegram', message({ topic: 'Hi' }))

    expect(result.principal).toBe('unknown')
    expect(result.threadId).toBe(channelThreadIdOf('telegram', 'c1'))
    expect(result.decision.decision).toBe('dropped')
    expect(delivered).toHaveLength(1)
    const [trigger] = delivered
    expect(trigger?.kind).toBe('channel')
    expect(trigger?.trust).toBe('untrusted')
    expect(trigger?.origin).toEqual({ source: 'telegram', ref: 'm1' })
    const [block] = trigger?.payload ?? []
    const envelope = JSON.parse(block?.type === 'text' ? block.text : '{}') as { type: string; subject: string; data: unknown; trust: string }
    expect(envelope.type).toBe('ai.moonweave.cantilune.channel.message')
    expect(envelope.trust).toBe('untrusted')
    expect(envelope.subject).toBe(result.threadId)
    expect(envelope.data).toEqual({
      principal: 'unknown',
      sender: { id: externalPrincipalIdOf('telegram', 'u1'), name: 'Ada' },
      thread: result.threadId,
      text: 'hello',
      topic: 'Hi',
    })
    expect(service.identity(externalPrincipalIdOf('telegram', 'u1'))).toMatchObject({
      role: 'unknown', displayName: 'Ada', createdAt: clock.now().getTime(),
    })
    expect(service.thread(result.threadId)).toMatchObject({
      principal: externalPrincipalIdOf('telegram', 'u1'), topic: 'Hi', lastInboundMessageId: 'm1',
    })
  })

  it('labels a seeded owner and keeps the event untrusted', async () => {
    const { service, delivered } = await setup()
    service.registerAdapter(recordingAdapter())
    await service.syncPrincipals('telegram', [{ externalId: 'u1', role: 'owner' }])

    const result = await service.ingest('telegram', message())

    expect(result.principal).toBe('owner')
    expect(delivered[0]?.trust).toBe('untrusted')
    expect(delivered[0]?.principal).toBeUndefined()
  })

  it('updates the display name and keeps the first topic across messages', async () => {
    const { service } = await setup()
    service.registerAdapter(recordingAdapter())
    await service.ingest('telegram', message({ topic: 'first' }))
    await service.ingest('telegram', message({ messageId: 'm2', topic: 'second', sender: { externalId: 'u1', displayName: 'Ada L.' } }))
    await service.ingest('telegram', message({ messageId: 'm3', sender: { externalId: 'u1', displayName: 'Ada L.' } }))
    await service.ingest('telegram', message({ messageId: 'm4', sender: { externalId: 'u1' } }))

    expect(service.identity(externalPrincipalIdOf('telegram', 'u1'))?.displayName).toBe('Ada L.')
    expect(service.thread(channelThreadIdOf('telegram', 'c1'))).toMatchObject({ topic: 'first', lastInboundMessageId: 'm4' })
  })

  it('omits optional fields a message does not carry', async () => {
    const { service, delivered } = await setup()
    service.registerAdapter(recordingAdapter())
    await service.ingest('telegram', message({ sender: { externalId: 'u2' } }))
    const [block] = delivered[0]?.payload ?? []
    const envelope = JSON.parse(block?.type === 'text' ? block.text : '{}') as { data: Record<string, unknown> }
    expect(envelope.data['sender']).toEqual({ id: externalPrincipalIdOf('telegram', 'u2') })
    expect(envelope.data).not.toHaveProperty('topic')
    expect(service.identity(externalPrincipalIdOf('telegram', 'u2'))).not.toHaveProperty('displayName')
  })

  it('refuses malformed messages, unknown adapters, oversized events, and a closed service', async () => {
    const { service, delivered } = await setup()
    service.registerAdapter(recordingAdapter())
    await expectChannelError(service.ingest('nobody', message()), 'CHANNEL_ADAPTER_UNKNOWN')
    for (const bad of [
      message({ messageId: '' }),
      message({ conversationId: '' }),
      message({ sender: { externalId: '' } }),
      message({ text: '   ' }),
      message({ sentAt: Number.NaN }),
    ]) {
      await expectChannelError(service.ingest('telegram', bad), 'CHANNEL_MESSAGE_INVALID')
    }
    await expectChannelError(service.ingest('telegram', message({ text: 'x'.repeat(5000) })), 'CHANNEL_MESSAGE_REJECTED')
    await expect(service.ingest('telegram', message({ sentAt: 8.64e15 + 1 }))).rejects.toThrow()
    expect(delivered).toHaveLength(0)
    await service.dispose()
    await expectChannelError(service.ingest('telegram', message()), 'CHANNEL_CLOSED')
  })
})

describe('parser failures', () => {
  it('lets an unexpected parser failure through unchanged', async () => {
    const h = await harness()
    current = h
    const failing = new ChannelServiceImpl({
      identityDomain: h.identityDomain,
      threadDomain: h.threadDomain,
      duties: { deliver: async () => { throw new Error('unreachable') } },
      approval: { request: async () => 'rejected' },
      parser: { ...createCloudEventParser({ maxDataBytes: 100 }), channel: () => { throw new Error('parser exploded') } },
      clock: h.clock,
    })
    failing.registerAdapter(recordingAdapter())
    await expect(failing.ingest('telegram', message())).rejects.toThrow('parser exploded')
  })
})

describe('principals', () => {
  it('lists and filters senders and threads', async () => {
    const { service } = await setup()
    service.registerAdapter(recordingAdapter('telegram'))
    service.registerAdapter(recordingAdapter('email'))
    await service.ingest('telegram', message())
    await service.ingest('email', message({ conversationId: 'c9', sender: { externalId: 'a@x.test' } }))
    expect(service.identities()).toHaveLength(2)
    expect(service.identities('email').map(record => record.externalId)).toEqual(['a@x.test'])
    expect(service.threads()).toHaveLength(2)
    expect(service.threads('telegram').map(record => record.conversationId)).toEqual(['c1'])
  })

  it('assigns non-owner roles and refuses to touch an owner', async () => {
    const { service } = await setup()
    service.registerAdapter(recordingAdapter())
    await service.syncPrincipals('telegram', [{ externalId: 'boss', role: 'owner' }])
    expect(await service.assignRole('telegram', 'u1', 'member')).toMatchObject({ role: 'member' })
    expect(await service.assignRole('telegram', 'u1', 'contact')).toMatchObject({ role: 'contact' })
    await expectChannelError(service.assignRole('telegram', 'boss', 'member'), 'CHANNEL_ROLE_FORBIDDEN')
    await expectChannelError(service.assignRole('nobody', 'u1', 'member'), 'CHANNEL_ADAPTER_UNKNOWN')
  })

  it('makes stored owners follow the configuration', async () => {
    const { service } = await setup()
    service.registerAdapter(recordingAdapter())
    await service.syncPrincipals('telegram', [{ externalId: 'a', role: 'owner' }, { externalId: 'b', role: 'member' }])
    await service.syncPrincipals('telegram', [{ externalId: 'b', role: 'member' }, { externalId: 'c', role: 'owner' }])
    const roles = Object.fromEntries(service.identities('telegram').map(record => [record.externalId, record.role]))
    expect(roles).toEqual({ a: 'unknown', b: 'member', c: 'owner' })
    await service.syncPrincipals('email', [{ externalId: 'a', role: 'owner' }])
    expect(service.identities('telegram').find(record => record.externalId === 'c')?.role).toBe('owner')
  })
})

describe('thread and sender bookkeeping', () => {
  it('lets the configuration promote a sender that already wrote', async () => {
    const { service } = await setup()
    service.registerAdapter(recordingAdapter())
    await service.ingest('telegram', message())
    await service.syncPrincipals('telegram', [{ externalId: 'u1', role: 'owner' }])
    const stored = service.identity(externalPrincipalIdOf('telegram', 'u1'))
    expect(stored).toMatchObject({ role: 'owner', displayName: 'Ada' })
  })

  it('keeps the last reply time when a later message arrives', async () => {
    const h = await setup()
    h.service.registerAdapter(recordingAdapter())
    await h.service.syncPrincipals('telegram', [{ externalId: 'u1', role: 'owner' }])
    const { threadId } = await h.service.ingest('telegram', message({ sender: { externalId: 'u1' } }))
    await h.service.send({ threadId, text: 'ok' })
    const sentAt = h.service.thread(threadId)?.lastOutboundAt
    await h.service.ingest('telegram', message({ messageId: 'm2', sender: { externalId: 'u1' } }))
    expect(h.service.thread(threadId)?.lastOutboundAt).toBe(sentAt)
  })

  it('addresses the approval to the sender id when the platform gave no name', async () => {
    const h = await setup()
    const adapter = recordingAdapter()
    h.service.registerAdapter(adapter)
    const { threadId } = await h.service.ingest('telegram', message({ sender: { externalId: 'u7' } }))
    await h.service.send({ threadId, text: 'hello', agent: fakeAgent() })
    expect(h.approvals[0]?.reason).toContain('u7 (unknown)')
    expect(adapter.sent[0]).toMatchObject({ recipient: { externalId: 'u7' } })
    expect(adapter.sent[0]).not.toHaveProperty('topic')
  })
})

describe('send', () => {
  async function thread(h: ServiceHarness, role: 'owner' | 'member' | 'unknown') {
    const adapter = recordingAdapter()
    h.service.registerAdapter(adapter)
    if (role !== 'unknown') await h.service.syncPrincipals('telegram', [{ externalId: 'u1', role }])
    const result = await h.service.ingest('telegram', message({ topic: 'Re me' }))
    return { adapter, threadId: result.threadId }
  }

  it('sends a reply to the verified owner at once without asking', async () => {
    const h = await setup()
    const { adapter, threadId } = await thread(h, 'owner')

    const result = await h.service.send({ threadId, text: 'on it' })

    expect(result).toEqual({ status: 'sent', route: 'routine', messageId: 'sent-1' })
    expect(h.approvals).toEqual([])
    expect(adapter.sent).toEqual([{
      conversationId: 'c1',
      recipient: { externalId: 'u1', displayName: 'Ada' },
      text: 'on it',
      topic: 'Re me',
      inReplyTo: 'm1',
    }])
    expect(h.service.thread(threadId)?.lastOutboundAt).toBe(h.clock.now().getTime())
  })

  it('shows the exact text to the approval service and sends nothing before the grant', async () => {
    const h = await setup()
    const { adapter, threadId } = await thread(h, 'member')
    const answer = deferred<'allowed-once'>()
    h.approve.outcome = answer.promise

    const pending = h.service.send({ threadId, text: 'Please wire $5\nthanks', agent: fakeAgent() })
    await Promise.resolve()
    await Promise.resolve()

    expect(h.approvals).toHaveLength(1)
    expect(h.approvals[0]).toMatchObject({ toolName: 'channel_send', capability: 'external-send' })
    expect(h.approvals[0]?.reason).toContain('Ada (member)')
    expect(h.approvals[0]?.reason).toContain('Exact text:\nPlease wire $5\nthanks')
    expect(adapter.sent).toEqual([])

    answer.resolve('allowed-once')
    expect(await pending).toEqual({ status: 'sent', route: 'approved', messageId: 'sent-1' })
    expect(adapter.sent.map(delivery => delivery.text)).toEqual(['Please wire $5\nthanks'])
  })

  it.each(['rejected', 'cancelled', 'unavailable'] as const)('sends nothing when the approval is %s', async (outcome) => {
    const h = await setup()
    const { adapter, threadId } = await thread(h, 'unknown')
    h.approve.outcome = outcome

    expect(await h.service.send({ threadId, text: 'hi', agent: fakeAgent() })).toEqual({ status: 'denied', outcome })
    expect(adapter.sent).toEqual([])
    expect(h.service.thread(threadId)?.lastOutboundAt).toBeUndefined()
  })

  it('requires an Agent for anyone but the owner, and reports an approval that cannot be asked', async () => {
    const h = await setup()
    const { adapter, threadId } = await thread(h, 'unknown')
    await expectChannelError(h.service.send({ threadId, text: 'hi' }), 'CHANNEL_APPROVAL_REQUIRED')
    h.approve.outcome = new Error('outside an open turn')
    await expectChannelError(h.service.send({ threadId, text: 'hi', agent: fakeAgent() }), 'CHANNEL_APPROVAL_REQUIRED')
    expect(adapter.sent).toEqual([])
  })

  it('refuses unknown threads and bad text', async () => {
    const h = await setup()
    const { threadId } = await thread(h, 'owner')
    await expectChannelError(h.service.send({ threadId: channelThreadIdOf('telegram', 'zz'), text: 'hi' }), 'CHANNEL_THREAD_NOT_FOUND')
    await expectChannelError(h.service.send({ threadId, text: '  ' }), 'CHANNEL_MESSAGE_INVALID')
    await expectChannelError(h.service.send({ threadId, text: 'x'.repeat(101) }), 'CHANNEL_MESSAGE_INVALID')
  })

  it('refuses a thread whose sender record is missing', async () => {
    const h = await setup()
    const { threadId } = await thread(h, 'owner')
    await h.identityDomain.table('identities').delete(externalPrincipalIdOf('telegram', 'u1'))
    await expectChannelError(h.service.send({ threadId, text: 'hi' }), 'CHANNEL_THREAD_NOT_FOUND')
  })

  it('fails when the adapter is removed while the approval is pending', async () => {
    const h = await setup()
    const adapter = recordingAdapter()
    const dispose = h.service.registerAdapter(adapter)
    const { threadId } = await h.service.ingest('telegram', message())
    const answer = deferred<'allowed-once'>()
    h.approve.outcome = answer.promise
    const pending = h.service.send({ threadId, text: 'hi', agent: fakeAgent() })
    await Promise.resolve()
    dispose()
    answer.resolve('allowed-once')
    await expectChannelError(pending, 'CHANNEL_ADAPTER_UNKNOWN')
    expect(adapter.sent).toEqual([])
  })

  it('surfaces a platform failure and leaves the thread unchanged', async () => {
    const h = await setup()
    const { adapter, threadId } = await thread(h, 'owner')
    adapter.fail = true
    await expect(h.service.send({ threadId, text: 'hi' })).rejects.toThrow('platform down')
    expect(h.service.thread(threadId)?.lastOutboundAt).toBeUndefined()
  })

  it('hands the approval a signal that follows the request and the service lifetime', async () => {
    const h = await setup()
    const { threadId } = await thread(h, 'unknown')
    const withRequestSignal = deferred<'rejected'>()
    h.approve.outcome = withRequestSignal.promise
    const controller = new AbortController()
    const first = h.service.send({ threadId, text: 'one', agent: fakeAgent(), signal: controller.signal })
    await Promise.resolve()
    const asked = h.approvals[0]?.signal
    expect(asked?.aborted).toBe(false)
    controller.abort()
    expect(asked?.aborted).toBe(true)
    withRequestSignal.resolve('rejected')
    expect(await first).toEqual({ status: 'denied', outcome: 'rejected' })

    const withLifetime = deferred<'rejected'>()
    h.approve.outcome = withLifetime.promise
    const second = h.service.send({ threadId, text: 'two', agent: fakeAgent() })
    await Promise.resolve()
    const lifetime = h.approvals[1]?.signal
    expect(lifetime?.aborted).toBe(false)
    const closing = h.service.dispose()
    expect(lifetime?.aborted).toBe(true)
    withLifetime.resolve('rejected')
    await closing
    expect(await second).toEqual({ status: 'denied', outcome: 'rejected' })
  })

  it('waits for an operation in flight when it disposes', async () => {
    const h = await setup()
    const { adapter, threadId } = await thread(h, 'unknown')
    const answer = deferred<'allowed-once'>()
    h.approve.outcome = answer.promise
    const pending = h.service.send({ threadId, text: 'hi', agent: fakeAgent() })
    await Promise.resolve()
    let disposed = false
    const closing = h.service.dispose().then(() => { disposed = true })
    await Promise.resolve()
    expect(disposed).toBe(false)
    answer.resolve('allowed-once')
    await closing
    await pending.catch(() => undefined)
    expect(disposed).toBe(true)
    expect(adapter.sent.length).toBeLessThanOrEqual(1)
  })
})
