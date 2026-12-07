/** A resident's `zotero_write` through the real autonomy, user-approval, and human-inbox plugins. */

import { describe, expect, it, vi } from 'vitest'
import { createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import ApprovalService from '@moonweaveai/cantilune-user-approval'
import { createHumanInboxPlugin, Config as InboxConfig } from '@moonweaveai/cantilune-experimental-human-inbox'
import type { ResidentService } from '@moonweaveai/cantilune-experimental-resident'
import { agentOf, boot, charter, textOf, turnToken } from '../../autonomy/tests/harness.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { Config, createZoteroPlugin } from '../src/zotero.ts'
import { BASE_CONFIG, SECRET, TOKEN, replay } from './support/zotero-harness.ts'
import { AutoClock } from './support/harness.ts'

/** The write recorded in the library fixture. */
const ADD_ITEM = {
  action: 'add_item',
  itemType: 'preprint',
  title: 'Mamba: Linear-Time Sequence Modeling',
  creators: [{ firstName: 'Albert', lastName: 'Gu' }, { firstName: 'Tri', lastName: 'Dao' }],
  date: '2023-12-01',
  url: 'https://arxiv.org/abs/2312.00752',
  tags: ['ssm'],
  collections: ['KAAA2222'],
}
const alice = { kind: 'human' as const, principal: 'alice' }

async function bootResident() {
  const library = replay()
  const host = await boot({ fallbackApprovers: ['fallback'] }, [], 'native', async (ctx) => {
    await mountMemoryStorageDomain(ctx, {})
    await ctx.plugin(ApprovalService, { policy: 'ask' })
    const residents: Pick<ResidentService, 'get'> = {
      get: id => ({
        id, name: 'Ada', state: 'active', charterRevision: 1, createdAt: 1,
        charter: { ...charter({}, id), escalation: [{ kind: 'human' as const, principal: 'alice' }] },
      }),
    }
    ctx.provide('residents', residents as ResidentService)
    await ctx.plugin(createHumanInboxPlugin({ clock: createFakeClock(new Date('2026-11-10T09:00:00.000Z')) }), InboxConfig({}))
    await ctx.plugin(MemoryCredentials, { ZOTERO_API_KEY: SECRET })
    const zotero = createZoteroPlugin({ transport: library.transport, clock: new AutoClock(), newToken: () => TOKEN })
    await ctx.plugin(zotero, Config(BASE_CONFIG))
  })
  const agent = agentOf('resident-session', host.ctx)
  host.bind(agent, charter({ 'merge-deploy': 4 }))
  agent.session.append('turn/start', { turn: 1 })
  host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'verified')
  return { host, agent, library }
}

describe('a resident writing to Zotero', () => {
  it('posts the exact write to the inbox and sends one request only after a human approves it', async () => {
    const { host, agent, library } = await bootResident()
    const running = host.run(agent, 'zotero_write', ADD_ITEM)
    await vi.waitFor(() => { expect(host.ctx.humanInbox.list('alice', 'approvals', { limit: 10 }).total).toBe(1) })
    const [item] = host.ctx.humanInbox.list('alice', 'approvals', { limit: 10 }).items
    expect(item!.body).toContain('Mamba: Linear-Time Sequence Modeling')
    expect(item!.body).toContain('ssm')
    expect(library.seen.filter(entry => entry.request.method === 'POST')).toEqual([])

    await host.ctx.humanInbox.decide(item!.id, 'approved', alice)
    const result = await running
    expect(result.isError).toBe(false)
    expect(textOf(result)).toContain('Zotero add_item done')
    expect(library.seen.filter(entry => entry.request.method === 'POST')).toHaveLength(1)
  })

  it('sends nothing when the human rejects the write', async () => {
    const { host, agent, library } = await bootResident()
    const running = host.run(agent, 'zotero_write', ADD_ITEM)
    await vi.waitFor(() => { expect(host.ctx.humanInbox.list('alice', 'approvals', { limit: 10 }).total).toBe(1) })
    const [item] = host.ctx.humanInbox.list('alice', 'approvals', { limit: 10 }).items
    await host.ctx.humanInbox.decide(item!.id, 'rejected', alice)
    const result = await running
    expect(result.isError).toBe(true)
    expect(library.seen.filter(entry => entry.request.method === 'POST')).toEqual([])
  })
})
