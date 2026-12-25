import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { ToolDefinition } from '@moonweaveai/orsus-tools'
import { registerAutomationTools, type AutomationCaller } from '../src/index.ts'
import { ada, bootEngine, contexts, createRule, SCOPE, type EngineHarness } from './harness.ts'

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
  it('starts an inside rule at once with its origin, and lists it for the window that made it', async () => {
    const t = await tools(window)
    const made = await t.run('automation_create', { name: 'Greet', trigger: { kind: 'record.created' }, actions: notify })
    expect(made).toMatchObject({ running: true, rule: '"Greet": when \'record.created\' happens, notify bob.' })
    const id = String(made['id'])
    expect(t.h.engine.list(undefined, { sessionId: 's-1' }).map(rule => [rule.id, rule.origin])).toEqual([[id, { kind: 'native', sessionId: 's-1' }]])
    expect(t.h.engine.list(undefined, { sessionId: 'other' })).toEqual([])
    expect(await t.run('automation_list', {})).toMatchObject({ automations: [{ id, on: true, runsLast30Days: 0 }] })
  })

  it('leaves a rule with an outside action off, refuses to switch it on, and drops a member approval on a change', async () => {
    const t = await tools(window)
    const made = await t.run('automation_create', { name: 'Ping', trigger: { kind: 'webhook', hook: 'x' }, actions: outside })
    expect(made).toMatchObject({ running: false })
    const id = String(made['id'])
    await expect(t.run('automation_update', { id, operation: 'enable' })).rejects.toThrow(/until a member turns it on/)
    const rule = t.h.engine.list()[0]!
    const on = await t.h.engine.update(rule.id, { enabled: true }, { principal: ada, approveExternal: true })
    expect(on.externalApproval?.by).toBe(ada)
    expect(await t.run('automation_update', { id, operation: 'change', trigger: { kind: 'webhook', hook: 'y' } })).toMatchObject({ running: false })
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
