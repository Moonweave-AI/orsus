/** Triggered work, such as an automation run, under the permission a person chose for it, and its token limit. */

import { describe, expect, it, vi } from 'vitest'
import { AUTONOMY_VECTORS } from '@moonweaveai/orsus-experimental-resident'
import { DutyId } from '@moonweaveai/orsus-experimental-resident/types'
import { createMessage, createUserMessage } from '@moonweaveai/orsus-llm'
import { SessionId } from '@moonweaveai/orsus-session'
import type { AutonomyServiceImpl } from '../src/service.ts'
import type { Host } from './harness.ts'
import { agentOf, boot, charter, textOf } from './harness.ts'

/** A resident's automation run: limits applied, turn open, and the trigger message in the log. */
async function automation(permission: 'ask' | 'auto' | 'full', budgetCap: number) {
  const host: Host = await boot({}, ['web_search'], 'native', async (ctx) => {
    ctx.provide('permissionPresets' as never, { current: () => undefined, set: () => {} } as never)
  })
  for (const name of ['web_search', 'read']) host.ctx.tools.attestEffect(host.ctx.tools.get(name)!, { plugin: '@test/web', effect: 'read' })
  const agent = agentOf('automation-run', host.ctx)
  // The agent's own levels allow nothing; the rule's permission is what the person chose.
  host.bind(agent, charter({ ...AUTONOMY_VECTORS.ask, 'read': 0, 'write-domain': 0 }))
  const service = host.service as AutonomyServiceImpl
  service.applyTriggerLimits(agent.session, {
    dutyId: DutyId('automations'), dutyAutonomy: 4, autonomyCap: 4, budgetCap, permission,
  })
  service.observeSessionEvent(agent.session, agent.session.append('turn/start', { turn: 1 }))
  agent.session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'Collect the news.' }],
    source: { kind: 'duty-trigger', dutyId: 'automations', permission, tokenLimit: budgetCap } as never,
  }), { surfaceOp: 'append' })
  const spend = (usage: { inputTokens: number; outputTokens: number; totalTokens?: number; cacheReadTokens?: number }) => {
    agent.session.append('step/start', { turn: 1, step: 1 })
    service.observeSessionEvent(agent.session, agent.session.append('assistant/message', {
      turn: 1, step: 1, message: createMessage({ role: 'assistant', content: [], source: { kind: 'model', provider: 'mock', model: 'mock' } }),
      stream: [], usage,
    }, { surfaceOp: 'append' }))
  }
  return { host, agent, service, spend }
}

