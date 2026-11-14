/** Deterministic Inbox and organization-chart data shared by the view benchmark harness page and its Node orchestration. */

import type { InboxRow } from '../../packages/experimental/client-ui-home-inbox/src/inbox/types.ts'
import type { OrgChartView, OrgCircleView, OrgHeartbeat, OrgMemberView } from '../../packages/experimental/client-ui-org/src/chart/types.ts'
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
      from,
      fromAgent: true,
      createdAt: GENERATED_AT - index * 90_000,
      basis: decides
        ? { trigger: `feed item ${index}`, triage: 'worth a human decision', facts: [`fact-${index}-a`, `fact-${index}-b`], diff: `- old ${index}\n+ new ${index}` }
        : {},
    }
  })
}

const HEARTBEATS: readonly OrgHeartbeat[] = ['running', 'idle', 'warning']

/**
 * Build the organization chart: 120 circles of 12 members, one coordinator each, a mix of residents and humans.
 * @returns the chart view.
 */
export function syntheticChart(): OrgChartView {
  const circles = Array.from({ length: CIRCLE_COUNT }, (_, circle): OrgCircleView => {
    const members = Array.from({ length: MEMBERS_PER_CIRCLE }, (_, index): OrgMemberView => {
      const agent = index % 4 !== 3
      return {
        kind: agent ? 'agent' : 'human',
        id: `member-${circle}-${index}`,
        name: `Member ${circle}.${index}`,
        role: `Role ${index}`,
        roleId: `role-${circle}-${index}`,
        coordinator: index === 0,
        ...agent ? {
          heartbeat: HEARTBEATS[(circle + index) % HEARTBEATS.length] as OrgHeartbeat,
          lastActivityAt: GENERATED_AT - (circle + index) * 60_000,
          autonomyLevel: (index % 5) as 0 | 1 | 2 | 3 | 4,
        } : {},
      }
    })
    return {
      id: `circle-${circle}`,
      name: `Circle ${circle}`,
      purpose: `Keeps work area ${circle} moving`,
      domains: [`area-${circle % 9}`, `area-${(circle + 3) % 9}`],
      ...circle > 0 ? { parentName: `Circle ${Math.floor(circle / 4)}` } : {},
      roles: members.map(member => ({ id: member.roleId, name: member.role, purpose: `Purpose of ${member.role}`, filled: true })),
      members,
      heartbeat: HEARTBEATS[circle % HEARTBEATS.length] as OrgHeartbeat,
      autonomyLevel: (circle % 5) as 0 | 1 | 2 | 3 | 4,
    }
  })
  return { generatedAt: GENERATED_AT, circles }
}
