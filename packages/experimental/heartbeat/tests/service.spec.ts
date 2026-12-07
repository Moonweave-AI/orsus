import { EpisodeId, FactId, NotesSnapshotId, type MemoryBundle, type MemoryNotes } from '@moonweaveai/cantilune-experimental-memory'
import { TriggerEventId, type AgendaItem, type DutyLedgerRecord } from '@moonweaveai/cantilune-experimental-duty'
import type { ResidentThreadRecord } from '@moonweaveai/cantilune-experimental-resident'
import { TopicKey, type ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { Session, SessionId, SessionSeq } from '@moonweaveai/cantilune-session'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HeartbeatError } from '../src/errors.ts'
import { eventIdOf, heartbeatDuty } from '../src/service.ts'
import { beat, beatEvent, createRig, heartbeatDutySpec, runTurn, type FakeMemory, type Rig } from './harness.ts'

const rigs: Rig[] = []
async function rig(options: Parameters<typeof createRig>[0] = {}): Promise<Rig> {
  const created = await createRig(options)
  rigs.push(created)
  return created
}
afterEach(async () => {
  await Promise.all(rigs.splice(0).map(created => created.dispose()))
})

const item = (summary: string, kind = 'x'): AgendaItem => ({ kind, summary, ref: summary })
const emptyBundle: MemoryBundle = { facts: [], episodes: [], contradictions: [], trustFloor: 'verified', tokens: 0, omitted: 0 }
const thread = (resident: ResidentId, over: Partial<ResidentThreadRecord>): ResidentThreadRecord => ({
  residentId: resident, topicKey: TopicKey('t'), sessionId: SessionId('t'), kind: 'work', state: 'open', lastActivityAt: 0, ...over,
})
const ledgerRow = (eventId: string, usage: { at: number; tokens: number; costUsd?: number }[]): DutyLedgerRecord => ({
  id: eventId, eventId: TriggerEventId(eventId), occurredAt: 0, stageOutcomes: {},
  timings: { receivedAt: 0, completedAt: 0, durationMs: 0 },
  decision: { decision: 'dropped', reason: 'duplicate', eventId: TriggerEventId(eventId) },
  usage: usage.map(entry => ({ ...entry, sessionId: SessionId('s'), turn: 1 })), createdAt: 0,
})

describe('spec, cadence and eligibility', () => {
  it('resolves the charter section and hides residents without one', async () => {
    const r = await rig()
    const a = r.addResident('a', { heartbeat: { intervalMinutes: 15 } })
    const b = r.addResident('b')
    const c = r.addResident('c', { heartbeat: {}, state: 'archived' })
    expect(r.service.spec(a)?.intervalMinutes).toBe(15)
    expect(r.service.spec(b)).toBeUndefined()
    expect(r.service.spec(c)).toBeUndefined()
    expect(r.service.spec('nobody' as ResidentId)).toBeUndefined()
    expect(r.service.eligible()).toEqual([a])
    expect(r.service.cadence(a)).toEqual({ minutes: 15, jitterMinutes: 5 })
    expect(r.service.cadence(b)).toBeUndefined()
    expect(r.service.cadence('nobody' as ResidentId)).toBeUndefined()
  })

  it('ends the chain of an unresolvable section and warns once per charter revision', async () => {
    const r = await rig()
    const a = r.addResident('a', { heartbeat: { intervalMinutes: 3 } })
    expect(r.service.cadence(a)).toBeUndefined()
    expect(r.service.cadence(a)).toBeUndefined()
    expect(r.warn).toHaveBeenCalledTimes(1)
    expect(() => r.service.spec(a)).toThrow(HeartbeatError)
  })

  it('finds the duty that runs ticks', async () => {
    const r = await rig()
    const a = r.addResident('a', { heartbeat: {} })
    const none = r.addResident('b', { heartbeat: {}, duties: [{ ...heartbeatDutySpec, triggers: [] }] })
    expect(heartbeatDuty(r.views.get(a)!.charter)?.id).toBe(heartbeatDutySpec.id)
    expect(heartbeatDuty(r.views.get(none)!.charter)).toBeUndefined()
  })
})

