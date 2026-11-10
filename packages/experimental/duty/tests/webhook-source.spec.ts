import { Context } from '@moonweaveai/cordis'
import WebhookRuntime, {
  WebhookDeliveryId,
  WebhookRuleId,
  WebhookSourceId,
  type VerifiedWebhookDelivery,
} from '@moonweaveai/dsh-webhook'
import { describe, expect, it, vi } from 'vitest'
import { createDutyWebhookRule } from '../src/sources/webhook.ts'
import type { AdmissionDecision, TriggerEvent } from '../src/types.ts'

const source = WebhookSourceId('fixture-source')
const options = { id: WebhookRuleId('duty-rule'), kind: 'fixture', source } as const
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
        id: expect.any(String),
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
})
