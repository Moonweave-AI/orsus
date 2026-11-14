/** Host plugin for the read-only Goals page. */
import type { Context } from '@moonweaveai/cordis'
import { GoalsController } from './goals/controller.ts'
import type { Config } from './goals/controller.ts'
export { Config, inject } from './goals/controller.ts'

/** Loader name. */
export const name = 'client-ui-goals-dashboards'

/**
 * Mount the Goals controller without changing the objectives service.
 * @param ctx - Host context.
 * @param config - validated Space binding.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.plugin(GoalsController, config)
}