describe('gate', () => {
  it('does nothing for unknown, archived or heartbeat-less residents', async () => {
    const r = await rig()
    const b = r.addResident('b')
    const c = r.addResident('c', { heartbeat: {}, state: 'archived' })
    const now = r.clock.now()
    for (const id of [b, c, 'nobody' as ResidentId]) expect(await r.service.gate(id, now)).toEqual({ run: false })
    await r.service.settled()
    expect(r.service.ticks(b)).toEqual([])
  })

  it('runs an idle resident with budget', async () => {
    const r = await rig()
    const a = r.addResident('a', { heartbeat: {} })
    expect(await r.service.gate(a, r.clock.now())).toEqual({ run: true })
  })

  it('defers outside active hours and in quiet hours with the wait until the window changes', async () => {
    const r = await rig()
    const a = r.addResident('a', { heartbeat: { activeHours: { start: '08:00', end: '22:00' } } })
    expect(await r.service.gate(a, r.clock.now())).toEqual({ run: false, retryInMinutes: 480 })
    const q = r.addResident('q', { heartbeat: { quietHours: [{ start: '00:00', end: '01:00' }] } })
    expect(await r.service.gate(q, r.clock.now())).toEqual({ run: false, retryInMinutes: 60 })
    await r.service.settled()
    expect(r.service.ticks(a)[0]).toMatchObject({ state: 'deferred', reason: 'outside-active-hours' })
    expect(r.service.ticks(q)[0]).toMatchObject({ state: 'deferred', reason: 'quiet-hours' })
  })

  it('records a misconfigured charter without a heartbeat duty and warns once', async () => {
    const r = await rig()
    const a = r.addResident('a', { heartbeat: {}, duties: [] })
    expect(await r.service.gate(a, r.clock.now())).toEqual({ run: false })
    await r.clock.advance(60_000)
    expect(await r.service.gate(a, r.clock.now())).toEqual({ run: false })
    await r.service.settled()
    expect(r.warn).toHaveBeenCalledTimes(1)
    expect(r.service.ticks(a).map(tick => tick.state)).toEqual(['misconfigured', 'misconfigured'])
  })

  it('defers while a work thread other than the heartbeat topic is open', async () => {
    const r = await rig()
    const a = r.addResident('a', { heartbeat: {} })
    r.threads.set(a, [
      thread(a, { topicKey: TopicKey('heartbeat') }),
      thread(a, { state: 'closed' }),
      thread(a, { kind: 'main' }),
    ])
    expect(await r.service.gate(a, r.clock.now())).toEqual({ run: true })
    r.threads.set(a, [thread(a, {})])
    expect(await r.service.gate(a, r.clock.now())).toEqual({ run: false })
    await r.service.settled()
    expect(r.service.ticks(a)[0]).toMatchObject({ state: 'deferred', reason: 'busy:open-work-thread' })
  })

  it('defers while a duty of another topic is queued', async () => {
    const r = await rig()
    const a = r.addResident('a', { heartbeat: {} })
    r.pending.set(a, [TopicKey('heartbeat')])
    expect(await r.service.gate(a, r.clock.now())).toEqual({ run: true })
    r.pending.set(a, [TopicKey('other')])
    expect(await r.service.gate(a, r.clock.now())).toEqual({ run: false })
    await r.service.settled()
    expect(r.service.ticks(a)[0]?.reason).toBe('busy:queued-duty')
  })

  it('defers while a registered probe reports busy and stops after the probe is removed', async () => {
    const r = await rig()
    const a = r.addResident('a', { heartbeat: {} })
    const dispose = r.service.registerBusyProbe({ name: 'takeover', isBusy: async () => true })
    expect(await r.service.gate(a, r.clock.now())).toEqual({ run: false })
    dispose()
    expect(await r.service.gate(a, r.clock.now())).toEqual({ run: true })
    await r.service.settled()
    expect(r.service.ticks(a)[0]?.reason).toBe('busy:takeover')
  })

  it('defers to the next local midnight when the idle budget is spent', async () => {
    const r = await rig()
    const a = r.addResident('a', { heartbeat: {}, budget: { dailyCostLimitUsd: 10 } })
    await r.clock.advance(3_600_000)
    r.ledgerRows.push(ledgerRow('heartbeat:a:1', [{ at: r.clock.now().getTime(), tokens: 5, costUsd: 2 }]))
    expect(await r.service.gate(a, r.clock.now())).toEqual({ run: false, retryInMinutes: 23 * 60 })
    await r.service.settled()
    expect(r.service.ticks(a)[0]?.reason).toBe('idle-budget-exhausted')
  })

  it('never runs a resident that has neither a limit nor a cap, and says why once', async () => {
    const r = await rig()
    const a = r.addResident('a', { heartbeat: {}, budget: {} })
    expect(await r.service.gate(a, r.clock.now())).toMatchObject({ run: false })
    expect(await r.service.gate(a, r.clock.now())).toMatchObject({ run: false })
    await r.service.settled()
    expect(r.warn).toHaveBeenCalledTimes(1)
    expect(r.service.ticks(a)[0]?.reason).toBe('no-idle-budget')
  })

  it('uses the plugin cap when the charter has no cost limit', async () => {
    const r = await rig({ service: { dailyIdleCapUsd: 1 } })
    const a = r.addResident('a', { heartbeat: {}, budget: {} })
    expect(await r.service.gate(a, r.clock.now())).toEqual({ run: true })
    const status = await r.service.idleBudget(a)
    expect(status).toMatchObject({ allowanceUsd: 1, bounded: true, exhausted: false, day: '2026-12-07', spentUsd: 0 })
  })
})

