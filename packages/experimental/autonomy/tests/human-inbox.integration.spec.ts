import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import ApprovalService from '@moonweaveai/dsh-user-approval'
import type { ToolDefinition } from '@moonweaveai/dsh-tools'
import type { Charter } from '@moonweaveai/dsh-experimental-resident/types'
import { createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import { createHumanInboxPlugin, Config as InboxConfig } from '@moonweaveai/dsh-experimental-human-inbox'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import { ResidentId, agentOf, boot, charter, textOf, turnToken, type Host } from './harness.ts'

/** Mount the real human inbox below autonomy; `escalation` names the humans the fake resident registry reports. */
async function bootWithInbox(humans: readonly string[], approvals = false): Promise<Host & { readonly inbox: Context['humanInbox'] }> {
  const host = await boot({ fallbackApprovers: ['fallback'] }, [], 'native', async (ctx) => {
    await mountMemoryStorageDomain(ctx, {})
    if (approvals) await ctx.plugin(ApprovalService, { policy: 'ask' })
    const residents: Pick<ResidentService, 'get'> = {
      get: id => id === 'ghost' ? undefined : ({
        id, name: 'Ada', state: 'active', charterRevision: 1, createdAt: 1,
        charter: { ...charter({}, id), escalation: [{ kind: 'agent' as const, resident: ResidentId('peer') }, ...humans.map(principal => ({ kind: 'human' as const, principal }))] },
      }),
    }
    ctx.provide('residents', residents as ResidentService)
    await ctx.plugin(createHumanInboxPlugin({ clock: createFakeClock(new Date('2026-11-10T09:00:00.000Z')) }), InboxConfig({}))
  })
  return { ...host, inbox: host.ctx.humanInbox }
}

function residentIn(host: Host, levels: Parameters<typeof charter>[0], id = 'ada') {
  const agent = agentOf('s1', host.ctx)
  host.bind(agent, charter(levels, id))
  agent.session.append('turn/start', { turn: 1 })
  host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'verified')
  return agent
}

describe('autonomy over the real human inbox', () => {
  it('turns an L1 action into a draft addressed to the charter human, with no side effect', async () => {
    const host = await bootWithInbox(['alice'])
    const agent = residentIn(host, { 'external-send': 1 })
    const result = await host.run(agent, 'mcp_send', { to: 'x' })
    expect(result.error?.info?.code).toBe('AUTONOMY_DRAFTED')
    expect(host.calls).toEqual([])
    const { items } = host.inbox.list('alice', 'drafts', { limit: 10 })
    expect(items).toHaveLength(1)
    expect(textOf(result)).toContain(items[0]!.id)
    expect(items[0]).toMatchObject({ kind: 'draft', state: 'open', from: { kind: 'agent', resident: 'ada' } })
  })

  it('uses the configured fallback when the charter names no human', async () => {
    const host = await bootWithInbox([])
    const agent = residentIn(host, { 'external-send': 1 })
    await host.run(agent, 'mcp_send')
    expect(host.inbox.list('fallback', 'drafts', { limit: 10 }).total).toBe(1)
  })

  it('uses the fallback when the registry no longer knows the resident', async () => {
    const host = await bootWithInbox(['alice'])
    const agent = residentIn(host, { 'external-send': 1 }, 'ghost')
    await host.run(agent, 'mcp_send')
    expect(host.inbox.list('fallback', 'drafts', { limit: 10 }).total).toBe(1)
    expect(host.inbox.list('alice', 'drafts', { limit: 10 }).total).toBe(0)
  })

  it('posts an L3 report after the body ran', async () => {
    const host = await bootWithInbox(['alice'])
    const agent = residentIn(host, { read: 3 })
    const local = { name: 'inspect' }
    const definition = {
      name: local.name, description: 'inspect', parameters: {},
      output: { schema: { type: 'string' as const }, render: () => [] },
      execute: () => { host.calls.push('inspect'); return Promise.resolve('ok') },
    }
    host.ctx.tools.register(definition)
    host.ctx.tools.attestEffect(definition, { plugin: '@test/read', effect: 'read' })
    expect((await host.run(agent, 'inspect')).isError).toBe(false)
    const { items } = host.inbox.list('alice', 'reports', { limit: 10 })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ kind: 'brief', title: 'Ran: inspect' })
    expect(host.calls).toEqual(['inspect'])
  })

  it('does not post to a Session id that is not a resident', async () => {
    const host = await bootWithInbox(['alice'])
    const ordinary = agentOf('plain', host.ctx)
    expect((await host.run(ordinary, 'mcp_send')).isError).toBe(false)
    expect(host.inbox.list('alice', undefined, { limit: 10 }).total).toBe(0)
  })

  it('stores one open draft for a repeated identical call', async () => {
    const host = await bootWithInbox(['alice'])
    const agent = residentIn(host, { 'external-send': 1 })
    const first = await host.run(agent, 'mcp_send', { to: 'x', body: 'y'.repeat(5000) })
    const second = await host.run(agent, 'mcp_send', { to: 'x', body: 'y'.repeat(5000) })
    const { items } = host.inbox.list('alice', 'drafts', { limit: 10 })
    expect(items).toHaveLength(1)
    expect(textOf(first)).toContain(items[0]!.id)
    expect(textOf(second)).toContain(items[0]!.id)
    expect(items[0]!.body.length).toBeLessThan(2400)
  })
})

