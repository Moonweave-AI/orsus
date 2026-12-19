/** The bus tools under resident plugin permissions, with the real tool runtime, approval service, bus, and inbox. */

import { describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import type { Agent } from '@moonweaveai/orsus-agent'
import { createAgentBusPlugin, Config as BusConfig } from '@moonweaveai/orsus-experimental-agent-bus'
import { createHumanInboxPlugin, Config as InboxConfig, type HumanInboxItem } from '@moonweaveai/orsus-experimental-human-inbox'
import type { ResidentService } from '@moonweaveai/orsus-experimental-resident'
import type { ActionClass, AutonomyLevel, Charter, PluginPermission } from '@moonweaveai/orsus-experimental-resident/types'
import { SessionId } from '@moonweaveai/orsus-session'
import SessionProjectionRegistry from '@moonweaveai/orsus-session-projection'
import ApprovalService from '@moonweaveai/orsus-user-approval'
import { agentOf, boot, charter, turnToken, type Host } from '../../autonomy/tests/harness.ts'
import { readPluginCatalog } from '../../resident-profile-controller/src/plugin-catalog.ts'
import * as ToolAgentBus from '../src/index.ts'

const PLUGIN = '@moonweaveai/orsus-experimental-tool-agent-bus'
const SEND = { to: { kind: 'agent', id: 'ben' }, act: 'request', content: 'hello' }
const alice = { kind: 'human', principal: 'alice' } as const

interface BusHost extends Host {
  readonly delivered: unknown[]
}

async function bootBus(approvalPolicy: 'ask' | 'never' = 'ask'): Promise<BusHost> {
  const delivered: unknown[] = []
  const host = await boot({}, [], 'native', async (ctx) => {
    await mountMemoryStorageDomain(ctx)
    await ctx.plugin(SessionProjectionRegistry)
    const residents: Pick<ResidentService, 'get' | 'openThread'> = {
      get: id => ({
        id, name: 'Ada', state: 'active', charterRevision: 1, createdAt: 1,
        charter: { ...charter({}, id), escalation: [alice] },
      }),
      openThread: id => Promise.resolve({
        id: SessionId(`sess-${id}`), status: 'idle', followup: (message: unknown) => { delivered.push(message) },
      } as Partial<Agent> as Agent),
    }
    ctx.provide('residents', residents as ResidentService)
    await ctx.plugin(ApprovalService, { policy: approvalPolicy })
    await ctx.plugin(createHumanInboxPlugin({ clock: createFakeClock(new Date('2026-11-27T09:00:00.000Z')) }), InboxConfig({}))
  })
  await host.ctx.plugin(createAgentBusPlugin({ clock: host.clock }), BusConfig({}))
  await host.ctx.plugin(ToolAgentBus)
  return { ...host, delivered }
}

function residentWith(
  host: Host, permission: PluginPermission | undefined, levels: Partial<Record<ActionClass, AutonomyLevel>> = {},
): Agent {
  const agent = agentOf('s1', host.ctx)
  const target: Charter = {
    ...charter(levels),
    capabilities: {
      model: 'provider/model', systemPrompt: '', skills: [], mcpServers: [],
      plugins: permission === undefined ? [] : [PLUGIN],
      pluginPermissions: permission === undefined ? {} : { [PLUGIN]: permission },
    },
  }
  host.bind(agent, target)
  agent.session.append('turn/start', { turn: 1 })
  host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'verified')
  return agent
}

/** Run both reads; the thread read names a missing thread, so only its policy outcome is meaningful. */
async function reads(host: Host, agent: Agent) {
  return [await host.run(agent, 'bus_list_threads'), await host.run(agent, 'bus_thread_read', { threadId: 'missing' })] as const
}

describe('bus tools under resident plugin permissions', () => {
  it('is offered in the plugin catalog as one Host plugin with every permission', async () => {
    const host = await bootBus()
    const presets = {
      compositionInventory: () => Promise.resolve([{ id: 'resident', rows: [] }]),
      acquireScope: () => Promise.resolve({ key: undefined, [Symbol.asyncDispose]: () => Promise.resolve() }),
    }
    const services: Record<string, unknown> = { agentPresets: presets, tools: host.ctx.tools }
    const catalog = await readPluginCatalog(
      { get: (name: string) => services[name] } as Partial<Context> as Context, 'resident', [])
    expect(catalog.plugins).toEqual([{
      id: PLUGIN, kind: 'host', label: PLUGIN, readTools: ['bus_list_threads', 'bus_thread_read'],
      writeTools: ['bus_send'], permissions: ['read', 'ask', 'write'],
      risky: true, dataDestinations: [],
    }])
    expect(catalog.unavailable.map(entry => entry.id)).not.toContain('bus_send')
  })

  it('evaluates bus tools under unified autonomy policy even when the plugin is absent from legacy per-plugin lists', async () => {
    const host = await bootBus('never')
    const denied = residentWith(host, undefined, { 'message-agent': 0 })
    const [list, read] = await reads(host, denied)
    expect(list.isError).toBe(false)
    expect(read.error?.info?.code).toBeUndefined()
    expect((await host.run(denied, 'bus_send', SEND)).error?.info?.code).toBe('AUTONOMY_L0')
    expect(host.delivered).toEqual([])
  })

  it('ignores retired per-plugin read restrictions in favor of the unified autonomy vector', async () => {
    const host = await bootBus('never')
    const agent = residentWith(host, 'read')
    const [list, read] = await reads(host, agent)
    expect(list.isError).toBe(false)
    expect(read.error?.info?.code).toBeUndefined()
    expect((await host.run(agent, 'bus_send', SEND)).isError).toBe(false)
    expect(host.delivered).toHaveLength(1)
  })

  it('holds a send for an Inbox approval at autonomy level 1 when plugin permission is ask', async () => {
    const host = await bootBus()
    const agent = residentWith(host, 'ask', { 'message-agent': 1 })
    const posted = new Promise<HumanInboxItem>((resolve) => {
      const stop = host.ctx.humanInbox.onChange((change) => {
        if (change.type !== 'posted' || (change.item.kind !== 'approval' && change.item.kind !== 'draft')) return
        stop()
        resolve(change.item)
      })
    })
    const pending = host.run(agent, 'bus_send', SEND)
    const item = await posted
    expect(host.delivered).toEqual([])
    if (item.kind === 'approval') {
      await host.ctx.humanInbox.decide(item.id, 'approved', alice)
      expect((await pending).isError).toBe(false)
      expect(host.delivered).toHaveLength(1)
    } else {
      expect((await pending).error?.info?.code).toBe('AUTONOMY_DRAFTED')
      expect(host.delivered).toEqual([])
    }
  })

  it('sends with write permission at autonomy level 4', async () => {
    const host = await bootBus()
    const agent = residentWith(host, 'write')
    expect((await host.run(agent, 'bus_send', SEND)).isError).toBe(false)
    expect(host.delivered).toHaveLength(1)
    expect(host.ctx.humanInbox.list('alice', 'approvals', { limit: 10 }).total).toBe(0)
  })

  it('keeps the autonomy level in force under never with write permission', async () => {
    const host = await bootBus('never')
    const denied = residentWith(host, 'write', { 'message-agent': 0 })
    expect((await host.run(denied, 'bus_send', SEND)).error?.info?.code).toBe('AUTONOMY_L0')
    expect(host.delivered).toEqual([])
  })
})
