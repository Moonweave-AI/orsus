/**
 * Who may approve or reject one open Inbox decision now. The Inbox decision transaction and the rows that Home and
 * Inbox show use this one function.
 * @module @moonweaveai/dsh-experimental-client-ui-home-inbox/inbox/authority
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-experimental-automations'
import type { HumanInboxItem } from '@moonweaveai/dsh-experimental-human-inbox/types'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-space'
import { DECISION_KINDS } from './types.ts'
import type { InboxDecisionAuthority } from './types.ts'

/**
 * A resident, draft, proposal, or requisition decision needs the current Space owner; an Agent's request needs the
 * owner of its persona page's Space. A human-authored `approval` is an automation request: only the rule's current
 * authorizer with write access to the rule page may approve it, and that Space's owners may also reject it. Being a
 * recipient is checked separately. Other kinds need no authority.
 * @param ctx - Host context providing `spaceRegistry`, `residents`, and optionally `automations`.
 * @param item - the stored item.
 * @param member - the verified member who would decide.
 * @returns what the member may do, and which authority a refused action needs.
 */
export function decisionAuthority(ctx: Context, item: HumanInboxItem, member: VerifiedSpaceMember): InboxDecisionAuthority {
  if (!(DECISION_KINDS as readonly string[]).includes(item.kind)) return { canApprove: true, canReject: true }
  const owner = ctx.spaceRegistry.listMembers(member.spaceId).some(row =>
    row.principalId === member.principalId && row.status === 'active' && row.role === 'owner')
  if (item.kind === 'approval' && item.from.kind === 'human') {
    // Without the automation record nobody can approve: an automation that loads later would run an approved action.
    const rule = ctx.get('automations')?.approvalAuthority(item.id)
    const canApprove = rule !== undefined && rule.authorizer === member.principalId && canWritePage(ctx, rule.scopePage, member)
    // A removed or reassigned rule names no page, so any recipient who owns their current Space may clear it.
    const ownsRuleSpace = owner && (rule === undefined || ctx.spaceRegistry.getPage(rule.scopePage)?.spaceId === member.spaceId)
    const canReject = canApprove || ownsRuleSpace
    return canApprove ? { canApprove, canReject } : { canApprove, canReject, limit: 'authorizer' }
  }
  // An Agent's request is decided in the Space that holds its persona page.
  const allowed = owner && (item.from.kind !== 'agent'
    || ctx.residents.get(item.from.resident)?.charter.personaPage.spaceId === member.spaceId)
  return allowed ? { canApprove: true, canReject: true } : { canApprove: false, canReject: false, limit: 'owner' }
}

function canWritePage(ctx: Context, pageId: string, member: VerifiedSpaceMember): boolean {
  const registry = ctx.spaceRegistry
  if (registry.getPage(pageId)?.spaceId !== member.spaceId) return false
  try {
    registry.assertPageAction(pageId, member.principalId, 'write')
  } catch (error: unknown) {
    if (error instanceof Error && error.name === 'SpaceStateError') return false
    throw error
  }
  return true
}
