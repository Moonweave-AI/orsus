/** Manual Scheduler creation uses the same durable task service as tools. */
import { afterEach, expect, it } from 'vitest'
import { SessionId } from '@moonweaveai/cantilune-session'
import type { PeerId, RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { agentFor, harness } from './harness.ts'

declare module '@moonweaveai/cantilune-typert-protocol' {
  interface PrincipalMap {
    /** External caller permitted to observe a Session but not arm a manual reminder. */
    'schedule-form-test-guest': { readonly kind: 'schedule-form-test-guest' }
  }
}

const fixtures: Awaited<ReturnType<typeof harness>>[] = []
afterEach(async () => {
  await Promise.all(fixtures.splice(0).map(fixture => fixture.ctx.fiber.dispose()))
})

it('arms a valid manual form against its actual original conversation without resolving an Agent', async () => {
  const test = await harness()
  fixtures.push(test)
  const { session } = agentFor(test.ctx, 'form-session')
  const record = await test.service.createFromForm({
    sessionId: session.id,
    schedule: { title: 'Review notes', prompt: 'Summarize the workshop', weekly: { weekdays: [1, 3], time: '09:00:00', time_zone: 'UTC' } },
  })
  expect(record).toMatchObject({ kind: 'weekly', weekdays: [1, 3], title: 'Review notes', time: '09:00:00.000' })
  expect(await test.service.list({ sessionId: session.id })).toEqual([record])
  expect(test.resolve).not.toHaveBeenCalled()
})

it('refuses missing or delegated Sessions and invalid timing without committing a row', async () => {
  const stat = async () => undefined
  const test = await harness({ beforeService: async (ctx) => {
    Object.assign(ctx.sessionPersistence, { stat })
  } })
  fixtures.push(test)
  const { session } = agentFor(test.ctx, 'form-delegated', { delegationDepth: 1 })
  const schedule = { title: 'Review notes', prompt: 'Summarize the workshop', after_seconds: 60 }
  for (const sessionId of [SessionId('unknown'), session.id]) {
    await expect(test.service.createFromForm({ sessionId, schedule })).rejects.toMatchObject({ code: 'schedule/form-unavailable' })
  }
  const original = agentFor(test.ctx, 'form-original').session.id
  await expect(test.service.createFromForm({
    sessionId: original, schedule: { ...schedule, after_seconds: -1 },
  })).rejects.toMatchObject({ code: 'gateway/bad-request' })
  expect(await test.service.catalog()).toEqual([])
})

it('refuses a remote peer who lacks the local owner identity', async () => {
  const test = await harness()
  fixtures.push(test)
  const sessionId = agentFor(test.ctx).session.id
  const signal = AbortSignal.timeout(10_000)
  const invocation: RemoteInvocation = {
    request: { namespace: 'schedule', method: 'createFromForm', args: {} },
    service: 'schedule', signal,
    peer: {
      id: 'schedule-form-test-peer' as PeerId, ctx: test.ctx, principal: { kind: 'schedule-form-test-guest' },
      signal, interactions: 'none', dispose: async () => {},
    },
    uplink: async function* <In>(): AsyncIterable<In> {},
  }
  await expect(test.ctx.extend({ invocation }).schedule.createFromForm({
    sessionId, schedule: { title: 'Review notes', prompt: 'Summarize the workshop', after_seconds: 60 },
  })).rejects.toMatchObject({ code: 'schedule/form-unavailable' })
  expect(await test.service.catalog()).toEqual([])
})
