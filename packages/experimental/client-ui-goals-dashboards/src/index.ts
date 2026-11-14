/** Host plugin for dashboard pages. */
import type { Context } from '@moonweaveai/cordis'
import { DashboardsController } from './dashboards/controller.ts'
import type { Config } from './dashboards/controller.ts'
export { Config, inject } from './dashboards/controller.ts'

/** Loader name. Goals and signals from sibling packages merge into this same plugin. */
export const name = 'client-ui-goals-dashboards'

/**
 * Mount the dashboard controller. It reads Space pages and does not replace objectives, signals, or workforce.
 * @param ctx - Host context.
 * @param config - validated dashboard limits.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.plugin(DashboardsController, config)
}
