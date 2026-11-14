/**
 * Host half of the organization chart. The browser half is `./client`.
 * @module @moonweaveai/dsh-experimental-client-ui-org
 */

import type { Context } from '@moonweaveai/cordis'
import {
  Config as chartConfig, OrgChartController, type OrgChartControllerConfig,
} from './chart/controller.ts'
import {
  Config as workforceConfig, WorkforceController, type WorkforceControllerConfig,
} from './workforce/controller.ts'
import z from '@moonweaveai/schemastery'

export * from './chart/types.ts'
export * from './workforce/types.ts'
export { OrgChartController, inject } from './chart/controller.ts'
export type { OrgChartConfig, OrgChartControllerConfig, OrgChartControllerConfigInput } from './chart/controller.ts'
export { WorkforceController } from './workforce/controller.ts'
export type {
  WorkforceConfig, WorkforceControllerConfig, WorkforceControllerConfigInput,
} from './workforce/controller.ts'

/** Cordis plugin name. */
export const name = 'client-ui-org'

/** Organization-chart and Workforce tunables. */
export type PluginConfig = OrgChartControllerConfig & WorkforceControllerConfig

/** Loader config validator. */
export const Config = z.intersect([chartConfig, workforceConfig])

/**
 * Mount the organization-chart controller under the `orgChart` Remote namespace and the Workforce controller under
 * `workforcePage`.
 * @param ctx - Host context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: PluginConfig): void {
  ctx.plugin(OrgChartController, config)
  ctx.plugin(WorkforceController, config)
}
