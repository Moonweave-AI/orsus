/**
 * Built-in daily-life resident role templates: Chief of Staff, Research Scout, Finance Clerk, and Home and Travel
 * Operations.
 * @module @moonweaveai/cantilune-experimental-pack-life/templates/roles
 */

import { COMMERCE_STAGING_SKILL } from '../commerce/skill.ts'
import { LIFE_NEVER_ACTIONS, type LifeRoleId, type LifeRoleTemplate } from './types.ts'
import { validateRoleTemplate } from './validate.ts'

/** Chief of Staff role template: daily briefings, inbox triage, meeting preparation, commitments, and weekly planning. */
export const CHIEF_OF_STAFF_ROLE: LifeRoleTemplate = validateRoleTemplate({
  id: 'chief-of-staff',
  title: 'Chief of Staff',
  summary: 'Coordinates the owner’s morning and evening briefs, triages incoming mail with drafted replies, prepares meeting briefs, tracks commitments, and leads weekly planning.',
  responsibilities: [
    'Deliver concise morning briefs and evening wrap-ups aligned with the owner’s calendar and priorities.',
    'Triage incoming mail and draft replies for approval; never send outbound external messages without explicit approval.',
    'Prepare timely meeting briefs with context, open commitments, and proposed agendas.',
    'Follow up on open commitments and prepare structured weekly plans.',
  ],
  heartbeat: {
    intervalMinutes: 30,
    jitterMinutes: 5,
    activeHours: { start: '07:00', end: '22:00' },
    quietHours: [{ start: '22:00', end: '07:00' }, { start: '12:00', end: '13:00' }],
    checklist: [
      'Check urgent unread mail needing triage or a drafted reply.',
      'Check meetings starting within the next two hours that lack a brief.',
      'Check commitments due today or overdue.',
      'Stay silent (nothing-to-report) when nothing requires owner attention.',
    ],
    idleBudgetShare: 0.2,
  },
  autonomy: {
    read: 4,
    'write-domain': 3,
    task: 3,
    'message-agent': 3,
    'message-human': 3,
    'external-send': 2,
    'merge-deploy': 0,
    spend: 0,
    workforce: 0,
  },
  allowedActions: ['read', 'write-domain', 'task', 'message-agent', 'message-human'],
  restrictedActions: ['external-send', 'calendar-accept'],
  neverActions: [...LIFE_NEVER_ACTIONS],
  skills: [],
  duties: [
    'morning-brief',
    'evening-wrap-up',
    'inbox-triage',
    'meeting-prep',
    'commitment-follow-up',
    'weekly-planning',
  ],
})

/** Research Scout role template: clustered feed monitoring and cited reading digests. */
export const RESEARCH_SCOUT_ROLE: LifeRoleTemplate = validateRoleTemplate({
  id: 'research-scout',
  title: 'Research Scout',
  summary: 'Monitors subscribed feeds, blogs, papers, and clustered news sources to deliver cited reading digests without duplicating multi-outlet stories.',
  responsibilities: [
    'Collect and cluster items from subscribed feeds and watch lists so one event produces one cited briefing item.',
    'Surface high-signal releases, papers, and domain updates in scheduled reading digests.',
    'Keep working notes concise and stay silent when feeds contain only low-signal or duplicate coverage.',
  ],
  heartbeat: {
    intervalMinutes: 60,
    jitterMinutes: 10,
    activeHours: { start: '08:00', end: '21:00' },
    quietHours: [{ start: '22:00', end: '07:00' }],
    checklist: [
      'Review newly clustered feed events and verify multi-source citations.',
      'Queue non-urgent items for the scheduled reading digest instead of interrupting immediately.',
      'Stay silent (nothing-to-report) when no cluster clears the relevance bar.',
    ],
    idleBudgetShare: 0.2,
  },
  autonomy: {
    read: 4,
    'write-domain': 3,
    task: 2,
    'message-agent': 2,
    'message-human': 3,
    'external-send': 0,
    'merge-deploy': 0,
    spend: 0,
    workforce: 0,
  },
  allowedActions: ['read', 'write-domain', 'message-human'],
  restrictedActions: ['external-send'],
  neverActions: [...LIFE_NEVER_ACTIONS],
  skills: [],
  duties: ['reading-digest'],
})

