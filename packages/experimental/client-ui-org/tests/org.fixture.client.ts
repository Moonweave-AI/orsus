/** One organization with a vacant role, a standalone agent, and a member without a role. */
import type { SpaceMemberEntry } from '@moonweaveai/dsh-client-ui-space/client'
import type { AgentRoster, RosterAgent } from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import type { OrgChartView } from '../src/chart/types.ts'

export const chart: OrgChartView = { canEdit: true, circles: [
  { id: 'product', revision: 1, coordinatorRoleId: 'product-coordinator', name: 'Product', responsibility: 'Ship it', roles: [
    { id: 'lead', name: 'Lead', responsibility: 'Decide', filled: true, holder: { kind: 'human', id: 'ada', name: 'Ada' } },
    { id: 'reviewer', name: 'Reviewer', responsibility: 'Review', filled: false },
  ] },
  { id: 'research', revision: 2, coordinatorRoleId: 'research-coordinator', name: 'Research', responsibility: 'Learn', parentId: 'product', roles: [
    { id: 'scout', name: 'Scout', responsibility: 'Explore', filled: true, holder: { kind: 'agent', id: 'res-1', name: 'Analyst' } },
  ] },
] }

const agent = (residentId: string, name: string, patch: Partial<RosterAgent> = {}): RosterAgent => ({
  residentId, name, status: 'active', frozen: false, revision: 1, personaPageId: `persona-${residentId}`, roles: [], ...patch,
})

export const roster: AgentRoster = {
  canManage: true,
  humans: [],
  agents: [
    agent('res-1', 'Analyst', {
      roles: [{ roleId: 'scout', role: 'Scout', circleId: 'research', circle: 'Research' }], dailySpendUsd: 1, dailyBudgetUsd: 4,
    }),
    agent('res-2', 'Drifter'),
    agent('res-3', 'Retired', { status: 'archived' }),
  ],
}

const rights = { setRole: true, rename: true, describe: true, resetPassword: true, remove: true }

export const members: readonly SpaceMemberEntry[] = [
  { principalId: 'ada', name: 'Ada', role: 'owner', human: true, roleDescription: '', self: true, can: rights },
  {
    principalId: 'grace', name: 'Grace', role: 'member', human: true, roleDescription: '', email: 'grace@example.test',
    self: false, can: rights,
  },
]
