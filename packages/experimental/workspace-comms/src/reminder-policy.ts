/**
 * Authority over the sender and recipients of Schedule reminders that a signed-in member sets over RPC.
 * @module @moonweaveai/cantilune-experimental-workspace-comms/reminder-policy
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-space-peer-auth'
import type {} from '@moonweaveai/cantilune-schedule'
import type {} from '@moonweaveai/cantilune-space'

/**
 * Register a Schedule reminder policy while `schedule`, `verifiedSpaceMember` and `spaceRegistry` are all mounted.
 * A reminder set through a Remote call is accepted only when its `from` is the authenticated member and every recipient
 * is an active member of that member's Space. Trusted in-process callers (no Remote invocation) are not checked.
 * @param ctx - Host context; the policy is removed with it.
 */
export function registerScheduleReminderPolicy(ctx: Context): void {
  ctx.inject(['schedule', 'verifiedSpaceMember', 'spaceRegistry'], (scope) => {
    scope.effect(() => scope.schedule.registerReminderPolicy((reminder, invocation) => {
      if (invocation === undefined) return undefined
      const member = scope.verifiedSpaceMember(invocation.peer)
      if (member === undefined) return 'A reminder can only be set by a signed-in Space member.'
      if (reminder.from !== member.principalId) return 'A reminder is sent in the name of the member who sets it.'
      const active = new Set(scope.spaceRegistry.listMembers(member.spaceId)
        .filter(row => row.status === 'active').map(row => row.principalId))
      return reminder.to.every(principal => active.has(principal)) ? undefined : 'Every reminder recipient must be a member of the Space.'
    }), 'inbox.schedule-reminder-policy')
  })
}
