import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { ToolDefinition } from '@moonweaveai/orsus-tools'
import { registerAutomationTools, type AutomationCaller } from '../src/index.ts'
import { ada, bootEngine, contexts, createRule, ruleInput, SCOPE, type EngineHarness } from './harness.ts'

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

const notify = [{ kind: 'notify', to: ['bob'], text: 'hi' }]
const outside = [{ kind: 'http', method: 'POST', url: 'https://bot.example/send' }]

async function tools(caller: AutomationCaller | undefined, shared?: EngineHarness) {
  const h: EngineHarness = shared ?? await bootEngine()
  const context = new Context()
  contexts.push(context)
  const registered = new Map<string, ToolDefinition>()
  context.provide('tools', {
    register: (tool: ToolDefinition) => {
      registered.set(tool.name, tool)
      return () => {}
    },
    attestEffect: () => () => {},
  } as never)
  registerAutomationTools(context, h.engine, () => caller)
  const run = async (name: string, args: Record<string, unknown>) => {
    const exec = { agent: {} as Agent, callId: 'c', signal: new AbortController().signal } as never
    const result = await registered.get(name)!.execute(args, exec)
    return result as { [key: string]: unknown }
  }
  return { h, run, registered }
}

const window: AutomationCaller = { member: ada, spaceId: SCOPE, sessionId: 's-1' }

