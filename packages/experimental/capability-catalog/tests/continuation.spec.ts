/** Capability approval across real resident continuation admissions. */

import { createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import { Config as InboxConfig, createHumanInboxPlugin } from '@moonweaveai/cantilune-experimental-human-inbox'
import ApprovalService from '@moonweaveai/cantilune-user-approval'
import { describe, expect, it } from 'vitest'
import { agentOf, boot, charter, DutyId, turnToken } from '../../autonomy/tests/harness.ts'
import { Config, createCapabilityCatalogPlugin, REQUEST_TOOL_NAME } from '../src/index.ts'
import { fetchTransport } from '../src/transport.ts'
import { scriptedInstaller, SKILL_ENTRY as ENTRY } from './install-support.ts'

describe('capability_request continuation', () => {
  it.each([false, true])('uses the original Inbox plan when the catalog changed=%s', async (changed) => {
    const host = await boot({ fallbackApprovers: ['alice'] }, [], 'native', async (ctx) => {
      await mountMemoryStorageDomain(ctx)
      await ctx.plugin(ApprovalService, { policy: 'ask' })
      await ctx.plugin(createHumanInboxPlugin({ clock: createFakeClock(new Date('2026-11-13T09:00:00.000Z')) }), InboxConfig({}))
    })
    await host.ctx.plugin(createCapabilityCatalogPlugin({ clock: host.clock, transport: fetchTransport }), Config({}))
    const installer = scriptedInstaller({ kind: 'skill' })
    host.ctx.capabilityInstalls.registerInstaller(installer)
    let entry = ENTRY
    host.ctx.capabilities.registerSource({ name: 'fixture', read: () => Promise.resolve({ entries: [entry], rejected: [] }) })
    await host.ctx.capabilities.refresh()

    const agent = agentOf('resident', host.ctx)
    const args = { entry: ENTRY.id, reason: 'draw a diagram' }
    const provider = '@moonweaveai/cantilune-experimental-capability-catalog'
    host.bind(agent, {
      ...charter({ workforce: 4 }),
      capabilities: { model: 'm', systemPrompt: '', skills: [], mcpServers: [], plugins: [provider], pluginPermissions: { [provider]: 'write' } },
    })
    agent.session.append('turn/start', { turn: 1 })
    host.service.applyTriggerLimits?.(agent.session, { dutyId: DutyId('heartbeat'), dutyAutonomy: 4, autonomyCap: 4, budgetCap: 1_000_000 })
    host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'verified')

    const suspended = await host.run(agent, REQUEST_TOOL_NAME, args)
    expect(suspended.error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    const [item] = host.ctx.humanInbox.list('alice', undefined, { limit: 10 }).items
    expect(item?.body).toContain('Network domains: api.diagram.test')
    if (item === undefined) throw new Error('expected an Inbox approval')
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await host.ctx.humanInbox.decide(item.id, 'approved', { kind: 'human', principal: 'alice' })
    if (changed) {
      entry = { ...ENTRY, network: ['api.changed.test'], credentials: ['new-credential'] }
      await host.ctx.capabilities.refresh()
    }

    agent.session.append('turn/start', { turn: 2 })
    host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'verified')
    const result = await host.run(agent, REQUEST_TOOL_NAME, args)
    const installed = agent.session.snapshotEvents().filter(event => event.type === 'capability/installed')
    if (changed) {
      expect(result.error?.info?.code).toBe('CAPABILITY_APPROVAL_REQUIRED')
      expect(installer.installed).toEqual([])
      expect(installed).toEqual([])
    } else {
      expect(result.isError).toBe(false)
      expect(installer.installed).toEqual([ENTRY])
      expect(installed).toHaveLength(1)
    }
  })
})
