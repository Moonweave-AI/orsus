/**
 * Integration tests for P1-08 (authoritative self flag), P1-17A (realtime inbox->person sync &
 * strict waitingOf), and P1-20 (default team & optional team in createRole).
 */

import { afterEach, describe, expect, it } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { DEFAULT_TEAM_NAME } from '../src/index.ts'
import { setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  await Promise.all(hosts.splice(0).map(host => host.ctx.fiber.dispose()))
})

async function fixture() {
  const host = await setup()
  hosts.push(host)
  return host
}

describe('P1-08: authoritative self attribution on person entities', () => {
  it('marks self: true strictly on the viewing principal, even for a non-first member', async () => {
    const h = await fixture()

    const ownerView = h.domain.query('person', {}, h.human(h.owner)).items
    expect(ownerView.filter(item => item['self'] === true).map(item => String(item.id))).toEqual([h.owner])

    const memberView = h.domain.query('person', {}, h.human(h.member)).items
    expect(memberView.filter(item => item['self'] === true).map(item => String(item.id))).toEqual([h.member])
    expect(h.domain.get('person', EntityId(h.owner), h.human(h.member))?.['self']).toBe(false)
    expect(h.domain.get('person', EntityId(h.member), h.human(h.member))?.['self']).toBe(true)
  })
})

describe('P1-17A: realtime Org & Agents sync when Inbox changes + strict Space-scoped waitingOf', () => {
  it('filters waitingOf strictly by Space, deferral, and inbox visibility, and announces person patches live on inbox changes', async () => {
    const h = await fixture()
    const scout = h.resident('scout', 'Scout')
    const otherSpace = await h.registry.createSpace('Foreign Space')
    await h.registry.inviteMember(otherSpace.id, null, 'Foreign Owner', 'owner', 'password-foreign')

    // Post an open approval in the active Space, plus items that MUST NOT show in waiting:
    // 1. Foreign Space approval
    // 2. Recorded agent-management decision
    // 3. A snoozed approval, which still waits
    const visibleItem = await h.inbox.post({
      kind: 'approval',
      from: { kind: 'agent', resident: ResidentId(scout.id) },
      to: [h.owner],
      title: 'Review release notes',
      body: 'Ready for review',
      spaceId: h.space.id,
      section: 'approval',
    })
    await h.inbox.post({
      kind: 'approval',
      from: { kind: 'agent', resident: ResidentId(scout.id) },
      to: [h.owner],
      title: 'Foreign space task',
      body: 'Should not leak',
      spaceId: otherSpace.id,
      section: 'approval',
    })
    await h.inbox.post({
      kind: 'approval',
      from: { kind: 'agent', resident: ResidentId(scout.id) },
      to: [h.owner],
      title: 'Recorded management decision',
      body: 'Not awaited',
      spaceId: h.space.id,
      section: 'resident-lifecycle',
    })
    const deferredItem = await h.inbox.post({
      kind: 'approval',
      from: { kind: 'agent', resident: ResidentId(scout.id) },
      to: [h.owner],
      title: 'Snoozed approval',
      body: 'Later',
      spaceId: h.space.id,
      section: 'approval',
    })
    Object.assign(deferredItem, {
      snoozedFor: [{ principal: h.owner, until: Date.now() + 60_000 }],
    })

    // The approvals of the active Space appear in Scout's waiting list, the snoozed one included.
    const before = h.domain.get('person', EntityId(scout.id), h.human(h.owner))!
    expect(before['waiting']).toEqual([
      expect.objectContaining({ id: visibleItem.id, title: 'Review release notes' }),
      expect.objectContaining({ id: deferredItem.id, title: 'Snoozed approval' }),
    ])

    // Clearing the inbox item and firing humanInbox.onChange immediately announces a person patch with cleared waiting!
    h.changes.length = 0
    await h.inbox.decide(visibleItem.id, 'approved')
    await h.inbox.decide(deferredItem.id, 'approved')
    for (const listener of h.inbox.listeners) {
      listener({ type: 'decided', item: h.inbox.get(visibleItem.id)! })
    }
    await new Promise(resolve => setTimeout(resolve, 10))

    expect(h.changes.some(c => c.spaceId === h.space.id && c.patches.some(p => p.kind === 'person' && p.id === EntityId(scout.id)))).toBe(true)
    const after = h.domain.get('person', EntityId(scout.id), h.human(h.owner))!
    expect(after['waiting']).toBeUndefined()
  })
})