describe('automation tools', () => {
  it('saves an internal rule off, with its origin, and lists it for its window', async () => {
    const t = await tools(window)
    const made = await t.run('automation_create', { name: 'Greet', trigger: { kind: 'record.created' }, actions: notify })
    expect(made['next']).toContain('review and turn on')
    expect(made).toMatchObject({ running: false, rule: '"Greet": when \'record.created\' happens, notify bob.' })
    const id = String(made['id'])
    expect(t.h.engine.list(undefined, { sessionId: 's-1' }).map(rule => [rule.id, rule.origin])).toEqual([[id, { kind: 'native', sessionId: 's-1' }]])
    expect(t.h.engine.list(undefined, { sessionId: 'other' })).toEqual([])
    expect(await t.run('automation_list', {})).toMatchObject({ automations: [{ id, on: false, runsLast30Days: 0 }] })
  })

  it('publishes saved Session drafts and moves a changed trigger between lists before the first run', async () => {
    const t = await tools({ ...window, residentId: 'analyst' })
    expect(await t.run('automation_list', {})).toEqual({ residentId: 'analyst', automations: [] })
    const changes: object[] = []
    const stop = t.h.engine.onDraftChange(change => changes.push(change))
    const made = await t.run('automation_create', { name: 'Greet', trigger: { kind: 'record.created' }, actions: notify })
    const id = String(made['id'])
    await t.run('automation_update', { id, operation: 'change', trigger: { kind: 'schedule', everyMinutes: 1 } })
    await t.run('automation_update', { id, operation: 'delete' })
    stop()
    await t.run('automation_create', { name: 'Other', trigger: { kind: 'record.created' }, actions: notify })
    expect(changes).toEqual([
      { spaceId: SCOPE, id, revision: 1, schedule: false, removed: false },
      { spaceId: SCOPE, id, revision: 1, schedule: false, removed: true },
      { spaceId: SCOPE, id, revision: 2, schedule: true, removed: false },
      { spaceId: SCOPE, id, revision: 2, schedule: true, removed: true },
    ])
  })

  it('requires the member to activate even an internal rule and preserves the running revision', async () => {
    const t = await tools(window)
    const agent = { principal: ada, byAgent: true }
    await expect(t.h.engine.create(ruleInput({ enabled: true }), agent)).rejects.toThrow(/review and turn on/)
    const rule = await createRule(t.h, { enabled: false })
    const id = rule.id
    const change = { id, operation: 'change', name: 'Revised' }
    await expect(t.h.engine.update(id, { enabled: true }, agent)).rejects.toThrow(/review and turn on/)
    await expect(t.run('automation_update', { id, operation: 'enable' })).rejects.toThrow(/review and turn on/)
    await expect(t.run('automation_update', { id, operation: 'run' })).rejects.toThrow(/switched off/)
    expect(await t.run('automation_update', change)).toMatchObject({ running: false })
    const on = await t.h.engine.update(id, { enabled: true }, { principal: ada })
    for (const operation of ['change', 'disable', 'delete']) {
      await expect(t.run('automation_update', { id, operation, name: 'Unexpected' })).rejects.toThrow(/turn off/)
    }
    await expect(t.h.engine.update(id, { enabled: false }, agent)).rejects.toThrow(/turn off/)
    expect(t.h.engine.get(id)).toMatchObject({ enabled: true, revision: on.revision, name: 'Revised' })
  })

  it('preserves the active external approval until a member pauses and the agent changes the draft', async () => {
    const t = await tools(window)
    const made = await t.run('automation_create', { name: 'Ping', trigger: { kind: 'webhook', hook: 'x' }, actions: outside })
    expect(made).toMatchObject({ running: false })
    const id = String(made['id'])
    await expect(t.run('automation_update', { id, operation: 'enable' })).rejects.toThrow(/review and turn on/)
    const rule = t.h.engine.list()[0]!
    const agentApproval = { principal: ada, byAgent: true, approveExternal: true }
    await expect(t.h.engine.update(rule.id, {}, agentApproval)).rejects.toThrow(/review and turn on/)
    const on = await t.h.engine.update(rule.id, { enabled: true }, { principal: ada, approveExternal: true })
    expect(on.externalApproval?.by).toBe(ada)
    const change = { id, operation: 'change', trigger: { kind: 'webhook', hook: 'y' } }
    await expect(t.run('automation_update', change)).rejects.toThrow(/turn off/)
    expect(t.h.engine.get(rule.id)).toMatchObject({ enabled: true, externalApproval: on.externalApproval, revision: on.revision })
    await t.h.engine.update(rule.id, { enabled: false }, { principal: ada }, on.revision)
    expect(await t.run('automation_update', change)).toMatchObject({ running: false })
    expect(t.h.engine.get(rule.id)?.externalApproval).toBeUndefined()
  })

  it('names the field and the possible values, and only changes the member\'s own rules', async () => {
    const t = await tools(window)
    await expect(t.run('automation_create', { name: 'n', trigger: { kind: 'nope' }, actions: notify })).rejects.toThrow(/trigger.kind must be one of: record.created/)
    await expect(t.run('automation_create', { name: 'n', trigger: { kind: 'mention' }, actions: [{ kind: 'mail' }] }))
      .rejects.toThrow(/actions\[0\].kind must be one of/)
    const other = await createRule(t.h)
    const stranger = await tools({ ...window, member: 'eve' }, t.h)
    await expect(stranger.run('automation_update', { id: other.id, operation: 'delete' })).rejects.toThrow(/only rules of the member/)
    const unknown = await tools(undefined)
    await expect(unknown.run('automation_list', {})).rejects.toThrow(/cannot tell which member/)
  })
})

describe('dry run of an unstored rule', () => {
  it('says what each action would do without storing or calling anything', async () => {
    const t = await tools(window)
    const result = await t.h.engine.dryRun(
      { scopePage: SCOPE, authorizer: ada, name: 'Try', trigger: { kind: 'webhook', hook: 'x' }, actions: outside as never },
      { principal: ada },
    )
    expect(result).toEqual({ actions: [{ index: 0, kind: 'http', description: 'send POST to https://bot.example/send', outcome: 'approval' }] })
    expect(t.h.engine.list()).toEqual([])
  })
})

