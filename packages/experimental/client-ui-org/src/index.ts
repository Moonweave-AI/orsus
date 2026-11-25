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
import { OrgGovernanceController } from './governance/controller.ts'
import { OrgTeamTemplatesController } from './team-templates/controller.ts'
import z from '@moonweaveai/schemastery'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Remote controller for organization Bus operations when the Bus provider is available. */
    orgGovernance: OrgGovernanceController
    /** Remote for owner-reviewed portable organization templates. */
    orgTeamTemplates: OrgTeamTemplatesController
  }
}

export * from './chart/types.ts'
export * from './workforce/types.ts'
export type * from './governance/types.ts'
export { OrgGovernanceController } from './governance/controller.ts'
export { OrgTeamTemplatesController } from './team-templates/controller.ts'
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
 * Mount the organization chart, Workforce page, and available governance and templates controllers.
 * @param ctx - Host context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: PluginConfig): void {
  ctx.plugin(OrgChartController, config)
  ctx.plugin(WorkforceController, config)
  ctx.plugin(OrgGovernanceController, config)
  ctx.plugin(OrgTeamTemplatesController, config)
}
