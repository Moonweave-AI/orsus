import { Context } from '@moonweaveai/cordis'
import WebhookRuntime, {
  WebhookDeliveryId,
  WebhookRuleId,
  WebhookSourceId,
  type VerifiedWebhookDelivery,
} from '@moonweaveai/dsh-webhook'
import { describe, expect, it, vi } from 'vitest'
import { createDutyWebhookRule, DutyWebhookEventTooLargeError } from '../src/sources/webhook.ts'
import type { AdmissionDecision, TriggerEvent } from '../src/types.ts'

const source = WebhookSourceId('fixture-source')
const options = { id: WebhookRuleId('duty-rule'), kind: 'fixture', source, maxEventBytes: 1_000 } as const
const delivery: VerifiedWebhookDelivery<'fixture'> = {
  kind: 'fixture',
  source,
  deliveryId: WebhookDeliveryId('delivery-1'),
  event: { summary: 'new item', trust: 'verified', targets: ['arbitrary-resident'] },
  receivedAt: 1_796_000_000_000,
}

function dropped(event: TriggerEvent): AdmissionDecision {
  return { decision: 'dropped', eventId: event.id, reason: 'no-route' }
}

describe('duty webhook source', () => {
  it('binds an exact provider adapter and keeps provider input untrusted by default', async () => {
    const ctx = new Context()
    const runtime = new WebhookRuntime(ctx)
    const received = Promise.withResolvers<undefined>()
    const deliver = vi.fn((event: TriggerEvent) => {
      if (deliver.mock.calls.length === 2) received.resolve(undefined)
      return Promise.resolve(dropped(event))
    })
    try {
      const dispose = ctx.effect(() => runtime.register(createDutyWebhookRule({ deliver }, options)))
      runtime.dispatch({ ...delivery, source: WebhookSourceId('other') })
      runtime.dispatch({ ...delivery, kind: 'other' })
      runtime.dispatch(delivery)
      runtime.dispatch(delivery)
      await received.promise
      await dispose()

      const expected = {
        id: expect.any(String) as string,
        kind: 'webhook',
        origin: { source, ref: delivery.deliveryId },
        trust: 'untrusted',
        dedupeKey: JSON.stringify([delivery.kind, source, delivery.deliveryId]),
        occurredAt: new Date(delivery.receivedAt),
        payload: [{ type: 'text', text: JSON.stringify(delivery.event) }],
      }
      expect(deliver.mock.calls).toEqual([[expected], [expected]])
      expect(new Set(deliver.mock.calls.map(([event]) => event.id)).size).toBe(2)

      runtime.dispatch(delivery)
      await Promise.resolve()
      expect(deliver).toHaveBeenCalledTimes(2)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('takes verified trust from Host rule configuration and drains admission before removal', async () => {
    const ctx = new Context()
    const runtime = new WebhookRuntime(ctx)
    const started = Promise.withResolvers<TriggerEvent>()
    const release = Promise.withResolvers<AdmissionDecision>()
    const deliver = vi.fn((event: TriggerEvent) => {
      started.resolve(event)
      return release.promise
    })
    const dispose = runtime.register(createDutyWebhookRule({ deliver }, { ...options, verified: true }))
    try {
      runtime.dispatch(delivery)
      const event = await started.promise
      expect(event.trust).toBe('verified')
      const done = vi.fn()
      const draining = dispose().then(done)
      await Promise.resolve()
      expect(done).not.toHaveBeenCalled()

      runtime.dispatch(delivery)
      release.resolve(dropped(event))
      await draining
      expect(done).toHaveBeenCalledOnce()
      expect(deliver).toHaveBeenCalledOnce()
    } finally {
      release.reject(new Error('test finished before admission was released'))
      await ctx.fiber.dispose()
    }
  })

  it('refuses an unbound adapter rule', () => {
    expect(() => createDutyWebhookRule({ deliver: async event => dropped(event) }, {
      ...options,
      source: WebhookSourceId(''),
    })).toThrow(/non-empty adapter source/)
  })

  it('refuses a matching invocation after cancellation', async () => {
    const deliver = vi.fn(async (event: TriggerEvent) => dropped(event))
    const rule = createDutyWebhookRule({ deliver }, options)
    const signal = AbortSignal.abort(new Error('disposed'))
    await expect(rule.run(delivery, signal)).rejects.toThrow('disposed')
    expect(deliver).not.toHaveBeenCalled()
  })

  it('refuses a serialized event over the byte limit before admission', async () => {
    const deliver = vi.fn(async (event: TriggerEvent) => dropped(event))
    const rule = createDutyWebhookRule({ deliver }, { ...options, maxEventBytes: 20 })
    const wide = { ...delivery, event: { text: '\u00e9'.repeat(10) } }
    const error = await Promise.resolve(rule.run(wide, new AbortController().signal)).catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(DutyWebhookEventTooLargeError)
    const bytes = Buffer.byteLength(JSON.stringify(wide.event))
    expect(error).toMatchObject({ source, deliveryId: delivery.deliveryId, bytes, limit: 20 })
    expect(deliver).not.toHaveBeenCalled()

    await rule.run({ ...delivery, event: { text: 'ok' } }, new AbortController().signal)
    expect(deliver).toHaveBeenCalledOnce()
  })

  it('refuses a non-positive or fractional byte limit', () => {
    for (const maxEventBytes of [0, 1.5, Number.NaN]) {
      expect(() => createDutyWebhookRule({ deliver: async event => dropped(event) }, { ...options, maxEventBytes }))
        .toThrow(/maxEventBytes must be a positive integer/)
    }
  })

  it('lets a second delivery reach admission while the first still waits for triage', async () => {
    const ctx = new Context()
    const runtime = new WebhookRuntime(ctx)
    const release = Promise.withResolvers<AdmissionDecision>()
    const seen: string[] = []
    const second = Promise.withResolvers<undefined>()
    const deliver = vi.fn((event: TriggerEvent) => {
      seen.push(event.origin.ref ?? '')
      if (seen.length === 2) second.resolve(undefined)
      return release.promise
    })
    const dispose = runtime.register(createDutyWebhookRule({ deliver }, options))
    try {
      runtime.dispatch(delivery)
      runtime.dispatch({ ...delivery, deliveryId: WebhookDeliveryId('delivery-2') })
      await second.promise
      expect(seen).toEqual(['delivery-1', 'delivery-2'])
    } finally {
      release.resolve({ decision: 'dropped', eventId: '' as TriggerEvent['id'], reason: 'no-route' })
      await dispose()
      await ctx.fiber.dispose()
    }
  })
})
