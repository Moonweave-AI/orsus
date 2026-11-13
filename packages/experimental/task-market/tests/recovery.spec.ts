import { afterEach, describe, expect, it, vi } from 'vitest'
import { ThreadId } from '@moonweaveai/dsh-experimental-agent-bus'
import { CircleId } from '@moonweaveai/dsh-experimental-org'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { ProjectGraphError } from '@moonweaveai/dsh-project-graph'
import { TaskMarketCallFailed, TaskMarketCallNotOpen } from '../src/errors.ts'
import { BID_FORMAT, bidPayloadSchema, taskCallDomainSpec } from '../src/schema.ts'
import { TaskMarket } from '../src/service.ts'
import { bidderA, bidEnvelope, coordinator, human, setup, type MarketHarness } from './harness.ts'

const contexts: MarketHarness[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(h => h.ctx.fiber.dispose()))
})
async function boot() {
  const h = await setup()
  contexts.push(h)
  return h
}
function request(h: MarketHarness, taskRef = 'task-1') {
  return { taskRef, circleId: CircleId('circle-1'), skills: ['typescript'],
    deadline: new Date(h.clock.now().getTime() + 60_000), criteria: 'review', access: h.access, budgetRef: 'budget' }
}
const payload = JSON.stringify({ estimateMicros: 1, load: 0, acceptanceRate: 1 })
async function withBid(h: MarketHarness, taskRef = 'task-1') {
  const call = await h.market.callForProposals(coordinator, request(h, taskRef))
  await h.market.observeEnvelope(bidEnvelope(bidderA, payload, taskRef))
  return call
}

