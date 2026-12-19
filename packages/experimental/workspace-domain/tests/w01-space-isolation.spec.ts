import { afterEach, describe, expect, it } from 'vitest'
import type { WorkspaceActor } from '../src/types.ts'
import { setup } from './harness.ts'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
})

describe('W01 bidirectional cross-space isolation', () => {
  it('denies cross-space agent activity reads via approver impersonation while allowing same-space reads', async () => {
    const host = await setup()
    cleanups.push(async () => { await host.ctx.fiber.dispose() })

    const spaceA = host.space
    const spaceB = host.other
    const ownerA: WorkspaceActor = host.human(host.owner, spaceA.id)
    const ownerB: WorkspaceActor = host.human(host.stranger, spaceB.id)

    // Seed activity in Space B.
    const createdB = await host.domain.act('createLabel', { id: 'lbl-b', name: 'Secret B', color: '#00ff00' }, ownerB)
    expect(createdB.ok).toBe(true)

    // Create a label in Space A for bidirectional comparison.
    const createdA = await host.domain.act('createLabel', { id: 'lbl-a', name: 'Alpha A', color: '#ff0000' }, ownerA)
    expect(createdA.ok).toBe(true)

    // Bidirectional human query isolation.
    expect(host.domain.query('label', {}, ownerA).items.map(item => item['name'])).toEqual(['Alpha A'])
    expect(host.domain.query('label', {}, ownerB).items.map(item => item['name'])).toEqual(['Secret B'])

    // Cross-space action attempts fail closed.
    const crossAct = await host.domain.act(
      'createLabel',
      { id: 'lbl-evil', name: 'Cross', color: '#000000' },
      host.human(host.owner, spaceB.id),
    )
    expect(crossAct.ok).toBe(false)

    // An active agent bound to Space A must NEVER impersonate Space B's approver to read Space B's activity.
    const agentInSpaceA = {
      kind: 'agent' as const,
      id: 'agent-a',
      spaceId: spaceB.id,
    }
    const origResident = host.ctx.residents.get.bind(host.ctx.residents)
    host.ctx.residents.get = ((id: string) => id === 'agent-a'
      ? { id: 'agent-a', name: 'Agent A', state: 'active', charter: { personaPage: { spaceId: spaceA.id } } }
      : origResident(id as never)) as never

    expect(() => host.domain.activity({}, agentInSpaceA)).toThrow()

    // Same-space agent can still read Space A's activity.
    const sameSpaceActivity = host.domain.activity({}, { kind: 'agent', id: 'agent-a', spaceId: spaceA.id })
    expect(sameSpaceActivity.items.length).toBeGreaterThan(0)
  })

  it('revokes removed member access immediately and preserves owner invariants', async () => {
    const host = await setup()
    cleanups.push(async () => { await host.ctx.fiber.dispose() })

    const spaceA = host.space
    await host.ctx.spaceRegistry.setMember(spaceA.id, 'member-temp', 'member')
    const memberActor: WorkspaceActor = host.human('member-temp', spaceA.id)

    const beforeRemove = await host.domain.act('createLabel', { id: 'lbl-tmp', name: 'Temp', color: '#112233' }, memberActor)
    expect(beforeRemove.ok).toBe(true)

    await host.ctx.spaceRegistry.removeMember(spaceA.id, host.owner, 'member-temp')
    const afterRemove = await host.domain.act('createLabel', { id: 'lbl-tmp-2', name: 'Blocked', color: '#112233' }, memberActor)
    expect(afterRemove.ok).toBe(false)

    // Last owner cannot be removed.
    await expect(host.ctx.spaceRegistry.removeMember(spaceA.id, host.owner, host.owner)).rejects.toThrow()
  })
})