describe('P1-20: default team ("默认") provisioning & immediate role creation', () => {
  it('projects the display key only for the recorded team with a provisioning name', async () => {
    const h = await fixture()
    const created = await h.act('createSpace', { name: 'Studio' }, h.human(h.owner))
    expect(created.ok).toBe(true)
    if (!created.ok) return
    const newSpaceId = created.value as string

    const teams = h.domain.query('team', {}, h.human(h.owner, newSpaceId)).items
    expect(teams).toHaveLength(1)
    expect(teams[0]).toMatchObject({ name: DEFAULT_TEAM_NAME, isDefault: true, nameKey: 'team.default' })
    const teamId = teams[0]!.id
    const manager = h.human(h.owner, newSpaceId)

    await expect(h.act('renameTeam', { id: String(teamId), name: 'default' }, manager)).resolves.toMatchObject({ ok: true })
    expect(h.domain.get('team', teamId, manager)).toMatchObject({
      name: 'default', isDefault: true, nameKey: 'team.default',
    })

    await expect(h.act('renameTeam', { id: String(teamId), name: 'Core Squad' }, manager)).resolves.toMatchObject({ ok: true })
    const renamed = h.domain.get('team', teamId, manager)
    expect(renamed).toMatchObject({ name: 'Core Squad', isDefault: true })
    expect(renamed).not.toHaveProperty('nameKey')

    await expect(h.act('createTeam', { name: DEFAULT_TEAM_NAME }, manager)).resolves.toMatchObject({ ok: true })
    const ordinary = h.domain.query('team', {}, manager).items.find(team => team.id !== teamId)
    expect(ordinary).toMatchObject({ name: DEFAULT_TEAM_NAME, isDefault: false })
    expect(ordinary).not.toHaveProperty('nameKey')
  })

  it('selects an existing provisioning-named team over an earlier custom team in a legacy Space', async () => {
    const h = await fixture()
    const space = await h.registry.createSpace('Legacy Studio')
    const owner = await h.registry.inviteMember(space.id, null, 'Studio Owner', 'owner', 'password-studio')
    await h.ctx.org.createCircle({ name: 'Custom', purpose: 'Custom work', domains: [], spaceId: space.id })
    const existing = await h.ctx.org.createCircle({ name: 'default', purpose: 'default', domains: [], spaceId: space.id })
    const manager = h.human(owner.principalId, space.id)

    const role = await h.act('createRole', { name: 'Reviewer' }, manager)
    expect(role.ok).toBe(true)
    if (!role.ok) throw new Error('Could not create role')
    expect(h.domain.get('role', EntityId((role as { value: string }).value), manager)).toMatchObject({ team: existing.id })
    expect(h.domain.get('team', EntityId(existing.id), manager)).toMatchObject({ isDefault: true, nameKey: 'team.default' })
    expect(h.domain.query('team', {}, manager).items).toHaveLength(2)
  })

  it('lazily ensures the default team when listing teams or creating a role without an explicit team', async () => {
    const h = await fixture()
    // Pre-existing harness Space starts with 0 circles; calling createRole with omitted team succeeds immediately!
    const createdRole = await h.act('createRole', { name: 'Researcher' }, h.human(h.owner))
    expect(createdRole.ok).toBe(true)
    if (!createdRole.ok) return
    const roleId = createdRole.value as string

    const teams = h.domain.query('team', {}, h.human(h.owner)).items
    expect(teams.some(team => team['name'] === DEFAULT_TEAM_NAME && team['isDefault'] === true)).toBe(true)
    const defaultTeam = teams.find(team => team['isDefault'] === true)!
    expect(h.domain.get('role', EntityId(roleId), h.human(h.owner))).toMatchObject({
      name: 'Researcher',
      team: String(defaultTeam.id),
    })
  })
})
