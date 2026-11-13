/**
 * Member identity comparison and the org-backed bus directory.
 * @module @moonweaveai/dsh-experimental-task-market/members
 */

import type { BusDirectory } from '@moonweaveai/dsh-experimental-agent-bus'
import type { OrgService } from '@moonweaveai/dsh-experimental-org'
import type { MemberRef } from '@moonweaveai/dsh-experimental-resident/types'

/**
 * Whether two member refs name the same human or resident.
 * @param left - first member.
 * @param right - second member.
 * @returns true when both are the same kind and id.
 */
export function sameMember(left: MemberRef, right: MemberRef): boolean {
  if (left.kind === 'human') return right.kind === 'human' && left.principal === right.principal
  return right.kind === 'agent' && left.resident === right.resident
}

/**
 * Principal id stored as a Space task owner for a resident awardee.
 * @param resident - awarded resident id.
 * @returns the same text, used as `ownerPrincipalId`.
 */
export function ownerPrincipalOf(resident: string): string {
  return resident
}

function memberKey(member: MemberRef): string {
  return member.kind === 'human' ? `human:${member.principal}` : `agent:${member.resident}`
}

/**
 * Expand current circle assignments for bus `cfp` delivery.
 * @param org - organization registry.
 * @returns a directory the bus can register.
 */
export function orgBusDirectory(org: OrgService): BusDirectory {
  return {
    members: async (circleId) => {
      const seen = new Set<string>()
      const members: MemberRef[] = []
      for (const role of org.roles(circleId)) {
        for (const assignment of org.assignments(role.id)) {
          if (assignment.until !== undefined) continue
          const key = memberKey(assignment.member)
          if (seen.has(key)) continue
          seen.add(key)
          members.push(assignment.member)
        }
      }
      return members
    },
    coordinatorOf: async () => undefined,
    owner: async () => undefined,
  }
}