describe('idle budget', () => {
  it('counts only heartbeat spend of today', async () => {
    const r = await rig()
    const a = r.addResident('a', { heartbeat: { idleBudgetShare: 0.5 }, budget: { dailyCostLimitUsd: 4, dailyTokenLimit: 1000 } })
    await r.clock.advance(7_200_000)
    const at = r.clock.now().getTime()
    r.ledgerRows.push(
      ledgerRow('heartbeat:a:1', [{ at, tokens: 100, costUsd: 0.5 }, { at: at - 86_400_000, tokens: 999, costUsd: 9 }]),
      ledgerRow('chat:1', [{ at, tokens: 999, costUsd: 9 }]),
    )
    expect(await r.service.idleBudget(a)).toEqual({
      allowanceUsd: 2, allowanceTokens: 500, spentUsd: 0.5, spentTokens: 100, bounded: true, exhausted: false, day: '2026-12-07',
    })
  })

  it('is undefined without a heartbeat', async () => {
    const r = await rig()
    expect(await r.service.idleBudget('nobody' as ResidentId)).toBeUndefined()
    expect(await r.service.idleBudget(r.addResident('b'))).toBeUndefined()
  })
})

describe('agenda', () => {
  it('orders items by class, appends the daily reflect item once it is due, and cuts to the limit', async () => {
    const r = await rig({ service: { maxAgendaItems: 3 } })
    const a = r.addResident('a', { heartbeat: {} })
    const dispose = r.service.registerAgenda('learn', { name: 'l', collect: async () => [item('learn')] })
    r.service.registerAgenda('check', { name: 'c', collect: async () => [item('check1'), item('check2')] })
    r.service.registerAgenda('prepare', { name: 'p', collect: async () => [item('prepare')] })
    const items = await r.service.agenda.collect(a, r.clock.now())
    expect(items.map(entry => entry.summary)).toEqual(['check1', 'check2', 'prepare'])
    dispose()
    expect((await r.service.agenda.collect(a, r.clock.now())).map(entry => entry.summary)).toEqual(['check1', 'check2', 'prepare'])
  })

  it('offers the reflect item after the reflect time until a reflect tick is dispatched that day', async () => {
    const r = await rig()
    const a = r.addResident('a', { heartbeat: {} })
    expect(await r.service.agenda.collect(a, r.clock.now())).toEqual([])
    await r.clock.advance(21 * 3_600_000)
    const items = await r.service.agenda.collect(a, r.clock.now())
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ kind: 'daily-retrospective', ref: 'reflect:2026-12-07' })
    const first = await beat(r, a)
    expect(first.ran).toBe(true)
    await r.service.settled()
    expect(await r.service.agenda.collect(a, r.clock.now())).toEqual([])
    expect(await r.service.agenda.collect('nobody' as ResidentId, r.clock.now())).toEqual([])
  })
})

