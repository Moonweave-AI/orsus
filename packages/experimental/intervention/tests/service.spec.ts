import { describe, expect, it } from 'vitest'
import { InterventionError } from '../src/errors.ts'
import { NotificationId } from '../src/ids.ts'
import type { HumanContextSource } from '../src/types.ts'
import { createRig, human, middling, resident, strong } from './harness.ts'

const HOUR = 3_600_000

describe('notify decisions', () => {
  it('delivers a strong message to the inbox with its evidence and counts it against the day', async () => {
    const rig = await createRig()
    const deadline = rig.clock.now().getTime() + 5 * HOUR
    const result = await rig.service.notify({ ...strong, evidence: ['https://example.test/a', 'receipt #4'], deadline })
    expect(result).toMatchObject({ outcome: 'delivered', reason: 'positive-score', routes: ['inbox'], threshold: 0 })
    expect(result.score).toBeCloseTo(0.579, 3)
    expect(rig.posted).toHaveLength(1)
    expect(rig.posted[0]).toMatchObject({
      kind: 'alert', to: [human], from: { kind: 'agent', resident }, section: 'notify', expiresAt: deadline,
      basis: { trigger: `notify:${result.id}` },
    })
    expect(rig.posted[0]?.body).toBe('Your flight leaves an hour earlier.\n\nEvidence:\n- https://example.test/a\n- receipt #4')
    expect(rig.service.notification(result.id)).toMatchObject({ outcome: 'delivered', deliveredDay: '2026-12-07', agendaClass: 'other', deadline })
  })

  it('holds a message whose score does not exceed the threshold for the next digest', async () => {
    const rig = await createRig()
    const result = await rig.service.notify(middling)
    expect(result).toMatchObject({ outcome: 'digest', reason: 'below-threshold' })
    expect(result.digestAt).toBe(Date.parse('2026-12-07T18:00:00.000Z'))
    expect(rig.post).not.toHaveBeenCalled()
  })

  it('drops a message with too little signal, and one that expires before the digest', async () => {
    const rig = await createRig()
    const faint = await rig.service.notify({ ...middling, value: 0.2, urgency: 0.3, confidence: 0.5 })
    expect(faint).toMatchObject({ outcome: 'dropped', reason: 'low-signal' })
    const late = await rig.service.notify({ ...middling, deadline: rig.clock.now().getTime() + 2 * HOUR })
    expect(late).toMatchObject({ outcome: 'dropped', reason: 'deadline-before-digest' })
    const kept = await rig.service.notify({ ...middling, deadline: rig.clock.now().getTime() + 7 * HOUR })
    expect(kept.outcome).toBe('digest')
  })

  it('drops rather than queues a capped message that has too little signal or cannot wait for the digest', async () => {
    const rig = await createRig({ config: { hourlyInterruptions: 1, digestMinSignal: 0.8, sentCost: 0 } })
    expect((await rig.service.notify(strong)).outcome).toBe('delivered')
    expect(await rig.service.notify(strong)).toMatchObject({ outcome: 'dropped', reason: 'low-signal' })
    const patient = await createRig({ config: { hourlyInterruptions: 1, sentCost: 0 } })
    expect((await patient.service.notify(strong)).outcome).toBe('delivered')
    const deadline = patient.clock.now().getTime() + HOUR
    expect(await patient.service.notify({ ...strong, deadline })).toMatchObject({ outcome: 'dropped', reason: 'deadline-before-digest' })
  })

  it('spends the daily budget per human and restores it the next local day', async () => {
    const rig = await createRig({ config: { dailyInterruptions: 2, sentCost: 0 } })
    expect((await rig.service.notify(strong)).outcome).toBe('delivered')
    expect((await rig.service.notify(strong)).outcome).toBe('delivered')
    expect(await rig.service.notify(strong)).toMatchObject({ outcome: 'digest', reason: 'budget-exhausted' })
    expect((await rig.service.notify({ ...strong, human: 'principal-other', audience: 'member' })).outcome).toBe('delivered')
    await rig.clock.advance(24 * HOUR)
    expect((await rig.service.notify(strong)).outcome).toBe('delivered')
  })

  it('charges for interruptions already spent today', async () => {
    const rig = await createRig({ config: { sentCost: 0.25 } })
    const first = await rig.service.notify(strong)
    const second = await rig.service.notify(strong)
    expect(first.score - second.score).toBeCloseTo(0.25, 5)
  })

  it('adds the quiet-hours cost at night and lets a context source replace the windows', async () => {
    const rig = await createRig({ start: new Date('2026-12-07T23:00:00.000Z') })
    expect((await rig.service.notify(strong)).score).toBeCloseTo(0.179, 3)
    expect((await rig.service.notify({ ...strong, value: 0.6 })).outcome).toBe('digest')
    const dispose = rig.service.registerContext({ quietHours: () => [] })
    expect((await rig.service.notify({ ...strong, value: 0.6 })).outcome).toBe('delivered')
    dispose()
    dispose()
    expect((await rig.service.notify({ ...strong, value: 0.6 })).outcome).toBe('digest')
  })

  it('charges focus blocks and user-model boundaries from context sources', async () => {
    const rig = await createRig()
    const base = (await rig.service.notify(strong)).score
    rig.service.registerContext({ focusBlock: (_who, at) => ({ until: at + HOUR, label: 'deep work' }) })
    rig.service.registerContext({
      boundaries: (_who, request) => request.title === 'Flight moved'
        ? [{ reason: 'no travel news', cost: 0.1 }, { reason: 'no airline news', cost: 0.05 }] : [],
    })
    rig.service.registerContext({ boundaries: () => [{ reason: 'hold', cost: 0.05 }] })
    const charged = await rig.service.notify(strong)
    expect(base - charged.score).toBeCloseTo(0.3 + 0.2 + 0.04, 5)
  })

  it('reports a failing context source and stores nothing', async () => {
    const rig = await createRig()
    const broken: HumanContextSource = { presence: () => { throw new Error('calendar down') } }
    rig.service.registerContext(broken)
    await expect(rig.service.notify(strong)).rejects.toMatchObject({ code: 'INTERVENTION_CONTEXT_FAILED' })
    const failing: HumanContextSource = { boundaries: () => { throw new Error('model down') } }
    const other = await createRig()
    other.service.registerContext(failing)
    await expect(other.service.notify(strong)).rejects.toBeInstanceOf(InterventionError)
    expect(rig.service.notifications()).toHaveLength(0)
  })

  it('stores nothing when the inbox refuses an immediate message', async () => {
    const rig = await createRig()
    rig.post.mockRejectedValueOnce(new Error('inbox down'))
    await expect(rig.service.notify(strong)).rejects.toMatchObject({ code: 'INTERVENTION_DELIVERY_FAILED' })
    expect(rig.service.notifications()).toHaveLength(0)
  })

  it.each([
    ['an empty title', { title: '  ' }],
    ['a long title', { title: 'x'.repeat(121) }],
    ['an empty body', { body: '' }],
    ['a long body', { body: 'x'.repeat(2001) }],
    ['a value above one', { value: 1.2 }],
    ['a negative urgency', { urgency: -0.1 }],
    ['a confidence that is not a number', { confidence: Number.NaN }],
    ['too much evidence', { evidence: Array.from({ length: 9 }, () => 'link') }],
    ['an empty evidence entry', { evidence: [' '] }],
    ['a long evidence entry', { evidence: ['x'.repeat(301)] }],
    ['a deadline in the past', { deadline: 1 }],
    ['a deadline that is not a number', { deadline: Number.NaN }],
  ])('rejects %s', async (_name, patch) => {
    const rig = await createRig()
    await expect(rig.service.notify({ ...strong, ...patch })).rejects.toMatchObject({ code: 'INTERVENTION_INVALID_SIGNAL' })
  })

  it('names the class through the latest resolver that has an opinion', async () => {
    const rig = await createRig()
    expect(rig.service.classOf(resident)).toBe('other')
    const first = rig.service.registerClassResolver({ classOf: () => 'check' })
    const second = rig.service.registerClassResolver({ classOf: () => undefined })
    expect(rig.service.classOf(resident)).toBe('check')
    expect((await rig.service.notify(strong)).id).toBeDefined()
    expect(rig.service.notifications()[0]?.agendaClass).toBe('check')
    first()
    second()
    second()
    expect(rig.service.classOf(resident)).toBe('other')
  })

  it('filters stored notifications newest first', async () => {
    const rig = await createRig()
    const a = await rig.service.notify(strong)
    await rig.clock.advance(1000)
    const b = await rig.service.notify(middling)
    await rig.clock.advance(1000)
    const c = await rig.service.notify({ ...strong, resident: 'resident-2' as typeof resident, human: 'principal-2' })
    expect(rig.service.notifications().map(record => record.id)).toEqual([c.id, b.id, a.id])
    expect(rig.service.notifications({ resident, human, outcome: 'digest' }).map(record => record.id)).toEqual([b.id])
    expect(rig.service.notifications({ limit: 1 })).toHaveLength(1)
    expect(rig.service.notification(NotificationId('missing'))).toBeUndefined()
  })
})

