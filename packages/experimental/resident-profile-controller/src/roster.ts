/**
 * Organization members as the viewer may see them: humans and agents with zero or more current roles.
 * @module @moonweaveai/dsh-experimental-resident-profile-controller/src/roster
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-experimental-budget'
import type {} from '@moonweaveai/dsh-experimental-duty'
import type {} from '@moonweaveai/dsh-experimental-org'
import type { MemberRef, ResidentView } from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-experimental-workforce'
import type {} from '@moonweaveai/dsh-space'
import type { RosterRole } from './types.ts'

/**
 * Read current role assignments in the circles a viewer may read: every circle for the organization owner,
 * otherwise the circles where the viewer holds a role.
 * @param ctx - Host context; without an organization registry nobody has a role.
 * @param viewer - authenticated human principal.
 * @returns a lookup from a member to its visible roles.
 */
export function visibleRoles(ctx: Context, viewer: string): (member: MemberRef) => readonly RosterRole[] {
  const org = ctx.get('org')
  if (org === undefined) return () => []
  const held = org.circles().flatMap((circle) => {
    const roles = org.roles(circle.id).flatMap(role => org.assignments(role.id)
      .filter(assignment => assignment.until === undefined)
      .map(assignment => ({
        member: assignment.member,
        role: { roleId: role.id, role: role.name, circleId: circle.id, circle: circle.name },
      })))
    return org.isOwner(viewer) || roles.some(entry => sameMember(entry.member, { kind: 'human', principal: viewer }))
      ? roles : []
  })
  return member => held.filter(entry => sameMember(entry.member, member)).map(entry => entry.role)
}

function sameMember(left: MemberRef, right: MemberRef): boolean {
  return left.kind === 'human'
    ? right.kind === 'human' && left.principal === right.principal
    : right.kind === 'agent' && left.resident === right.resident
}

/**
 * Select the model charges recorded within a period.
 * @param entries - ledger entries of one account.
 * @param since - first included time in epoch milliseconds.
 * @param until - last included time in epoch milliseconds.
 * @returns the model usage entries of the period.
 */
export function modelUsage<T extends { readonly reason: string; readonly at: number }>(
  entries: readonly T[], since: number, until: number,
): readonly T[] {
  return entries.filter(entry => entry.reason === 'model-usage' && entry.at >= since && entry.at <= until)
}

/**
 * Read an agent's recorded spending today and its daily limit.
 * @param ctx - Host context with an optional budget ledger.
 * @param resident - agent the viewer may read.
 * @param dayStart - start of the Host's day in epoch milliseconds.
 * @returns amounts in US dollars, omitted when the data is unavailable.
 */
export function dailySpend(ctx: Context, resident: ResidentView, dayStart: number): {
  readonly dailySpendUsd?: number
  readonly dailyBudgetUsd?: number
} {
  const configured = resident.charter.budget.dailyCostLimitUsd
  const ledger = ctx.get('budget')
  const account = ledger?.accountFor({ kind: 'resident', ref: resident.id })
  if (ledger === undefined || account === undefined) {
    return configured === undefined ? {} : { dailyBudgetUsd: configured }
  }
  const micros = modelUsage(ledger.entries(account.id), dayStart, Date.now())
    .reduce((total, entry) => total + entry.costMicros, 0)
  return { dailyBudgetUsd: configured ?? account.daily / 1_000_000, dailySpendUsd: micros / 1_000_000 }
}
