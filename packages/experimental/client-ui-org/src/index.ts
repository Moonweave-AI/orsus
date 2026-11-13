/**
 * Host half of the organization chart. The browser half is `./client`.
 * @module @moonweaveai/dsh-experimental-client-ui-org
 */

import type { Context } from '@moonweaveai/cordis'
import {
  Config as chartConfig, OrgChartController, type OrgChartControllerConfig,
} from './chart/controller.ts'

export * from './chart/types.ts'
export { OrgChartController, inject } from './chart/controller.ts'
export type { OrgChartConfig, OrgChartControllerConfig, OrgChartControllerConfigInput } from './chart/controller.ts'

/** Cordis plugin name. */
export const name = 'client-ui-org'

/** Organization-chart tunables. */
export type PluginConfig = OrgChartControllerConfig

/** Loader config validator. */
export const Config = chartConfig

/**
 * Mount the organization-chart controller under the `orgChart` Remote namespace.
 * @param ctx - Host context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: PluginConfig): void {
  ctx.plugin(OrgChartController, config)
}
