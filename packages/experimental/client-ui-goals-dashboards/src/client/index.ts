/** Browser plugin for the dashboard main panel. */
import type { Context } from '@moonweaveai/cordis'
import { registerDashboards } from '../dashboards/mount.ts'
export { inject } from '../dashboards/mount.ts'

/**
 * Mount the dashboard browser contributions.
 * @param ctx - browser context with slots, locale, and the dashboard Remote port.
 */
export function apply(ctx: Context): void {
  registerDashboards(ctx)
}
