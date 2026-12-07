/**
 * The organization-backed bus directory that expands circle targets.
 * @module @moonweaveai/cantilune-experimental-agent-bus/org-directory
 */

import type { OrgService } from '@moonweaveai/cantilune-experimental-org'
import type { MemberRef } from '@moonweaveai/cantilune-experimental-resident/types'
import { memberKey } from './frame.ts'
import type { BusDirectory } from './types.ts'

/**
 * Expand a circle to the members holding an open assignment in any of its roles, each once in role order.
 * It names no coordinator or owner.
 * @param org - organization registry.
 * @returns a directory the bus can register.
 */
export function orgBusDirectory(org: Pick<OrgService, 'roles' | 'assignments'>): BusDirectory {
  return {
    members: circleId => new Promise((resolve) => {
      const members = new Map<string, MemberRef>()
      for (const role of org.roles(circleId)) {
        for (const assignment of org.assignments(role.id)) {
          if (assignment.until === undefined) members.set(memberKey(assignment.member), assignment.member)
        }
      }
      resolve([...members.values()])
    }),
    coordinatorOf: () => Promise.resolve(undefined),
    owner: () => Promise.resolve(undefined),
  }
}