describe('the permission of an automation run', () => {
  it.each(['ask', 'auto', 'full'] as const)('reads and searches under "%s", whatever the agent\'s own levels say', async (permission) => {
    const run = await automation(permission, 1_000_000)
    for (const name of ['web_search', 'read']) {
      const result = await run.host.run(run.agent, name, { query: 'news', file_path: 'a.md' })
      expect(textOf(result), name).toBe(`ran:${name}`)
    }
  })

  it('reads the permission from the Session log, as a Host that started again does', async () => {
    const run = await automation('full', 1_000_000)
    run.service.disposeSession(run.agent.session)
    run.service.observeSessionEvent(run.agent.session, run.agent.session.append('turn/start', { turn: 2 }))
    expect(textOf(await run.host.run(run.agent, 'read', { file_path: 'a.md' }))).toBe('ran:read')
    expect(textOf(await run.host.run(run.agent, 'bash', { command: 'npm install left-pad' }))).toBe('ran:bash')
  })

  it('tells listeners that the change it writes is a rule\'s and not a person\'s', async () => {
    const seen: boolean[] = []
    const host: Host = await boot({}, [], 'native', async (ctx) => {
      ctx.provide('permissionPresets' as never, {
        current: () => undefined,
        set: (session: never) => { seen.push((host.service as AutonomyServiceImpl).appliesPermission(session)) },
      } as never)
    })
    const service = host.service as AutonomyServiceImpl
    const agent = agentOf('automation-run', host.ctx)
    service.applyTriggerLimits(agent.session, {
      dutyId: DutyId('automations'), dutyAutonomy: 4, autonomyCap: 4, budgetCap: 100, permission: 'full',
    })
    expect(seen).toEqual([true])
    expect(service.appliesPermission(agent.session)).toBe(false)
  })

  it('does not count text read again from the cache, and says so when the token limit is used up', async () => {
    const run = await automation('full', 100)
    run.spend({ inputTokens: 90_000, outputTokens: 10, totalTokens: 90_010, cacheReadTokens: 89_990 })
    expect((await run.host.run(run.agent, 'web_search', { query: 'news' })).isError).toBe(false)
    run.spend({ inputTokens: 100, outputTokens: 10 })
    const refused = await run.host.run(run.agent, 'web_search', { query: 'news' })
    expect(refused.error?.info?.code).toBe('AUTONOMY_BUDGET')
    expect(textOf(refused)).toContain('used its limit of 100 tokens')
    expect(textOf(refused)).not.toMatch(/not allowed/iu)
  })

  it('keeps the token limit for every later turn of the run, also after a restart, until other work starts', async () => {
    const run = await automation('full', 100)
    const agent = run.agent
    run.spend({ inputTokens: 90, outputTokens: 20 })
    run.service.observeSessionEvent(agent.session, agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } }))
    run.service.observeSessionEvent(agent.session, agent.session.append('turn/start', { turn: 2 }))
    const later = await run.host.run(agent, 'web_search', { query: 'news' })
    expect(later.error?.info?.code).toBe('AUTONOMY_BUDGET')
    run.service.disposeSession(agent.session)
    expect((await run.host.run(agent, 'web_search', { query: 'news' })).error?.info?.code).toBe('AUTONOMY_BUDGET')
    agent.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Thanks. Search once more.' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    expect(run.service.spentBudgetOf(agent.session)).toBeUndefined()
  })

  it('counts the tokens of its subagents, and ends them with the run', async () => {
    const run = await automation('full', 100)
    const helper = (id: string, origin: 'subagent' | undefined) => {
      const session = run.host.ctx.sessions.create(SessionId(id), {
        meta: { parentSession: run.agent.session.id, ...(origin === undefined ? {} : { origin }) },
      })
      // The Host itself passes the events of a stored Session on.
      session.append('turn/start', { turn: 1 })
      session.append('step/start', { turn: 1, step: 1 })
      session.append('assistant/message', {
        turn: 1, step: 1, message: createMessage({ role: 'assistant', content: [], source: { kind: 'model', provider: 'mock', model: 'mock' } }),
        stream: [], usage: { inputTokens: 90, outputTokens: 5 },
      }, { surfaceOp: 'append' })
      return session
    }
    // A conversation that a person branched off spends nothing of the run.
    const branch = helper('branch', undefined)
    expect(run.service.spentBudgetOf(run.agent.session)).toBeUndefined()
    const first = helper('helper-1', 'subagent')
    expect(run.service.spentBudgetOf(first)).toBeUndefined()
    run.spend({ inputTokens: 5, outputTokens: 0 })
    expect(run.service.spentBudgetOf(run.agent.session)).toBe(100)
    expect(run.service.spentBudgetOf(first)).toBe(100)
    expect(run.service.spentBudgetOf(branch)).toBeUndefined()
  })

  it.each([
    ['its token limit', 0, 'automation-token-limit'],
    ['another rule', 1_000_000, 'automation-refusals'],
  ])('ends a run after five calls in a row that %s refuses', async (_case, budgetCap, cause) => {
    const run = await automation('full', budgetCap)
    const cancel = vi.fn()
    Object.assign(run.agent, { cancel })
    run.host.service.declare('bash', 'payment')
    const refused = () => run.host.run(run.agent, 'bash', { command: 'pay' })
    for (let at = 0; at < 4; at += 1) expect((await refused()).isError).toBe(true)
    expect(cancel).not.toHaveBeenCalled()
    expect((await refused()).isError).toBe(true)
    expect(cancel).toHaveBeenCalledExactlyOnceWith({ kind: 'hook', reason: cause }, { keepInbox: true })
  })

  it('counts refusals in a row only, so one call that runs starts over', async () => {
    const run = await automation('full', 1_000_000)
    const cancel = vi.fn()
    Object.assign(run.agent, { cancel })
    run.host.service.declare('bash', 'payment')
    for (let at = 0; at < 8; at += 1) {
      await run.host.run(run.agent, at === 4 ? 'read' : 'bash', { command: 'pay', file_path: 'a.md' })
    }
    expect(cancel).not.toHaveBeenCalled()
  })
})
