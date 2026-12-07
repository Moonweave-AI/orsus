/**
 * Tests for Capability 4 channels proactive wiring:
 * - Inbound channel messages emit structured ProactiveEvent entries into soft-wired `ctx.heartbeat`.
 * - Outbound proactive sends (`proactive: true`) respect soft-wired `ctx.intervention` interrupt gate,
 *   deferring cleanly when busy/typing/outside active hours while still allowing reactive replies.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { createCloudEventParser, TriggerEventId, type DutyService } from '@moonweaveai/orsus-experimental-duty'
import {
  ChannelServiceImpl, openChannelIdentityDomain, openChannelThreadDomain,
} from '../src/index.ts'
import { fakeAgent, recordingAdapter, recordingLogger } from './support.ts'

const NOW = new Date('2026-12-07T12:00:00.000Z')

const disposables: { dispose(): Promise<void> }[] = []

afterEach(async () => {
  while (disposables.length > 0) {
    const item = disposables.pop()
    if (item !== undefined) await item.dispose()
  }
})

async function createProactiveChannelHarness(options: {
  canInterrupt?: boolean
  gateReason?: string
} = {}) {
  const ctx = new Context()
  const clock = createFakeClock(NOW)
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  const identities = await openChannelIdentityDomain(ctx.storageDomain)
  const threads = await openChannelThreadDomain(ctx.storageDomain)
  const adapter = recordingAdapter('telegram')
  const logger = recordingLogger()
  const enqueueEvent = vi.fn(async () => ({ id: 'pevt-1' }))
  const canInterruptNow = vi.fn(() => ({
    allowed: options.canInterrupt ?? true,
    reason: options.gateReason ?? 'ready',
  }))

  const duties: Pick<DutyService, 'deliver'> = {
    deliver: vi.fn(async () => ({
      decision: 'activated' as const,
      eventId: TriggerEventId('evt-1'),
      residentId: 'res-1' as never,
      dutyId: 'duty-1' as never,
      topicKey: 'topic-1' as never,
      sessionId: 'ses-1' as never,
    })),
  }

  const service = new ChannelServiceImpl({
    clock,
    identityDomain: identities,
    threadDomain: threads,
    duties,
    approval: { request: vi.fn(async () => 'allowed-once' as const) },
    parser: createCloudEventParser({ maxDataBytes: 65_536 }),
    warn: (message) => { logger.warn(message) },
    proactiveEvents: () => ({ enqueueEvent }),
    interruptGate: () => ({ canInterruptNow }),
  })
  service.registerAdapter(adapter)
  await service.syncPrincipals('telegram', [{ externalId: 'tg-user-1', role: 'owner' }])
  disposables.push({
    dispose: async () => {
      await service.dispose()
      await ctx.fiber.dispose()
    },
  })

  return { ctx, service, adapter, enqueueEvent, canInterruptNow, logger }
}

describe('channels proactive event and interrupt gate wiring', () => {
  it('emits structured ProactiveEvent entries into heartbeat on ingested inbound messages', async () => {
    const h = await createProactiveChannelHarness()
    const ingested = await h.service.ingest('telegram', {
      messageId: 'msg-1',
      conversationId: 'chat-99',
      sender: { externalId: 'tg-user-1', displayName: 'Alice' },
      text: 'Can you check the nightly build?',
      sentAt: NOW.getTime(),
    })
    expect(ingested.principal).toBe('owner')
    expect(h.enqueueEvent).toHaveBeenCalledWith(expect.objectContaining({
      source: 'message',
      sourceName: 'telegram',
      kind: 'channel-inbound',
      priority: 'high',
      dedupeKey: 'telegram:msg-1',
    }))
  })

  it('defers outbound proactive notifications when the interrupt gate blocks, while allowing reactive replies', async () => {
    const h = await createProactiveChannelHarness({ canInterrupt: false, gateReason: 'user-typing' })
    const ingested = await h.service.ingest('telegram', {
      messageId: 'msg-2',
      conversationId: 'chat-99',
      sender: { externalId: 'tg-user-1', displayName: 'Alice' },
      text: 'Hello',
      sentAt: NOW.getTime(),
    })

    const deferred = await h.service.send({
      agent: fakeAgent(),
      threadId: ingested.threadId,
      text: 'Proactive digest update',
      proactive: true,
      urgency: 0.4,
    })
    expect(deferred.status).toBe('deferred')
    expect(h.adapter.sent).toHaveLength(0)

    const reactive = await h.service.send({
      agent: fakeAgent(),
      threadId: ingested.threadId,
      text: 'Direct reply to your message',
    })
    expect(reactive.status).toBe('sent')
    expect(h.adapter.sent).toHaveLength(1)
  })
})