describe('automation_create with a member to ask', () => {
  const step = [{ kind: 'ask-resident', instruction: 'Collect five news items', page: 'Finance news' }]
  const args = { name: 'News', trigger: { kind: 'schedule', everyMinutes: 1 }, actions: step }
  const allow = async () => ({ kind: 'allow' as const })

  async function asking(policy: 'ask' | 'never') {
    const h = await bootEngine()
    const context = new Context()
    contexts.push(context)
    let create: ToolDefinition | undefined
    context.provide('tools', {
      register: (tool: ToolDefinition) => {
        if (tool.name === 'automation_create') create = tool
        return () => {}
      },
      attestEffect: () => () => {},
    } as never)
    context.provide('approval', { effectivePolicy: () => policy, requireFreshApproval: () => () => {} } as never)
    registerAutomationTools(context, h.engine, () => window, () => [{ id: 'alice', name: 'Alice' }])
    const partial: Partial<Agent> = { session: { id: 's-1' } as Agent['session'] }
    const agent = partial as Agent
    const call = { name: 'automation_create', agent, callId: 'c', arguments: args, signal: new AbortController().signal } as never
    const decision = await context.waterfall('tools/pre-execute', call, allow)
    await create!.execute(args, call)
    return { decision, rule: h.engine.list(undefined, { sessionId: 's-1' })[0]! }
  }

  it('asks once with the rule in words and saves it on, carried out by the only agent', async () => {
    const t = await asking('ask')
    expect(t.decision).toMatchObject({ kind: 'ask', displayReason: { en: expect.stringContaining('every 1 min') as never } })
    expect(t.rule).toMatchObject({ enabled: true, actions: [{ kind: 'ask-resident', resident: 'alice', page: 'Finance news' }] })
    expect(t.decision).toMatchObject({ displayReason: { en: expect.stringContaining('Permission: Approve for me.') as never } })
  })

  it('lets no agent give its own rule full access', async () => {
    const h = await bootEngine()
    const context = new Context()
    contexts.push(context)
    context.provide('tools', { register: () => () => {}, attestEffect: () => () => {} } as never)
    context.provide('approval', { effectivePolicy: () => 'ask', requireFreshApproval: () => () => {} } as never)
    registerAutomationTools(context, h.engine, () => window, () => [{ id: 'alice', name: 'Alice' }])
    const partial: Partial<Agent> = { session: { id: 's-1' } as Agent['session'] }
    const call = {
      name: 'automation_create', agent: partial as Agent, callId: 'c', signal: new AbortController().signal,
      arguments: { ...args, actions: [{ kind: 'ask-resident', instruction: 'Collect news', permission: 'full' }] },
    }
    expect(await context.waterfall('tools/pre-execute', call as never, allow)).toMatchObject({
      kind: 'deny', reason: expect.stringContaining('only a person can give an automation full access') as never,
    })
  })

  it('refuses a rule that names no agent before anyone is asked', async () => {
    const h = await bootEngine()
    const context = new Context()
    contexts.push(context)
    const requireFreshApproval = vi.fn(() => () => {})
    context.provide('tools', { register: () => () => {}, attestEffect: () => () => {} } as never)
    context.provide('approval', { effectivePolicy: () => 'ask', requireFreshApproval } as never)
    registerAutomationTools(context, h.engine, () => window, () => [{ id: 'alice', name: 'Alice' }, { id: 'bo', name: 'Bo' }])
    const partial: Partial<Agent> = { session: { id: 's-1' } as Agent['session'] }
    const call = { name: 'automation_create', agent: partial as Agent, callId: 'c', arguments: args, signal: new AbortController().signal }

    expect(await context.waterfall('tools/pre-execute', call as never, allow)).toMatchObject({
      kind: 'deny', reason: expect.stringContaining('the agents are: Alice, Bo') as never, info: { name: 'AutomationInvalid', code: 'invalid' },
    })
    expect(requireFreshApproval).not.toHaveBeenCalled()
  })

  it('saves it off where nobody can be asked', async () => {
    const t = await asking('never')
    expect(t.decision).toEqual({ kind: 'allow' })
    expect(t.rule.enabled).toBe(false)
  })
})
