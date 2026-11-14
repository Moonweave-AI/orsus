/** Host plugin of the dashboard pages and the signal radar. */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { Config as dashboardsConfig, DashboardsController, inject as dashboardsInject } from './dashboards/controller.ts'
import type { DashboardsConfig } from './dashboards/controller.ts'
import { Config as signalsConfig, SignalsController, inject as signalsInject } from './signals/controller.ts'
import type { SignalsControllerConfig } from './signals/controller.ts'

export * from './signals/types.ts'
export { DashboardsController } from './dashboards/controller.ts'
export { SignalsController } from './signals/controller.ts'
export type { DashboardsConfig } from './dashboards/controller.ts'
export type {
  SignalsConfig, SignalsControllerConfig, SignalsControllerConfigInput,
} from './signals/controller.ts'

/** Cordis plugin name. */
export const name = 'client-ui-goals-dashboards'

/** Dashboard limits plus the signal radar tunables under `signals`. */
export type PluginConfig = DashboardsConfig & SignalsControllerConfig

/** Loader config validator. `signals.spaceId` is required; the dashboard limits default. */
export const Config = z.intersect([dashboardsConfig, signalsConfig])

/** Host services read by either controller. */
export const inject = [...new Set([...dashboardsInject, ...signalsInject])]

/**
 * Mount the dashboard controller under `dashboardPage` and the signal radar controller under `signalsPage`.
 * @param ctx - Host context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: PluginConfig): void {
  ctx.plugin(DashboardsController, config)
  ctx.plugin(SignalsController, config)
}
