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

    // Post an open visible proposal item in the active Space, plus items that MUST NOT show in waiting:
    // 1. Foreign Space proposal
    // 2. Hidden inline approval item
    // 3. Deferred / snoozed proposal item
    const visibleItem = await h.inbox.post({
      kind: 'proposal',
      from: { kind: 'agent', resident: ResidentId(scout.id) },
      to: [h.owner],
      title: 'Review release notes',
      body: 'Ready for review',
      spaceId: h.space.id,
      section: 'proposal',
    })
    await h.inbox.post({
      kind: 'proposal',
      from: { kind: 'agent', resident: ResidentId(scout.id) },
      to: [h.owner],
      title: 'Foreign space task',
      body: 'Should not leak',
      spaceId: otherSpace.id,
      section: 'proposal',
    })
    await h.inbox.post({
      kind: 'approval',
      from: { kind: 'agent', resident: ResidentId(scout.id) },
      to: [h.owner],
      title: 'Inline shell approval',
      body: 'Hidden from inbox',
      spaceId: h.space.id,
      section: 'approval',
    })
    const deferredItem = await h.inbox.post({
      kind: 'proposal',
      from: { kind: 'agent', resident: ResidentId(scout.id) },
      to: [h.owner],
      title: 'Snoozed proposal',
      body: 'Later',
      spaceId: h.space.id,
      section: 'proposal',
    })
    Object.assign(deferredItem, {
      snoozedFor: [{ principal: h.owner, until: Date.now() + 60_000 }],
    })

    // Only the active-Space non-deferred visible proposal appears in Scout's waiting list!
    const before = h.domain.get('person', EntityId(scout.id), h.human(h.owner))!
    expect(before['waiting']).toEqual([
      expect.objectContaining({ id: visibleItem.id, title: 'Review release notes' }),
    ])

    // Clearing the inbox item and firing humanInbox.onChange immediately announces a person patch with cleared waiting!
    h.changes.length = 0
    await h.inbox.decide(visibleItem.id, 'approved')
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
  it('auto-provisions a renameable default team on createSpace and preserves isDefault after rename', async () => {
    const h = await fixture()
    const created = await h.act('createSpace', { name: 'Studio' }, h.human(h.owner))
    expect(created.ok).toBe(true)
    if (!created.ok) return
    const newSpaceId = created.value as string

    const teams = h.domain.query('team', {}, h.human(h.owner, newSpaceId)).items
    expect(teams).toHaveLength(1)
    expect(teams[0]).toMatchObject({ name: DEFAULT_TEAM_NAME, isDefault: true })

    // Rename default team -> stays real and keeps isDefault: true.
    const renamed = await h.act('renameTeam', {
      id: String(teams[0]!.id),
      name: 'Core Squad',
    }, h.human(h.owner, newSpaceId))
    expect(renamed.ok).toBe(true)
    expect(h.domain.get('team', teams[0]!.id, h.human(h.owner, newSpaceId))).toMatchObject({
      name: 'Core Squad',
      isDefault: true,
    })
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
