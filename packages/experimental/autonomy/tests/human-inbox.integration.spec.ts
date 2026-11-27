import { describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import type { SessionId } from '@moonweaveai/dsh-session'
import { createHumanInboxPlugin, Config as InboxConfig } from '@moonweaveai/dsh-experimental-human-inbox'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import { ResidentId, agentOf, boot, charter, textOf, turnToken, type Host } from './harness.ts'

/** Mount the real human inbox below autonomy; `escalation` names the humans the fake resident registry reports. */
async function bootWithInbox(humans: readonly string[]): Promise<Host & { readonly inbox: Context['humanInbox'] }> {
  const host = await boot({ fallbackApprovers: ['fallback'] }, [], 'native', async (ctx) => {
    await mountMemoryStorageDomain(ctx, {})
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
    const ordinary = agentOf('plain' as SessionId, host.ctx)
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
