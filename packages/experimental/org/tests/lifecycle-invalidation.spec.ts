/** A02 organization lifecycle invariants: distinct typed IDs, post-commit change events, vacancy, and refusal paths. */

import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { OrgId, PrincipalId, SpaceId } from '@moonweaveai/orsus-storage-domain'
import {
  CircleId, Config, createOrgPlugin, OrgAssignmentInvalid, OrgCircleChangeRefused, OrgInvalid, RoleId,
  seatIdOf, SeatId,
} from '../src/index.ts'
import type { OrgChange } from '../src/index.ts'

async function mountOrg() {
  const clock = createFakeClock(new Date(1000))
  const ctx = new Context()
  await mountMemoryStorageDomain(ctx)
  ctx.provide('humanInbox', { post: async () => ({ id: 'esc-1' }) } as never)
  let seq = 0
  await ctx.plugin(
    createOrgPlugin({ clock, ids: () => `id-${++seq}` }),
    Config({ ownerPrincipal: 'owner-1' }),
  )
  return { ctx, clock }
}

describe('A02 org typed ids and post-commit invalidation', () => {
  it('keeps Space, Org, Circle, Role, Resident, Principal, and Seat IDs statically distinct', () => {
    const spaceId = SpaceId('space-1')
    const orgId = OrgId('org-1')
    const circleId = CircleId('circle-1')
    const roleId = RoleId('role-1')
    const residentId = ResidentId('resident-1')
    const principalId = PrincipalId('principal-1')
    const seatA = seatIdOf({ roleId, since: 1000 })
    const seatB = seatIdOf({ roleId, since: 2000 })

    expect(seatA).toBe(SeatId('role-1@1000'))
    expect(seatA).not.toBe(seatB)
    expect([spaceId, orgId, circleId, roleId, residentId, principalId, seatA]).toHaveLength(7)

    // Compile-time non-interchangeability proofs:
    // @ts-expect-error SpaceId is not assignable to OrgId.
    const _wrongOrg: OrgId = spaceId
    // @ts-expect-error CircleId is not assignable to ResidentId.
    const _wrongResident: ResidentId = circleId
    // @ts-expect-error RoleId is not assignable to SeatId.
    const _wrongSeat: SeatId = roleId
    // @ts-expect-error PrincipalId is not assignable to ResidentId.
    const _wrongAgent: ResidentId = principalId
    void [_wrongOrg, _wrongResident, _wrongSeat, _wrongAgent]
  })

  it('emits post-commit OrgChange events for circle, role, and assignment lifecycle transitions and isolates failing listeners', async () => {
    const { ctx, clock } = await mountOrg()
    try {
      const events: OrgChange[] = []
      const stop = ctx.org.onChange(change => events.push(change))
      const stopFailing = ctx.org.onChange(() => {
        throw new Error('subscriber boom')
      })

      const root = await ctx.org.createCircle({ name: 'Core', purpose: 'Core ops', domains: ['ops'] })
      const sibling = await ctx.org.createCircle({ name: 'Field', purpose: 'Field ops', domains: ['field'] })
      const updated = await ctx.org.updateCircle(root.id, { name: 'Core Team' })
      expect(updated.name).toBe('Core Team')
      // No-op update must not emit a redundant invalidation event.
      const beforeNoop = events.length
      await ctx.org.updateCircle(root.id, { name: 'Core Team' })
      expect(events).toHaveLength(beforeNoop)

      const role = await ctx.org.createRole({
        circleId: root.id, name: 'Lead', purpose: 'Lead ops', accountabilities: ['ship'],
      })
      await ctx.org.updateRole(role.id, { name: 'Ops Lead', purpose: 'Lead ops', accountabilities: ['ship', 'review'] })

      const firstSeat = await ctx.org.assign(role.id, { kind: 'human', principal: 'owner-1' })
      // Held role cannot be deleted; circle with held role cannot be archived.
      await expect(ctx.org.deleteRole(role.id)).rejects.toBeInstanceOf(OrgAssignmentInvalid)
      await expect(ctx.org.setCircleArchived(root.id, true, {})).rejects.toBeInstanceOf(OrgCircleChangeRefused)

      await clock.advance(10)
      const secondSeat = await ctx.org.handoffAssignment(firstSeat, { kind: 'agent', resident: ResidentId('res-1') })
      expect(seatIdOf(secondSeat)).not.toBe(seatIdOf(firstSeat))
      const countAfterHandoff = events.length
      // Idempotent replay must return the original result without emitting another change event.
      const replayed = await ctx.org.handoffAssignment(firstSeat, { kind: 'agent', resident: ResidentId('res-1') })
      expect(replayed).toEqual(secondSeat)
      expect(events).toHaveLength(countAfterHandoff)

      await clock.advance(10)
      await ctx.org.endAssignment(role.id)
      // Vacant role can now be moved, deleted, and restored.
      await ctx.org.moveRole(role.id, sibling.id)
      await ctx.org.deleteRole(role.id)
      await ctx.org.restoreRole(role.id)
      await ctx.org.createRole({
        id: root.coordinatorRole,
        circleId: root.id,
        name: 'Coordinator',
        purpose: 'Coordinate circle',
        accountabilities: ['coordinate'],
      })
      await expect(ctx.org.deleteRole(root.coordinatorRole)).rejects.toBeInstanceOf(OrgInvalid)

      await ctx.org.setCircleArchived(root.id, true, {})
      await ctx.org.setCircleArchived(root.id, false, {})

      const kinds = events.map(event => event.kind)
      expect(kinds).toEqual([
        'circle-created',
        'circle-created',
        'circle-updated',
        'role-created',
        'role-updated',
        'assignment-opened',
        'assignment-handed-off',
        'assignment-ended',
        'role-moved',
        'role-deleted',
        'role-restored',
        'role-created',
        'circle-archived',
        'circle-restored',
      ])

      stop()
      stopFailing()
      const frozen = events.length
      await ctx.org.updateCircle(sibling.id, { name: 'Field Ops' })
      expect(events).toHaveLength(frozen)
    } finally {
      vi.restoreAllMocks()
      await ctx.fiber.dispose()
    }
  })
})
