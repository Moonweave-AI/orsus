/** Host plugin of the Goals, dashboard, and signal radar pages. */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { Config as dashboardsConfig, DashboardsController, inject as dashboardsInject } from './dashboards/controller.ts'
import type { DashboardsConfig } from './dashboards/controller.ts'
import { Config as goalsConfig, GoalsController, inject as goalsInject } from './goals/controller.ts'
import type { GoalsConfig } from './goals/controller.ts'
import { Config as signalsConfig, SignalsController, inject as signalsInject } from './signals/controller.ts'
import type { SignalsControllerConfig } from './signals/controller.ts'

export type * from './types.ts'
export { DashboardsController } from './dashboards/controller.ts'
export { GoalsController } from './goals/controller.ts'
export { SignalsController } from './signals/controller.ts'
export type { DashboardsConfig } from './dashboards/controller.ts'
export type { GoalsConfig } from './goals/controller.ts'
export type {
  SignalsConfig, SignalsControllerConfig, SignalsControllerConfigInput,
} from './signals/controller.ts'

/** Cordis plugin name. */
export const name = 'client-ui-goals-dashboards'

/** Goals Space binding, dashboard limits, and the signal radar tunables under `signals`. */
export type PluginConfig = GoalsConfig & DashboardsConfig & SignalsControllerConfig

/** Loader config validator. `spaceId` and `signals.spaceId` are required; the dashboard limits default. */
export const Config = z.intersect([goalsConfig, dashboardsConfig, signalsConfig])

/** Host services read by any controller. */
export const inject = [...new Set([...goalsInject, ...dashboardsInject, ...signalsInject])]

/**
 * Mount the Goals controller under `goalsPage`, the dashboard controller under `dashboardPage`, and the signal radar
 * controller under `signalsPage`.
 * @param ctx - Host context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: PluginConfig): void {
  ctx.plugin(GoalsController, config)
  ctx.plugin(DashboardsController, config)
  ctx.plugin(SignalsController, config)
}