describe('task-market recovery', () => {
  it('retries one conflict with a fresh revision before sending notifications', async () => {
    const h = await boot()
    const call = await withBid(h)
    h.revisions.set('task-1', 8)
    const write = h.ctx.projectGraph.setTaskOwner.bind(h.ctx.projectGraph)
    const writes = vi.spyOn(h.ctx.projectGraph, 'setTaskOwner').mockImplementationOnce(async () => {
      expect(h.sent.map(d => d.act)).toEqual(['cfp'])
      h.revisions.set('task-1', 9)
      throw new ProjectGraphError('REVISION_CONFLICT', 'changed during claim')
    }).mockImplementation(write)
    const send = h.ctx.agentBus.send.bind(h.ctx.agentBus)
    vi.spyOn(h.ctx.agentBus, 'send').mockImplementation((actor, draft) => {
      expect(h.owners).toEqual([bidderA.resident])
      expect(h.market.call(call.id)?.state).toBe('awarded')
      return send(actor, draft)
    })
    await expect(h.market.award(coordinator, call.id)).resolves.toMatchObject({ call: { taskRevision: 10 } })
    expect(writes.mock.calls.map(([, r]) => r.expectedRevision)).toEqual([8, 9])
  })

  it('terminates repeated conflicts and permits a sibling call for the same task', async () => {
    const h = await boot()
    const call = await withBid(h)
    const writes = vi.spyOn(h.ctx.projectGraph, 'setTaskOwner')
      .mockRejectedValueOnce(new ProjectGraphError('REVISION_CONFLICT', 'first'))
      .mockRejectedValueOnce(new ProjectGraphError('REVISION_CONFLICT', 'second'))
    await expect(h.market.award(coordinator, call.id)).rejects.toMatchObject({
      code: 'call-failed', failure: { code: 'revision-conflict' }, cause: expect.any(ProjectGraphError),
    })
    expect(writes).toHaveBeenCalledTimes(2)
    expect(h.market.call(call.id)).toMatchObject({ state: 'failed', failure: { code: 'revision-conflict' } })
    expect(h.sent.map(d => d.act)).toEqual(['cfp'])
    const sibling = await withBid(h)
    await expect(h.market.award(coordinator, sibling.id)).resolves.toMatchObject({ call: { state: 'awarded' } })
    expect(h.owners).toEqual([bidderA.resident])
  })

  it('serializes two simultaneous awards so only one claims and notifies', async () => {
    const h = await boot()
    const call = await withBid(h)
    const results = await Promise.allSettled([
      h.market.award(coordinator, call.id), h.market.award(coordinator, call.id),
    ])
    expect(results[0]?.status).toBe('fulfilled')
    expect(results[1]).toMatchObject({ status: 'rejected', reason: expect.any(TaskMarketCallNotOpen) })
    expect(h.owners).toHaveLength(1)
    expect(h.sent.map(d => d.act)).toEqual(['cfp', 'award', 'handoff'])
  })

  it('contains a failing due call and resolves the remaining calls in order', async () => {
    const h = await boot()
    const failed = await withBid(h)
    const awarded = await withBid(h, 'task-2')
    const expired = await h.market.callForProposals(coordinator, request(h, 'task-3'))
    vi.spyOn(h.ctx.projectGraph, 'setTaskOwner').mockRejectedValueOnce(new ProjectGraphError('UNAVAILABLE', 'offline'))
    await h.clock.advance(60_000)
    expect(await h.market.sweep()).toMatchObject([
      { kind: 'failed', id: failed.id, reason: { code: 'task-write-failed' }, call: { state: 'failed' } },
      { kind: 'awarded', call: { id: awarded.id } },
      { kind: 'expired', call: { id: expired.id, capabilityGap: true } },
    ])
  })

  it('rechecks coordinator authority at award and closes a call whose coordinator changed', async () => {
    const h = await boot()
    const call = await withBid(h)
    vi.spyOn(h.ctx.org, 'coordinatorOf').mockReturnValue(human)
    await expect(h.market.award(coordinator, call.id)).rejects.toMatchObject({ failure: { code: 'not-coordinator' } })
    expect(h.market.call(call.id)?.state).toBe('failed')
    expect(h.owners).toEqual([])
  })

  it('resolves expired calls before accepting another call on the task', async () => {
    const h = await boot()
    const first = await h.market.callForProposals(coordinator, request(h))
    await h.clock.advance(60_000)
    const next = await withBid(h)
    expect(h.market.call(first.id)).toMatchObject({ state: 'expired', capabilityGap: true })
    await h.clock.advance(60_000)
    await h.market.callForProposals(coordinator, request(h))
    expect(h.market.call(next.id)?.state).toBe('awarded')
  })

  it('records failed CFP delivery and immediately allows a new call', async () => {
    const h = await boot()
    vi.spyOn(h.ctx.agentBus, 'send').mockRejectedValueOnce(new Error('bus offline'))
    await expect(h.market.callForProposals(coordinator, request(h))).rejects.toBeInstanceOf(TaskMarketCallFailed)
    expect(h.market.calls()[0]).toMatchObject({ state: 'failed', failure: { code: 'cfp-send-failed' } })
    await expect(h.market.callForProposals(coordinator, request(h))).resolves.toMatchObject({ state: 'open' })
  })

  it.each(['award', 'handoff'] as const)('keeps ownership committed if %s delivery fails', async (act) => {
    const h = await boot()
    const call = await withBid(h)
    const send = h.ctx.agentBus.send.bind(h.ctx.agentBus)
    vi.spyOn(h.ctx.agentBus, 'send').mockImplementation((actor, draft) => {
      if (draft.act === act) return Promise.reject(act === 'award' ? new Error('offline') : 'offline')
      return send(actor, draft)
    })
    await expect(h.market.award(coordinator, call.id)).resolves.toMatchObject({
      call: { state: 'awarded' }, notificationFailure: expect.stringContaining('do not award again'),
    })
    await expect(h.market.award(coordinator, call.id)).rejects.toBeInstanceOf(TaskMarketCallNotOpen)
    expect(h.owners).toHaveLength(1)
  })

  it('returns actionable reasons for malformed, invalid, unrelated, nonmember, late, and unmatched bids', async () => {
    const h = await boot()
    const call = await h.market.callForProposals(coordinator, request(h))
    const valid = bidEnvelope(bidderA, payload)
    const cases = [
      [{ ...valid, content: '{' }, 'malformed-json'],
      [{ ...valid, content: '{"estimateMicros":0,"load":0,"acceptanceRate":1}' }, 'invalid-bid'],
      [{ ...valid, refs: [] }, 'missing-task-ref'],
      [{ ...valid, threadId: ThreadId('wrong') }, 'wrong-thread'],
      [{ ...valid, from: { kind: 'agent' as const, resident: ResidentId('outsider') } }, 'not-in-circle'],
      [{ ...valid, content: payload, from: { kind: 'agent' as const, resident: ResidentId('bidder-b') } }, 'no-skill-match'],
    ] as const
    for (const [envelope, reason] of cases) {
      expect(await h.market.observeEnvelope(envelope)).toMatchObject({ recorded: false, reason, detail: expect.any(String) })
    }
    vi.spyOn(h.ctx.org, 'assignments').mockReturnValueOnce([])
    expect(await h.market.observeEnvelope(valid)).toMatchObject({ reason: 'not-in-circle' })
    await h.clock.advance(60_000)
    expect(await h.market.observeEnvelope(valid)).toMatchObject({ reason: 'late' })
    expect(h.market.call(call.id)?.bids).toEqual([])
    expect(JSON.parse(h.sent[0]?.content ?? '{}').bidFormat).toBe(BID_FORMAT)
    expect(BID_FORMAT).toContain('"acceptanceRate"')
    expect(bidPayloadSchema.safeParse(JSON.parse(payload)).success).toBe(true)
  })

  it('accepts explicit skills without a charter and awards after charter removal', async () => {
    const h = await boot()
    const call = await h.market.callForProposals(coordinator, request(h))
    h.skills.delete(String(bidderA.resident))
    await expect(h.market.observeEnvelope(bidEnvelope(bidderA, JSON.stringify({
      estimateMicros: 2, load: 0, acceptanceRate: 1, skills: ['typescript'],
    })))).resolves.toMatchObject({ recorded: true })
    await expect(h.market.award(coordinator, call.id)).resolves.toMatchObject({ call: { awardee: bidderA.resident } })
  })

  it('logs rejected and failed bid recording without rejecting bus delivery', async () => {
    const h = await boot()
    await h.market.callForProposals(coordinator, request(h))
    const warn = vi.spyOn(h.ctx.logger, 'warn').mockImplementation(() => undefined)
    const error = vi.spyOn(h.ctx.logger, 'error').mockImplementation(() => undefined)
    const listener = h.listeners[0]
    if (listener === undefined) throw new Error('missing listener')
    listener({ ...bidEnvelope(bidderA, payload), act: 'inform' })
    listener(bidEnvelope(bidderA, payload))
    listener(bidEnvelope(bidderA, '{'))
    listener(bidEnvelope({ kind: 'agent', resident: ResidentId('explode') }, payload))
    await h.market.sweep()
    expect(warn).toHaveBeenCalledWith('Task-market bid ignored', expect.objectContaining({ reason: 'malformed-json' }))
    expect(error).toHaveBeenCalledWith(expect.stringContaining('recording failed'), expect.any(Error))
  })

  it('reports failed award recording after ownership commits without sending notifications', async () => {
    const h = await boot()
    const domain = await h.ctx.storageDomain.open({ ...taskCallDomainSpec, name: 'task_call_fault' })
    const market = new TaskMarket(domain, { clock: h.clock, ids: () => 'isolated', org: h.ctx.org,
      bus: h.ctx.agentBus, projectGraph: h.ctx.projectGraph, residents: h.ctx.residents })
    try {
      const call = await market.callForProposals(coordinator, request(h))
      await market.observeEnvelope(bidEnvelope(bidderA, payload))
      vi.spyOn(domain, 'transaction').mockRejectedValueOnce(new Error('disk full'))
      await expect(market.award(coordinator, call.id)).rejects.toMatchObject({
        failure: { code: 'task-write-failed', detail: expect.stringContaining('Owner assigned') },
      })
      expect(market.call(call.id)?.state).toBe('failed')
      expect(h.owners).toHaveLength(1)
      expect(h.sent.map(d => d.act)).toEqual(['cfp'])
    } finally {
      await market.close()
      await domain.close()
    }
  })

  it('reports unconfirmed failed-state storage and lets sweep finish it after repair', async () => {
    const h = await boot()
    const domain = await h.ctx.storageDomain.open({ ...taskCallDomainSpec, name: 'task_call_fault' })
    const market = new TaskMarket(domain, { clock: h.clock, ids: () => 'isolated', org: h.ctx.org,
      bus: h.ctx.agentBus, projectGraph: h.ctx.projectGraph, residents: h.ctx.residents })
    try {
      const call = await market.callForProposals(coordinator, request(h))
      await market.observeEnvelope(bidEnvelope(bidderA, payload))
      const writes = vi.spyOn(h.ctx.projectGraph, 'setTaskOwner').mockRejectedValue(new Error('offline'))
      const storage = vi.spyOn(domain, 'transaction').mockRejectedValue(new Error('disk full'))
      await expect(market.award(coordinator, call.id)).rejects.toMatchObject({ code: 'call-failed', recorded: false })
      storage.mockRestore()
      writes.mockRestore()
      await h.clock.advance(60_000)
      expect(await market.sweep()).toMatchObject([{ kind: 'awarded', call: { id: call.id } }])
    } finally {
      await market.close()
      await domain.close()
    }
  })

  it.each([false, true])('contains storage failure while resolving a due call (persistent=%s)', async (persistent) => {
    const h = await boot()
    const domain = await h.ctx.storageDomain.open({ ...taskCallDomainSpec, name: 'task_call_fault' })
    const market = new TaskMarket(domain, { clock: h.clock, ids: () => 'isolated', org: h.ctx.org,
      bus: h.ctx.agentBus, projectGraph: h.ctx.projectGraph, residents: h.ctx.residents })
    try {
      await market.callForProposals(coordinator, request(h))
      await h.clock.advance(60_000)
      const write = vi.spyOn(domain, 'transaction').mockRejectedValueOnce(new Error('disk full'))
      if (persistent) write.mockRejectedValue(new Error('disk full'))
      const [outcome] = await market.sweep()
      expect(outcome).toMatchObject({ kind: 'failed', reason: { code: 'unexpected' } })
      if (outcome?.kind !== 'failed') throw new Error('expected failed outcome')
      if (persistent) {
        expect(outcome.call).toBeUndefined()
        expect(outcome.reason.detail).toContain('stored state is unconfirmed')
      } else expect(outcome.call?.state).toBe('failed')
    } finally {
      await market.close()
      await domain.close()
    }
  })
})
