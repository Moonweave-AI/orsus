/** Deterministic organization data shared by the view benchmark harness page and its Node orchestration. */

import type { SpaceMemberDirectory, SpaceMemberEntry } from '../../packages/client/ui-space/src/client/member-directory.ts'
import type { OrgChartView, OrgCircleView, OrgRoleHolder, OrgRoleView } from '../../packages/experimental/client-ui-org/src/chart/types.ts'
import type { AgentRoster, RosterAgent } from '../../packages/experimental/resident-profile-controller/src/types.ts'

/** Circles in the organization chart. */
export const CIRCLE_COUNT = 120
/** Members per circle. */
export const MEMBERS_PER_CIRCLE = 12
/** Fixed assembly instant, so no rendered time depends on the clock. */
export const GENERATED_AT = Date.UTC(2026, 10, 12, 12, 0, 0)

/** Holder of one role slot: three agents, then one human. */
function holderOf(circle: number, index: number): OrgRoleHolder {
  return { kind: index % 4 !== 3 ? 'agent' : 'human', id: `member-${circle}-${index}`, name: `Member ${circle}.${index}` }
}

/** Every filled role slot in circle order. */
function slots(): readonly { readonly circle: number; readonly index: number; readonly holder: OrgRoleHolder }[] {
  return Array.from({ length: CIRCLE_COUNT * MEMBERS_PER_CIRCLE }, (_, slot) => {
    const circle = Math.floor(slot / MEMBERS_PER_CIRCLE)
    const index = slot % MEMBERS_PER_CIRCLE
    return { circle, index, holder: holderOf(circle, index) }
  })
}

/**
 * Build the organization structure: 120 circles of 12 filled roles, held by agents and humans.
 * @returns the chart view.
 */
export function syntheticChart(): OrgChartView {
  const circles = Array.from({ length: CIRCLE_COUNT }, (_, circle): OrgCircleView => ({
    id: `circle-${circle}`,
    revision: 1,
    name: `Circle ${circle}`,
    responsibility: `Keeps work area ${circle} moving`,
    coordinatorRoleId: `role-${circle}-0`,
    ...circle > 0 ? { parentId: `circle-${Math.floor(circle / 4)}` } : {},
    roles: Array.from({ length: MEMBERS_PER_CIRCLE }, (_, index): OrgRoleView => ({
      id: `role-${circle}-${index}`, name: `Role ${index}`, responsibility: `Responsibility of Role ${index}`,
      filled: true, holder: holderOf(circle, index),
    })),
  }))
  return { canEdit: true, circles }
}

/**
 * Build the agent roster for the agent holders, each with a daily spend and budget.
 * @returns the roster.
 */
export function syntheticRoster(): AgentRoster {
  const agents = slots().filter(slot => slot.holder.kind === 'agent').map(({ circle, index, holder }): RosterAgent => ({
    residentId: holder.id, name: holder.name, status: 'active', frozen: (circle + index) % 7 === 0, revision: 1,
    personaPageId: `persona-${holder.id}`, dailySpendUsd: (circle + index) % 5, dailyBudgetUsd: 4,
    roles: [{ roleId: `role-${circle}-${index}`, role: `Role ${index}`, circleId: `circle-${circle}`, circle: `Circle ${circle}` }],
  }))
  return { canManage: true, humans: [], agents }
}

/**
 * Build the Space member directory for the human holders.
 * @returns the directory.
 */
export function syntheticDirectory(): SpaceMemberDirectory {
  const can = { setRole: false, rename: false, describe: false, resetPassword: false, remove: false }
  const members = slots().filter(slot => slot.holder.kind === 'human').map(({ holder }): SpaceMemberEntry => ({
    principalId: holder.id, name: holder.name, role: 'member', human: true, roleDescription: '', self: false, can,
  }))
  return {
    status: 'ready', spaceId: 'bench-space', spaceTitle: 'Bench', identity: 'bench-space:bench-member',
    signedInName: null, members, canInvite: false, invitableRoles: [], error: null,
  }
}
