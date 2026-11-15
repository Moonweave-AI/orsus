/** Register the package's Web pages once their Remote methods are available. */
import type { Context } from '@moonweaveai/cordis'
import { inject as homeInject, registerHome } from '../home/mount.ts'
import { inject as inboxInject, registerInbox } from '../inbox/mount.ts'
import { inject as plannerInject, registerPlanner } from '../planner/mount.ts'

/** Browser services used when registering the pages. */
export const pagesInject = [...new Set([homeInject, inboxInject, plannerInject].flat())]

/**
 * Register the Web panels and their sidebar entries.
 * @param ctx - Client Context with the page services and Remote methods.
 */
export function registerPages(ctx: Context): void {
  registerHome(ctx)
  registerInbox(ctx)
  registerPlanner(ctx)
}