describe('compose', () => {
  it('renders checklist, agenda and memory into one text block', async () => {
    const notes: MemoryNotes = {
      id: NotesSnapshotId('n'), resident: 'a' as ResidentId, content: 'remember the cat', takenAt: new Date(0), trust: 'untrusted',
    }
    const bundle: MemoryBundle = {
      ...emptyBundle,
      facts: [{
        id: FactId('f'), statement: 'Mika likes tea', entities: [], validFrom: new Date(0), source: { session: SessionId('s'), seq: SessionSeq(1) },
        trust: 'internal', score: 1, untrustedMarker: false,
      }],
      episodes: [{
        id: EpisodeId('e'), session: SessionId('s'), fromSeq: 1, toSeq: 2, summary: 'did a thing', trust: 'verified',
        recordedAt: new Date(0), score: 1, untrustedMarker: false,
      }],
    }
    const memory: FakeMemory = {
      latestNotes: vi.fn(async () => notes), compile: vi.fn(async () => bundle), recordEpisode: vi.fn(async () => undefined),
    }
    const r = await rig({ memory })
    const a = r.addResident('a', { heartbeat: { checklist: ['Check mail'] } })
    r.service.registerAgenda('check', { name: 'c', collect: async () => [item('3 unread mails')] })
    const agenda = await r.service.agenda.collect(a, r.clock.now())
    const [block] = await r.service.compose(a, agenda, r.clock.now())
    expect(block).toMatchObject({ type: 'text' })
    const text = block?.type === 'text' ? block.text : ''
    expect(text).toContain('Check mail')
    expect(text).toContain('3 unread mails')
    expect(text).toContain('remember the cat')
    expect(text).toContain('Mika likes tea')
    expect(memory.compile).toHaveBeenCalledWith(
      expect.objectContaining({ resident: a, recordUse: false, limit: 8 }), expect.objectContaining({ tokenBudget: 1500 }),
    )
  })

  it('skips missing notes and carries on without memory when it fails', async () => {
    const memory: FakeMemory = {
      latestNotes: vi.fn(async () => undefined), compile: vi.fn(async () => { throw new Error('down') }), recordEpisode: vi.fn(async () => undefined),
    }
    const r = await rig({ memory })
    const a = r.addResident('a', { heartbeat: {} })
    const [block] = await r.service.compose(a, [item('x')], r.clock.now())
    expect(block?.type === 'text' ? block.text : '').toContain('x')
    expect(r.warn).toHaveBeenCalledTimes(1)
  })

  it('works without a memory service and rejects a resident without a heartbeat', async () => {
    const r = await rig()
    const a = r.addResident('a', { heartbeat: {} })
    expect(await r.service.compose(a, [], r.clock.now())).toHaveLength(1)
    await expect(r.service.compose(r.addResident('b'), [], r.clock.now())).rejects.toThrow(HeartbeatError)
  })
})

