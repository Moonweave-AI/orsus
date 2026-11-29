/** Deterministic Inbox and organization data shared by the view benchmark harness page and its Node orchestration. */

import type { InboxRow } from '../../packages/experimental/client-ui-home-inbox/src/inbox/types.ts'
import type { SpaceMemberDirectory, SpaceMemberEntry } from '../../packages/client/ui-space/src/client/member-directory.ts'
import type { OrgChartView, OrgCircleView, OrgRoleHolder, OrgRoleView } from '../../packages/experimental/client-ui-org/src/chart/types.ts'
import type { AgentRoster, RosterAgent } from '../../packages/experimental/resident-profile-controller/src/types.ts'
import { seededRandom } from './view-support.client.ts'

/** Items in the Inbox's `important` section; the Inbox scan limit default is 500 items in all. */
export const INBOX_IMPORTANT_COUNT = 400
/** Items in the `other` section. */
export const INBOX_OTHER_COUNT = 100
/** Circles in the organization chart. */
export const CIRCLE_COUNT = 120
/** Members per circle. */
export const MEMBERS_PER_CIRCLE = 12
/** Fixed assembly instant, so no rendered time depends on the clock. */
export const GENERATED_AT = Date.UTC(2026, 10, 12, 12, 0, 0)

const KINDS = ['approval', 'draft', 'proposal', 'requisition', 'mention', 'alert'] as const
const TOPICS = ['vendor invoice', 'release note', 'staffing change', 'budget alert', 'customer reply', 'access request', 'deploy window'] as const
const SENDERS = ['Mira (analyst)', 'Tomas (planner)', 'Ines (reviewer)', 'Kofi (steward)', 'Dara (scheduler)'] as const

/**
 * Build the Inbox rows: newest first, every fifth in `other` (100) and the rest in `important` (400), all open.
 * @returns 500 rows.
 */
export function syntheticInbox(): InboxRow[] {
  const random = seededRandom(20_261_112)
  return Array.from({ length: INBOX_IMPORTANT_COUNT + INBOX_OTHER_COUNT }, (_, index): InboxRow => {
    const kind = KINDS[index % KINDS.length] as (typeof KINDS)[number]
    const topic = TOPICS[Math.floor(random() * TOPICS.length)] as (typeof TOPICS)[number]
    const from = SENDERS[index % SENDERS.length] as (typeof SENDERS)[number]
    const decides = kind === 'approval' || kind === 'draft' || kind === 'proposal' || kind === 'requisition'
    return {
      id: `inbox-${index}`,
      kind,
      title: `${topic} ${index}`,
      body: `Synthetic ${kind} about the ${topic}. `.repeat(1 + Math.floor(random() * 4)),
      section: index % 5 === 4 ? 'other' : 'important',
      storedSection: 'inbox',
      state: 'open',
      read: false,
      from,
      fromAgent: true,
      createdAt: GENERATED_AT - index * 90_000,
      basis: decides
        ? { trigger: `feed item ${index}`, triage: 'worth a human decision', facts: [`fact-${index}-a`, `fact-${index}-b`], diff: `- old ${index}\n+ new ${index}` }
        : {},
    }
  })
}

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
