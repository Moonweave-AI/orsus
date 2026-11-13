import { afterEach, describe, expect, it } from 'vitest'
import { CircleId } from '@moonweaveai/dsh-experimental-org'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { TaskCallId } from '../src/types.ts'
import {
  TaskMarketCallNotFound, TaskMarketCallNotOpen, TaskMarketCallOpen, TaskMarketClosed, TaskMarketInvalid,
  TaskMarketNoBids, TaskMarketNotCoordinator,
} from '../src/errors.ts'
import { bidderA, bidderB, bidEnvelope, coordinator, human, setup, type MarketHarness } from './harness.ts'

const contexts: MarketHarness[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(item => item.ctx.fiber.dispose()))
})

async function boot(): Promise<MarketHarness> {
  const harness = await setup()
  contexts.push(harness)
  return harness
}

function future(clock: MarketHarness['clock']): Date {
  return new Date(clock.now().getTime() + 60_000)
}

describe('task market', () => {
  it('posts a cfp, records bids, awards the highest score, and CAS-claims one owner', async () => {
    const harness = await boot()
    const posted = await harness.market.callForProposals(coordinator, {
      taskRef: 'task-1',
      circleId: CircleId('circle-1'),
      skills: ['typescript'],
      deadline: future(harness.clock),
      criteria: 'Independent review',
      access: harness.access,
      budgetRef: 'budget-1',
    })
    expect(posted.state).toBe('open')
    expect(harness.sent[0]?.act).toBe('cfp')
    await harness.market.observeEnvelope(bidEnvelope(bidderA, JSON.stringify({
      estimateMicros: 100, load: 0.5, acceptanceRate: 1, skills: ['typescript'], history: 'ok',
    })))
    await harness.market.observeEnvelope(bidEnvelope(bidderB, JSON.stringify({
      estimateMicros: 10, load: 0.1, acceptanceRate: 1, skills: ['rust'],
    })))
    expect(harness.market.call(posted.id)?.bids.map(item => item.resident)).toEqual([bidderA.resident])
    await harness.market.observeEnvelope(bidEnvelope(bidderA, JSON.stringify({
      estimateMicros: 80, load: 0.2, acceptanceRate: 1, skills: ['typescript'],
    })))
    harness.listeners[0]?.(bidEnvelope(
      { kind: 'agent', resident: ResidentId('stranger') },
      JSON.stringify({ estimateMicros: 1000, load: 0.9, acceptanceRate: 0, skills: [] }),
    ))
    const awarded = await harness.market.award(coordinator, posted.id)
    expect(awarded.call.state).toBe('awarded')
    expect(awarded.call.awardee).toBe(bidderA.resident)
    expect(harness.owners).toEqual([String(bidderA.resident)])
    expect(harness.sent.map(item => item.act)).toEqual(['cfp', 'award', 'handoff'])
    expect(harness.market.call(posted.id)?.awardee).toBe(bidderA.resident)
    expect(harness.market.calls()).toHaveLength(1)
  })

  it('on a score tie awards the lower load', async () => {
    const harness = await boot()
    const posted = await harness.market.callForProposals(coordinator, {
      taskRef: 'task-1',
      circleId: CircleId('circle-1'),
      skills: [],
      deadline: future(harness.clock),
      criteria: 'done',
      access: harness.access,
      budgetRef: 'budget-1',
    })
    await harness.market.observeEnvelope(bidEnvelope(bidderA, JSON.stringify({
      estimateMicros: 10, load: 0.8, acceptanceRate: 1,
    })))
    await harness.market.observeEnvelope(bidEnvelope(bidderB, JSON.stringify({
      estimateMicros: 10, load: 0.1, acceptanceRate: 1,
    })))
    await harness.market.observeEnvelope(bidEnvelope(
      { kind: 'agent', resident: ResidentId('stranger') },
      JSON.stringify({ estimateMicros: 1000, load: 0.9, acceptanceRate: 0 }),
    ))
    const awarded = await harness.market.award(coordinator, posted.id)
    expect(awarded.call.awardee).toBe(bidderB.resident)
  })

  it('expires a call with no bids as a capability gap and awards due calls that have bids', async () => {
    const harness = await boot()
    const gap = await harness.market.callForProposals(coordinator, {
      taskRef: 'task-1',
      circleId: CircleId('circle-1'),
      skills: ['go'],
      deadline: future(harness.clock),
      criteria: 'gap',
      access: harness.access,
      budgetRef: 'budget-1',
    })
    await harness.clock.advance(120_000)
    const changed = await harness.market.sweep()
    expect(changed).toHaveLength(1)
    expect(changed[0]).toMatchObject({ kind: 'expired', call: { state: 'expired' } })
    expect(changed[0]).toMatchObject({ call: { capabilityGap: true } })
    expect(harness.market.capabilityGaps().map(item => item.id)).toEqual([gap.id])

    harness.revisions.set('task-2', 1)
    const staffed = await harness.market.callForProposals(coordinator, {
      taskRef: 'task-2',
      circleId: CircleId('circle-1'),
      skills: ['typescript'],
      deadline: future(harness.clock),
      criteria: 'staff',
      access: harness.access,
      budgetRef: 'budget-1',
    })
    await harness.market.observeEnvelope(bidEnvelope(bidderA, JSON.stringify({
      estimateMicros: 5, load: 0, acceptanceRate: 1, skills: ['typescript'],
    }), 'task-2'))
    await harness.clock.advance(120_000)
    const later = await harness.market.sweep()
    expect(later.some(item => item.kind === 'awarded' && item.call.id === staffed.id)).toBe(true)
  })

  it('rejects unauthorized, duplicate, and unusable calls', async () => {
    const harness = await boot()
    await expect(harness.market.callForProposals(human, {
      taskRef: 'task-1',
      circleId: CircleId('circle-1'),
      skills: ['a'],
      deadline: future(harness.clock),
      criteria: 'x',
      access: harness.access,
      budgetRef: 'b',
    })).rejects.toBeInstanceOf(TaskMarketNotCoordinator)
    await expect(harness.market.callForProposals(coordinator, {
      taskRef: '  ',
      circleId: CircleId('circle-1'),
      skills: ['a'],
      deadline: future(harness.clock),
      criteria: 'x',
      access: harness.access,
      budgetRef: 'b',
    })).rejects.toBeInstanceOf(TaskMarketInvalid)
    await expect(harness.market.callForProposals(coordinator, {
      taskRef: 'task-1',
      circleId: CircleId('circle-1'),
      skills: ['a', 'a'],
      deadline: future(harness.clock),
      criteria: 'x',
      access: harness.access,
      budgetRef: 'b',
    })).rejects.toBeInstanceOf(TaskMarketInvalid)
    await expect(harness.market.callForProposals(coordinator, {
      taskRef: 'task-1',
      circleId: CircleId('circle-1'),
      skills: ['a'],
      deadline: harness.clock.now(),
      criteria: 'x',
      access: harness.access,
      budgetRef: 'b',
    })).rejects.toBeInstanceOf(TaskMarketInvalid)
    const posted = await harness.market.callForProposals(coordinator, {
      taskRef: 'task-1',
      circleId: CircleId('circle-1'),
      skills: ['a'],
      deadline: future(harness.clock),
      criteria: 'x',
      access: harness.access,
      budgetRef: 'b',
      threadId: 'thread-existing',
    })
    await expect(harness.market.callForProposals(coordinator, {
      taskRef: 'task-1',
      circleId: CircleId('circle-1'),
      skills: ['a'],
      deadline: future(harness.clock),
      criteria: 'x',
      access: harness.access,
      budgetRef: 'b',
    })).rejects.toBeInstanceOf(TaskMarketCallOpen)
    await expect(harness.market.award(human, posted.id)).rejects.toBeInstanceOf(TaskMarketNotCoordinator)
    await expect(harness.market.award(coordinator, posted.id)).rejects.toBeInstanceOf(TaskMarketNoBids)
    await expect(harness.market.award(coordinator, TaskCallId('missing'))).rejects.toBeInstanceOf(TaskMarketCallNotFound)
    expect(harness.market.call(TaskCallId('missing'))).toBeUndefined()
  })

  it('ignores invalid or late bids and refuses a second award', async () => {
    const harness = await boot()
    const posted = await harness.market.callForProposals(coordinator, {
      taskRef: 'task-1',
      circleId: CircleId('circle-1'),
      skills: ['typescript'],
      deadline: future(harness.clock),
      criteria: 'x',
      access: harness.access,
      budgetRef: 'b',
    })
    await harness.market.observeEnvelope({ ...bidEnvelope(bidderA, 'not-json'), act: 'inform' })
    await harness.market.observeEnvelope({ ...bidEnvelope(bidderA, 'not-json'), from: human })
    await harness.market.observeEnvelope(bidEnvelope(bidderA, 'not-json'))
    await harness.market.observeEnvelope(bidEnvelope(bidderA, JSON.stringify({ estimateMicros: 1, load: 0, acceptanceRate: 1 }), 'other-task'))
    await harness.market.observeEnvelope(bidEnvelope(bidderB, JSON.stringify({
      estimateMicros: 1, load: 0, acceptanceRate: 1, skills: ['rust'],
    })))
    await harness.clock.advance(120_000)
    await harness.market.observeEnvelope(bidEnvelope(bidderA, JSON.stringify({ estimateMicros: 1, load: 0, acceptanceRate: 1 })))
    expect(harness.market.call(posted.id)?.bids).toEqual([])
    const open = await harness.market.callForProposals(coordinator, {
      taskRef: 'task-late',
      circleId: CircleId('circle-1'),
      skills: ['typescript'],
      deadline: future(harness.clock),
      criteria: 'x',
      access: harness.access,
      budgetRef: 'b',
    })
    harness.revisions.set('task-late', 1)
    await harness.market.observeEnvelope(bidEnvelope(bidderA, JSON.stringify({
      estimateMicros: 1, load: 0, acceptanceRate: 1, skills: ['typescript'],
    }), 'task-late'))
    await harness.market.award(coordinator, open.id)
    await expect(harness.market.award(coordinator, open.id)).rejects.toBeInstanceOf(TaskMarketCallNotOpen)
  })

  it('closes further reads after dispose', async () => {
    const harness = await boot()
    await harness.ctx.fiber.dispose()
    expect(() => harness.market.calls()).toThrow(TaskMarketClosed)
    await expect(harness.market.observeEnvelope(bidEnvelope(bidderA, JSON.stringify({
      estimateMicros: 1, load: 0, acceptanceRate: 1,
    })))).resolves.toMatchObject({ recorded: false, reason: 'closed' })
  })

  it('expires several due calls in id order and lists equal deadlines by id', async () => {
    const harness = await boot()
    const deadline = future(harness.clock)
    const request = {
      taskRef: 'task-1',
      circleId: CircleId('circle-1'),
      skills: ['a'],
      deadline,
      criteria: 'x',
      access: harness.access,
      budgetRef: 'b',
    }
    const first = await harness.market.callForProposals(coordinator, request)
    const second = await harness.market.callForProposals(coordinator, { ...request, taskRef: 'task-2' })
    expect(harness.market.calls().map(item => item.id)).toEqual([first.id, second.id])
    await harness.clock.advance(120_000)
    const changed = await harness.market.sweep()
    expect(changed.map(item => item.kind === 'failed' ? item.id : item.call.id)).toEqual([first.id, second.id])
    expect(harness.market.capabilityGaps()).toHaveLength(2)
  })

  it('rejects blank fields, sorts calls, and skips unmatched bids', async () => {
    const harness = await boot()
    const request = {
      taskRef: 'task-1',
      circleId: CircleId('circle-1'),
      skills: ['a'],
      deadline: future(harness.clock),
      criteria: 'x',
      access: harness.access,
      budgetRef: 'b',
    }
    await expect(harness.market.callForProposals(coordinator, { ...request, criteria: '  ' }))
      .rejects.toBeInstanceOf(TaskMarketInvalid)
    await expect(harness.market.callForProposals(coordinator, { ...request, budgetRef: '  ' }))
      .rejects.toBeInstanceOf(TaskMarketInvalid)
    await expect(harness.market.callForProposals(coordinator, { ...request, skills: ['  '] }))
      .rejects.toBeInstanceOf(TaskMarketInvalid)
    await expect(harness.market.callForProposals(coordinator, { ...request, deadline: new Date(Number.NaN) }))
      .rejects.toBeInstanceOf(TaskMarketInvalid)
    expect(await harness.market.sweep()).toEqual([])
    const first = await harness.market.callForProposals(coordinator, request)
    harness.revisions.set('task-later', 1)
    const second = await harness.market.callForProposals(coordinator, {
      ...request, taskRef: 'task-later', deadline: new Date(harness.clock.now().getTime() + 120_000),
    })
    expect(harness.market.calls().map(item => item.id)).toEqual([second.id, first.id])
    await harness.market.observeEnvelope(bidEnvelope(bidderA, JSON.stringify({
      estimateMicros: 1, load: 0, acceptanceRate: 1, skills: ['a'],
    }), 'task-later'))
    expect(harness.market.call(second.id)?.bids).toHaveLength(1)
    await harness.market.observeEnvelope({ ...bidEnvelope(bidderA, JSON.stringify({
      estimateMicros: 1, load: 0, acceptanceRate: 1,
    })), refs: [] })
    expect(harness.market.call(first.id)?.bids).toEqual([])
    await harness.market.observeEnvelope(bidEnvelope(bidderB, JSON.stringify({
      estimateMicros: 1, load: 0, acceptanceRate: 1, skills: ['rust'],
    })))
    expect(harness.market.call(first.id)?.bids).toEqual([])
    harness.revisions.set('task-1', 99)
    await harness.market.observeEnvelope(bidEnvelope(bidderA, JSON.stringify({
      estimateMicros: 1, load: 0, acceptanceRate: 1, skills: ['a'],
    })))
    await expect(harness.market.award(coordinator, first.id)).resolves.toMatchObject({ call: { state: 'awarded', taskRevision: 100 } })
    expect(harness.market.call(first.id)?.state).toBe('awarded')
    expect(harness.sent.map(item => item.act)).toContain('award')
  })

  it('records a charter-matched bid and ignores a bid after award', async () => {
    const harness = await boot()
    const posted = await harness.market.callForProposals(coordinator, {
      taskRef: 'task-1',
      circleId: CircleId('circle-1'),
      skills: ['typescript'],
      deadline: future(harness.clock),
      criteria: 'x',
      access: harness.access,
      budgetRef: 'b',
    })
    await harness.market.observeEnvelope(bidEnvelope(bidderA, JSON.stringify({
      estimateMicros: 4, load: 0, acceptanceRate: 1,
    })))
    expect(harness.market.call(posted.id)?.bids).toHaveLength(1)
    await harness.market.award(coordinator, posted.id)
    await harness.market.observeEnvelope(bidEnvelope(bidderA, JSON.stringify({
      estimateMicros: 4, load: 0, acceptanceRate: 1, skills: ['typescript'],
    })))
    expect(harness.market.call(posted.id)?.state).toBe('awarded')
    expect(harness.market.call(posted.id)?.bids).toHaveLength(1)
  })

  it('keeps bus delivery alive when a bid write throws', async () => {
    const harness = await boot()
    const posted = await harness.market.callForProposals(coordinator, {
      taskRef: 'task-1',
      circleId: CircleId('circle-1'),
      skills: ['typescript'],
      deadline: future(harness.clock),
      criteria: 'x',
      access: harness.access,
      budgetRef: 'b',
    })
    const envelope = bidEnvelope(
      { kind: 'agent', resident: ResidentId('explode') },
      JSON.stringify({ estimateMicros: 1, load: 0, acceptanceRate: 1, skills: ['typescript'] }),
    )
    const listener = harness.listeners[0]
    if (listener === undefined) throw new Error('missing bus listener')
    listener(envelope)
    for (let step = 0; step < 8; step++) await Promise.resolve()
    expect(harness.market.call(posted.id)?.bids).toEqual([])
    await expect(harness.market.observeEnvelope(envelope)).rejects.toThrow('resident read failed')
  })
})
