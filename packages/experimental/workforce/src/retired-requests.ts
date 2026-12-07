/**
 * Close the Inbox decisions that no process acts on: requisitions, assembly approvals, offboarding, rehire, and
 * skill promotion requests. Their stored Workforce rows are not changed.
 * @module @moonweaveai/cantilune-experimental-workforce/retired-requests
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-human-inbox'

/** Prefix of the Inbox trigger of every Workforce decision request. */
export const WORKFORCE_TRIGGER_PREFIX = 'workforce:'

/**
 * Expire open Workforce decision requests as soon as the Inbox is mounted, including one that mounts later.
 * A failure is logged and leaves Workforce admission mounted. No charter resolver accepts a decision on these
 * requests, so one that stays open grants nothing.
 * @param ctx - Workforce plugin scope.
 * @returns after the mount is registered and, when the Inbox is present, after its open requests were expired.
 */
export async function mountRetiredRequests(ctx: Context): Promise<void> {
  await ctx.inject(['humanInbox'], async (scope) => {
    try {
      await scope.humanInbox.expireRetiredRequests(WORKFORCE_TRIGGER_PREFIX,
        'closed because the Workforce request process was removed')
    } catch (error) {
      scope.logger.error('workforce: open Workforce requests could not be closed. Deciding one grants nothing; '
        + `restart Workforce after repairing the cause: ${String(error)}`)
    }
  })
}