describe('dispatch and observe', () => {
  async function dispatched(r: Rig, resident: ResidentId, items: AgendaItem[] = [item('check')]) {
    r.service.registerAgenda('check', { name: 'c', collect: async () => items })
    const { event } = await beat(r, resident)
    return event
  }

  it('records the tick as dispatched, then as nothing-to-report when the model acknowledges silently', async () => {
    const r = await rig()
    const a = r.addResident('a', { heartbeat: {} })
    const event = await dispatched(r, a)
    await r.service.settled()
    expect(r.service.ticks(a)[0]).toMatchObject({ state: 'dispatched', reason: 'activated', sessionId: SessionId(`thread-${a}`) })
    const session = Session.create(SessionId(`thread-${a}`))
    runTurn(session, (e) => { r.service.observe(session, e) }, { eventIds: [event.id], answer: ' nothing-to-report \n', reasoning: 'thinking' })
    await r.service.settled()
    expect(r.service.ticks(a)[0]).toMatchObject({ state: 'nothing-to-report', reason: 'model-acknowledged', resolvedAt: r.clock.now().getTime() })
    const logged = session.ownEvents().filter(e => e.type === 'heartbeat/tick')
    expect(logged).toHaveLength(1)
    expect(logged[0]?.ignorable).toBe(true)
  })

  it('records a reported tick and stores the retrospective of a reflect tick as an untrusted episode', async () => {
    const memory: FakeMemory = {
      latestNotes: vi.fn(async () => undefined), compile: vi.fn(async () => emptyBundle), recordEpisode: vi.fn(async () => undefined),
    }
    const r = await rig({ memory })
    const a = r.addResident('a', { heartbeat: {} })
    await r.clock.advance(22 * 3_600_000)
    const { event } = await beat(r, a)
    const session = Session.create(SessionId(`thread-${a}`))
    runTurn(session, (e) => { r.service.observe(session, e) }, { eventIds: [event.id], answer: 'Today I did X.' })
    await r.service.settled()
    expect(r.service.ticks(a)[0]).toMatchObject({ state: 'reported', reason: 'model-reported' })
    expect(memory.recordEpisode).toHaveBeenCalledWith(expect.objectContaining({
      resident: a, summary: 'Today I did X.', trust: 'untrusted', commitments: [],
    }))
  })

  it('keeps a reported reflect tick when the episode cannot be stored', async () => {
    const memory: FakeMemory = {
      latestNotes: vi.fn(async () => undefined), compile: vi.fn(async () => emptyBundle),
      recordEpisode: vi.fn(async () => { throw new Error('full') }),
    }
    const r = await rig({ memory })
    const a = r.addResident('a', { heartbeat: {} })
    await r.clock.advance(22 * 3_600_000)
    const { event } = await beat(r, a)
    const session = Session.create(SessionId(`thread-${a}`))
    runTurn(session, (e) => { r.service.observe(session, e) }, { eventIds: [event.id], answer: 'x' })
    await r.service.settled()
    expect(r.service.ticks(a)[0]?.state).toBe('reported')
    expect(r.warn).toHaveBeenCalledTimes(1)
  })

  it('does not store a retrospective without a memory service', async () => {
    const r = await rig()
    const a = r.addResident('a', { heartbeat: {} })
    await r.clock.advance(22 * 3_600_000)
    const { event } = await beat(r, a)
    const session = Session.create(SessionId(`thread-${a}`))
    runTurn(session, (e) => { r.service.observe(session, e) }, { eventIds: [event.id], answer: 'x' })
    await r.service.settled()
    expect(r.service.ticks(a)[0]?.state).toBe('reported')
  })

  it('records an aborted turn as dropped', async () => {
    const r = await rig()
    const a = r.addResident('a', { heartbeat: {} })
    const event = await dispatched(r, a)
    const session = Session.create(SessionId(`thread-${a}`))
    runTurn(session, (e) => { r.service.observe(session, e) }, { eventIds: [event.id], reason: 'aborted' })
    await r.service.settled()
    expect(r.service.ticks(a)[0]).toMatchObject({ state: 'dropped', reason: 'turn-aborted' })
  })

  it('resolves several coalesced ticks of one turn, and a late dispatch record does not overwrite the outcome', async () => {
    const r = await rig()
    const a = r.addResident('a', { heartbeat: {} })
    const first = await dispatched(r, a)
    r.setDecision(event => ({ decision: 'coalesced', eventId: event.id, residentId: a, dutyId: heartbeatDutySpec.id, sessionId: SessionId(`thread-${a}`), topicKey: TopicKey('heartbeat') }))
    await r.clock.advance(1_800_000)
    r.threads.clear()
    const second = beatEvent(a, r.clock.now())
    const agenda = await r.service.agenda.collect(a, r.clock.now())
    await r.service.compose(a, agenda, r.clock.now())
    const session = Session.create(SessionId(`thread-${a}`))
    runTurn(session, (e) => { r.service.observe(session, e) }, { eventIds: [first.id], answer: 'nothing-to-report' })
    await r.service.dispatch({ ...second, payload: [] })
    await r.service.settled()
    expect(r.service.ticks(a).map(tick => tick.state)).toEqual(['dispatched', 'nothing-to-report'])
  })

  it('records deferred and dropped admissions and admission errors', async () => {
    const r = await rig()
    const a = r.addResident('a', { heartbeat: {} })
    r.service.registerAgenda('check', { name: 'c', collect: async () => [item('x')] })
    r.setDecision(event => ({ decision: 'deferred', eventId: event.id, residentId: a, dutyId: heartbeatDutySpec.id, until: new Date(1), reason: 'quiet-hours' }))
    await beat(r, a)
    await r.clock.advance(1_800_000)
    r.setDecision(event => ({ decision: 'dropped', eventId: event.id, reason: 'cooldown' }))
    await beat(r, a)
    await r.clock.advance(1_800_000)
    r.setDecision(() => { throw new Error('boom') })
    await beat(r, a)
    await r.service.settled()
    expect(r.service.ticks(a).map(tick => [tick.state, tick.reason])).toEqual([
      ['dropped', 'admission-error'], ['dropped', 'cooldown'], ['deferred', 'resident-quiet-hours'],
    ])
  })

  it('ignores events of other sessions and events that no plan owns', async () => {
    const r = await rig()
    const a = r.addResident('a', { heartbeat: {} })
    const session = Session.create(SessionId('other'))
    runTurn(session, (e) => { r.service.observe(session, e) }, { eventIds: ['unrelated'], answer: 'hello' })
    await r.service.dispatch({ ...beatEvent(a, r.clock.now()), payload: [] })
    await r.service.dispatch({ ...beatEvent(a, r.clock.now()), targets: [], payload: [] })
    const { targets: _targets, ...untargeted } = beatEvent(a, r.clock.now())
    await r.service.dispatch({ ...untargeted, payload: [] })
    await r.service.settled()
    expect(r.service.ticks(a)).toEqual([])
    expect(session.ownEvents().some(e => e.type === 'heartbeat/tick')).toBe(false)
  })

  it('treats a running previous tick as busy until its turn ends', async () => {
    const r = await rig()
    const a = r.addResident('a', { heartbeat: {} })
    const event = await dispatched(r, a)
    await r.clock.advance(1_800_000)
    expect(await r.service.gate(a, r.clock.now())).toEqual({ run: false })
    const session = Session.create(SessionId(`thread-${a}`))
    runTurn(session, (e) => { r.service.observe(session, e) }, { eventIds: [event.id], answer: 'nothing-to-report' })
    expect(await r.service.gate(a, r.clock.now())).toEqual({ run: true })
    await r.service.settled()
    expect(r.service.ticks(a).some(tick => tick.reason === 'busy:previous-tick-running')).toBe(true)
  })

  it('exposes the event id format of the duty source', () => {
    expect(eventIdOf('a' as ResidentId, new Date(5))).toBe('heartbeat:a:5')
  })
})

