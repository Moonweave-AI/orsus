import { describe, expect, it } from 'vitest'
import { CircleId, RoleId } from '@moonweaveai/dsh-experimental-org'
import type { OrgService } from '@moonweaveai/dsh-experimental-org'
import { ResidentId, type MemberRef } from '@moonweaveai/dsh-experimental-resident/types'
import { orgBusDirectory, ownerPrincipalOf, sameMember } from '../src/members.ts'

const human: MemberRef = { kind: 'human', principal: 'ada' }
const agent: MemberRef = { kind: 'agent', resident: ResidentId('r1') }
const other: MemberRef = { kind: 'agent', resident: ResidentId('r2') }

describe('member helpers', () => {
  it('compares members and expands open circle assignments for the bus', async () => {
    expect(sameMember(human, { kind: 'human', principal: 'ada' })).toBe(true)
    expect(sameMember(human, { kind: 'human', principal: 'bo' })).toBe(false)
    expect(sameMember(human, agent)).toBe(false)
    expect(sameMember(agent, human)).toBe(false)
    expect(sameMember(agent, { kind: 'agent', resident: ResidentId('r1') })).toBe(true)
    expect(sameMember(agent, other)).toBe(false)
    expect(ownerPrincipalOf('res-1')).toBe('res-1')
    const coordRole = RoleId('role-coord')
    const extraRole = RoleId('role-extra')
    const orgParts: Partial<OrgService> = {
      roles: (circleId: CircleId) => {
        expect(String(circleId)).toBe('circle-1')
        return [
          { id: coordRole, circleId, name: 'Coordinator', purpose: 'p', accountabilities: [] },
          { id: extraRole, circleId, name: 'Maker', purpose: 'p', accountabilities: [] },
        ]
      },
      assignments: (roleId: RoleId) => {
        if (roleId === coordRole) {
          return [
            { roleId, member: agent, since: 1 },
            { roleId, member: agent, since: 2 },
          ]
        }
        return [
          { roleId, member: other, since: 1 },
          { roleId, member: human, since: 1 },
          { roleId, member: human, since: 2, until: 9 },
        ]
      },
    }
    const org = orgParts as OrgService
    const directory = orgBusDirectory(org)
    const members = await directory.members(CircleId('circle-1'))
    expect(members).toEqual([agent, other, human])
    expect(await directory.coordinatorOf(agent)).toBeUndefined()
    expect(await directory.owner()).toBeUndefined()
  })
})
