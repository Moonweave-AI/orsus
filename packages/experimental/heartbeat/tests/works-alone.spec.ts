/** One complete cycle of an agent that works on its own: time, look, act or ask, stored result, no repeat. */
import { TopicKey } from '@moonweaveai/orsus-experimental-resident'
import { SessionId } from '@moonweaveai/orsus-session'
import type { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { lookTitle } from '../src/context.ts'
import { HeartbeatServiceImpl } from '../src/service.ts'
import { beat, createRig, defaultOptions, heartbeatDutySpec, runTurn, threadSession, type Rig } from './harness.ts'

const rigs: Rig[] = []
afterEach(async () => {
  await Promise.all(rigs.splice(0).map(created => created.dispose()))
})

async function setup() {
  const onNeedsPerson = vi.fn<(resident: ResidentId, text: string, session: string) => Promise<void>>(async () => {})
  const onWorkSession = vi.fn()
  const r = await createRig({ service: { onNeedsPerson, onWorkSession } })
  rigs.push(r)
  const id = r.addResident('a', {
    heartbeat: { checklist: ['Watch tasks that are nearly due'], activeHours: { start: '00:00', end: '01:00' } },
    duties: [{ ...heartbeatDutySpec, id: 'works-alone' as typeof heartbeatDutySpec.id }],
  })
  const { session } = threadSession(`thread-${id}`)
  const answer = async (text: string, eventId: string): Promise<void> => {
    runTurn(session, (event) => { r.service.observe(session, event) }, { eventIds: [eventId], answer: text })
    await r.service.settled()
  }
  return { r, id, answer, onNeedsPerson, onWorkSession }
}

describe('works on its own', () => {
  it('names the work session after the agent, in the language of its words', () => {
    expect(lookTitle('Scout', ['Watch due tasks'])).toBe('Scout · works on its own')
    expect(lookTitle('Scout', ['盯着快到期的任务'])).toBe('Scout · 自己做事')
  })

  it('looks at what the person wrote, asks once, and does not repeat it', async () => {
    const { r, id, answer, onNeedsPerson, onWorkSession } = await setup()
    const first = await beat(r, id)
    expect(first.ran).toBe(true)
    expect(JSON.stringify(r.delivered[0]?.payload)).toContain('Watch tasks that are nearly due')
    expect(JSON.stringify(r.delivered[0]?.payload)).toContain('Scheduled look, ')
    expect(JSON.stringify(r.delivered[0]?.payload)).not.toContain('[HEARTBEAT')
    await answer('NEEDS YOU: The report is due today.', first.event.id)
    expect(r.service.ticks(id)[0]).toMatchObject({ state: 'reported', summary: 'The report is due today.', needsPerson: true })
    expect(onNeedsPerson).toHaveBeenCalledExactlyOnceWith(id, 'The report is due today.', SessionId(`thread-${id}`))
    expect(onWorkSession).toHaveBeenCalledWith(id, expect.anything())

    await r.clock.advance(60_000)
    const second = await beat(r, id)
    expect(JSON.stringify(r.delivered[1]?.payload)).toContain('Already reported')
    await answer('NEEDS YOU: the report is due today.', second.event.id)
    expect(r.service.ticks(id)[0]).toMatchObject({ state: 'nothing-to-report', reason: 'already-reported' })
    expect(onNeedsPerson).toHaveBeenCalledTimes(1)
  })

  it('keeps to working hours, but looks when a person asks it to', async () => {
    const { r, id } = await setup()
    await r.clock.advance(2 * 3_600_000)
    expect((await r.service.gate(id, r.clock.now())).run).toBe(false)
    expect(await r.service.runNow(id, { respectWindows: true })).toEqual({ started: false, reason: 'not-now' })
    expect(await r.service.runNow(id)).toEqual({ started: true, sessionId: SessionId(`thread-${id}`) })
  })

  it('reports the daily limit that duty admission enforces', async () => {
    const { r, id } = await setup()
    r.setDecision(event => ({ decision: 'dropped', eventId: event.id, reason: 'daily-cap' }))
    expect(await r.service.runNow(id)).toEqual({ started: false, reason: 'daily-cap' })
  })

  it('is not kept waiting by an open thread that is idle', async () => {
    const { r, id } = await setup()
    r.views.set(id, { ...r.views.get(id)!, charter: { ...r.views.get(id)!.charter, heartbeat: { checklist: ['x'] } } })
    r.threads.set(id, [{
      residentId: id, topicKey: TopicKey('chat:x'), sessionId: SessionId('idle'), kind: 'work', state: 'open', lastActivityAt: 0,
    }])
    const idle = new HeartbeatServiceImpl({
      clock: r.clock,
      residents: { get: resident => r.views.get(resident), list: () => [...r.views.values()],
        threads: resident => r.threads.get(resident) ?? [] },
      duties: r.duties, memory: undefined, domain: r.domain, logger: { warn: r.warn }, isWorking: () => false,
    }, defaultOptions)
    expect((await idle.gate(id, r.clock.now())).run).toBe(true)
    expect((await r.service.gate(id, r.clock.now())).run).toBe(false)
  })

  it('does not ask again what a person closed unanswered, and still asks something new', async () => {
    const declined = new Set<string>()
    const onNeedsPerson = vi.fn<(resident: ResidentId, text: string, session: string) => Promise<void>>(async () => {})
    const r = await createRig({ service: { onNeedsPerson, isDeclined: (_resident, text) => declined.has(text) } })
    rigs.push(r)
    const id = r.addResident('a', {
      heartbeat: { checklist: ['Watch tasks'] }, duties: [{ ...heartbeatDutySpec, id: 'works-alone' as typeof heartbeatDutySpec.id }],
    })
    const { session } = threadSession(`thread-${id}`)
    const look = async (text: string): Promise<void> => {
      const { event } = await beat(r, id)
      runTurn(session, (seen) => { r.service.observe(session, seen) }, { eventIds: [event.id], answer: text })
      await r.service.settled()
      await r.clock.advance(60_000)
    }
    await look('NEEDS YOU: Send the report?')
    declined.add('Send the report?')
    await look('Two tasks are due.')
    await look('NEEDS YOU: Send the report?')
    expect(r.service.ticks(id)[0]).toMatchObject({ state: 'nothing-to-report', reason: 'already-reported' })
    expect(onNeedsPerson).toHaveBeenCalledTimes(1)
    await look('NEEDS YOU: Renew the certificate?')
    expect(onNeedsPerson).toHaveBeenCalledTimes(2)
  })

  it('takes no beats once switched off', async () => {
    const { r } = await setup()
    const off = r.addResident('off', { heartbeat: {}, duties: [{ ...heartbeatDutySpec, id: 'works-alone' as typeof heartbeatDutySpec.id, triggers: [] }] })
    expect(r.service.eligible()).not.toContain(off)
    expect(await r.service.runNow(off)).toEqual({ started: false, reason: 'off' })
  })

  it('repairs a dispatched tick interrupted by a restart', async () => {
    const { r, id } = await setup()
    await beat(r, id)
    await r.service.settled()
    expect(r.service.ticks(id)[0]).toMatchObject({ state: 'dispatched' })
    await r.service.recover()
    expect(r.service.ticks(id)[0]).toMatchObject({ state: 'dropped', reason: 'interrupted', resolvedAt: expect.any(Number) as number })
  })
})