describe('recordNoop, ticks and retention', () => {
  it('stores an empty-agenda tick as nothing-to-report', async () => {
    const r = await rig()
    const a = r.addResident('a', { heartbeat: {} })
    const out = await beat(r, a)
    expect(out.ran).toBe(false)
    await r.service.settled()
    expect(r.service.ticks(a)).toEqual([expect.objectContaining({ state: 'nothing-to-report', reason: 'empty-agenda' })])
  })

  it('lists ticks newest first within the range and prunes old ones after the retention period', async () => {
    const r = await rig({ service: { retentionDays: 1 } })
    const a = r.addResident('a', { heartbeat: {} })
    for (let i = 0; i < 3; i++) {
      await beat(r, a)
      await r.clock.advance(3_600_000)
    }
    await r.service.settled()
    const all = r.service.ticks(a)
    expect(all.map(tick => tick.at)).toEqual([...all.map(tick => tick.at)].sort((x, y) => y - x))
    expect(r.service.ticks(a, { limit: 1 })).toHaveLength(1)
    expect(r.service.ticks(a, { since: new Date(all[0]!.at) })).toHaveLength(1)
    await r.clock.advance(3 * 86_400_000)
    await beat(r, a)
    await r.service.settled()
    expect(r.service.ticks(a)).toHaveLength(1)
  })

  it('reports an unwritable tick record without failing the beat', async () => {
    const r = await rig()
    const a = r.addResident('a', { heartbeat: {} })
    vi.spyOn(r.domain.table('ticks'), 'put').mockRejectedValueOnce(new Error('disk'))
    await beat(r, a)
    await r.service.settled()
    expect(r.warn).toHaveBeenCalledWith(expect.stringContaining('not written'), expect.any(Error))
  })
})

