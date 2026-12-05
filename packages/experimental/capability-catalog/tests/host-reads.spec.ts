import { Context } from '@moonweaveai/cordis'
import { createFakeClock } from '@moonweaveai/dsh-agent-loop-testkit'
import { stage2ClassOf } from '@moonweaveai/dsh-experimental-autonomy'
import type { AuditStreamService, NewAuditStreamRecord } from '@moonweaveai/dsh-experimental-human-inbox'
import SystemPrompt from '@moonweaveai/dsh-system-prompt'
import ToolRuntime from '@moonweaveai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import { Config, createCapabilityCatalogPlugin, REQUEST_TOOL_NAME } from '../src/index.ts'
import { fetchTransport } from '../src/transport.ts'
import { APPROVAL, fakeAgent, NOW, scriptedInstaller, SKILL_ENTRY } from './install-support.ts'

let ctx: Context | undefined
afterEach(async () => { await ctx?.fiber.dispose(); ctx = undefined })

async function boot(provide: (context: Context) => void) {
  const context = new Context()
  ctx = context
  await context.plugin(SystemPrompt)
  await context.plugin(ToolRuntime)
  provide(context)
  await context.plugin(createCapabilityCatalogPlugin({ clock: createFakeClock(NOW), transport: fetchTransport }), Config({}))
  context.capabilities.registerSource({ name: 'fixture', read: () => Promise.resolve({ entries: [SKILL_ENTRY], rejected: [] }) })
  await context.capabilities.refresh()
  context.capabilityInstalls.registerInstaller(scriptedInstaller({ kind: 'skill' }))
  return context
}

function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

describe('Host reads of the install service', () => {
  it('plans with the Agent preset and environment the Host reports', async () => {
    const context = await boot((target) => {
      target.provide('agentPresets', fakeOf<Context['agentPresets']>({ composedPreset: () => 'creator' }))
      target.provide('environmentBindings', fakeOf<Context['environmentBindings']>({ current: () => ({ data: { environmentId: 'env-7' } }) }))
    })
    const { agent } = fakeAgent()
    expect(context.capabilityInstalls.plan({ entry: SKILL_ENTRY.id, scope: 'agent', agent, reason: 'r' })).toMatchObject({
      preset: 'creator', environmentId: 'env-7',
    })
  })

  it('appends an audit record naming the approver, and keeps the install when the stream refuses it', async () => {
    const records: NewAuditStreamRecord[] = []
    let refuse = false
    const stream = fakeOf<AuditStreamService>({
      append: (record: NewAuditStreamRecord) => {
        if (refuse) return Promise.reject(new Error('stream closed'))
        records.push(record)
        return Promise.resolve({})
      },
    })
    const context = await boot((target) => { target.provide('humanInbox', fakeOf<Context['humanInbox']>({ auditStream: stream })) })
    const { agent, events } = fakeAgent()
    const plan = context.capabilityInstalls.plan({ entry: SKILL_ENTRY.id, scope: 'agent', agent, reason: 'r' })
    await context.capabilityInstalls.install(plan, agent, APPROVAL, new AbortController().signal)
    await context.capabilityInstalls.install(plan, agent, { requestId: 'p', approver: { kind: 'system', id: 'approval:policy' } }, new AbortController().signal)
    expect(records.map(record => [record.kind, record.actor, record.subject])).toEqual([
      ['capability-install', { kind: 'human', principal: 'alice' }, SKILL_ENTRY.id],
      ['capability-install', { kind: 'system', source: 'approval:policy' }, SKILL_ENTRY.id],
    ])
    expect(records[0]?.summary).toBe('Installed skill diagram-kit 2.1.0 for scope agent.')
    refuse = true
    await context.capabilityInstalls.install(plan, agent, APPROVAL, new AbortController().signal)
    expect(events.filter(event => event.type === 'capability/installed')).toHaveLength(3)
  })

  it('installs without an audit stream when the inbox has none', async () => {
    const context = await boot((target) => { target.provide('humanInbox', fakeOf<Context['humanInbox']>({})) })
    const { agent, events } = fakeAgent()
    const plan = context.capabilityInstalls.plan({ entry: SKILL_ENTRY.id, scope: 'agent', agent, reason: 'r' })
    await context.capabilityInstalls.install(plan, agent, APPROVAL, new AbortController().signal)
    expect(events).toHaveLength(1)
  })
})

describe('unattended activations', () => {
  it('classifies capability_request as a capability-install call, which autonomy suspends as an inbox continuation', () => {
    expect(stage2ClassOf(REQUEST_TOOL_NAME, { entry: 'x', reason: 'r' })).toBe('capability-install')
    expect(stage2ClassOf('capability_find', { query: 'x' })).toBeUndefined()
  })
})