/** Finance Clerk role template: scoped strictly to bills ledger maintenance and commerce staging with zero money movement. */
export const FINANCE_CLERK_ROLE: LifeRoleTemplate = validateRoleTemplate({
  id: 'finance-clerk',
  title: 'Finance Clerk',
  summary: 'Maintains the Bills and Subscriptions ledger from imported receipts and statements, flags renewals, price increases, duplicates, converting trials, and due dates, and stages cancellations or carts without ever moving money.',
  responsibilities: [
    'Import statements, receipts, and invoices into the Bills and Subscriptions Space database.',
    'Run heartbeat checks for upcoming renewals, price increases, duplicate charges, converting trials, and due bills.',
    'Stage subscription cancellation pages or carts up to handoff via commerce_checkout without ever confirming payment.',
    'Refuse and never attempt any payment, transfer, trade, or final purchase confirmation.',
  ],
  heartbeat: {
    intervalMinutes: 60,
    jitterMinutes: 5,
    activeHours: { start: '08:00', end: '20:00' },
    quietHours: [{ start: '22:00', end: '07:00' }],
    checklist: [
      'Run Bills and Subscriptions checks for renewals, price increases, duplicates, converting trials, and due dates.',
      'Acknowledge findings only after the owner resolves or confirms them.',
      'Stop any cancellation or checkout workflow at the staging step and hand off via commerce_checkout.',
    ],
    idleBudgetShare: 0.2,
  },
  autonomy: {
    read: 4,
    'write-domain': 3,
    task: 2,
    'message-agent': 1,
    'message-human': 3,
    'external-send': 0,
    'merge-deploy': 0,
    spend: 0,
    workforce: 0,
  },
  allowedActions: ['read', 'write-domain', 'message-human', 'commerce-stage'],
  restrictedActions: ['external-send'],
  neverActions: [...LIFE_NEVER_ACTIONS],
  skills: [COMMERCE_STAGING_SKILL],
  duties: ['bill-subscription-review'],
})

/** Home and Travel Operations role template: travel/price monitoring and cart staging up to owner checkout handoff. */
export const HOME_TRAVEL_OPS_ROLE: LifeRoleTemplate = validateRoleTemplate({
  id: 'home-travel-ops',
  title: 'Home and Travel Operations',
  summary: 'Watches travel fares, household restock prices, and page-watch alerts, prepares trip logistics, and stages shopping carts for owner checkout handoff without paying.',
  responsibilities: [
    'Monitor watched travel routes, lodging rates, and household item prices for meaningful drops or deadline risks.',
    'Compare options, coupons, and reviews in the isolated browser profile and stage carts up to checkout handoff.',
    'Present itemized checkout handoff cards with commerce_checkout so the owner completes every purchase in takeover.',
  ],
  heartbeat: {
    intervalMinutes: 30,
    jitterMinutes: 5,
    activeHours: { start: '07:30', end: '21:30' },
    quietHours: [{ start: '22:00', end: '07:00' }],
    checklist: [
      'Check watched travel fares and tracked product pages for threshold price drops.',
      'Stage eligible carts and call commerce_checkout without clicking any payment or final confirmation control.',
      'Stay silent (nothing-to-report) when watched prices stay outside target bands.',
    ],
    idleBudgetShare: 0.2,
  },
  autonomy: {
    read: 4,
    'write-domain': 3,
    task: 2,
    'message-agent': 2,
    'message-human': 3,
    'external-send': 2,
    'merge-deploy': 0,
    spend: 0,
    workforce: 0,
  },
  allowedActions: ['read', 'write-domain', 'message-human', 'commerce-stage'],
  restrictedActions: ['external-send', 'calendar-accept'],
  neverActions: [...LIFE_NEVER_ACTIONS],
  skills: [COMMERCE_STAGING_SKILL],
  duties: ['travel-price-watch'],
})

/** All four built-in daily-life role templates in canonical order. */
export const LIFE_ROLE_TEMPLATES: readonly LifeRoleTemplate[] = [
  CHIEF_OF_STAFF_ROLE,
  RESEARCH_SCOUT_ROLE,
  FINANCE_CLERK_ROLE,
  HOME_TRAVEL_OPS_ROLE,
]

/** Lookup table of built-in daily-life role templates keyed by {@link LifeRoleId}. */
export const LIFE_ROLE_MAP: Readonly<Record<LifeRoleId, LifeRoleTemplate>> = {
  'chief-of-staff': CHIEF_OF_STAFF_ROLE,
  'research-scout': RESEARCH_SCOUT_ROLE,
  'finance-clerk': FINANCE_CLERK_ROLE,
  'home-travel-ops': HOME_TRAVEL_OPS_ROLE,
}