describe('a decision scope chosen in the real inbox', () => {
  const FS = '@scope/fs'
  const alice = { kind: 'human' as const, principal: 'alice' }

  it('stores the allowance the human chose, so the next call does not reach the inbox', async () => {
    const host = await bootWithInbox(['alice'], true)
    const ran: string[] = []
    const save: ToolDefinition = {
      name: 'save', description: 'save', parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
      execute: () => { ran.push('save'); return Promise.resolve('saved') },
    }
    host.ctx.tools.register(save)
    host.ctx.tools.attestEffect(save, { plugin: FS, effect: 'write' })
    host.service.declare('save', 'write-domain')
    const agent = agentOf('s1', host.ctx)
    const granted: Charter = {
      ...charter({ 'external-send': 4 }),
      capabilities: { model: 'm', systemPrompt: '', skills: [], mcpServers: [], plugins: [FS], pluginPermissions: { [FS]: 'ask' } },
    }
    host.bind(agent, granted)
    agent.session.append('turn/start', { turn: 1 })
    host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'verified')

    const first = host.run(agent, 'save')
    await vi.waitFor(() => { expect(host.inbox.list('alice', 'approvals', { limit: 10 }).total).toBe(1) })
    const [item] = host.inbox.list('alice', 'approvals', { limit: 10 }).items
    await host.inbox.decide(item!.id, 'approved', alice, undefined, undefined, 'session')
    expect((await first).isError).toBe(false)
    expect(host.ctx.autonomyAllowances.list()).toMatchObject([
      { scope: 'session', toolName: 'save', grantedBy: 'alice', approvalRef: item!.id, uses: 0 },
    ])

    expect((await host.run(agent, 'save')).isError).toBe(false)
    expect(ran).toEqual(['save', 'save'])
    expect(host.inbox.list('alice', 'approvals', { limit: 10 }).total).toBe(1)
    expect(host.ctx.autonomyAllowances.list()).toMatchObject([{ uses: 1 }])
  })

  it('stores nothing for a one-call approval, so the next call asks again', async () => {
    const host = await bootWithInbox(['alice'], true)
    const save: ToolDefinition = {
      name: 'save', description: 'save', parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
      execute: () => Promise.resolve('saved'),
    }
    host.ctx.tools.register(save)
    host.ctx.tools.attestEffect(save, { plugin: FS, effect: 'write' })
    const agent = agentOf('s1', host.ctx)
    host.bind(agent, {
      ...charter({ 'external-send': 4 }),
      capabilities: { model: 'm', systemPrompt: '', skills: [], mcpServers: [], plugins: [FS], pluginPermissions: { [FS]: 'ask' } },
    })
    agent.session.append('turn/start', { turn: 1 })
    host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'verified')

    for (const round of [1, 2]) {
      const call = host.run(agent, 'save')
      await vi.waitFor(() => { expect(host.inbox.list('alice', 'approvals', { limit: 10 }).total).toBe(round) })
      const open = host.inbox.list('alice', 'approvals', { limit: 10 }).items.find(candidate => candidate.state === 'open')
      await host.inbox.decide(open!.id, 'approved', alice)
      expect((await call).isError).toBe(false)
    }
    expect(host.ctx.autonomyAllowances.list()).toEqual([])
  })
})