describe('storage', () => {
  it('reads stored thresholds and notifications back through the schema', async () => {
    const rig = await createRig()
    const delivered = await rig.service.notify({ ...strong, agendaClass: 'check', evidence: ['link'], deadline: rig.clock.now().getTime() + HOUR })
    await rig.service.feedback(delivered.id, 'accept')
    const again = await rig.reopen()
    expect(again.table('notifications').get(delivered.id)).toMatchObject({ resident, human, feedback: { verdict: 'accept' } })
    expect(again.table('thresholds').get(`${resident}:check`)).toMatchObject({ accepts: 1 })
  })

  it('stops without a running timer', async () => {
    const rig = await createRig()
    await rig.service.stop()
  })
})

describe('channel routing', () => {
  const threads = { channelThreads: ['thread-a', 'thread-b'] }
  const urgent = { ...strong, urgency: 1, value: 1, confidence: 1 }

  it('sends an urgent immediate message to every channel thread when the human is away', async () => {
    const rig = await createRig({ config: threads, channel: true })
    rig.service.registerContext({ presence: () => 'away' })
    const result = await rig.service.notify(urgent)
    expect(result.routes).toEqual(['inbox', 'channel:thread-a', 'channel:thread-b'])
    expect(rig.sendToChannel).toHaveBeenCalledWith('thread-a', 'Flight moved\n\nYour flight leaves an hour earlier.')
  })

  it('stays on the inbox while the human is active, below the urgency floor, or the audience is a member', async () => {
    const rig = await createRig({ config: threads, channel: true })
    const dispose = rig.service.registerContext({ presence: () => 'active' })
    expect((await rig.service.notify(urgent)).routes).toEqual(['inbox'])
    dispose()
    expect((await rig.service.notify({ ...urgent, urgency: 0.7 })).routes).toEqual(['inbox'])
    expect((await rig.service.notify({ ...urgent, audience: 'member', human: 'someone' })).routes).toEqual(['inbox'])
    expect(rig.sendToChannel).not.toHaveBeenCalled()
  })

  it('keeps quiet hours quiet unless the urgency passes the override', async () => {
    const rig = await createRig({ config: threads, channel: true, start: new Date('2026-12-07T23:00:00.000Z') })
    expect((await rig.service.notify({ ...urgent, urgency: 0.9, value: 1, confidence: 1 })).routes).toEqual(['inbox'])
    expect((await rig.service.notify({ ...urgent, urgency: 0.96 })).routes).toHaveLength(3)
  })

  it('warns and keeps the inbox delivery when a channel refuses or fails', async () => {
    const rig = await createRig({ config: threads, channel: true })
    rig.sendToChannel.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('network'))
    const result = await rig.service.notify(urgent)
    expect(result.routes).toEqual(['inbox'])
    expect(rig.warn).toHaveBeenCalledTimes(2)
  })

  it('sends nothing to channels when no channel service is wired', async () => {
    const rig = await createRig({ config: threads })
    expect((await rig.service.notify(urgent)).routes).toEqual(['inbox'])
  })
})
