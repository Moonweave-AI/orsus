import { afterEach, describe, expect, it, vi } from 'vitest'
import { DutyId, ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { SessionId } from '@moonweaveai/orsus-session'
import { foldAgentWork, judgeAgentWork, type AgentLog, type AgentWorkState } from '../src/follow.ts'
import type { AutomationAction } from '../src/index.ts'
import { ada, bootEngine, contexts, createRule, FakeSpace, MINUTE, SCOPE, START, type EngineHarness } from './harness.ts'

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

const ask: AutomationAction = {
  kind: 'ask-resident', resident: ResidentId('scout'), instruction: 'Five headlines', autonomyCap: 4, budgetCap: 100, page: 'News',
}

/** An agent Session whose log the test writes, event by event. */
function scripted() {
  let works: AgentWorkState = []
  const log: { working: boolean; written: boolean } = { working: false, written: false }
  const say = (type: string, data: unknown, time = START.getTime() + MINUTE) => {
    works = foldAgentWork(works, { type, time, data })
  }
  const read = (): AgentLog => ({ working: log.working, works })
  return {
    log, say, read,
    take(trigger: string) {
      log.working = true
      say('turn/start', {})
      say('user/message', { source: { kind: 'duty-trigger', eventId: trigger } })
    },
    end(reason: unknown = { kind: 'completed' }) {
      log.working = false
      say('turn/end', { reason })
    },
  }
}

async function started(): Promise<{ h: EngineHarness; agent: ReturnType<typeof scripted> }> {
  const agent = scripted()
  const space = Object.assign(new FakeSpace(), { pageChanged: () => agent.log.written })
  const h = await bootEngine({ agentLog: () => agent.read(), space })
  await createRule(h, { trigger: { kind: 'schedule', everyMinutes: 1 }, actions: [ask], name: 'News' })
  h.engine.arm()
  await h.clock.advance(MINUTE)
  await settle(h)
  return { h, agent }
}

/** Let tracked work finish. */
async function settle(h: EngineHarness): Promise<void> {
  h.engine.observe('session')
  for (let turn = 0; turn < 50; turn += 1) await new Promise(resolve => setImmediate(resolve))
}

function only(h: EngineHarness) {
  const run = h.engine.runs().at(-1)
  if (run === undefined) throw new Error('no run')
  return run
}

const trigger = (h: EngineHarness): string => `${only(h).ruleId}:${only(h).eventId}:0`

describe('a run follows the turn of its agent', () => {
  it('is running after delivery and done only once the turn ends with the page written', async () => {
    const { h, agent } = await started()
    expect(only(h)).toMatchObject({ outcome: 'running', receipts: [{ status: 'delivered' }] })
    expect(only(h).finishedAt).toBeUndefined()
    agent.take(trigger(h))
    await settle(h)
    expect(only(h).outcome).toBe('running')
    agent.log.written = true
    agent.end()
    await settle(h)
    expect(only(h)).toMatchObject({ outcome: 'succeeded', receipts: [{ status: 'done' }] })
    expect(only(h).finishedAt).toBeDefined()
  })

  it.each([
    [{ kind: 'completed' }, 'page-not-written'],
    [{ kind: 'error', error: { message: 'no quota' } }, 'model-error: no quota'],
    [{ kind: 'step-cap' }, 'step-cap'],
  ])('fails with a reason when the turn ends as %o', async (reason, detail) => {
    const { h, agent } = await started()
    agent.take(trigger(h))
    agent.end(reason)
    await settle(h)
    expect(only(h)).toMatchObject({ outcome: 'failed', receipts: [{ status: 'failed', detail }] })
  })

  it('is done with nothing new only when the agent reported it in a call that succeeded', async () => {
    const report = (agent: ReturnType<typeof scripted>, isError: boolean) => {
      agent.say('tool/call', { callId: 'c1', name: 'automation_nothing_new', arguments: '{"reason":"The feed has the same five items."}' })
      agent.say('tool/result', { message: { toolCallId: 'c1', isError } })
    }
    const refused = await started()
    refused.agent.take(trigger(refused.h))
    report(refused.agent, true)
    refused.agent.end()
    await settle(refused.h)
    expect(only(refused.h)).toMatchObject({ outcome: 'failed', receipts: [{ detail: 'page-not-written' }] })

    const reported = await started()
    reported.agent.take(trigger(reported.h))
    report(reported.agent, false)
    reported.agent.end()
    await settle(reported.h)
    expect(only(reported.h)).toMatchObject({
      outcome: 'succeeded', receipts: [{ status: 'done', detail: 'nothing-new: The feed has the same five items.' }],
    })
  })

  it.each([
    [{ added: 0, skipped: 2 }, 'succeeded', 'already-there'],
    [{ added: 0, skipped: 0 }, 'failed', 'page-not-written'],
  ])('judges a run that appended %o to its page', async (value, outcome, detail) => {
    const { h, agent } = await started()
    agent.take(trigger(h))
    agent.say('tool/call', { callId: 'c1', name: 'workspace_act', arguments: '{"action":"appendDocSources","input":{}}' })
    agent.say('tool/result', { message: { toolCallId: 'c1', content: [{ type: 'text', text: JSON.stringify({ ok: true, value }) }] } })
    agent.end()
    await settle(h)
    expect(only(h)).toMatchObject({ outcome, receipts: [{ detail }] })
  })

  it('waits for the person, skips the next scheduled run, and resumes after the approval', async () => {
    const { h, agent } = await started()
    const first = only(h)
    agent.take(trigger(h))
    agent.say('approval/asked', { id: 'a1' })
    await settle(h)
    expect(only(h)).toMatchObject({ outcome: 'pending-approval', receipts: [{ status: 'pending-approval' }] })
    await h.clock.advance(MINUTE)
    await settle(h)
    expect(h.engine.runs()).toHaveLength(2)
    expect(h.engine.runs()[0]).toMatchObject({ outcome: 'skipped', reason: 'waiting-for-you' })
    expect(h.duties.events).toHaveLength(1)
    agent.log.written = true
    agent.say('approval/decided', { id: 'a1' })
    agent.end()
    await settle(h)
    expect(h.engine.runs().find(run => run.id === first.id)).toMatchObject({ outcome: 'succeeded' })
  })

  it('links the Inbox request that holds a step, and fails the run when the person declines it', async () => {
    const { h, agent } = await started()
    agent.take(trigger(h))
    const item = await h.inbox.service.post({
      kind: 'approval', to: [ada], from: { kind: 'human', principal: ada }, title: 'Approve', body: 'x',
    })
    h.inbox.items.set(item.id, {
      // The fake stamps every item with the start of the test; this request arises during the run.
      ...item, createdAt: START.getTime() + MINUTE, toolCall: { sessionId: SessionId('session'), toolName: 'write' },
    })
    h.inbox.service.list = () => ({ items: [...h.inbox.items.values()].filter(entry => entry.state === 'open'), total: 1 })
    agent.end()
    await settle(h)
    expect(only(h)).toMatchObject({ outcome: 'pending-approval', receipts: [{ inboxItem: item.id }] })
    h.inbox.settle(item.id, 'rejected')
    await settle(h)
    expect(only(h)).toMatchObject({ outcome: 'failed', receipts: [{ detail: 'declined' }] })
  })

  it('records a run interrupted by a restart as failed', async () => {
    const { h, agent } = await started()
    expect(h.engine.stats(only(h).ruleId).lastRun?.outcome).toBe('running')
    await h.engine.recover()
    expect(only(h)).toMatchObject({ outcome: 'failed', receipts: [{ status: 'failed', detail: 'interrupted' }] })
    expect(h.engine.stats(only(h).ruleId).lastRun?.outcome).toBe('failed')

    await h.clock.advance(MINUTE)
    await settle(h)
    const second = h.engine.runs()[0]!
    agent.take(`${second.ruleId}:${second.eventId}:0`)
    agent.say('approval/asked', { id: 'live-only-ask' })
    await settle(h)
    expect(h.engine.runs()[0]).toMatchObject({ outcome: 'pending-approval', receipts: [{ status: 'pending-approval' }] })
    await h.engine.recover()
    expect(h.engine.runs()[0]).toMatchObject({ outcome: 'failed', receipts: [{ status: 'failed', detail: 'interrupted' }] })
    expect(h.engine.stats(second.ruleId).lastRun?.outcome).toBe('failed')
  })
})

it('stores a dispatched run later when the write of its result fails', async () => {
  const h = await bootEngine({ space: new FakeSpace() })
  await createRule(h, { trigger: { kind: 'schedule', everyMinutes: 1 }, actions: [ask], name: 'News' })
  h.engine.arm()
  const write = h.runDomain.transaction.bind(h.runDomain)
  let writes = 0
  vi.spyOn(h.runDomain, 'transaction').mockImplementation((run) => {
    writes += 1
    return writes === 2 ? Promise.reject(new Error('disk full')) : write(run)
  })
  await h.clock.advance(MINUTE)
  await settle(h)
  expect(only(h).receipts).toEqual([])
  expect(h.reported.map(error => (error as Error).message)).toContain('disk full')
  await h.clock.advance(MINUTE / 2)
  await settle(h)
  expect(only(h).receipts).toMatchObject([{ status: 'delivered' }])
})

it('says what holds a rule and pauses it at the daily limit', async () => {
  const h = await bootEngine()
  h.duties.service.automationUseToday = () => ({ used: 3, limit: 3 })
  h.duties.decide = event => ({ decision: 'dropped', eventId: event.id, reason: 'daily-cap' })
  const rule = await createRule(h, {
    trigger: { kind: 'schedule', everyMinutes: 1 }, actions: [{ ...ask, permission: 'ask' }], scopePage: SCOPE,
  })
  expect(h.engine.get(rule.id)).toMatchObject({ holds: 'rule', today: { used: 3, limit: 3 } })
  h.engine.arm()
  await h.clock.advance(MINUTE)
  await settle(h)
  expect(h.engine.get(rule.id)).toMatchObject({ enabled: false, unavailable: 'daily-limit' })
})

it('keeps a run held for quiet hours open, then follows it once the request arrives', async () => {
  const agent = scripted()
  const space = Object.assign(new FakeSpace(), { pageChanged: () => agent.log.written })
  const h = await bootEngine({ agentLog: () => agent.read(), space })
  h.duties.decide = event => ({ decision: 'deferred', eventId: event.id, residentId: ResidentId('res-1'), dutyId: DutyId('automations'), until: new Date(START.getTime() + 60 * MINUTE), reason: 'quiet-hours' })
  await createRule(h, { trigger: { kind: 'schedule', everyMinutes: 1 }, actions: [ask], name: 'News' })
  h.engine.arm()
  await h.clock.advance(MINUTE)
  await settle(h)
  const first = only(h)
  expect(first).toMatchObject({ outcome: 'running', receipts: [{ status: 'deferred', detail: 'quiet-hours' }] })
  agent.take(trigger(h))
  h.engine.delivered('session', trigger(h))
  await settle(h)
  agent.log.written = true
  agent.end()
  await settle(h)
  expect(h.engine.runs().find(run => run.id === first.id)).toMatchObject({ outcome: 'succeeded', receipts: [{ status: 'done' }] })
})

it('calls a run whose question a restart cut off interrupted, not expired', () => {
  const judge = (end: string) => judgeAgentWork({
    log: { working: false, works: [{ trigger: 't', open: false, asks: [], resumedAt: 0, end: { kind: end } }] },
    trigger: 't', held: { id: 'i', state: 'expired' }, now: 10, startedAt: 0, graceMs: 1, resultMissing: () => false,
  })
  expect(judge('interrupted')).toEqual({ state: 'failed', detail: 'interrupted' })
  expect(judge('completed')).toEqual({ state: 'failed', detail: 'request-expired' })
})

it.each([
  ['automation-token-limit', 'token-limit'],
  ['automation-refusals', 'refused-repeatedly'],
  ['anything else', 'stopped'],
])('says why a guard ended the run, for the cause "%s"', (cause, detail) => {
  const state = [
    { type: 'user/message', time: 0, data: { source: { kind: 'duty-trigger', eventId: 't' } } },
    { type: 'turn/end', time: 1, data: { reason: { kind: 'aborted', reason: { kind: 'hook', reason: cause } } } },
  ].reduce<AgentWorkState>(foldAgentWork, [])
  expect(judgeAgentWork({
    log: { working: false, works: state }, trigger: 't', now: 10, startedAt: 0, graceMs: 1, resultMissing: () => false,
  })).toEqual({ state: 'failed', detail })
})