describe('open agenda-class registry', () => {
  it('registers, schedules, budgets, executes, persists, and unregisters a custom 6th agenda class cleanly', async () => {
    const r = await rig({ service: { maxAgendaItems: 2 } })
    const a = r.addResident('a', { heartbeat: {}, budget: { dailyCostLimitUsd: 10 } })

    expect(r.service.agendaClasses()).toEqual(['check', 'prepare', 'maintain', 'learn', 'reflect'])

    // Rejects malformed, empty, duplicate, and unregistered agenda classes loudly.
    for (const bad of ['', '   ', 'Audit', 'bad class', '-leading', 'trailing-', 'check']) {
      expect(() => r.service.registerAgendaClass(bad)).toThrow(HeartbeatError)
    }
    expect(() => r.service.registerAgenda('audit', { name: 'a', collect: async () => [] })).toThrow(HeartbeatError)
    expect(() => r.service.registerAgenda('Bad Class!', { name: 'a', collect: async () => [] })).toThrow(HeartbeatError)

    // Register a custom 6th class 'audit' and attach a provider.
    const disposeClass = r.service.registerAgendaClass('audit')
    expect(r.service.agendaClasses()).toEqual(['check', 'prepare', 'maintain', 'learn', 'reflect', 'audit'])
    expect(() => r.service.registerAgendaClass('audit')).toThrow(HeartbeatError)

    r.service.registerAgenda('check', { name: 'c', collect: async () => [item('urgent check')] })
    r.service.registerAgenda('audit', {
      name: 'auditor',
      collect: async () => [item('audit ledger drift', 'audit-check'), item('audit second item', 'audit-check')],
    })

    // Priority ordering and maxAgendaItems budgeting apply to the custom class.
    const collected = await r.service.agenda.collect(a, r.clock.now())
    expect(collected.map(entry => entry.summary)).toEqual(['urgent check', 'audit ledger drift'])

    // Execute a full tick through beat + turn completion and verify rendered context, SQLite persistence, and Session events.
    const session = Session.create(SessionId('audit-session'))
    r.setDecision(event => ({ decision: 'activated', residentId: a, sessionId: session.id, eventId: event.id, dutyId: heartbeatDutySpec.id, topicKey: TopicKey('heartbeat') }))
    const ran = await beat(r, a)
    expect(ran.ran).toBe(true)
    const deliveredEvent = r.delivered.at(-1)
    const block = deliveredEvent?.payload[0]
    const text = block?.type === 'text' ? block.text : ''
    expect(text).toContain('check:')
    expect(text).toContain('audit:')
    expect(text).toContain('audit ledger drift')
    expect(text.indexOf('check:')).toBeLessThan(text.indexOf('audit:'))

    runTurn(session, (event) => { r.service.observe(session, event) }, {
      eventIds: [ran.event.id],
      answer: 'Audit completed with 1 finding.',
    })
    await r.service.settled()

    const latestTick = r.service.ticks(a)[0]
    expect(latestTick).toMatchObject({
      state: 'reported',
      agenda: { check: 1, prepare: 0, maintain: 0, learn: 0, reflect: 0, audit: 1 },
    })
    const sessionTickEvent = session.ownEvents().find(entry => entry.type === 'heartbeat/tick')
    expect(sessionTickEvent?.data).toMatchObject({
      outcome: 'reported',
      agenda: { check: 1, audit: 1 },
    })

    // Idle budget exhaustion still gates ticks carrying custom agenda classes.
    await r.clock.advance(3_600_000)
    r.ledgerRows.push(ledgerRow('heartbeat:a:budget', [{ at: r.clock.now().getTime(), tokens: 10, costUsd: 2 }]))
    expect(await r.service.gate(a, r.clock.now())).toMatchObject({ run: false })

    // Disposing the custom class removes it cleanly (idempotently) and stops scheduling its items.
    disposeClass()
    disposeClass()
    expect(r.service.agendaClasses()).toEqual(['check', 'prepare', 'maintain', 'learn', 'reflect'])
    const afterDispose = await r.service.agenda.collect(a, r.clock.now())
    expect(afterDispose.map(entry => entry.summary)).toEqual(['urgent check'])
    expect(() => r.service.registerAgenda('audit', { name: 'late', collect: async () => [] })).toThrow(HeartbeatError)
  })
})
